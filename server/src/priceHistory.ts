import { cached, cacheGet, cacheStore } from "./cache.js";
import { tracked, withFallback } from "./providers/registry.js";
import * as yahoo from "./providers/yahoo.js";
import * as stooq from "./providers/stooq.js";
import * as nasdaq from "./providers/nasdaq.js";
import * as fred from "./providers/fred.js";
import * as binance from "./providers/binance.js";
import * as finnhub from "./providers/finnhub.js";
import type { PriceBar, PriceBarStore } from "./priceBarStore.js";
import type { MarketDataBarSessions, MarketDataBarsRequest } from "@crimsoncowlabs/el-dorado-plugin-api";
import {
  coreHours,
  etClock,
  etMinutesSinceMidnight,
  marketSession,
  tradingDayOf,
  tradingDaySessions,
} from "@crimsoncowlabs/el-dorado-market-calendar";
import { marketDataSourceRegistry, priceBarsFromSource, type PriceBarSource } from "./plugins/marketDataSources.js";
import { createPacer, type Pacer } from "./concurrency.js";
import { withSpreads } from "./spreadHistory.js";
import {
  coreBarsPerDay,
  dayBarStart,
  intervalWindow,
  intradayBarStart,
  isIntradayInterval,
  parseBarInterval,
  type BarClock,
  type BarIntervalSpec,
} from "./barIntervals.js";

export type { BarClock } from "./barIntervals.js";

/**
 * The price-history service (issue eodgooch/OpenTerminal#157): the one place that turns a symbol
 * and a Chart Window into candles. Both the chart (`GET /history/:symbol`)
 * and earnings history (`GET /earnings-history/:symbol`) get their candles
 * here, so neither builds its own provider chain.
 *
 * With a Price Bar store attached (ADR-0009, issue eodgooch/OpenTerminal#158), the daily Chart
 * Windows (6M, YTD, 1Y) are served as slices of one stored 1d series per
 * symbol: a miss fetches that series once through the provider chain and
 * saves it, so switching between those windows makes no upstream call and
 * the bars survive a restart. Once a series is stored, a stale one is
 * refreshed incrementally (eodgooch/OpenTerminal#159): only the bars since the last stored one
 * (plus a few before it, for corrections) and today's bar are fetched.
 * 5Y and MAX (eodgooch/OpenTerminal#160) are the same stored series aggregated on read into
 * weekly and monthly bars; the first of them to be asked for backfills the
 * series' full history once. The intraday windows (eodgooch/OpenTerminal#161) have stored series
 * of their own: 1D and 5D read 5-minute bars (5D aggregated into 15-minute
 * ones on read) and 1M reads 1-hour bars, refreshed incrementally by range
 * and only ever from a true intraday source. Crypto and VIX still go
 * straight to their providers, as does every window when no store is
 * attached; with warmup bars asked for, they fetch a longer range (eodgooch/OpenTerminal#228).
 * The intraday series hold every Market Session
 * a source has (eodgooch/OpenTerminal#215): each bar's session is derived from its time on read,
 * and the intraday windows show `core` only unless all sessions are asked for.
 * The stored daily series is also served whole, as daily bars rather than a
 * Chart Window, to whoever asks for a symbol's full daily history (#147); and
 * a refresh that finds the provider now answers the stored bars on another
 * scale (a stock split) rescales the older stored bars to match.
 */

export type Candle = yahoo.Candle;

/**
 * A Chart Window key: "1D", "5D", "1M", "6M", "YTD", "1Y", "5Y" or "MAX", or
 * one of those served at a Bar Interval other than its own (#159): `1D@1m`,
 * `5D@30m` or `1M@4h` (see windowAt()). Left as a plain string because the
 * chart route passes its `range` query through as-is; each provider falls back
 * to its own 6M mapping for an unknown key.
 */
export type ChartWindow = string;

/**
 * The Bar Intervals a chart may ask for on a Chart Window other than the one it
 * is served at (#159), and the window each loads: 1m is a stored series of its
 * own, read like 1D's 5m bars; 30m is built from the stored 5m series over 5D's
 * span; 4h from the stored 1h series over 1M's.
 */
export const OTHER_INTERVAL_WINDOWS = { "1m": "1D", "30m": "5D", "4h": "1M" } as const;
export type OtherInterval = keyof typeof OTHER_INTERVAL_WINDOWS;

/** The Bar Interval each Chart Window is served at by default. */
const OWN_INTERVAL: Record<string, string> = {
  "1D": "5m",
  "5D": "15m",
  "1M": "1h",
  "6M": "1d",
  YTD: "1d",
  "1Y": "1d",
  "5Y": "1wk",
  MAX: "1mo",
};

/** The Bar Interval each Chart Window is served at by default, as the chart names it. */
const CHART_OWN_INTERVAL: Record<string, string> = {
  "1D": "5m",
  "5D": "15m",
  "1M": "1h",
  "6M": "1D",
  YTD: "1D",
  "1Y": "1D",
  "5Y": "1W",
  MAX: "1M",
};

/**
 * The window key for `window` served at Bar Interval `interval` (#159): the
 * window itself when `interval` is left out or is the window's own, its
 * `<window>@<interval>` key for 1m on 1D, 30m on 5D and 4h on 1M, and for a
 * custom interval (#207) on the window it loads (`1D@3m`, `5D@20m`, `1M@2h`,
 * `1Y@2D`, `5Y@3W`), and null for any other pair (or a window the service
 * doesn't know, or an interval that isn't one).
 */
export function windowAt(window: string, interval?: string): ChartWindow | null {
  if (!Object.hasOwn(OWN_INTERVAL, window)) return null;
  if (interval === undefined || OWN_INTERVAL[window] === interval || CHART_OWN_INTERVAL[window] === interval) return window;
  if (Object.hasOwn(OTHER_INTERVAL_WINDOWS, interval)) {
    return OTHER_INTERVAL_WINDOWS[interval as OtherInterval] === window ? `${window}@${interval}` : null;
  }
  const spec = parseBarInterval(interval);
  if (!spec || spec.builtIn || spec.name !== interval || intervalWindow(spec) !== window) return null;
  return `${window}@${spec.name}`;
}

/** The custom Bar Interval (#207) a window key is served at (`1D@3m`'s 3m), or null for any
 * other key. */
export function customInterval(window: ChartWindow): BarIntervalSpec | null {
  const at = window.indexOf("@");
  if (at === -1) return null;
  const spec = parseBarInterval(window.slice(at + 1));
  if (!spec || spec.builtIn || spec.name !== window.slice(at + 1) || intervalWindow(spec) !== window.slice(0, at)) return null;
  return spec;
}

/** The Chart Window a window key spans: "1D" for both 1D and `1D@1m`. */
export function baseWindow(window: ChartWindow): string {
  const at = window.indexOf("@");
  return at === -1 ? window : window.slice(0, at);
}

/**
 * A request for daily bars from `dailyFrom` (UTC epoch seconds) through
 * today, including today's still-forming bar if the provider has one. The
 * stored daily series is refreshed with these, so a refresh asks only for
 * the recent bars instead of a whole Chart Window (issue eodgooch/OpenTerminal#159).
 */
export type DailyRange = { dailyFrom: number };

/** The Bar Intervals the intraday Chart Windows are stored at: 1m (#159), 5m and 1h. */
export type IntradayInterval = "1m" | "5m" | "1h";

/**
 * A request for intraday bars at `interval` with `from` <= time < `to` (UTC
 * epoch seconds); without `to` it runs through now, the still-forming bar
 * included. The stored intraday series are fetched and refreshed with these
 * (issue eodgooch/OpenTerminal#161). Only a source with real intraday bars can answer one: Nasdaq
 * and Stooq serve daily bars only, and refuse.
 */
export type IntradayRange = { interval: IntradayInterval; from: number; to?: number };

/**
 * Which Market Sessions an intraday Chart Window shows (eodgooch/OpenTerminal#215): `core` (the
 * default, regular hours) or `all` (every session the stored bars cover).
 * Daily windows are `core` only whatever is asked.
 */
export type Sessions = MarketDataBarSessions;

/** What an equity source can be asked for: a Chart Window, a daily range or an intraday range. */
export type CandleRequest = ChartWindow | DailyRange | IntradayRange;

/**
 * A request for up to `bars` bars at a Chart Window's Bar Interval, all
 * starting before `before` (UTC epoch seconds): the warmup bars before a
 * window that a provider serves by count, as Binance and FRED's VIX do (eodgooch/OpenTerminal#228).
 */
export type BarsBefore = { window: ChartWindow; before: number; bars: number };

/** One upstream fetch of a symbol's Price Bars for a Chart Window, or for the bars before one. */
export type CandleSource = (symbol: string, request: ChartWindow | BarsBefore) => Promise<Candle[]>;

/** One upstream fetch of an equity's candles for a Chart Window or a daily range. */
export type EquityCandleSource = (symbol: string, request: CandleRequest) => Promise<Candle[]>;

export function isDailyRange(request: CandleRequest): request is DailyRange {
  return typeof request === "object" && request !== null && "dailyFrom" in request;
}

export function isBarsBefore(request: ChartWindow | BarsBefore): request is BarsBefore {
  return typeof request === "object" && request !== null && "before" in request;
}

export function isIntradayRange(request: CandleRequest): request is IntradayRange {
  return typeof request === "object" && request !== null && "interval" in request;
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
  /** Whether the symbol is priced once a day at a NAV (a US mutual fund, #102). Its daily
   * series never has a forming bar, so no today's bar is asked for or built for it. */
  navPriced?: (symbol: string) => boolean;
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
  /** The switched-on plugins' Price Bar sources (Plugin API 1.2.0, ADR-0011,
   * eodgooch/OpenTerminal#194), read on every fetch. They are asked first, before the built-in
   * providers, and their bars are stored like any other. A source that
   * declares all sessions (Plugin API 1.3.0, eodgooch/OpenTerminal#215) is asked for them; any
   * other answers `core` only. None by default; the live service reads the
   * plugin registry. */
  priceBarSources?: () => PriceBarSource[];
  /** Paces the upstream fetches of getFullDailyHistory() (#147), so a caller asking for
   * many symbols at once doesn't get the server rate-limited by its providers or starve
   * the quotes on screen of them. Defaults to FULL_HISTORY_PACING. */
  fullHistoryPacer?: Pacer;
};

/** How getFullDailyHistory() paces its upstream fetches by default (#147): one at a time,
 * at least half a second apart. Reads served from the store aren't paced. */
export const FULL_HISTORY_PACING = { concurrency: 1, spacingMs: 500 } as const;

/** How long a symbol found to have no Price Bars is answered so from memory (#147). */
const NO_DATA_TTL_MS = 2 * 60_000;

/**
 * Thrown when a symbol has no Price Bars at all (#147): every provider that could be asked
 * answered that it has no data for it, or answered with no bars, and nothing is stored. A
 * caller can tell it apart from every provider failing, which throws a plain Error naming
 * each one's failure.
 */
export class NoPriceDataError extends Error {
  readonly code = "no_price_data";
  constructor(readonly symbol: string, detail?: string) {
    super(`no price data for ${symbol}${detail ? ` (${detail})` : ""}`);
    this.name = "NoPriceDataError";
  }
}

/**
 * Candles plus how fresh they are (issue eodgooch/OpenTerminal#162). `asOf` is when the bars were
 * last fetched from a provider (epoch ms): for a store-served window, the
 * series' recorded fetch time; otherwise when the candles were loaded. It is
 * null only for a value cached before eodgooch/OpenTerminal#162. `stale` says the bars are older
 * than the window's normal freshness, because a refresh failed and stored
 * (or last-known cached) bars were served instead.
 */
export type HistoryResult = {
  candles: Candle[];
  asOf: number | null;
  stale: boolean;
  /**
   * Only when warmup bars were asked for (eodgooch/OpenTerminal#224): the time of the first bar
   * inside the Chart Window; the Price Bars before it are warmup bars, served
   * so a chart's indicators are warmed up from the window's first bar. A
   * window with no warmup support marks its own first bar.
   */
  windowStart?: number;
  /**
   * The window has no bars yet, though the symbol has history before it:
   * YTD between January 1 and the year's first trading bar (eodgooch/OpenTerminal#230). Served
   * as an empty window (no Price Bars, warmup bars included), not an error.
   */
  emptyWindow?: true;
};

export type PriceHistoryService = {
  /**
   * Candles for `symbol` over `window`, cached per symbol and window. Throws
   * an error naming each provider's failure when every provider fails and
   * nothing is stored. An empty result is returned as-is; callers decide
   * whether that's an error. An intraday window (1D, 5D, 1M) shows `core`
   * bars only unless `sessions` is `all` (eodgooch/OpenTerminal#215); a daily window ignores it.
   */
  getHistory(symbol: string, window: ChartWindow, sessions?: Sessions, warmup?: number): Promise<Candle[]>;
  /**
   * getHistory(), plus when the candles were fetched and whether they are
   * stale. With `warmup` > 0 (eodgooch/OpenTerminal#224), up to that many Price Bars from before
   * the window's start (capped at MAX_WARMUP_BARS) come first, and
   * `windowStart` marks the window's first bar. The daily windows (6M, YTD,
   * 1Y), 5Y (weekly bars, eodgooch/OpenTerminal#225), 1M (1h bars in `sessions`, eodgooch/OpenTerminal#226), 1D and
   * 5D (5m and 15m bars in `sessions`, eodgooch/OpenTerminal#227) have warmup bars; MAX already
   * holds all the history there is, and any other window serves itself
   * alone. Crypto, VIX and windows served with no store attached (eodgooch/OpenTerminal#228) have
   * them too, fetched as a longer range from their sources; one that can't
   * serve it serves the window alone, its first bar marked. YTD with no bars
   * yet, for a symbol whose 1Y window has some, is an `emptyWindow` (eodgooch/OpenTerminal#230).
   */
  getHistoryWithFreshness(
    symbol: string,
    window: ChartWindow,
    sessions?: Sessions,
    warmup?: number
  ): Promise<HistoryResult>;
  /**
   * Daily candles for `symbol` from `from` (UTC epoch seconds) through today,
   * for readers that need a date range rather than a Chart Window (earnings
   * history, issue eodgooch/OpenTerminal#163). An equity's are read from the stored daily series,
   * refreshed through the providers only when it is stale or missing, so
   * they share bars (and fetches) with the 6M/YTD/1Y chart windows; when the
   * refresh fails, the stored bars are served. The series reaches back
   * FULL_SERIES_DAYS from its first fetch; older bars are not backfilled.
   * Without a store, and for crypto and VIX, this is the 1Y window.
   */
  getDailyHistory(symbol: string, from: number): Promise<Candle[]>;
  /**
   * A symbol's daily Price Bars from `from` (UTC epoch seconds, default 0: its whole
   * history) through today, with their freshness (#147). Unlike the 5Y and MAX Chart
   * Windows these are never aggregated: one bar per trading day, keyed to UTC midnight. An
   * equity's are read from the stored daily series, which is backfilled to full history
   * the first time a request reaches further back than the series is known complete;
   * after that a request is served from the store, refreshed incrementally once stale.
   * Upstream fetches go through the full-history pacer; store reads don't. Throws
   * NoPriceDataError for a symbol with no Price Bars at all, and a plain Error when every
   * provider fails with nothing stored. Crypto is its 1Y window's daily bars; VIX is
   * FRED's whole daily series.
   */
  getFullDailyHistory(symbol: string, from?: number): Promise<HistoryResult>;
  /**
   * Up to `bars` Price Bars (capped at MAX_BARS_BEFORE) at `window`'s Bar Interval, all
   * starting before `before` (UTC epoch seconds), oldest first and shaped as the window's
   * own bars are (#158): what a chart scrolled left past its loaded bars draws next. Fewer
   * than asked means the symbol's history runs out there. The daily windows and 5Y and
   * MAX read the stored daily series, backfilled to full history the first time; the
   * intraday windows read their stored series, fetched back to how far the store keeps
   * it, in `sessions`. Crypto and VIX ask their sources for the bars before, and a window
   * with no store attached asks the providers for a range reaching back far enough. A
   * window key the service doesn't know serves none.
   */
  getBarsBefore(symbol: string, window: ChartWindow, before: number, bars: number, sessions?: Sessions): Promise<Candle[]>;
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

// The windows the chart polls every few seconds, which get the tighter TTL.
const INTRADAY_RANGES = new Set(["1D", "5D"]);

export function isIntradayWindow(window: ChartWindow): boolean {
  return INTRADAY_RANGES.has(baseWindow(window));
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

/** A VIX Chart Window: its latest daily closes. For the bars before one
 * (eodgooch/OpenTerminal#228), the closes before `before`: FRED serves the whole series either way. */
async function vixHistory(request: ChartWindow | BarsBefore): Promise<Candle[]> {
  const candles = await vixSeries();
  return isBarsBefore(request)
    ? candles.filter((c) => c.time < request.before).slice(-request.bars)
    : candles.slice(-(VIX_RANGE_N[baseWindow(request)] ?? 130));
}

/** The last download of FRED's whole VIX series, kept for a few seconds so a
 * window and the warmup bars before it share one download (eodgooch/OpenTerminal#228). */
let vixDownload: { at: number; series: Promise<Candle[]> } | undefined;
const VIX_DOWNLOAD_TTL_MS = 5_000;

function vixSeries(): Promise<Candle[]> {
  if (vixDownload && Date.now() - vixDownload.at < VIX_DOWNLOAD_TTL_MS) return vixDownload.series;
  const series = fred.series("VIXCLS", Number.MAX_SAFE_INTEGER).then((points) =>
    points.map((p) => {
      const time = Math.floor(new Date(p.date + "T00:00:00Z").getTime() / 1000);
      return { time, open: p.value, high: p.value, low: p.value, close: p.value, volume: 0 };
    })
  );
  const entry = { at: Date.now(), series };
  vixDownload = entry;
  // A failed download isn't kept.
  series.catch(() => {
    if (vixDownload === entry) vixDownload = undefined;
  });
  return series;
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
// Knows NYSE holidays through the market calendar package (ADR-0012).
//
// A bar's date is read as its UTC calendar day: Nasdaq (and vixHistory above)
// encode a daily bar's date as that day's UTC midnight, so reading the UTC
// date back out is what round-trips — converting a bar time through
// America/New_York would shift it a day off (2026-10-15T00:00:00Z, Nasdaq's
// label for the Oct 15 session, is Oct 14 in ET). "Today", though, is the ET
// trading date (todaysBarTime below), not the UTC date of `now`: from 19:00
// EST / 20:00 EDT until midnight ET the UTC date is already tomorrow (eodgooch/OpenTerminal#214).
function utcDateString(d: Date): string {
  return d.toISOString().slice(0, 10); // YYYY-MM-DD
}

/** Whether today (ET) is a trading day and core has opened. Holidays and weekends are
 * false. Asks the market calendar for core hours, so nothing here hard-codes 09:30. */
export function marketLikelyOpenedToday(now: Date): boolean {
  const core = coreHours(now);
  return core !== null && etMinutesSinceMidnight(now) >= core.open;
}

export function missingTodaysBar(candles: Candle[], now: Date): boolean {
  if (!marketLikelyOpenedToday(now)) return false;
  const last = candles[candles.length - 1];
  return !last || utcDateString(new Date(last.time * 1000)) !== etClock(now).date;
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
    const time = todaysBarTime(now);
    // A quote dated before today (a mutual fund's NAV until today's posts, #102) isn't today's
    // price; nor is a fund's NAV that carries no date.
    if (q.time === null ? nasdaq.isNavPriced(symbol) : etClock(new Date(q.time * 1000)).date < etClock(now).date) return candles;
    const open = q.open ?? q.previousClose ?? q.price;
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

/** The Bar Intervals a stored series is aggregated into on read: the daily
 * series into weekly and monthly bars, the 5-minute series into 15-minute and
 * 30-minute ones, the 1-hour series into 4-hour ones (#159). */
export type AggregateInterval = "15m" | "30m" | "4h" | "1wk" | "1mo" | `${number}${"m" | "h" | "D" | "W"}`;

// Where a 4h bar starts (#159), and any custom one (#207), is a BarClock
// (barIntervals.ts): `market` counts from the open of the Market Session a bar
// starts in, as TradingView does for US stocks (4h at 09:30 and 13:30 in `core`,
// 04:00 and 08:00 in `early`, 16:00 in `late`), so no bar mixes two sessions and
// a session's last one can be short; `utc` is crypto's, from UTC midnight.

/** Chart Windows served by aggregating the stored 1d series into longer bars
 * on read (issue eodgooch/OpenTerminal#160), and the Bar Interval each is shown at. */
const AGGREGATED_STORE_WINDOWS: Record<string, AggregateInterval> = { "5Y": "1wk", MAX: "1mo" };

const DAY_SECONDS = 86_400;
const WEEK_SECONDS = 7 * DAY_SECONDS;

/** The most warmup bars a Chart Window is served before its start (eodgooch/OpenTerminal#224):
 * the longest lookback among the chart's indicators (SMA200). */
export const MAX_WARMUP_BARS = 200;

/** The most Price Bars one getBarsBefore() serves (#158), which is also Binance's limit
 * for one request. */
export const MAX_BARS_BEFORE = 1000;

/** The Chart Windows getBarsBefore() serves the bars before (#158), and the
 * windows at another Bar Interval (#159). */
const BARS_BEFORE_WINDOWS = new Set(["1D", "5D", "1M", "6M", "YTD", "1Y", "5Y", "MAX", "1D@1m", "5D@30m", "1M@4h"]);

/** Whether a window key is one the service serves: a Chart Window, or one at another Bar
 * Interval (#159), custom ones too (#207). */
export function isChartWindow(window: string): boolean {
  return BARS_BEFORE_WINDOWS.has(window) || customInterval(window) !== null;
}

/** Calendar days that hold at least `bars` daily bars: five trading days a
 * week, plus two weeks' margin for market holidays. */
function dailyWarmupDays(bars: number): number {
  return Math.ceil((bars * 7) / 5) + 14;
}

/** Where a store-served Chart Window starting at `from` reads its bars from
 * to hold `warmup` bars before it, or null for a window served without
 * warmup bars. The daily windows read enough trading days (eodgooch/OpenTerminal#224); 5Y reads
 * whole weeks, from the Monday `warmup` weeks before its own first Monday, so
 * its first warmup bar is a whole week too (eodgooch/OpenTerminal#225). MAX already holds all the
 * history there is. The intraday windows read enough trading days to hold
 * `warmup` `core` bars at the Bar Interval they are shown at: 1M's 1h bars
 * (eodgooch/OpenTerminal#226), 1D's 5m and 5D's 15m bars (eodgooch/OpenTerminal#227). With EXT on, every session's
 * bars count, so the same reach holds more than enough. */
function warmupReadFrom(window: ChartWindow, from: number, warmup: number): number | null {
  if (!hasWarmupBars(window)) return null;
  if (isDailyStoreWindow(window)) return from - dailyWarmupDays(warmup) * DAY_SECONDS;
  if (storeAggregate(window) === "1wk") return from - warmup * WEEK_SECONDS;
  // Custom days and weeks (#207): as many of their days, or weeks, as `warmup` bars hold.
  const custom = customInterval(window);
  if (custom?.unit === "D") return from - dailyWarmupDays(warmup * custom.count) * DAY_SECONDS;
  if (custom?.unit === "W") return from - warmup * custom.count * WEEK_SECONDS;
  const intraday = intradaySpec(window);
  if (intraday) return from - intradayWarmupDays(intraday, warmup) * DAY_SECONDS;
  return null;
}

/** Calendar days that hold `warmup` bars of an intraday window before its start. */
function intradayWarmupDays(spec: IntradayWindowSpec, warmup: number): number {
  return spec.warmupDays ?? dailyWarmupDays(Math.ceil(warmup / spec.coreBarsPerDay));
}

/** Whether a Chart Window is served with warmup bars when they are asked
 * for: every window but MAX, which already holds all the history there is
 * (and a window key the service doesn't know, which serves itself alone). */
function hasWarmupBars(window: ChartWindow): boolean {
  return isDailyStoreWindow(window) || (storeAggregate(window) !== undefined && window !== "MAX") || isIntradayStoreWindow(window);
}

/** How far back the first fetch of a symbol's daily series reaches: the
 * longest daily window (1Y, with a few days' margin) plus MAX_WARMUP_BARS
 * trading days before it, so 1Y's indicators are warmed up (eodgooch/OpenTerminal#224). */
const FULL_SERIES_DAYS = 370 + dailyWarmupDays(MAX_WARMUP_BARS);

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
  return isDailyStoreWindow(window) || storeAggregate(window) !== undefined;
}

/** The longer bars a window served from the stored daily series aggregates its daily bars
 * into: 5Y's weeks, MAX's months, a custom interval's days or weeks (#207, `1Y@2D`, `5Y@3W`);
 * undefined for one it slices (6M, YTD, 1Y) or any other. */
function storeAggregate(window: ChartWindow): AggregateInterval | undefined {
  if (Object.hasOwn(AGGREGATED_STORE_WINDOWS, window)) return AGGREGATED_STORE_WINDOWS[window];
  const custom = customInterval(window);
  return custom && !isIntradayInterval(custom) ? (custom.name as AggregateInterval) : undefined;
}

/**
 * Bars (oldest first) cut to a Chart Window that starts at `windowFrom`
 * (epoch seconds), keeping up to `warmup` bars from before it (eodgooch/OpenTerminal#224).
 * `windowStart` is the time of the window's first bar; with no bars in the
 * window, nothing is served and it is null. Any Bar Interval: read the series
 * from far enough back, shape it (aggregate, keep its sessions), then slice.
 */
export function sliceWithWarmup<T extends { time: number }>(
  bars: T[],
  windowFrom: number,
  warmup: number
): { candles: T[]; windowStart: number | null } {
  const first = bars.findIndex((b) => b.time >= windowFrom);
  if (first === -1) return { candles: [], windowStart: null };
  return { candles: bars.slice(Math.max(0, first - Math.max(0, warmup))), windowStart: bars[first].time };
}

/** A result read from before its window's start, cut with sliceWithWarmup
 * and marked with the window's first bar, if it has one. */
function cutToWarmup(result: HistoryResult, windowFrom: number, warmup: number): HistoryResult {
  const { candles, windowStart } = sliceWithWarmup(result.candles, windowFrom, warmup);
  return { ...result, candles, ...(windowStart !== null && { windowStart }) };
}

/** Start (UTC midnight, epoch seconds) of the week or month a daily bar falls
 * in. Weeks start on Monday, the convention Yahoo's weekly bars use; months
 * on the 1st. A period is keyed to its first calendar day even when that day
 * didn't trade (a Monday holiday, a weekend 1st), as Yahoo's are. A 15m
 * period starts on a clock quarter (:00, :15, :30, :45); UTC and ET quarters
 * are the same instants, since ET is a whole number of hours off UTC, and
 * they are where Yahoo's own 15m bars start (09:30, 09:45 ET, ...). */
export function periodStart(time: number, interval: AggregateInterval, clock: BarClock = "market"): number {
  if (interval === "15m") return Math.floor(time / 900) * 900;
  if (interval === "30m") return Math.floor(time / 1800) * 1800;
  if (interval === "4h") return intradayBarStart(time, 240, clock);
  if (interval !== "1wk" && interval !== "1mo") {
    // A custom interval (#207): minutes and hours from the Market Session's open (or UTC
    // midnight for crypto), days and weeks from the year's first (barIntervals.ts).
    const spec = parseBarInterval(interval);
    if (!spec) throw new Error(`not a Bar Interval: ${interval}`);
    if (isIntradayInterval(spec)) return intradayBarStart(time, spec.seconds / 60, clock);
    const date = new Date(Math.floor(time / DAY_SECONDS) * DAY_SECONDS * 1000).toISOString().slice(0, 10);
    return Date.parse(`${dayBarStart(spec, date, clock === "utc")}T00:00:00Z`) / 1000;
  }
  const day = Math.floor(time / DAY_SECONDS);
  if (interval === "1wk") {
    // 1970-01-01 was a Thursday, three days after a Monday.
    const sinceMonday = (((day + 3) % 7) + 7) % 7;
    return (day - sinceMonday) * DAY_SECONDS;
  }
  const date = new Date(day * DAY_SECONDS * 1000);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1) / 1000;
}

/** Aggregates bars (oldest first) into longer ones: daily bars into weekly or
 * monthly bars, 5-minute bars into 15-minute and 30-minute ones, 1-hour bars
 * into 4-hour ones on `clock` (#159). Open is the period's first open, high the
 * max high, low the min low, close the last close and volume the sum. The
 * current, partial period is included and so shows the latest bar. */
export function aggregateBars(daily: PriceBar[], interval: AggregateInterval, clock: BarClock = "market"): PriceBar[] {
  const out: PriceBar[] = [];
  for (const b of daily) {
    const time = periodStart(b.time, interval, clock);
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
  const base = baseWindow(window);
  // A custom interval's window (#207) starts on one of its bars, so its first is whole.
  const custom = customInterval(window);
  const whole = (start: number) => (custom ? periodStart(start, custom.name as AggregateInterval) : start);
  if (base === "MAX") return FULL_HISTORY_FROM;
  if (base === "5Y") {
    const { year, month, day } = etCalendarDate(now);
    return whole(periodStart(Date.UTC(year - 5, month, day) / 1000, "1wk"));
  }
  return whole(dailyWindowStart(base, now));
}

/** Today's calendar date on the ET wall clock (from the market calendar,
 * ADR-0012), which is what the trading day (and so "year to date") is keyed to.
 * `month` is 0-based, as Date.UTC takes it. */
function etCalendarDate(now: Date): { year: number; month: number; day: number } {
  const [year, month, day] = etClock(now).date.split("-").map(Number);
  return { year, month: month - 1, day };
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

// ---- stock splits in the stored daily series (#147) ----
//
// Every daily source serves split-adjusted bars: after a split, Nasdaq, Yahoo, Stooq and
// Finnhub answer the days before it at the new scale. The stored series is refreshed
// incrementally, though, so without a check the bars stored before the split would keep
// the old scale and the series would jump at the split. An incremental refresh re-fetches
// CORRECTION_DAYS of bars the store already holds; when the provider now answers those on
// another scale, every older stored bar is rescaled by the same factor, as the provider
// rescaled its own. (A full fetch after a long gap has no such overlap; the bars it leaves
// older than its reach are outside the recorded coverage, so a request for them backfills
// full history first, which rewrites them.)

/** How far the provider's closes must differ from the stored ones, as a ratio, before the
 * difference counts as a change of scale rather than a late correction of a close. */
const SCALE_CHANGE_MIN = 0.02;
/** How closely the overlapping bars' ratios must agree to count as one change of scale. */
const SCALE_AGREEMENT = 0.005;

/**
 * The factor the provider's answer puts the stored bars' prices on another scale by (0.5
 * after a 2-for-1 split, 10 after a 1-for-10 reverse split), or null when they are on the
 * same scale. Compares the closes of the stored bars `stored` that `fetched` also has, oldest
 * first: the oldest ones say what scale the bars before them are on, since a provider that
 * adjusted its history late can still answer the days since the split as they were stored.
 * At least two of them (one if only one overlaps) must agree. A factor close to a simple
 * fraction (3/2, 1/4, 10) is snapped to it, so rescaled prices round-trip.
 */
export function splitFactor(stored: PriceBar[], fetched: PriceBar[]): number | null {
  const fetchedClose = new Map(fetched.map((b) => [b.time, b.close]));
  const ratios: number[] = [];
  for (const b of [...stored].sort((x, y) => x.time - y.time)) {
    const close = fetchedClose.get(b.time);
    if (close !== undefined && close > 0 && b.close > 0) ratios.push(close / b.close);
  }
  if (ratios.length === 0) return null;
  const first = ratios[0];
  const agreeing: number[] = [];
  for (const r of ratios) {
    if (Math.abs(r / first - 1) > SCALE_AGREEMENT) break;
    agreeing.push(r);
  }
  if (agreeing.length < Math.min(2, ratios.length)) return null;
  agreeing.sort((x, y) => x - y);
  const median = agreeing[Math.floor(agreeing.length / 2)];
  if (Math.abs(median - 1) <= SCALE_CHANGE_MIN) return null;
  return snapToFraction(median);
}

/** `ratio` as p/q with q <= 20, if one is within 0.1% of it; else `ratio` itself. */
function snapToFraction(ratio: number): number {
  for (let q = 1; q <= 20; q++) {
    const p = Math.round(ratio * q);
    if (p > 0 && Math.abs(p / q / ratio - 1) < 0.001) return p / q;
  }
  return ratio;
}

/** A stored bar moved to another scale: prices times `factor`, volume divided by it. */
function rescaleBar(b: PriceBar, factor: number): PriceBar {
  const price = (x: number) => Math.round(x * factor * 1e6) / 1e6;
  return {
    time: b.time,
    open: price(b.open),
    high: price(b.high),
    low: price(b.low),
    close: price(b.close),
    volume: Math.round((b.volume ?? 0) / factor),
  };
}

// ---- telling "no price data" from a provider failure (#147) ----

/**
 * Thrown when no Market Data Source serves 1m Price Bars for a symbol (#159): the chart's 1m
 * Bar Interval found none stored, and every source asked answered none, or said it has no data
 * for the symbol, or isn't set up. A caller can tell it apart from the sources failing, which
 * throws a plain Error naming each one's failure.
 */
export class NoIntervalBarsError extends Error {
  readonly code = "no_interval_bars";
  constructor(readonly symbol: string, readonly interval: string) {
    super(`no source serves ${interval} Price Bars for ${symbol}`);
    this.name = "NoIntervalBarsError";
  }
}

/** The window keys whose Bar Interval not every source serves, and that interval: an empty one
 * is answered with NoIntervalBarsError (#159). */
const NOT_ALWAYS_SERVED: Record<string, string> = { "1D@1m": "1m" };

/** The interval not every source serves that a window key reads, if any: 1D@1m's 1m, and a custom
 * interval built from 1m bars (#207). */
function notAlwaysServed(window: ChartWindow): string | undefined {
  if (Object.hasOwn(NOT_ALWAYS_SERVED, window)) return NOT_ALWAYS_SERVED[window];
  return customInterval(window)?.base === "1m" ? "1m" : undefined;
}

/** A Price Bar source's error that says it has no bars of the interval asked for: a plugin
 * source answering none (priceBarsFromSource), or a daily-only provider refusing. */
const NO_INTERVAL_BARS_ERROR = /^no \w+ bars for |serves daily bars only/i;

/** A provider's error that says it has no data for the symbol, not that it failed. */
const NO_DATA_ERROR = /no data|no chart data|no candle data|no_data|\b404\b/i;
/** A provider's error that says it isn't set up (Finnhub without a key): no answer either way. */
const NOT_CONFIGURED_ERROR = /not set\b|not configured/i;

/**
 * Tallies a chain's failed attempts, to tell "no price data" from a provider failure: only
 * when at least two providers said they have no data for the symbol, and every other failure
 * was a provider that isn't set up (Finnhub without a key), does the symbol have none. One
 * provider's "no data" alone can be a hiccup, such as a quota page or an answer without data.
 */
function noDataTally(
  { intervalBars = false }: { intervalBars?: boolean } = {}
): { note(err: unknown): void; noPriceData(): boolean; noIntervalBars(): boolean } {
  let noData = 0;
  let failed = 0;
  return {
    note(err) {
      const message = err instanceof Error ? err.message : String(err);
      // A source with no bars of the interval asked for counts as having no data only when a
      // tally is about an interval not every source serves (#159); for "no price data" at
      // all (#147) it is still a failure.
      if (NO_DATA_ERROR.test(message) || (intervalBars && NO_INTERVAL_BARS_ERROR.test(message))) noData++;
      else if (!NOT_CONFIGURED_ERROR.test(message)) failed++;
    },
    noPriceData: () => failed === 0 && noData >= 2,
    // For a Bar Interval only some sources serve (1m, #159), one source saying it has none is
    // enough, so long as no source failed.
    noIntervalBars: () => failed === 0 && noData >= 1,
  };
}

// ---- intraday Chart Windows served from the Price Bar store (eodgooch/OpenTerminal#161) ----

const INTERVAL_SECONDS: Record<IntradayInterval, number> = { "1m": 60, "5m": 300, "1h": 3600 };

/** How long the stored 1m series is kept (#159): its bars older than this are dropped. */
export const ONE_MINUTE_KEEP_DAYS = 30;

/** The only sources an intraday Bar Interval is ever fetched from, in order:
 * Yahoo first (keyless, real intraday bars), Finnhub as the key-gated safety
 * net. Nasdaq and Stooq serve daily bars only, so they are never asked: a
 * daily bar must never fill an intraday interval. */
const INTRADAY_PROVIDERS = ["yahoo", "finnhub"] as const;

/** The Market Sessions each intraday source answers with (eodgooch/OpenTerminal#215). Yahoo asks
 * with includePrePost, so it has early and late bars too. Finnhub's extended
 * hours aren't verified, so it is taken as `core` only: an answer from it
 * never replaces stored extended-hours bars. */
const INTRADAY_PROVIDER_SESSIONS: Record<(typeof INTRADAY_PROVIDERS)[number], Sessions> = {
  yahoo: "all",
  finnhub: "core",
};

/** How long a stored intraday series counts as fresh after it was fetched.
 * 1m and 5m back 1D and 5D, which the chart polls every few seconds; 1h backs
 * 1M, which had the ordinary history TTL. */
const INTRADAY_SERIES_TTL_MS: Record<IntradayInterval, number> = {
  "1m": INTRADAY_HISTORY_TTL,
  "5m": INTRADAY_HISTORY_TTL,
  "1h": HISTORY_TTL,
};

/** An incremental intraday refresh re-fetches from this many bars before the
 * newest stored one, so the still-forming bar (and Yahoo's live point) is
 * replaced by its settled version. */
const INTRADAY_CORRECTION_BARS = 6;

type IntradayWindowSpec = {
  interval: IntradayInterval;
  /** The earliest bar time the window may need; the series is kept complete from here. */
  start: (now: Date) => number;
  /** Shapes the stored bars from `start` on into the window's candles,
   * taking a window's days of bars with `lastDays`, and starting 4h bars on
   * `clock` (#159). */
  shape: (bars: PriceBar[], lastDays: LastDays, clock: BarClock) => PriceBar[];
  /** The fewest `core` bars a full trading day shows in the window, at the
   * Bar Interval it is shown at: how far back its warmup bars are read from
   * (eodgooch/OpenTerminal#226, eodgooch/OpenTerminal#227). */
  coreBarsPerDay: number;
  /** Calendar days before `start` that hold its warmup bars, when fewer than
   * the trading-day count gives: 1m's 200 warmup bars are half of one session,
   * so four days (a long weekend) are enough (#159). */
  warmupDays?: number;
};

/** The bars (oldest first) of the latest `n` days that have any. */
type LastDays = (bars: PriceBar[], n: number) => PriceBar[];

/** Groups bars (oldest first) by the trading day `tradingDayOf` dates each
 * to (ADR-0012), oldest day first. A bar it dates to no trading day is
 * dropped. */
function tradingDays(bars: PriceBar[]): PriceBar[][] {
  const byDay = new Map<string, PriceBar[]>();
  for (const b of bars) {
    const day = tradingDayOf(new Date(b.time * 1000));
    if (day === null) continue;
    const group = byDay.get(day);
    if (group) group.push(b);
    else byDay.set(day, [b]);
  }
  return [...byDay.values()];
}

/** Whether a bar starts in the `core` session, by the market calendar (ADR-0012). */
function isCoreBar(bar: { time: number }): boolean {
  return marketSession(new Date(bar.time * 1000)).equity === "core";
}

/** The bars in `sessions`: the `core` ones, or all of them. Filtered before
 * the bars are grouped into trading days, so a `core` window's days are
 * exactly what they were before extended-hours bars were stored (eodgooch/OpenTerminal#215). */
function inSessions(bars: PriceBar[], sessions: Sessions): PriceBar[] {
  return sessions === "all" ? bars : bars.filter(isCoreBar);
}

/** US equities' days: the latest `n` trading days with bars. */
const lastTradingDays: LastDays = (bars, n) => tradingDays(bars).slice(-n).flat();

/** Every trading day with bars: how the bars before a window's trading days
 * are shaped into its warmup bars (eodgooch/OpenTerminal#227). */
const everyTradingDay: LastDays = (bars) => tradingDays(bars).flat();

/** Crypto's days: it trades around the clock, so it has no trading days to
 * split its bars into, and keeps every bar from the window's start. */
const aroundTheClock: LastDays = (bars) => bars;

/** `days` calendar days before now, on the 5-minute grid. */
const daysBack = (now: Date, days: number) => Math.floor((now.getTime() / 1000 - days * DAY_SECONDS) / 300) * 300;

/** One calendar month before now's ET date, at UTC midnight: where 1M starts. */
const monthBack = (now: Date) => {
  const { year, month, day } = etCalendarDate(now);
  return Date.UTC(year, month - 1, day) / 1000;
};

/** The intraday Chart Windows and the stored series each reads. 1D is the
 * latest trading day of 5m bars, 5D the latest five aggregated into 15m bars;
 * both look back far enough to find their trading days across a long weekend
 * (4 and 10 calendar days). 1M is 1h bars from one calendar month back.
 * A full `core` day has 78 5m bars and 26 15m ones; for 1h, Yahoo stamps
 * seven on the half hour from 09:30 ET, and a source on the clock hour six
 * (10:00 to 15:00). The windows at another Bar Interval (#159) span the same
 * days: `1D@1m` is the latest trading day of the stored 1m series (390 `core`
 * bars), `5D@30m` the latest five of 5m bars aggregated into 30m ones on the
 * clock's half hours (13 a day), and `1M@4h` the 1h bars aggregated into 4h
 * ones from each session's open (09:30 and 13:30 in `core`, two a day). */
const INTRADAY_STORE_WINDOWS: Record<string, IntradayWindowSpec> = {
  "1D": {
    interval: "5m",
    start: (now) => daysBack(now, 4),
    shape: (bars, lastDays) => lastDays(bars, 1),
    coreBarsPerDay: 78,
  },
  "5D": {
    interval: "5m",
    start: (now) => daysBack(now, 10),
    shape: (bars, lastDays) => aggregateBars(lastDays(bars, 5), "15m"),
    coreBarsPerDay: 26,
  },
  "1M": {
    interval: "1h",
    start: monthBack,
    shape: (bars) => bars,
    coreBarsPerDay: 6,
  },
  "1D@1m": {
    interval: "1m",
    start: (now) => daysBack(now, 4),
    shape: (bars, lastDays) => lastDays(bars, 1),
    coreBarsPerDay: 390,
    warmupDays: 4,
  },
  "5D@30m": {
    interval: "5m",
    start: (now) => daysBack(now, 10),
    shape: (bars, lastDays) => aggregateBars(lastDays(bars, 5), "30m"),
    coreBarsPerDay: 13,
  },
  "1M@4h": {
    interval: "1h",
    start: monthBack,
    shape: (bars, _lastDays, clock) => aggregateBars(bars, "4h", clock),
    coreBarsPerDay: 2,
  },
};

/** A custom intraday interval's windows (#207), built once each. */
const customIntradaySpecs = new Map<string, IntradayWindowSpec>();

/**
 * The stored series a window key reads and how it is shaped: an intraday Chart Window's, or a
 * custom minutes or hours interval's (#207) on the window it loads. That one reads its base series
 * (1m, 5m or 1h) over the window's span (1D's latest trading day, 5D's latest five, 1M's month)
 * and aggregates it into its bars, each Market Session's counted from its open (crypto's from UTC
 * midnight), as 4h is.
 */
function intradaySpec(window: ChartWindow): IntradayWindowSpec | undefined {
  if (Object.hasOwn(INTRADAY_STORE_WINDOWS, window)) return INTRADAY_STORE_WINDOWS[window];
  const known = customIntradaySpecs.get(window);
  if (known) return known;
  const custom = customInterval(window);
  if (!custom || !isIntradayInterval(custom)) return undefined;
  const base = baseWindow(window);
  const days = base === "1D" ? 1 : base === "5D" ? 5 : null;
  const name = custom.name as AggregateInterval;
  const spec: IntradayWindowSpec = {
    interval: custom.base as IntradayInterval,
    start: days === 1 ? (now) => daysBack(now, 4) : days === 5 ? (now) => daysBack(now, 10) : monthBack,
    shape: (bars, lastDays, clock) => aggregateBars(days === null ? bars : lastDays(bars, days), name, clock),
    coreBarsPerDay: coreBarsPerDay(custom.seconds / 60),
  };
  customIntradaySpecs.set(window, spec);
  return spec;
}

export function isIntradayStoreWindow(window: ChartWindow): boolean {
  return intradaySpec(window) !== undefined;
}

/** Whether a window key names a Chart Window at a Bar Interval other than its own (#159). */
function isOtherIntervalWindow(window: ChartWindow): boolean {
  return window !== baseWindow(window) && (isIntradayStoreWindow(window) || isStoreWindow(window));
}

/** The Bar Interval, in seconds, each Chart Window with warmup bars is shown
 * at when it is shaped like a stored window: 1D at 5m, 5D at 15m, 1M at 1h,
 * 6M/YTD/1Y daily and 5Y weekly, and the windows at another interval at it. */
const SHOWN_BAR_SECONDS: Record<string, number> = {
  "1D": 300,
  "5D": 900,
  "1M": 3600,
  "1D@1m": 60,
  "5D@30m": 1800,
  "1M@4h": 14_400,
  "6M": DAY_SECONDS,
  YTD: DAY_SECONDS,
  "1Y": DAY_SECONDS,
  "5Y": WEEK_SECONDS,
};

/** warmupReadFrom() for crypto, which trades around the clock (eodgooch/OpenTerminal#228): every
 * Bar Interval it is shown at is filled all day, every day, so `warmup` bars
 * are just `warmup` intervals back. One interval more covers a partial first
 * period (a 15m quarter), which the cut then drops. */
function aroundTheClockReadFrom(window: ChartWindow, from: number, warmup: number): number | null {
  const seconds = Object.hasOwn(SHOWN_BAR_SECONDS, window) ? SHOWN_BAR_SECONDS[window] : customInterval(window)?.seconds;
  return hasWarmupBars(window) && seconds !== undefined ? from - (warmup + 1) * seconds : null;
}

/** How a symbol's bars fall into days, for a window shaped like a stored one
 * but served straight from its sources (eodgooch/OpenTerminal#228): `lastDays` takes a window's
 * days, `everyDay` shapes the bars before them into warmup bars, and
 * `readFrom` is how far back to ask for `warmup` bars before the window. */
type DayCounting = {
  lastDays: LastDays;
  everyDay: LastDays;
  readFrom: (window: ChartWindow, from: number, warmup: number) => number | null;
  /** Where 4h bars start (#159). */
  clock: BarClock;
};

/** US equities (and VIX): trading days, as the stored windows count them. */
const TRADING_DAYS: DayCounting = {
  lastDays: lastTradingDays,
  everyDay: everyTradingDay,
  readFrom: warmupReadFrom,
  clock: "market",
};

/** Crypto: no trading days, every bar counts. */
const AROUND_THE_CLOCK: DayCounting = {
  lastDays: aroundTheClock,
  everyDay: aroundTheClock,
  readFrom: aroundTheClockReadFrom,
  clock: "utc",
};

/** The Binance window whose klines are at each base series' interval, asked for a custom Bar
 * Interval's (#207), and each base's length in seconds. */
const BINANCE_BASE_WINDOW: Record<BarIntervalSpec["base"], string> = { "1m": "1D@1m", "5m": "1D", "1h": "1M", "1d": "1Y" };
const BASE_SECONDS: Record<BarIntervalSpec["base"], number> = { "1m": 60, "5m": 300, "1h": 3600, "1d": DAY_SECONDS };

/** How far back crypto's window at a custom interval reaches (#207), by the window it loads. */
const CUSTOM_SPAN_SECONDS: Record<string, number> = {
  "1D": DAY_SECONDS,
  "5D": 5 * DAY_SECONDS,
  "1M": 30 * DAY_SECONDS,
  "1Y": 365 * DAY_SECONDS,
  "5Y": 5 * 365 * DAY_SECONDS,
};

/** A Chart Window's Price Bars and, when it has warmup bars, the time of its first bar. */
type WindowBars = { candles: Candle[]; windowStart?: number };

/** What a refresh of a stored series fetched (oldest first), whether it was
 * saved to the store (true when there was nothing to save), and whether it
 * reached now, so the bars are as fresh as the fetch (eodgooch/OpenTerminal#231). `replaces` is
 * the range whose stored bars in `sessions` the fetch replaces rather than
 * adds to (an intraday refresh's; a daily one only adds). */
type SeriesFetch = {
  bars: PriceBar[];
  saved: boolean;
  reachedNow: boolean;
  replaces?: { from: number; to: number; sessions: Sessions };
};

/** A refresh that fetched nothing: no fetch was needed, or it failed with bars stored. */
const NOTHING_FETCHED: SeriesFetch = { bars: [], saved: true, reachedNow: false };

/** One named source attempt for withFallback(). */
type Attempt = [string, () => Promise<Candle[]>];

/** An intraday window's bars (oldest first, read from far enough back),
 * shaped from `start` exactly as without warmup, kept to the bars in
 * `sessions`. With `warmup`, the bars before the window's first one are
 * shaped the same way (5D's into 15m bars on the same clock quarters), up to
 * `warmup` of them lead it, and `windowStart` marks its first bar. */
function shapeIntradayWindow(
  spec: IntradayWindowSpec,
  bars: PriceBar[],
  start: number,
  sessions: Sessions,
  warmup: number,
  days: DayCounting
): WindowBars {
  const candles = spec.shape(inSessions(bars.filter((b) => b.time >= start), sessions), days.lastDays, days.clock);
  if (warmup === 0 || candles.length === 0) return { candles };
  const windowStart = candles[0].time;
  const before = spec.shape(inSessions(bars.filter((b) => b.time < windowStart), sessions), days.everyDay, days.clock);
  return { candles: [...before.slice(-warmup), ...candles], windowStart };
}

/** A daily or 5Y window's Price Bars shaped as the store shapes them: keyed to
 * UTC midnight, one bar a day, from `readFrom` on (the window's start `from`
 * without warmup), and aggregated into weekly bars for 5Y. With `readFrom`,
 * cut to `warmup` bars before the window (eodgooch/OpenTerminal#228). */
function shapeDailyWindow(
  window: ChartWindow,
  candles: Candle[],
  from: number,
  readFrom: number | null,
  warmup: number,
  clock: BarClock = "market"
): WindowBars {
  const byTime = new Map<number, PriceBar>();
  for (const b of candles.map(toDailyBar)) if (b.time >= (readFrom ?? from)) byTime.set(b.time, b);
  const daily = [...byTime.values()].sort((a, b) => a.time - b.time);
  const aggregate = storeAggregate(window);
  const shaped = aggregate ? aggregateBars(daily, aggregate, clock) : daily;
  if (readFrom === null) return { candles: shaped };
  const cut = sliceWithWarmup(shaped, from, warmup);
  return cut.windowStart === null ? { candles: cut.candles } : { candles: cut.candles, windowStart: cut.windowStart };
}

/** Where an interval's stored series may be pruned up to: the earliest bar
 * any window that reads it may read, its warmup bars included (for 5m, 5D's
 * and 30m's warmup reach, eodgooch/OpenTerminal#227 and #159; for 1h, 1M's and 4h's,
 * eodgooch/OpenTerminal#226 and #159). Nothing older is read. The 1m series is kept
 * ONE_MINUTE_KEEP_DAYS whatever its window reads (#159), so a chart can scroll
 * back that far. */
export function intradayRetentionStart(interval: IntradayInterval, now: Date): number {
  if (interval === "1m") return Math.floor(now.getTime() / 1000 / 60) * 60 - ONE_MINUTE_KEEP_DAYS * DAY_SECONDS;
  return Math.min(
    ...Object.entries(INTRADAY_STORE_WINDOWS)
      .filter(([, spec]) => spec.interval === interval)
      .map(([window, spec]) => {
        const start = spec.start(now);
        return warmupReadFrom(window, start, MAX_WARMUP_BARS) ?? start;
      })
  );
}

/** A provider's intraday candles as stored bars: 1m and 5m bars keyed to
 * their grid (Yahoo's live point, stamped at the last trade, folds into the
 * bar it falls in), one bar per time, oldest first. */
function toIntradayBars(candles: Candle[], interval: IntradayInterval): PriceBar[] {
  const byTime = new Map<number, PriceBar>();
  const grid = interval === "1h" ? null : INTERVAL_SECONDS[interval];
  for (const c of [...candles].sort((a, b) => a.time - b.time)) {
    const time = grid === null ? c.time : Math.floor(c.time / grid) * grid;
    const b = { time, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume ?? 0 };
    const cur = byTime.get(time);
    byTime.set(
      time,
      cur
        ? { ...b, open: cur.open, high: Math.max(cur.high, b.high), low: Math.min(cur.low, b.low), volume: Math.max(cur.volume, b.volume) }
        : b
    );
  }
  return [...byTime.values()];
}

/** Whether bars are spaced like a daily series (every bar at least half a day
 * after the one before), which no intraday interval can be. */
export function looksDaily(bars: PriceBar[]): boolean {
  return bars.length >= 2 && bars.every((b, i) => i === 0 || b.time - bars[i - 1].time >= DAY_SECONDS / 2);
}

// ---- the service ----

const noop = () => {};

/** Nasdaq and Stooq have no intraday bars; asked for them, they refuse
 * rather than answer with daily ones. */
const dailyOnly = (name: string, req: IntradayRange) =>
  Promise.reject(new Error(`${name} serves daily bars only, not ${req.interval}`));

const liveSources: PriceHistorySources = {
  nasdaq: (symbol, req) =>
    isIntradayRange(req)
      ? dailyOnly("nasdaq", req)
      : isDailyRange(req)
      ? nasdaq.dailyHistory(symbol, req.dailyFrom)
      : nasdaq.history(symbol, req),
  yahoo: (symbol, req) =>
    isIntradayRange(req)
      ? yahoo.intradayHistory(symbol, req.interval, req.from, req.to)
      : isDailyRange(req)
      ? yahoo.dailyHistory(symbol, req.dailyFrom)
      : yahoo.history(symbol, yahooRange(req).range, yahooRange(req).interval),
  // Stooq has no window or range parameter: it always returns the full daily
  // series. For a daily range it is still fetched whole, and only the bars in
  // the range are kept.
  stooq: async (symbol, req) => {
    if (isIntradayRange(req)) return dailyOnly("stooq", req);
    const all = await stooq.history(symbol);
    return isDailyRange(req) ? all.filter((c) => c.time >= req.dailyFrom) : all;
  },
  finnhub: (symbol, req) =>
    isIntradayRange(req)
      ? finnhub.intradayHistory(symbol, req.interval, req.from, req.to)
      : isDailyRange(req)
      ? finnhub.dailyHistory(symbol, req.dailyFrom)
      : finnhub.history(symbol, req),
  binance: (symbol, request) =>
    isBarsBefore(request)
      ? binance.history(symbol, request.window, request)
      : binance.history(symbol, request),
  vix: (_symbol, request) => vixHistory(request),
  appendTodaysBar: (symbol, candles) => appendTodaysBar(symbol, candles),
  navPriced: (symbol) => nasdaq.isNavPriced(symbol),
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
  const dailyFetches = new Map<string, { promise: Promise<SeriesFetch>; backfill: boolean }>();
  // One fetch of a symbol's intraday series at a time, keyed by symbol and
  // interval; `start` is how far back it makes the series complete.
  const intradayFetches = new Map<string, { promise: Promise<SeriesFetch>; start: number }>();
  const priceBarSources = options.priceBarSources ?? (() => []);
  /** Until when (epoch ms) each symbol and window found to have no bars at an interval not every
   * source serves (1m, #159) is answered so without asking again. */
  const noIntervalBarsUntil = new Map<string, number>();

  /** One fallback attempt per switched-on plugin Price Bar source, each asked
   * for `request` and named `plugin:<id>` in the health stats, with the
   * Market Sessions its answer covers. They go at the front of a chain, ahead
   * of the built-in providers. An answer to a 1d request that isn't spaced
   * like daily bars counts as that source failing, so intraday bars are never
   * stored as daily ones (the intraday paths check the other way round).
   * `sessions` is what an intraday request wants: only a source that declared
   * all sessions (Plugin API 1.3.0, eodgooch/OpenTerminal#215) is asked for `all`; the rest are
   * asked as before 1.3.0, with no sessions, and answer `core`. */
  function pluginAttempts(
    request: MarketDataBarsRequest,
    sessions: Sessions = "core"
  ): Array<[string, () => Promise<Candle[]>, Sessions]> {
    return priceBarSources().map((source): [string, () => Promise<Candle[]>, Sessions] => {
      const answers: Sessions = sessions === "all" && source.sessions === "all" ? "all" : "core";
      const asked: MarketDataBarsRequest = answers === "all" ? { ...request, sessions: "all" } : request;
      return [
        source.name,
        async () => {
          const candles = await priceBarsFromSource(source, asked);
          if (request.interval === "1d" && candles.length >= 2 && !looksDaily(candles)) {
            throw new Error(`${source.name} returned intraday bars for a 1d range`);
          }
          return candles;
        },
        answers,
      ];
    });
  }

  /** How to ask for a Chart Window not read from the store (no store
   * attached, crypto, VIX) by range, at its stored Bar Interval, and shape
   * the answer as the store would shape it: `days` says how its bars fall
   * into days (crypto's 1D and 5D take every bar rather than equities'
   * trading days), and an intraday window keeps its bars in `sessions` only
   * (crypto passes `all`). With `warmup` (eodgooch/OpenTerminal#228), the range reaches back far
   * enough for that many bars before the window, which `warmed` says, and
   * the shaped answer marks the window's first bar. Null for a window with
   * no such range. */
  function windowPlan(
    symbol: string,
    window: ChartWindow,
    days: DayCounting,
    sessions: Sessions,
    warmup: number
  ): {
    request: MarketDataBarsRequest;
    /** The Market Sessions to ask a plugin for: `core` for 1d bars. */
    sessions: Sessions;
    warmed: boolean;
    shape: (candles: Candle[]) => WindowBars;
  } | null {
    if (isIntradayStoreWindow(window)) {
      const spec = intradaySpec(window)!;
      const start = spec.start(now());
      const readFrom = warmup > 0 ? days.readFrom(window, start, warmup) : null;
      // Never further back than the store keeps its bars (1m's 30 days, #159).
      const from = Math.max(readFrom ?? start, intradayRetentionStart(spec.interval, now()));
      return {
        request: { symbol, interval: spec.interval, from },
        sessions,
        warmed: readFrom !== null,
        shape: (candles) => {
          const bars = toIntradayBars(candles, spec.interval).filter((b) => b.time >= from);
          if (looksDaily(bars)) throw new Error(`daily bars for the ${window} window`);
          return shapeIntradayWindow(spec, bars, start, sessions, readFrom === null ? 0 : warmup, days);
        },
      };
    }
    if (isStoreWindow(window)) {
      const from = storeWindowStart(window, now());
      const readFrom = warmup > 0 ? days.readFrom(window, from, warmup) : null;
      return {
        request: { symbol, interval: "1d", from: readFrom ?? from },
        sessions: "core",
        warmed: readFrom !== null,
        shape: (candles) => shapeDailyWindow(window, candles, from, readFrom, warmup, days.clock),
      };
    }
    return null;
  }

  /** A Chart Window not read from the store, from the plugins' Price Bar
   * sources: asked for the window's range (windowPlan()) and shaped as the
   * store would shape it. Falls back to `builtIn` when no plugin serves it,
   * or for a window with no such range. */
  async function pluginsFirst(
    symbol: string,
    window: ChartWindow,
    builtIn: () => Promise<WindowBars>,
    days: DayCounting,
    sessions: Sessions
  ): Promise<WindowBars> {
    const plan = windowPlan(symbol, window, days, sessions, 0);
    const attempts = plan ? pluginAttempts(plan.request, plan.sessions) : [];
    if (!plan || attempts.length === 0) return builtIn();
    try {
      return await withFallback(
        attempts.map(([name, fetch]): [string, () => Promise<WindowBars>] => [name, async () => plan.shape(await fetch())])
      );
    } catch {
      return builtIn();
    }
  }

  /**
   * A Chart Window not read from the store (no store attached, crypto, VIX).
   * With `warmup` asked for (eodgooch/OpenTerminal#228), the window's range is first asked for
   * reaching back far enough for that many bars before it: of the plugins'
   * Price Bar sources, then of `byRange`'s built-in sources (the equity
   * providers, which serve a range), and shaped and cut as the store-served
   * windows are, marking the window's first bar. When none of them can serve
   * that longer range, or for a window without warmup bars, the window is
   * served as it is without warmup: pluginsFirst(), then `builtIn` (which for
   * crypto and VIX fetches its warmup bars itself).
   */
  async function notStored(
    symbol: string,
    window: ChartWindow,
    days: DayCounting,
    sessions: Sessions,
    warmup: number,
    builtIn: () => Promise<WindowBars>,
    byRange: (request: MarketDataBarsRequest) => Attempt[] = () => []
  ): Promise<WindowBars> {
    const plan = warmup > 0 ? windowPlan(symbol, window, days, sessions, warmup) : null;
    if (plan?.warmed) {
      const attempts: Attempt[] = [
        // Each plugin attempt, without the sessions it answers: the plan keeps its own.
        ...pluginAttempts(plan.request, plan.sessions).map(([name, fetch]): Attempt => [name, fetch]),
        ...byRange(plan.request),
      ];
      if (attempts.length > 0) {
        try {
          return await withFallback(
            attempts.map(([name, fetch]): [string, () => Promise<WindowBars>] => [
              name,
              async () => {
                const shaped = plan.shape(await fetch());
                if (shaped.windowStart === undefined) throw new Error(`no bars in the ${window} window`);
                return shaped;
              },
            ])
          );
        } catch (err) {
          console.warn(
            `[price-history] warmup range for ${symbol} ${window} failed, serving the window alone:`,
            err instanceof Error ? err.message : err
          );
        }
      }
    }
    return pluginsFirst(symbol, window, builtIn, days, sessions);
  }

  /** A window a provider serves by count (crypto through Binance, VIX
   * through FRED), with up to `warmup` bars before its first one fetched
   * from the same source at the same Bar Interval (eodgooch/OpenTerminal#228), and that first
   * bar marked. If those can't be fetched, the window is served alone. */
  async function withBarsBefore(
    source: CandleSource,
    symbol: string,
    window: ChartWindow,
    warmup: number
  ): Promise<WindowBars> {
    const candles = await source(symbol, window);
    if (warmup === 0 || !hasWarmupBars(window) || candles.length === 0) return { candles };
    const windowStart = candles[0].time;
    try {
      const before = await source(symbol, { window, before: windowStart, bars: warmup });
      return { candles: [...before.filter((c) => c.time < windowStart).slice(-warmup), ...candles], windowStart };
    } catch (err) {
      console.warn(
        `[price-history] warmup bars for ${symbol} ${window} failed, serving the window alone:`,
        err instanceof Error ? err.message : err
      );
      return { candles };
    }
  }

  /** Crypto's bars at a custom Bar Interval (#207), from Binance's klines at the interval's base
   * (1m, 5m, 1h or 1d) up to `count` of them opening before `before`, aggregated on the UTC
   * clock; the oldest bar is left out unless the klines start it, so every bar is whole. */
  async function cryptoCustomBars(symbol: string, custom: BarIntervalSpec, before: number, count: number): Promise<PriceBar[]> {
    const klines = [...(await sources.binance(symbol, { window: BINANCE_BASE_WINDOW[custom.base], before, bars: count }))]
      .filter((c) => c.time < before)
      .sort((a, b) => a.time - b.time);
    const bars = aggregateBars(
      klines.map((c) => ({ time: c.time, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume ?? 0 })),
      custom.name as AggregateInterval,
      "utc"
    );
    return bars.length > 0 && bars[0].time < klines[0].time ? bars.slice(1) : bars;
  }

  /** Crypto's window at a custom Bar Interval (#207): its window's span (1D a day, 5D five, 1M
   * thirty, 1Y a year, 5Y five) to now, from the bar holding its start, with up to `warmup` bars
   * before it, read in the same klines. */
  async function cryptoCustomWindow(symbol: string, window: ChartWindow, custom: BarIntervalSpec, warmup: number): Promise<WindowBars> {
    const nowS = Math.floor(now().getTime() / 1000);
    const step = BASE_SECONDS[custom.base];
    const from = periodStart(nowS - CUSTOM_SPAN_SECONDS[baseWindow(window)], custom.name as AggregateInterval, "utc");
    const count = Math.ceil((nowS - from) / step) + 1 + (warmup + 1) * Math.ceil(custom.seconds / step);
    const bars = await cryptoCustomBars(symbol, custom, nowS + step, Math.min(binance.MAX_KLINES_BEFORE, count));
    if (warmup === 0) return { candles: bars.filter((b) => b.time >= from) };
    const cut = sliceWithWarmup(bars, from, warmup);
    return cut.windowStart === null ? { candles: cut.candles } : { candles: cut.candles, windowStart: cut.windowStart };
  }

  /** The built-in equity sources that serve a range, for a no-store window's
   * warmup (eodgooch/OpenTerminal#228): the daily range providers for 1d bars, Nasdaq's answer
   * patched with today's bar as its window is; the true intraday sources for
   * 5m and 1h bars. */
  function equityRangeAttempts(symbol: string, request: MarketDataBarsRequest): Attempt[] {
    if (request.interval === "1d") {
      const range: DailyRange = { dailyFrom: request.from };
      return DAILY_RANGE_PROVIDERS.map((name): Attempt => [
        name,
        async () => {
          const candles = await sources[name](symbol, range);
          return name === "nasdaq" ? sources.appendTodaysBar(symbol, candles) : candles;
        },
      ]);
    }
    const range: IntradayRange = { interval: request.interval, from: request.from };
    return INTRADAY_PROVIDERS.map((name): Attempt => [name, () => sources[name](symbol, range)]);
  }

  function equityProviders(
    symbol: string,
    window: ChartWindow,
    sessions: Sessions
  ): Array<[string, () => Promise<Candle[]>]> {
    // A window at another Bar Interval (#159) has no Chart Window request a
    // provider knows: its stored interval's range is asked of the true intraday
    // sources and shaped as the store would shape it.
    const plan = isOtherIntervalWindow(window) ? windowPlan(symbol, window, TRADING_DAYS, sessions, 0) : null;
    if (plan) {
      return equityRangeAttempts(symbol, plan.request).map(([name, fetch]): [string, () => Promise<Candle[]>] => [
        name,
        async () => plan.shape(await fetch()).candles,
      ]);
    }
    // Without a store, an intraday window is still only asked of the true
    // intraday sources, and an answer spaced like daily bars is refused.
    if (isIntradayStoreWindow(window)) {
      return INTRADAY_PROVIDERS.map((name): [string, () => Promise<Candle[]>] => [
        name,
        async () => {
          const candles = await sources[name](symbol, window);
          if (looksDaily([...candles].sort((a, b) => a.time - b.time))) {
            throw new Error(`${name} returned daily bars for the ${window} window`);
          }
          return candles;
        },
      ]);
    }
    const nasdaqAttempt: [string, () => Promise<Candle[]>] = [
      "nasdaq",
      async () => {
        const data = await sources.nasdaq(symbol, window);
        return sources.appendTodaysBar(symbol, data);
      },
    ];
    const yahooAttempt: [string, () => Promise<Candle[]>] = ["yahoo", () => sources.yahoo(symbol, window)];
    const stooqAttempt: [string, () => Promise<Candle[]>] = ["stooq", () => sources.stooq(symbol, window)];
    // Key-gated and not yet proven in production, so it's a safety net behind
    // the existing free/keyless tiers rather than ahead of them. A missing
    // FINNHUB_API_KEY throws immediately (see finnhub.ts), which withFallback()
    // treats the same as any other attempt failing — it just moves on.
    const finnhubAttempt: [string, () => Promise<Candle[]>] = ["finnhub", () => sources.finnhub(symbol, window)];

    return [nasdaqAttempt, yahooAttempt, stooqAttempt, finnhubAttempt];
  }

  /** Where a refresh of the symbol's daily series starts. A backfill starts
   * at FULL_HISTORY_FROM. It's a full fetch, FULL_SERIES_DAYS back, when
   * nothing is stored, when only bars older than a full fetch reaches are,
   * or when the stored series has no `coveredFrom` record or one later than
   * that reach; otherwise it starts CORRECTION_DAYS before the newest stored
   * bar. `coveredFrom` is what to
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
    // A series first fetched when a full fetch reached less far back (before
    // eodgooch/OpenTerminal#224's warmup bars), or stored before `coveredFrom` was recorded at
    // all (eodgooch/OpenTerminal#229), is fetched in full once, to the current reach.
    const covered = store.coveredFrom(symbol, "1d");
    if (covered === null || covered > fullFrom) return { from: fullFrom, hasStored: true, coveredFrom: fullFrom };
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
    answeredBy: string,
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
   * and whether it was saved, so a store write failure still leaves
   * something to serve (eodgooch/OpenTerminal#231). A failed fetch with bars already stored
   * returns no bars and leaves those to be served; with nothing stored it
   * throws. A backfill asked for while a shallower refresh is in flight runs
   * after it, rather than sharing it. */
  function fetchDailySeries(symbol: string, store: PriceBarStore, backfill = false): Promise<SeriesFetch> {
    const pending = dailyFetches.get(symbol);
    if (pending && (pending.backfill || !backfill)) return pending.promise;
    const after = pending ? pending.promise.then(noop, noop) : Promise.resolve();
    const p = after.then(async () => {
      const fetchedAt = now().getTime();
      const { from, hasStored, coveredFrom } = refreshPlan(symbol, store, backfill);
      const range: DailyRange = { dailyFrom: from };
      let answered: { name: string; candles: Candle[] };
      // Whether the attempts that failed say the symbol has no data (#147).
      const tally = noDataTally();
      const noting =
        (fetch: () => Promise<Candle[]>) =>
        async (): Promise<Candle[]> => {
          try {
            return await fetch();
          } catch (err) {
            tally.note(err);
            throw err;
          }
        };
      try {
        // The plugins' Price Bar sources first (ADR-0011, eodgooch/OpenTerminal#194), then the built-ins.
        answered = await withFallback([
          ...pluginAttempts({ symbol, interval: "1d", from }).map(
            ([name, fetch]): [string, () => Promise<{ name: string; candles: Candle[] }>] => [
              name,
              async () => ({ name, candles: await noting(fetch)() }),
            ]
          ),
          ...DAILY_RANGE_PROVIDERS.map((name): [string, () => Promise<{ name: string; candles: Candle[] }>] => [
            name,
            async () => ({ name, candles: await noting(() => sources[name](symbol, range))() }),
          ]),
        ]);
      } catch (err) {
        if (!hasStored) {
          const message = err instanceof Error ? err.message : String(err);
          throw tally.noPriceData() ? new NoPriceDataError(symbol, message) : err;
        }
        console.warn(
          `[price-bars] ${backfill ? "backfill" : "refresh"} of ${symbol} failed, serving stored bars:`,
          err instanceof Error ? err.message : err
        );
        return NOTHING_FETCHED;
      }
      // Keyed by day, so a provider that ignores the range (or stamps a day
      // twice) can't store anything before `from` or duplicate a day.
      const byTime = new Map<number, PriceBar>();
      for (const b of answered.candles.map(toDailyBar)) if (b.time >= from) byTime.set(b.time, b);
      let bars = [...byTime.values()].sort((a, b) => a.time - b.time);
      const today = todaysBarTime(now());
      if (marketLikelyOpenedToday(now()) && !byTime.has(today) && !sources.navPriced?.(symbol)) {
        const todayBar = await fetchTodaysBar(symbol, answered.name, bars, today);
        if (todayBar) bars = [...bars, todayBar];
      }
      // A provider that now answers the stored bars on another scale (a split, #147): the
      // older stored bars are rescaled with it, in the same write as the new bars.
      let rescaled: PriceBar[] = [];
      if (hasStored && coveredFrom === null) {
        const factor = splitFactor(store.getBars(symbol, "1d", from, today), bars);
        if (factor !== null) {
          // Every stored bar the answer doesn't replace: those before it, and any day in it
          // the provider left out.
          const answeredDays = new Set(bars.map((b) => b.time));
          rescaled = store
            .getBars(symbol, "1d", 0, OPEN_ENDED)
            .filter((b) => !answeredDays.has(b.time))
            .map((b) => rescaleBar(b, factor));
          console.warn(`[price-bars] ${symbol}'s daily bars changed scale by ${factor} (a split?); rescaled ${rescaled.length} stored bars`);
        }
      }
      let saved = true;
      if (bars.length > 0) {
        try {
          store.upsertBars(symbol, "1d", [...rescaled, ...bars]);
          store.recordFetch(symbol, "1d", fetchedAt);
          if (coveredFrom !== null) store.recordCoveredFrom(symbol, "1d", coveredFrom);
        } catch (err) {
          saved = false;
          console.error("[price-bars] save failed:", err instanceof Error ? err.message : err);
        }
      }
      return { bars, saved, reachedNow: true };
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
  async function windowFromStore(
    symbol: string,
    window: ChartWindow,
    store: PriceBarStore,
    warmup: number
  ): Promise<HistoryResult> {
    const from = storeWindowStart(window, now());
    const aggregate = storeAggregate(window);
    const shape = (daily: PriceBar[]) => (aggregate ? aggregateBars(daily, aggregate) : daily);
    const readFrom = warmup > 0 ? warmupReadFrom(window, from, warmup) : null;
    const coveredFrom = store.coveredFrom(symbol, "1d");
    const backfill = aggregate !== undefined && (coveredFrom === null || coveredFrom > (readFrom ?? from));
    if (readFrom !== null) {
      // Read far enough back to hold the warmup bars, shape them, then cut to
      // them (eodgooch/OpenTerminal#224; 5Y's weekly ones eodgooch/OpenTerminal#225).
      return cutToWarmup(await dailyFromStore(symbol, readFrom, store, backfill, shape), from, warmup);
    }
    return dailyFromStore(symbol, from, store, backfill, shape);
  }

  /** The stored daily series from `from` on, refreshed first (a full-history
   * backfill if `backfill`) unless it is fresh, then shaped. */
  async function dailyFromStore(
    symbol: string,
    from: number,
    store: PriceBarStore,
    backfill: boolean,
    shape: (daily: PriceBar[]) => PriceBar[] = (daily) => daily
  ): Promise<HistoryResult> {
    const fetchedAt = store.fetchedAt(symbol, "1d");
    if (!backfill && fetchedAt !== null && now().getTime() - fetchedAt < dailySeriesTtlMs) {
      return { candles: shape(store.getBars(symbol, "1d", from, OPEN_ENDED)), asOf: fetchedAt, stale: false };
    }
    const fetchStartedAt = now().getTime();
    const fetched = await fetchDailySeries(symbol, store, backfill);
    const stored = store.getBars(symbol, "1d", from, OPEN_ENDED);
    if (fetched.saved) {
      return { candles: shape(stored), ...storedFreshness(store.fetchedAt(symbol, "1d"), dailySeriesTtlMs) };
    }
    // The save failed: serve the stored bars with what was fetched laid over them (eodgooch/OpenTerminal#231).
    const freshness = fetched.reachedNow
      ? { asOf: fetchStartedAt, stale: false }
      : storedFreshness(store.fetchedAt(symbol, "1d"), dailySeriesTtlMs);
    return { candles: shape(overlay(stored, fetched, from)), ...freshness };
  }

  /** The bars from `from` on in `stored` with `fetched` laid over them, one
   * per time, oldest first: what the store would hold had a save of
   * `fetched` succeeded (eodgooch/OpenTerminal#231). Like the save, an answer replaces the stored
   * bars in its range, but only those in the sessions it answered for, and
   * an empty one replaces nothing. */
  function overlay(stored: PriceBar[], fetched: SeriesFetch, from: number): PriceBar[] {
    const { replaces } = fetched;
    const replaced = (b: PriceBar) =>
      replaces !== undefined &&
      fetched.bars.length > 0 &&
      b.time >= replaces.from &&
      b.time < replaces.to &&
      (replaces.sessions === "all" || isCoreBar(b));
    const byTime = new Map(stored.filter((b) => !replaced(b)).map((b) => [b.time, b]));
    for (const b of fetched.bars) if (b.time >= from) byTime.set(b.time, b);
    return [...byTime.values()].sort((a, b) => a.time - b.time);
  }

  /** How fresh a stored series is once a refresh has been tried: stale when
   * its last recorded fetch is older than its TTL, which after a refresh
   * means the refresh failed and the stored bars are being served. */
  function storedFreshness(fetchedAt: number | null, ttlMs: number): { asOf: number | null; stale: boolean } {
    return { asOf: fetchedAt, stale: fetchedAt === null || now().getTime() - fetchedAt >= ttlMs };
  }

  /** What to fetch for a symbol's intraday series so a window starting at
   * `start` can be served, or null if the stored series already serves it.
   * - Nothing stored, a series not known complete, or one whose newest bar
   *   predates `start` (a gap): a full fetch from `start`.
   * - A series complete only from later than `start` (1D stored, 5D asked):
   *   just the missing older part, up to where it is complete, if the series
   *   is fresh; if it is stale, one fetch from `start` covers both.
   * - A stale series: from INTRADAY_CORRECTION_BARS before the newest bar on.
   * `coveredFrom` is what to record as complete-from once saved (null leaves
   * the record), `markFetched` whether the fetch reached now. */
  function intradayPlan(
    symbol: string,
    store: PriceBarStore,
    interval: IntradayInterval,
    start: number
  ): { from: number; to?: number; coveredFrom: number | null; markFetched: boolean } | null {
    const latest = store.latestBarTime(symbol, interval);
    const covered = store.coveredFrom(symbol, interval);
    const fetchedAt = store.fetchedAt(symbol, interval);
    const fresh = fetchedAt !== null && now().getTime() - fetchedAt < INTRADAY_SERIES_TTL_MS[interval];
    if (latest === null || covered === null || latest < start) {
      return { from: start, coveredFrom: start, markFetched: true };
    }
    if (covered > start) {
      return fresh
        ? { from: start, to: covered, coveredFrom: start, markFetched: false }
        : { from: start, coveredFrom: start, markFetched: true };
    }
    if (fresh) return null;
    return { from: latest - INTRADAY_CORRECTION_BARS * INTERVAL_SECONDS[interval], coveredFrom: null, markFetched: true };
  }

  /** Brings a symbol's intraday series up to date for a window starting at
   * `start`, per intradayPlan(), asking only the true intraday sources by
   * range. Whatever they return in the range replaces the stored bars there;
   * an answer spaced like daily bars counts as that source failing. After a
   * save, bars older than any window reads are pruned. Returns what was
   * fetched and whether it was saved, so a store write failure still leaves
   * something to serve (eodgooch/OpenTerminal#231). A failed fetch with bars already stored
   * returns no bars and leaves those to be served; with nothing stored it
   * throws. One fetch per series at a time: a request that a fetch in flight
   * already covers shares it, a deeper one runs after it. The series holds every Market Session (eodgooch/OpenTerminal#215): a source is
   * asked for all of them when it can serve them, and an answer from one that
   * serves `core` only replaces only the stored `core` bars in its range,
   * keeping the extended-hours bars another source stored. */
  function fetchIntradaySeries(
    symbol: string,
    store: PriceBarStore,
    interval: IntradayInterval,
    start: number
  ): Promise<SeriesFetch> {
    const key = `${symbol}:${interval}`;
    const pending = intradayFetches.get(key);
    if (pending && pending.start <= start) return pending.promise;
    const after = pending ? pending.promise.then(noop, noop) : Promise.resolve();
    const p = after.then(async () => {
      const plan = intradayPlan(symbol, store, interval, start);
      if (!plan) return NOTHING_FETCHED;
      const fetchedAt = now().getTime();
      const to = plan.to ?? OPEN_ENDED;
      const request: IntradayRange =
        plan.to === undefined ? { interval, from: plan.from } : { interval, from: plan.from, to: plan.to };
      let bars: PriceBar[];
      let answered: Sessions;
      // Whether the attempts that failed say no source has bars at this interval (#159).
      const tally = noDataTally({ intervalBars: true });
      try {
        // The plugins' Price Bar sources first (ADR-0011, eodgooch/OpenTerminal#194), then the built-ins.
        const attempts: Array<[string, () => Promise<Candle[]>, Sessions]> = [
          ...pluginAttempts({ symbol, ...request }, "all"),
          ...INTRADAY_PROVIDERS.map((name): [string, () => Promise<Candle[]>, Sessions] => [
            name,
            () => sources[name](symbol, request),
            INTRADAY_PROVIDER_SESSIONS[name],
          ]),
        ];
        ({ bars, answered } = await withFallback(
          attempts.map(([name, fetch, sessions]): [string, () => Promise<{ bars: PriceBar[]; answered: Sessions }>] => [
            name,
            async () => {
              let candles: Candle[];
              try {
                candles = await fetch();
              } catch (err) {
                tally.note(err);
                throw err;
              }
              const inRange = toIntradayBars(candles, interval).filter((b) => b.time >= plan.from && b.time < to);
              if (looksDaily(inRange)) throw new Error(`${name} returned daily bars for a ${interval} range`);
              // A core-only source's extended-hours bars, if it has any, are not taken.
              return { bars: inSessions(inRange, sessions), answered: sessions };
            },
          ])
        ));
      } catch (err) {
        if (store.latestBarTime(symbol, interval) === null) {
          throw interval === "1m" && tally.noIntervalBars() ? new NoIntervalBarsError(symbol, interval) : err;
        }
        console.warn(
          `[price-bars] ${interval} refresh of ${symbol} failed, serving stored bars:`,
          err instanceof Error ? err.message : err
        );
        return NOTHING_FETCHED;
      }
      let saved = true;
      try {
        // An empty answer replaces nothing: it can't say the stored bars are wrong.
        // A core-only answer says nothing about the other sessions either, so the
        // stored extended-hours bars in its range stay (eodgooch/OpenTerminal#215).
        if (bars.length > 0) {
          const kept = answered === "all" ? [] : store.getBars(symbol, interval, plan.from, to).filter((b) => !isCoreBar(b));
          store.replaceBars(symbol, interval, plan.from, to, [...kept, ...bars].sort((a, b) => a.time - b.time));
        }
        if (plan.coveredFrom !== null) store.recordCoveredFrom(symbol, interval, plan.coveredFrom);
        if (plan.markFetched) store.recordFetch(symbol, interval, fetchedAt);
        const keepFrom = intradayRetentionStart(interval, now());
        store.deleteBarsBefore(symbol, interval, keepFrom);
        const covered = store.coveredFrom(symbol, interval);
        if (covered !== null && covered < keepFrom) store.recordCoveredFrom(symbol, interval, keepFrom);
      } catch (err) {
        saved = false;
        console.error("[price-bars] save failed:", err instanceof Error ? err.message : err);
      }
      // markFetched: the plan's fetch reached now.
      return { bars, saved, reachedNow: plan.markFetched, replaces: { from: plan.from, to, sessions: answered } };
    });
    const entry = { promise: p, start };
    intradayFetches.set(key, entry);
    const done = () => {
      if (intradayFetches.get(key) === entry) intradayFetches.delete(key);
    };
    p.then(done, done);
    return p;
  }

  /** An intraday Chart Window from its stored series: brought up to date
   * first if it is stale or doesn't reach back to the window's start, then
   * read from that start, kept to the bars in `sessions` and shaped (1D's
   * last trading day, 5D's last five as 15m bars, 1M's 1h bars as stored).
   * With `warmup` (1M eodgooch/OpenTerminal#226; 1D and 5D eodgooch/OpenTerminal#227), the series is fetched and read
   * from far enough back. The window is shaped from its start exactly as
   * without warmup; the bars in `sessions` before its first bar are shaped
   * the same way (5D's into 15m bars on the same clock quarters), and up to
   * `warmup` of them lead it. */
  async function intradayWindowFromStore(
    symbol: string,
    window: ChartWindow,
    store: PriceBarStore,
    sessions: Sessions,
    warmup: number
  ): Promise<HistoryResult> {
    const spec = intradaySpec(window)!;
    const start = spec.start(now());
    const readFrom = warmup > 0 ? warmupReadFrom(window, start, warmup) : null;
    // Never further back than the store keeps the series (a custom interval's warmup, #207), so
    // the bars pruned after a fetch are never asked for again.
    const from = Math.max(readFrom ?? start, intradayRetentionStart(spec.interval, now()));
    const fetchStartedAt = now().getTime();
    const fetched: SeriesFetch = intradayPlan(symbol, store, spec.interval, from)
      ? await fetchIntradaySeries(symbol, store, spec.interval, from)
      : NOTHING_FETCHED;
    const serve = (bars: PriceBar[], freshness: { asOf: number | null; stale: boolean }): HistoryResult => ({
      ...shapeIntradayWindow(spec, bars, start, sessions, readFrom === null ? 0 : warmup, TRADING_DAYS),
      ...freshness,
    });
    const stored = store.getBars(symbol, spec.interval, from, OPEN_ENDED);
    const ttl = INTRADAY_SERIES_TTL_MS[spec.interval];
    const storedFresh = () => storedFreshness(store.fetchedAt(symbol, spec.interval), ttl);
    if (fetched.saved) return serve(stored, storedFresh());
    // The save failed: shape the stored bars with what was fetched laid over
    // them (eodgooch/OpenTerminal#231). Only a fetch that reached now makes the bars fresh.
    return serve(
      overlay(stored, fetched, from),
      fetched.reachedNow ? { asOf: fetchStartedAt, stale: false } : storedFresh()
    );
  }

  /** How long a window's bars count as fresh after they were fetched: its
   * stored series' TTL, or the memory cache's TTL for one not stored. */
  function freshForMs(window: ChartWindow, store: PriceBarStore | undefined): number {
    if (store && isStoreWindow(window)) return dailySeriesTtlMs;
    if (store && isIntradayStoreWindow(window)) return INTRADAY_SERIES_TTL_MS[intradaySpec(window)!.interval];
    return isIntradayWindow(window) ? INTRADAY_HISTORY_TTL : HISTORY_TTL;
  }

  /** Candles loaded straight from a provider: fetched just now, so fresh. */
  const loadedNow = async (bars: Promise<WindowBars>): Promise<HistoryResult> => {
    const asOf = now().getTime();
    return { ...(await bars), asOf, stale: false };
  };

  async function getHistoryWithFreshness(
    rawSymbol: string,
    window: ChartWindow,
    sessions: Sessions = "core",
    warmupAsked = 0
  ): Promise<HistoryResult> {
    const symbol = rawSymbol.toUpperCase();
    const warmup = Math.min(MAX_WARMUP_BARS, Math.max(0, Math.floor(warmupAsked)));
    const notAlwaysServedInterval = notAlwaysServed(window);
    const noBarsKey = `${symbol}:${window}`;
    // A symbol just found to have no bars at such an interval isn't asked of the sources again for a while.
    const noBars = noIntervalBarsUntil.get(noBarsKey);
    if (notAlwaysServedInterval && noBars !== undefined && now().getTime() < noBars) {
      throw new NoIntervalBarsError(symbol, notAlwaysServedInterval);
    }
    let result: HistoryResult;
    try {
      result = await loadHistory(symbol, window, sessions, warmup);
      // No bars in the window at an interval not every source serves: none of them serves it.
      if (notAlwaysServedInterval && result.candles.length === 0) {
        throw new NoIntervalBarsError(symbol, notAlwaysServedInterval);
      }
    } catch (err) {
      if (err instanceof NoIntervalBarsError) {
        const at = now().getTime();
        if (noIntervalBarsUntil.size >= 1_000) for (const [k, until] of noIntervalBarsUntil) if (until <= at) noIntervalBarsUntil.delete(k);
        noIntervalBarsUntil.set(noBarsKey, at + NO_DATA_TTL_MS);
      }
      throw err;
    }
    noIntervalBarsUntil.delete(noBarsKey);
    if (await beforeFirstBarOfYear(symbol, window, result)) return { ...result, emptyWindow: true };
    if (warmup === 0) return result;
    // A window with no warmup bars of its own is all window.
    return result.windowStart !== undefined || result.candles.length === 0
      ? result
      : { ...result, windowStart: result.candles[0].time };
  }

  /** Whether `result`, served for `window`, is YTD between January 1 and the
   * year's first trading bar (eodgooch/OpenTerminal#230): no Price Bars at all (a window with none
   * is served without warmup bars too, eodgooch/OpenTerminal#224), while the symbol's 1Y window
   * (with a store, a slice of the same stored series) has some, the newest
   * from before this year. That costs a 1Y load, only while YTD is empty. A
   * symbol with no history at all, one whose 1Y window can't be loaded, and
   * an empty YTD beside a 1Y window that has this year's bars (a provider
   * answering YTD wrongly) are not. */
  async function beforeFirstBarOfYear(symbol: string, window: ChartWindow, result: HistoryResult): Promise<boolean> {
    if (window !== "YTD" || result.candles.length > 0) return false;
    try {
      const lastYear = (await loadHistory(symbol, "1Y", "core", 0)).candles;
      return lastYear.length > 0 && lastYear[lastYear.length - 1].time < dailyWindowStart("YTD", now());
    } catch {
      return false;
    }
  }

  async function loadHistory(
    symbol: string,
    window: ChartWindow,
    sessions: Sessions,
    warmup: number
  ): Promise<HistoryResult> {
    const ttl = isIntradayWindow(window) ? INTRADAY_HISTORY_TTL : HISTORY_TTL;
    const store = getStore();
    // Only the intraday windows have bars outside `core`. A `core` window keeps
    // the cache key it had before eodgooch/OpenTerminal#215, and a window without warmup the one it
    // had before eodgooch/OpenTerminal#224.
    const shown: Sessions = isIntradayStoreWindow(window) ? sessions : "core";
    const key = `history:${symbol}:${window}${shown === "all" ? ":all" : ""}${warmup > 0 ? `:warmup${warmup}` : ""}`;
    const value = await cached<HistoryResult | Candle[]>(key, ttl, () => {
      if (binance.CRYPTO_SYMBOLS.has(symbol)) {
        // Crypto trades around the clock: it has no Market Sessions to keep to.
        const custom = customInterval(window);
        const builtIn = custom
          ? () => cryptoCustomWindow(symbol, window, custom, warmup)
          : () => withBarsBefore(sources.binance, symbol, window, warmup);
        return loadedNow(notStored(symbol, window, AROUND_THE_CLOCK, "all", warmup, builtIn));
      }
      if (isVix(symbol)) {
        const builtIn = () => withBarsBefore(sources.vix, symbol, window, warmup);
        return loadedNow(notStored(symbol, window, TRADING_DAYS, shown, warmup, builtIn));
      }
      if (store && isStoreWindow(window)) return windowFromStore(symbol, window, store, warmup);
      if (store && isIntradayStoreWindow(window)) return intradayWindowFromStore(symbol, window, store, shown, warmup);
      const builtIn = async () => ({ candles: await withFallback(equityProviders(symbol, window, shown)) });
      return loadedNow(
        notStored(symbol, window, TRADING_DAYS, shown, warmup, builtIn, (request) => equityRangeAttempts(symbol, request))
      );
    });
    // A value cached (and persisted) before eodgooch/OpenTerminal#162 is a bare candle array.
    if (Array.isArray(value)) return { candles: value, asOf: null, stale: false };
    // The memory cache serves its last-known value when a load fails (crypto,
    // VIX, no store), and a value can outlive its load by up to one cache TTL:
    // older than that past its freshness, it was served in place of a failed load.
    const outlived = value.asOf !== null && now().getTime() - value.asOf > freshForMs(window, store) + ttl;
    return outlived && !value.stale ? { ...value, stale: true } : value;
  }

  async function getDailyHistory(rawSymbol: string, from: number): Promise<Candle[]> {
    const symbol = rawSymbol.toUpperCase();
    const store = getStore();
    if (!store || binance.CRYPTO_SYMBOLS.has(symbol) || isVix(symbol)) {
      return getHistoryWithFreshness(symbol, "1Y").then((r) => r.candles);
    }
    // Never a backfill: this reads as far back as the stored series reaches
    // (a full fetch covers FULL_SERIES_DAYS), which is all the callers need.
    return (await dailyFromStore(symbol, Math.floor(from), store, false)).candles;
  }

  const fullHistoryPacer = options.fullHistoryPacer ?? createPacer(FULL_HISTORY_PACING);
  /** Until when (epoch ms) each symbol found to have no Price Bars is answered so without asking again. */
  const noDataUntil = new Map<string, number>();

  async function getFullDailyHistory(rawSymbol: string, rawFrom = FULL_HISTORY_FROM): Promise<HistoryResult> {
    const symbol = rawSymbol.toUpperCase();
    const from = Math.max(FULL_HISTORY_FROM, Math.floor(rawFrom));
    const store = getStore();
    if (binance.CRYPTO_SYMBOLS.has(symbol)) {
      const result = await getHistoryWithFreshness(symbol, "1Y");
      return { ...result, candles: result.candles.filter((c) => c.time >= from) };
    }
    if (isVix(symbol)) {
      const candles = await fullHistoryPacer.run(() => vixSeries());
      return { candles: candles.filter((c) => c.time >= from), asOf: now().getTime(), stale: false };
    }
    if (!store) return dailyFromProviders(symbol, from);
    // A symbol just found to have no Price Bars isn't asked of the providers again for a while.
    const noData = noDataUntil.get(symbol);
    if (noData !== undefined && now().getTime() < noData) throw new NoPriceDataError(symbol);
    // Backfilled to full history the first time a request reaches further back than the
    // series is known complete, as 5Y and MAX are.
    const coveredFrom = store.coveredFrom(symbol, "1d");
    const backfill = coveredFrom === null || coveredFrom > from;
    const fetchedAt = store.fetchedAt(symbol, "1d");
    const fresh = !backfill && fetchedAt !== null && now().getTime() - fetchedAt < dailySeriesTtlMs;
    let result: HistoryResult;
    try {
      result = fresh
        ? await dailyFromStore(symbol, from, store, false)
        : await fullHistoryPacer.run(() => dailyFromStore(symbol, from, store, backfill));
      if (result.candles.length === 0 && store.latestBarTime(symbol, "1d") === null) throw new NoPriceDataError(symbol);
    } catch (err) {
      if (err instanceof NoPriceDataError) {
        const at = now().getTime();
        if (noDataUntil.size >= 1_000) for (const [s, until] of noDataUntil) if (until <= at) noDataUntil.delete(s);
        noDataUntil.set(symbol, at + NO_DATA_TTL_MS);
      }
      throw err;
    }
    noDataUntil.delete(symbol);
    return result;
  }

  /** getFullDailyHistory() with no store attached: the daily range from `from`, straight
   * from the plugins' Price Bar sources and then the built-in providers, paced, and shaped
   * as the store would shape it. */
  async function dailyFromProviders(symbol: string, from: number): Promise<HistoryResult> {
    const value = await cached<HistoryResult>(`daily-history:${symbol}:${from}`, HISTORY_TTL, () =>
      fullHistoryPacer.run(async () => {
        const tally = noDataTally();
        const attempts: Attempt[] = [
          ...pluginAttempts({ symbol, interval: "1d", from }).map(([name, fetch]): Attempt => [name, fetch]),
          ...equityRangeAttempts(symbol, { symbol, interval: "1d", from }),
        ].map(([name, fetch]): Attempt => [
          name,
          async () => {
            try {
              return await fetch();
            } catch (err) {
              tally.note(err);
              throw err;
            }
          },
        ]);
        const asOf = now().getTime();
        let candles: Candle[];
        try {
          candles = await withFallback(attempts);
        } catch (err) {
          if (tally.noPriceData()) throw new NoPriceDataError(symbol, err instanceof Error ? err.message : String(err));
          throw err;
        }
        const byTime = new Map<number, PriceBar>();
        for (const b of candles.map(toDailyBar)) if (b.time >= from) byTime.set(b.time, b);
        const bars = [...byTime.values()].sort((a, b) => a.time - b.time);
        if (bars.length === 0) throw new NoPriceDataError(symbol);
        return { candles: bars, asOf, stale: false };
      })
    );
    return value;
  }

  async function getBarsBefore(
    rawSymbol: string,
    window: ChartWindow,
    before: number,
    barsAsked: number,
    sessions: Sessions = "core"
  ): Promise<Candle[]> {
    const symbol = rawSymbol.toUpperCase();
    const bars = Math.min(MAX_BARS_BEFORE, Math.max(0, Math.floor(barsAsked)));
    if (bars === 0 || !isChartWindow(window) || !Number.isFinite(before)) return [];
    // Only the intraday windows have bars outside `core`.
    const shown: Sessions = isIntradayStoreWindow(window) ? sessions : "core";
    const lastBefore = <T extends { time: number }>(candles: T[]) => candles.filter((c) => c.time < before).slice(-bars);
    return cached(`history-before:${symbol}:${window}:${shown}:${before}:${bars}`, HISTORY_TTL, async () => {
      if (binance.CRYPTO_SYMBOLS.has(symbol)) {
        const custom = customInterval(window);
        if (custom) {
          const count = (bars + 1) * Math.ceil(custom.seconds / BASE_SECONDS[custom.base]);
          return lastBefore(await cryptoCustomBars(symbol, custom, before, Math.min(binance.MAX_KLINES_BEFORE, count)));
        }
        return lastBefore(await sources.binance(symbol, { window, before, bars }));
      }
      if (isVix(symbol)) return lastBefore(await sources.vix(symbol, { window, before, bars }));
      const store = getStore();
      if (store && isStoreWindow(window)) return lastBefore(await storedDailyBefore(symbol, window, before));
      if (store && isIntradayStoreWindow(window)) return lastBefore(await storedIntradayBefore(symbol, window, store, before, shown));
      return lastBefore(await rangeBefore(symbol, window, before, bars, shown));
    });
  }

  /** The stored daily series before `before`, backfilled to full history the first time
   * (getFullDailyHistory()), aggregated into 5Y's weeks or MAX's months. */
  async function storedDailyBefore(symbol: string, window: ChartWindow, before: number): Promise<PriceBar[]> {
    let daily: PriceBar[];
    try {
      daily = (await getFullDailyHistory(symbol)).candles;
    } catch (err) {
      if (err instanceof NoPriceDataError) return [];
      throw err;
    }
    const older = daily.filter((b) => b.time < before);
    const aggregate = storeAggregate(window);
    return aggregate ? aggregateBars(older, aggregate) : older;
  }

  /** An intraday window's stored series before `before`, in `sessions`, shaped as its
   * warmup bars are (5D's into 15m bars on the clock quarters). The series is first
   * fetched back to how far the store keeps it, unless it is already complete from there;
   * if that fetch fails, what is stored is served. */
  async function storedIntradayBefore(
    symbol: string,
    window: ChartWindow,
    store: PriceBarStore,
    before: number,
    sessions: Sessions
  ): Promise<PriceBar[]> {
    const spec = intradaySpec(window)!;
    const keepFrom = intradayRetentionStart(spec.interval, now());
    const covered = store.coveredFrom(symbol, spec.interval);
    // Once fetched from there, the series is recorded complete from there, even when the
    // sources had nothing that old, so this asks them only once.
    if (covered === null || covered > keepFrom) {
      try {
        await fetchIntradaySeries(symbol, store, spec.interval, keepFrom);
      } catch (err) {
        console.warn(
          `[price-history] ${spec.interval} bars before ${before} for ${symbol} failed, serving stored bars:`,
          err instanceof Error ? err.message : err
        );
      }
    }
    const stored = store.getBars(symbol, spec.interval, keepFrom, before);
    return spec.shape(inSessions(stored, sessions), everyTradingDay, "market");
  }

  /** The bars before `before` with no store attached: the plugins' Price Bar sources and
   * then the built-in range providers, asked for a range reaching back far enough for
   * `bars` of them, shaped as the store would shape them. */
  async function rangeBefore(
    symbol: string,
    window: ChartWindow,
    before: number,
    bars: number,
    sessions: Sessions
  ): Promise<PriceBar[]> {
    const spec = intradaySpec(window);
    if (spec) {
      const reach = before - dailyWarmupDays(Math.ceil(bars / spec.coreBarsPerDay)) * DAY_SECONDS;
      // 1m bars are never asked for from further back than the store keeps them (#159).
      const from = spec.interval === "1m" ? Math.max(reach, intradayRetentionStart("1m", now())) : reach;
      if (from >= before) return [];
      const request: MarketDataBarsRequest = { symbol, interval: spec.interval, from };
      const candles = await withFallback([
        ...pluginAttempts(request, sessions).map(([name, fetch]): Attempt => [name, fetch]),
        ...equityRangeAttempts(symbol, request),
      ]);
      const inRange = toIntradayBars(candles, spec.interval).filter((b) => b.time >= from && b.time < before);
      return spec.shape(inSessions(inRange, sessions), everyTradingDay, "market");
    }
    const aggregate = storeAggregate(window);
    const custom = customInterval(window);
    const reach =
      aggregate === "1mo"
        ? (bars + 1) * 31 * DAY_SECONDS
        : aggregate === "1wk"
        ? (bars + 1) * WEEK_SECONDS
        : custom?.unit === "W"
        ? (bars + 1) * custom.count * WEEK_SECONDS
        : custom?.unit === "D"
        ? dailyWarmupDays((bars + 1) * custom.count) * DAY_SECONDS
        : dailyWarmupDays(bars) * DAY_SECONDS;
    const from = Math.max(FULL_HISTORY_FROM, before - reach);
    const request: MarketDataBarsRequest = { symbol, interval: "1d", from };
    const candles = await withFallback([
      ...pluginAttempts(request).map(([name, fetch]): Attempt => [name, fetch]),
      ...equityRangeAttempts(symbol, request),
    ]);
    const byTime = new Map<number, PriceBar>();
    for (const b of candles.map(toDailyBar)) if (b.time >= from && b.time < before) byTime.set(b.time, b);
    const daily = [...byTime.values()].sort((a, b) => a.time - b.time);
    return aggregate ? aggregateBars(daily, aggregate) : daily;
  }

  return {
    async getHistory(symbol, window, sessions, warmup) {
      return (await getHistoryWithFreshness(symbol, window, sessions, warmup)).candles;
    },
    getHistoryWithFreshness,
    getDailyHistory,
    getFullDailyHistory,
    getBarsBefore,
  };
}

let liveStore: PriceBarStore | undefined;

/** Attaches the durable Price Bar store to the process-wide service; called
 * once at boot (index.ts). Until then, and in tests that don't attach one,
 * the live service goes straight to the providers. */
export function setPriceBarStore(store: PriceBarStore | undefined): void {
  liveStore = store;
}

/** The process-wide price-history service, backed by the live providers and
 * the switched-on plugins' Price Bar sources ahead of them. It takes a Spread's expression
 * (#210) wherever it takes a symbol (spreadHistory.ts). */
export const priceHistory: PriceHistoryService = withSpreads(
  createPriceHistoryService(liveSources, {
    store: () => liveStore,
    priceBarSources: () => marketDataSourceRegistry.priceBarSources(),
  })
);

/** The price-history service bulk features read (#202, the Screener): the same stored Price Bars
 * and built-in providers as `priceHistory`, but never a plugin's Price Bar source, as no bulk
 * feature asks one (ADR-0011): a screen of 500 symbols mustn't crowd a Broker's feed. What a
 * plugin's source stored for the chart is read from the store like any other bar. It takes a
 * Spread's expression (#210) as `priceHistory` does. */
export const bulkPriceHistory: PriceHistoryService = withSpreads(
  createPriceHistoryService(liveSources, {
    store: () => liveStore,
  })
);
