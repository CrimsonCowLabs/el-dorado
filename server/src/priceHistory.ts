import { cached, cacheGet, cacheStore } from "./cache.js";
import { withFallback } from "./providers/registry.js";
import * as yahoo from "./providers/yahoo.js";
import * as stooq from "./providers/stooq.js";
import * as nasdaq from "./providers/nasdaq.js";
import * as fred from "./providers/fred.js";
import * as binance from "./providers/binance.js";
import * as finnhub from "./providers/finnhub.js";
import type { PriceBar, PriceBarStore } from "./priceBarStore.js";

/**
 * The price-history service (issue #157): the one place that turns a symbol
 * and a Chart Window into candles. Both the chart (`GET /history/:symbol`)
 * and earnings history (`GET /earnings-history/:symbol`) get their candles
 * here, so neither builds its own provider chain.
 *
 * With a Price Bar store attached (ADR-0009, issue #158), the daily Chart
 * Windows (6M, YTD, 1Y) are served as slices of one stored 1d series per
 * symbol: a miss fetches that series once through the provider chain and
 * saves it, so switching between those windows makes no upstream call and
 * the bars survive a restart. Crypto, VIX and the other windows still go
 * straight to their providers.
 */

export type Candle = yahoo.Candle;

/**
 * A Chart Window key: "1D", "5D", "1M", "6M", "YTD", "1Y", "5Y" or "MAX".
 * Left as a plain string because the chart route passes its `range` query
 * through as-is; each provider falls back to its own 6M mapping for an
 * unknown key.
 */
export type ChartWindow = string;

/** One upstream fetch of a symbol's candles for a Chart Window. */
export type CandleSource = (symbol: string, window: ChartWindow) => Promise<Candle[]>;

/** The upstreams the service draws on. Injectable so tests (and, later, a
 * Price Bar store) can swap them without touching the routing rules. */
export type PriceHistorySources = {
  nasdaq: CandleSource;
  yahoo: CandleSource;
  stooq: CandleSource;
  finnhub: CandleSource;
  /** Crypto symbols (see binance.CRYPTO_SYMBOLS). */
  binance: CandleSource;
  /** VIX, served from FRED's daily close. */
  vix: CandleSource;
  /** Patches a synthetic "today" bar onto Nasdaq's end-of-day daily series. */
  appendTodaysBar: (symbol: string, candles: Candle[]) => Promise<Candle[]>;
};

export type PriceHistoryOptions = {
  /** The durable Price Bar store, or a getter for one (the live service's
   * store is attached at boot, after this module loads). Without one, every
   * window goes straight to the providers. */
  store?: PriceBarStore | (() => PriceBarStore | undefined);
  /** How long a stored daily series counts as fresh after it was fetched;
   * older, the whole series is refetched. Defaults to the history TTL. */
  dailySeriesTtlMs?: number;
  /** Clock, for tests. */
  now?: () => Date;
};

export type PriceHistoryService = {
  /**
   * Candles for `symbol` over `window`, cached per symbol and window. Throws
   * an error naming each provider's failure when every provider fails. An
   * empty result is returned as-is; callers decide whether that's an error.
   */
  getHistory(symbol: string, window: ChartWindow): Promise<Candle[]>;
};

const HISTORY_TTL = 20_000;
// Tighter cache TTL for the 1D/5D intraday ranges (see INTRADAY_RANGES below):
// the client polls `/history` for 1D every 8s (ChartWidget), so a 20s cache
// TTL meant ~2 of every 3 client polls were served stale cache instead of
// reflecting genuinely fresh upstream data. Lowering it to roughly the
// client's poll interval makes most client refetches actually get new data.
// This is safe without touching Yahoo's own rate-limit safeguard
// (providers/yahoo.ts's MAX_CONCURRENT=2 + MIN_SPACING_MS=150 request
// limiter, plus its 429 cooldown) — that limiter throttles how often the
// server is allowed to actually call Yahoo regardless of why, so a shorter
// cache TTL just means the server is more often *eligible* to call Yahoo
// again for a given symbol; it never bypasses the limiter or increases the
// *rate* of Yahoo calls beyond what the limiter already permits.
const INTRADAY_HISTORY_TTL = 5_000;

// Same TTL as routes/market.ts's per-symbol `quote:${symbol}` cache, which
// appendTodaysBar reads from and writes to.
const QUOTE_TTL = 1_000;

// Nasdaq's history endpoint has no interval parameter — it always returns
// daily bars, for every range, and succeeds rather than throwing. For 1D/5D
// that means "success" but the wrong resolution, so Nasdaq can't be first in
// the fallback chain for those ranges the way it safely can for longer ones.
const INTRADAY_RANGES = new Set(["1D", "5D"]);

export function isIntradayWindow(window: ChartWindow): boolean {
  return INTRADAY_RANGES.has(window);
}

// ---- VIX: served from FRED (daily close), since it's an index rather than a
// tradable stock/ETF — Nasdaq's stock API doesn't carry it, and routing it
// through Yahoo would make it depend on Yahoo's flaky rate limits for no reason.

export function isVix(symbol: string): boolean {
  return symbol.toUpperCase() === "^VIX" || symbol.toUpperCase() === "VIX";
}

const VIX_RANGE_N: Record<string, number> = {
  "1D": 5,
  "5D": 5,
  "1M": 22,
  "6M": 130,
  YTD: 200,
  "1Y": 252,
  "5Y": 1260,
  MAX: 20_000,
};

async function vixHistory(rangeKey: string): Promise<Candle[]> {
  const n = VIX_RANGE_N[rangeKey] ?? 130;
  const points = await fred.series("VIXCLS", n);
  return points.map((p) => {
    const time = Math.floor(new Date(p.date + "T00:00:00Z").getTime() / 1000);
    return { time, open: p.value, high: p.value, low: p.value, close: p.value, volume: 0 };
  });
}

export function yahooRange(rangeKey: string): { range: string; interval: string } {
  const map: Record<string, { range: string; interval: string }> = {
    "1D": { range: "1d", interval: "5m" },
    "5D": { range: "5d", interval: "15m" },
    "1M": { range: "1mo", interval: "1h" },
    "6M": { range: "6mo", interval: "1d" },
    YTD: { range: "ytd", interval: "1d" },
    "1Y": { range: "1y", interval: "1d" },
    "5Y": { range: "5y", interval: "1wk" },
    MAX: { range: "max", interval: "1mo" },
  };
  return map[rangeKey] ?? map["6M"];
}

// ---- synthetic "today" bar ----

// Nasdaq's daily chart is also an *end-of-day* feed: it has no bar for today
// until Nasdaq's own EOD process runs, even while the market is open and
// Yahoo's equivalent "1d" bar is already updating live. Left alone, that
// means 1M/6M/YTD/1Y/5Y/MAX sit a full session stale for the entire trading
// day. Rather than fall through to Yahoo for the whole range (which would
// shift meaningfully more load onto Yahoo's tighter rate limits every 20s,
// all day, for every open chart), patch in a synthetic "today" bar built
// from Nasdaq's own quote endpoint — same provider, already cheap and used
// elsewhere (see getQuotes) — so Nasdaq stays primary for these ranges.
//
// Naive about market holidays/DST, same tradeoff web/lib/marketHours.ts
// accepts for the client's freshness indicator.
//
// Dates are compared as UTC calendar days, not converted through ET: Nasdaq
// (and vixHistory above) encode a daily bar's date as that day's UTC
// midnight, so reading the UTC date back out is what actually round-trips —
// converting through America/New_York first would shift it a day off since
// ET is behind UTC (e.g. 2026-10-15T00:00:00Z, Nasdaq's own label for the
// Oct 15 session, becomes Oct 14 once read in ET). `marketLikelyOpenedToday`
// still needs a real ET wall-clock check, since that's what the trading
// session is actually keyed to.
function utcDateString(d: Date): string {
  return d.toISOString().slice(0, 10); // YYYY-MM-DD
}

/** Minutes since midnight on the current ET wall-clock day (e.g. 570 = 09:30
 * ET). Extracted so callers that need an ET minutes-of-day figure (the
 * scheduler's hourly/after-close management-eval predicates, issue #94)
 * don't each reimplement this same `toLocaleString` + `getHours`/`getMinutes`
 * conversion a third time -- same small-justified-prefactor pattern as
 * creditSpreadScanner.ts's `daysToExpiration` extraction (issue #92). */
export function etMinutesSinceMidnight(now: Date): number {
  const ny = new Date(now.toLocaleString("en-US", { timeZone: "America/New_York" }));
  return ny.getHours() * 60 + ny.getMinutes();
}

export function marketLikelyOpenedToday(now: Date): boolean {
  const ny = new Date(now.toLocaleString("en-US", { timeZone: "America/New_York" }));
  const day = ny.getDay();
  return day >= 1 && day <= 5 && etMinutesSinceMidnight(now) >= 570; // Mon-Fri, past 09:30 ET
}

export function missingTodaysBar(candles: Candle[], now: Date): boolean {
  if (!marketLikelyOpenedToday(now)) return false;
  const last = candles[candles.length - 1];
  return !last || utcDateString(new Date(last.time * 1000)) !== utcDateString(now);
}

export async function appendTodaysBar(
  symbol: string,
  candles: Candle[],
  now: Date = new Date()
): Promise<Candle[]> {
  if (!missingTodaysBar(candles, now)) return candles;
  try {
    const cachedQuote = cacheGet<yahoo.Quote>(`quote:${symbol}`);
    const q = cachedQuote ?? (await nasdaq.quote(symbol));
    if (!cachedQuote) cacheStore(`quote:${symbol}`, q, QUOTE_TTL);
    if (q.price === null) return candles;
    const open = q.open ?? q.previousClose ?? q.price;
    const time = Math.floor(new Date(`${utcDateString(now)}T00:00:00Z`).getTime() / 1000);
    return [
      ...candles,
      {
        time,
        open,
        high: Math.max(q.high ?? q.price, open, q.price),
        low: Math.min(q.low ?? q.price, open, q.price),
        close: q.price,
        volume: q.volume ?? 0,
      },
    ];
  } catch {
    return candles; // best effort — a missing "today" bar is no worse than before
  }
}

// ---- daily Chart Windows served from the Price Bar store ----

/** Chart Windows served as slices of the stored 1d series. */
const DAILY_STORE_WINDOWS = new Set(["6M", "YTD", "1Y"]);

/** The window asked of providers when fetching the series the daily windows
 * slice: the longest of them, so one fetch covers all three. Stooq ignores
 * it and returns its full daily series, which is just as good. */
const DAILY_SERIES_FETCH_WINDOW = "1Y";

/** Far enough ahead that "to now" includes today's still-forming bar. */
const OPEN_ENDED = Number.MAX_SAFE_INTEGER;

export function isDailyStoreWindow(window: ChartWindow): boolean {
  return DAILY_STORE_WINDOWS.has(window);
}

/** Today's calendar date on the ET wall clock, which is what the trading day
 * (and so "year to date") is keyed to. */
function etCalendarDate(now: Date): { year: number; month: number; day: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(now);
  const get = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  return { year: get("year"), month: get("month") - 1, day: get("day") };
}

/** The first bar time (UTC epoch seconds) a daily Chart Window shows: 6M is
 * six calendar months back, 1Y twelve, YTD January 1st (so its first bar is
 * the year's first trading day). Daily bars are keyed to UTC midnight. */
export function dailyWindowStart(window: ChartWindow, now: Date): number {
  const { year, month, day } = etCalendarDate(now);
  const ms =
    window === "YTD"
      ? Date.UTC(year, 0, 1)
      : window === "1Y"
      ? Date.UTC(year - 1, month, day)
      : Date.UTC(year, month - 6, day); // 6M
  return ms / 1000;
}

/** Keys a daily bar to UTC midnight of its date. Providers disagree on the
 * time of day (Nasdaq and Stooq use midnight, Yahoo the session open), and a
 * stored series is refetched from whichever provider answers, so without
 * this one trading day could be stored twice. */
function toDailyBar(c: Candle): PriceBar {
  const day = Math.floor(c.time / 86_400) * 86_400;
  return { time: day, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume ?? 0 };
}

// ---- the service ----

const liveSources: PriceHistorySources = {
  nasdaq: (symbol, window) => nasdaq.history(symbol, window),
  yahoo: (symbol, window) => yahoo.history(symbol, yahooRange(window).range, yahooRange(window).interval),
  // Stooq has no window parameter: it always returns the full daily series.
  stooq: (symbol) => stooq.history(symbol),
  finnhub: (symbol, window) => finnhub.history(symbol, window),
  binance: (symbol, window) => binance.history(symbol, window),
  vix: (_symbol, window) => vixHistory(window),
  appendTodaysBar: (symbol, candles) => appendTodaysBar(symbol, candles),
};

export function createPriceHistoryService(
  sources: PriceHistorySources = liveSources,
  options: PriceHistoryOptions = {}
): PriceHistoryService {
  const storeOption = options.store;
  const getStore = typeof storeOption === "function" ? storeOption : () => storeOption;
  const dailySeriesTtlMs = options.dailySeriesTtlMs ?? HISTORY_TTL;
  const now = options.now ?? (() => new Date());
  // One fetch of a symbol's daily series at a time, however many windows ask.
  const dailyFetches = new Map<string, Promise<PriceBar[]>>();

  function equityProviders(symbol: string, window: ChartWindow): Array<[string, () => Promise<Candle[]>]> {
    const intraday = isIntradayWindow(window);
    const nasdaqAttempt: [string, () => Promise<Candle[]>] = [
      "nasdaq",
      async () => {
        const data = await sources.nasdaq(symbol, window);
        return intraday ? data : sources.appendTodaysBar(symbol, data);
      },
    ];
    const yahooAttempt: [string, () => Promise<Candle[]>] = ["yahoo", () => sources.yahoo(symbol, window)];
    const stooqAttempt: [string, () => Promise<Candle[]>] = ["stooq", () => sources.stooq(symbol, window)];
    // Key-gated and not yet proven in production, so it's a safety net behind
    // the existing free/keyless tiers rather than ahead of them. A missing
    // FINNHUB_API_KEY throws immediately (see finnhub.ts), which withFallback()
    // treats the same as any other attempt failing — it just moves on.
    const finnhubAttempt: [string, () => Promise<Candle[]>] = ["finnhub", () => sources.finnhub(symbol, window)];

    return intraday
      ? [yahooAttempt, nasdaqAttempt, stooqAttempt, finnhubAttempt]
      : [nasdaqAttempt, yahooAttempt, stooqAttempt, finnhubAttempt];
  }

  /** Fetches the symbol's whole daily series through the provider chain and
   * saves it. Returns what was fetched, as daily bars, so a store write
   * failure still leaves something to slice. */
  function fetchDailySeries(symbol: string, store: PriceBarStore): Promise<PriceBar[]> {
    const pending = dailyFetches.get(symbol);
    if (pending) return pending;
    const p = (async () => {
      const fetchedAt = now().getTime();
      const candles = await withFallback(equityProviders(symbol, DAILY_SERIES_FETCH_WINDOW));
      const bars = candles.map(toDailyBar);
      if (bars.length > 0) {
        try {
          store.upsertBars(symbol, "1d", bars);
          store.recordFetch(symbol, "1d", fetchedAt);
        } catch (err) {
          console.error("[price-bars] save failed:", err instanceof Error ? err.message : err);
        }
      }
      return bars;
    })();
    dailyFetches.set(symbol, p);
    p.then(
      () => dailyFetches.delete(symbol),
      () => dailyFetches.delete(symbol)
    );
    return p;
  }

  async function dailyWindowFromStore(symbol: string, window: ChartWindow, store: PriceBarStore): Promise<Candle[]> {
    const from = dailyWindowStart(window, now());
    const fetchedAt = store.fetchedAt(symbol, "1d");
    if (fetchedAt !== null && now().getTime() - fetchedAt < dailySeriesTtlMs) {
      return store.getBars(symbol, "1d", from, OPEN_ENDED);
    }
    const fetched = await fetchDailySeries(symbol, store);
    const stored = store.getBars(symbol, "1d", from, OPEN_ENDED);
    if (stored.length > 0 || fetched.length === 0) return stored;
    // The save failed: slice what was fetched instead.
    const byTime = new Map(fetched.filter((b) => b.time >= from).map((b) => [b.time, b]));
    return [...byTime.values()].sort((a, b) => a.time - b.time);
  }

  return {
    getHistory(rawSymbol, window) {
      const symbol = rawSymbol.toUpperCase();
      const ttl = isIntradayWindow(window) ? INTRADAY_HISTORY_TTL : HISTORY_TTL;
      return cached(`history:${symbol}:${window}`, ttl, () => {
        if (binance.CRYPTO_SYMBOLS.has(symbol)) return sources.binance(symbol, window);
        if (isVix(symbol)) return sources.vix(symbol, window);
        const store = getStore();
        if (store && isDailyStoreWindow(window)) return dailyWindowFromStore(symbol, window, store);
        return withFallback(equityProviders(symbol, window));
      });
    },
  };
}

let liveStore: PriceBarStore | undefined;

/** Attaches the durable Price Bar store to the process-wide service; called
 * once at boot (index.ts). Until then, and in tests that don't attach one,
 * the live service goes straight to the providers. */
export function setPriceBarStore(store: PriceBarStore | undefined): void {
  liveStore = store;
}

/** The process-wide price-history service, backed by the live providers. */
export const priceHistory: PriceHistoryService = createPriceHistoryService(liveSources, {
  store: () => liveStore,
});
