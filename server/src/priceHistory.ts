import { cached, cacheGet, cacheStore } from "./cache.js";
import { tracked, withFallback } from "./providers/registry.js";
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
 * the bars survive a restart. Once a series is stored, a stale one is
 * refreshed incrementally (#159): only the bars since the last stored one
 * (plus a few before it, for corrections) and today's bar are fetched.
 * 5Y and MAX (#160) are the same stored series aggregated on read into
 * weekly and monthly bars; the first of them to be asked for backfills the
 * series' full history once. Crypto, VIX and the intraday windows (1D, 5D,
 * 1M) still go straight to their providers.
 */

export type Candle = yahoo.Candle;

/**
 * A Chart Window key: "1D", "5D", "1M", "6M", "YTD", "1Y", "5Y" or "MAX".
 * Left as a plain string because the chart route passes its `range` query
 * through as-is; each provider falls back to its own 6M mapping for an
 * unknown key.
 */
export type ChartWindow = string;

/**
 * A request for daily bars from `dailyFrom` (UTC epoch seconds) through
 * today, including today's still-forming bar if the provider has one. The
 * stored daily series is refreshed with these, so a refresh asks only for
 * the recent bars instead of a whole Chart Window (issue #159).
 */
export type DailyRange = { dailyFrom: number };

/** What an equity source can be asked for: a Chart Window, or a daily range. */
export type CandleRequest = ChartWindow | DailyRange;

/** One upstream fetch of a symbol's candles for a Chart Window. */
export type CandleSource = (symbol: string, window: ChartWindow) => Promise<Candle[]>;

/** One upstream fetch of an equity's candles for a Chart Window or a daily range. */
export type EquityCandleSource = (symbol: string, request: CandleRequest) => Promise<Candle[]>;

export function isDailyRange(request: CandleRequest): request is DailyRange {
  return typeof request === "object" && request !== null;
}

/** The upstreams the service draws on. Injectable so tests (and, later, a
 * Price Bar store) can swap them without touching the routing rules. */
export type PriceHistorySources = {
  nasdaq: EquityCandleSource;
  yahoo: EquityCandleSource;
  stooq: EquityCandleSource;
  finnhub: EquityCandleSource;
  /** Crypto symbols (see binance.CRYPTO_SYMBOLS). */
  binance: CandleSource;
  /** VIX, served from FRED's daily close. */
  vix: CandleSource;
  /** Patches a synthetic "today" bar, built from Nasdaq's quote, onto an
   * end-of-day daily series. For the stored daily series this is only the
   * last resort, when no provider returns a real bar for today. */
  appendTodaysBar: (symbol: string, candles: Candle[]) => Promise<Candle[]>;
};

export type PriceHistoryOptions = {
  /** The durable Price Bar store, or a getter for one (the live service's
   * store is attached at boot, after this module loads). Without one, every
   * window goes straight to the providers. */
  store?: PriceBarStore | (() => PriceBarStore | undefined);
  /** How long a stored daily series counts as fresh after it was fetched;
   * older, its recent bars are refetched. Defaults to the history TTL. */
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

/** The Bar Intervals the daily series is aggregated into. */
export type AggregateInterval = "1wk" | "1mo";

/** Chart Windows served by aggregating the stored 1d series into longer bars
 * on read (issue #160), and the Bar Interval each is shown at. */
const AGGREGATED_STORE_WINDOWS: Record<string, AggregateInterval> = { "5Y": "1wk", MAX: "1mo" };

const DAY_SECONDS = 86_400;

/** How far back the first fetch of a symbol's daily series reaches: enough
 * for the longest daily window (1Y), with margin. Same as Nasdaq's 1Y span. */
const FULL_SERIES_DAYS = 400;

/** Where a full-history backfill starts: the epoch, so each provider returns
 * everything it has (Nasdaq back to about 1990, Yahoo to the listing). */
const FULL_HISTORY_FROM = 0;

/** An incremental refresh re-fetches from this many calendar days before the
 * newest stored bar, not just after it: about the last five sessions, so a
 * late correction to a recent bar (a revised final close or volume) replaces
 * the stored one. */
export const CORRECTION_DAYS = 7;

/** Providers whose daily range includes today's still-forming bar while the
 * market is open, in the order they're asked when the provider that served
 * the refresh (usually Nasdaq, an end-of-day feed) had no bar for today. */
const TODAY_BAR_PROVIDERS = ["yahoo", "finnhub"] as const;

type EquityProvider = "nasdaq" | "yahoo" | "stooq" | "finnhub";
const DAILY_RANGE_PROVIDERS: EquityProvider[] = ["nasdaq", "yahoo", "stooq", "finnhub"];

/** Far enough ahead that "to now" includes today's still-forming bar. */
const OPEN_ENDED = Number.MAX_SAFE_INTEGER;

export function isDailyStoreWindow(window: ChartWindow): boolean {
  return DAILY_STORE_WINDOWS.has(window);
}

/** Whether a Chart Window is served from the stored daily series: sliced
 * (6M, YTD, 1Y) or aggregated (5Y, MAX). */
export function isStoreWindow(window: ChartWindow): boolean {
  return isDailyStoreWindow(window) || Object.hasOwn(AGGREGATED_STORE_WINDOWS, window);
}

/** Start (UTC midnight, epoch seconds) of the week or month a daily bar falls
 * in. Weeks start on Monday, the convention Yahoo's weekly bars use; months
 * on the 1st. A period is keyed to its first calendar day even when that day
 * didn't trade (a Monday holiday, a weekend 1st), as Yahoo's are. */
export function periodStart(time: number, interval: AggregateInterval): number {
  const day = Math.floor(time / DAY_SECONDS);
  if (interval === "1wk") {
    // 1970-01-01 was a Thursday, three days after a Monday.
    const sinceMonday = (((day + 3) % 7) + 7) % 7;
    return (day - sinceMonday) * DAY_SECONDS;
  }
  const date = new Date(day * DAY_SECONDS * 1000);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1) / 1000;
}

/** Aggregates daily bars (oldest first) into weekly or monthly bars: open is
 * the period's first open, high the max high, low the min low, close the
 * last close and volume the sum. The current, partial period is included and
 * so shows the latest daily bar. */
export function aggregateBars(daily: PriceBar[], interval: AggregateInterval): PriceBar[] {
  const out: PriceBar[] = [];
  for (const b of daily) {
    const time = periodStart(b.time, interval);
    const cur = out[out.length - 1];
    if (cur && cur.time === time) {
      cur.high = Math.max(cur.high, b.high);
      cur.low = Math.min(cur.low, b.low);
      cur.close = b.close;
      cur.volume += b.volume ?? 0;
    } else {
      out.push({ time, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume ?? 0 });
    }
  }
  return out;
}

/** The first daily bar time a store-served Chart Window reads: the daily
 * window's start for 6M/YTD/1Y; for 5Y the Monday of the week five calendar
 * years back, so its first weekly bar is a whole week; for MAX everything. */
export function storeWindowStart(window: ChartWindow, now: Date): number {
  if (window === "MAX") return FULL_HISTORY_FROM;
  if (window === "5Y") {
    const { year, month, day } = etCalendarDate(now);
    return periodStart(Date.UTC(year - 5, month, day) / 1000, "1wk");
  }
  return dailyWindowStart(window, now);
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

/** Today's daily bar time: UTC midnight of today's ET calendar date. */
function todaysBarTime(now: Date): number {
  const { year, month, day } = etCalendarDate(now);
  return Date.UTC(year, month, day) / 1000;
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

const noop = () => {};

const liveSources: PriceHistorySources = {
  nasdaq: (symbol, req) =>
    isDailyRange(req) ? nasdaq.dailyHistory(symbol, req.dailyFrom) : nasdaq.history(symbol, req),
  yahoo: (symbol, req) =>
    isDailyRange(req)
      ? yahoo.dailyHistory(symbol, req.dailyFrom)
      : yahoo.history(symbol, yahooRange(req).range, yahooRange(req).interval),
  // Stooq has no window or range parameter: it always returns the full daily
  // series. For a daily range it is still fetched whole, and only the bars in
  // the range are kept.
  stooq: async (symbol, req) => {
    const all = await stooq.history(symbol);
    return isDailyRange(req) ? all.filter((c) => c.time >= req.dailyFrom) : all;
  },
  finnhub: (symbol, req) =>
    isDailyRange(req) ? finnhub.dailyHistory(symbol, req.dailyFrom) : finnhub.history(symbol, req),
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
  // `backfill` marks a full-history fetch, which also satisfies a shallower ask.
  const dailyFetches = new Map<string, { promise: Promise<PriceBar[]>; backfill: boolean }>();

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

  /** Where a refresh of the symbol's daily series starts. A backfill starts
   * at FULL_HISTORY_FROM. With nothing stored (or only bars older than a full
   * fetch reaches) it's a full fetch, FULL_SERIES_DAYS back; otherwise
   * CORRECTION_DAYS before the newest stored bar. `coveredFrom` is what to
   * record as the series' complete-from time once the fetch is saved: the
   * start of a backfill or a full fetch (after a gap, the older bars are
   * disconnected from the new ones), or null for an incremental refresh,
   * which leaves the record as it was. `hasStored` says whether there are
   * bars to fall back on if the fetch fails. */
  function refreshPlan(
    symbol: string,
    store: PriceBarStore,
    backfill: boolean
  ): { from: number; hasStored: boolean; coveredFrom: number | null } {
    const fullFrom = Math.floor(now().getTime() / 1000) - FULL_SERIES_DAYS * DAY_SECONDS;
    const latest = store.latestBarTime(symbol, "1d");
    if (backfill) return { from: FULL_HISTORY_FROM, hasStored: latest !== null, coveredFrom: FULL_HISTORY_FROM };
    if (latest === null) return { from: fullFrom, hasStored: false, coveredFrom: fullFrom };
    if (latest < fullFrom) return { from: fullFrom, hasStored: true, coveredFrom: fullFrom };
    return { from: Math.max(fullFrom, latest - CORRECTION_DAYS * DAY_SECONDS), hasStored: true, coveredFrom: null };
  }

  /** Today's bar, when the provider that served a refresh had none: first a
   * real bar from a provider whose daily range carries today's still-forming
   * bar. Only when none of those could answer at all is one built from
   * Nasdaq's quote, as a last resort. If one answered without a bar for
   * today, there's no session today (a market holiday), and a quote-built
   * bar would store a day that never traded. */
  async function fetchTodaysBar(
    symbol: string,
    answeredBy: EquityProvider,
    bars: PriceBar[],
    today: number
  ): Promise<PriceBar | null> {
    let liveProviderAnswered = (TODAY_BAR_PROVIDERS as readonly string[]).includes(answeredBy);
    for (const name of TODAY_BAR_PROVIDERS) {
      if (name === answeredBy) continue;
      try {
        const candles = await tracked(name, () => sources[name](symbol, { dailyFrom: today }));
        const bar = candles.map(toDailyBar).find((b) => b.time === today);
        if (bar) return bar;
        liveProviderAnswered = true;
        break;
      } catch {
        // try the next one
      }
    }
    if (liveProviderAnswered) return null;
    try {
      const patched = (await sources.appendTodaysBar(symbol, bars)).map(toDailyBar);
      const last = patched[patched.length - 1];
      return last && last.time === today ? last : null;
    } catch {
      return null;
    }
  }

  /** Refreshes the symbol's daily series through the provider chain and
   * saves it: its full history for a backfill, the whole series when nothing
   * is stored, otherwise only the bars from refreshPlan() on, plus today's
   * bar once the market has opened. Returns what was fetched, as daily bars,
   * so a store write failure still leaves something to slice. A failed fetch
   * with bars already stored returns [] and leaves those to be served; with
   * nothing stored it throws. A backfill asked for while a shallower refresh
   * is in flight runs after it, rather than sharing it. */
  function fetchDailySeries(symbol: string, store: PriceBarStore, backfill = false): Promise<PriceBar[]> {
    const pending = dailyFetches.get(symbol);
    if (pending && (pending.backfill || !backfill)) return pending.promise;
    const after = pending ? pending.promise.then(noop, noop) : Promise.resolve();
    const p = after.then(async () => {
      const fetchedAt = now().getTime();
      const { from, hasStored, coveredFrom } = refreshPlan(symbol, store, backfill);
      const range: DailyRange = { dailyFrom: from };
      let answered: { name: EquityProvider; candles: Candle[] };
      try {
        answered = await withFallback(
          DAILY_RANGE_PROVIDERS.map((name): [string, () => Promise<{ name: EquityProvider; candles: Candle[] }>] => [
            name,
            async () => ({ name, candles: await sources[name](symbol, range) }),
          ])
        );
      } catch (err) {
        if (!hasStored) throw err;
        console.warn(
          `[price-bars] ${backfill ? "backfill" : "refresh"} of ${symbol} failed, serving stored bars:`,
          err instanceof Error ? err.message : err
        );
        return [];
      }
      // Keyed by day, so a provider that ignores the range (or stamps a day
      // twice) can't store anything before `from` or duplicate a day.
      const byTime = new Map<number, PriceBar>();
      for (const b of answered.candles.map(toDailyBar)) if (b.time >= from) byTime.set(b.time, b);
      let bars = [...byTime.values()].sort((a, b) => a.time - b.time);
      const today = todaysBarTime(now());
      if (marketLikelyOpenedToday(now()) && !byTime.has(today)) {
        const todayBar = await fetchTodaysBar(symbol, answered.name, bars, today);
        if (todayBar) bars = [...bars, todayBar];
      }
      if (bars.length > 0) {
        try {
          store.upsertBars(symbol, "1d", bars);
          store.recordFetch(symbol, "1d", fetchedAt);
          if (coveredFrom !== null) store.recordCoveredFrom(symbol, "1d", coveredFrom);
        } catch (err) {
          console.error("[price-bars] save failed:", err instanceof Error ? err.message : err);
        }
      }
      return bars;
    });
    const entry = { promise: p, backfill };
    dailyFetches.set(symbol, entry);
    const done = () => {
      if (dailyFetches.get(symbol) === entry) dailyFetches.delete(symbol);
    };
    p.then(done, done);
    return p;
  }

  /** A store-served Chart Window: the stored daily series from the window's
   * start, sliced for 6M/YTD/1Y and aggregated for 5Y/MAX. 5Y and MAX need
   * the series complete back to their start; until the store records that
   * (coveredFrom), they backfill full history first. */
  async function windowFromStore(symbol: string, window: ChartWindow, store: PriceBarStore): Promise<Candle[]> {
    const from = storeWindowStart(window, now());
    const aggregate = AGGREGATED_STORE_WINDOWS[window];
    const shape = (daily: PriceBar[]) => (aggregate ? aggregateBars(daily, aggregate) : daily);
    const coveredFrom = store.coveredFrom(symbol, "1d");
    const backfill = aggregate !== undefined && (coveredFrom === null || coveredFrom > from);
    const fetchedAt = store.fetchedAt(symbol, "1d");
    if (!backfill && fetchedAt !== null && now().getTime() - fetchedAt < dailySeriesTtlMs) {
      return shape(store.getBars(symbol, "1d", from, OPEN_ENDED));
    }
    const fetched = await fetchDailySeries(symbol, store, backfill);
    const stored = store.getBars(symbol, "1d", from, OPEN_ENDED);
    if (stored.length > 0 || fetched.length === 0) return shape(stored);
    // The save failed: slice what was fetched instead.
    const byTime = new Map(fetched.filter((b) => b.time >= from).map((b) => [b.time, b]));
    return shape([...byTime.values()].sort((a, b) => a.time - b.time));
  }

  return {
    getHistory(rawSymbol, window) {
      const symbol = rawSymbol.toUpperCase();
      const ttl = isIntradayWindow(window) ? INTRADAY_HISTORY_TTL : HISTORY_TTL;
      return cached(`history:${symbol}:${window}`, ttl, () => {
        if (binance.CRYPTO_SYMBOLS.has(symbol)) return sources.binance(symbol, window);
        if (isVix(symbol)) return sources.vix(symbol, window);
        const store = getStore();
        if (store && isStoreWindow(window)) return windowFromStore(symbol, window, store);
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
