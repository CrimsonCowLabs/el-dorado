import type { Candle } from "./api";
import { bollinger, ema, macd, rsi, sma, vwap, type Point } from "./indicators";

export const INDICATORS = ["SMA20", "SMA50", "SMA200", "EMA20", "VWAP", "BOLL", "RSI", "MACD"] as const;
export type Indicator = (typeof INDICATORS)[number];

/**
 * How many warmup bars (#224) the chart asks `/history` for: the longest
 * lookback among its indicators (SMA200). The server serves up to that many
 * Price Bars from before the Chart Window's start, so the indicators are
 * warmed up from the window's first bar.
 */
export const INDICATOR_WARMUP_BARS = 200;

/** The Chart Windows served with warmup bars so far: the daily ones, 5Y's
 * weekly bars (#225), and the intraday windows' bars counted in the sessions
 * shown: 1M's 1h (#226), 1D's 5m and 5D's 15m (#227). MAX already holds all
 * the history there is. */
const WARMUP_RANGES = new Set(["1D", "5D", "1M", "6M", "YTD", "1Y", "5Y"]);

/** The warmup bars to ask for on `range`: 0 (none, so not sent) where the server has none. */
export function historyWarmup(range: string): number {
  return WARMUP_RANGES.has(range) ? INDICATOR_WARMUP_BARS : 0;
}

export type IndicatorData = {
  SMA20: Point[] | null;
  SMA50: Point[] | null;
  SMA200: Point[] | null;
  EMA20: Point[] | null;
  VWAP: Point[] | null;
  RSI: Point[] | null;
  BOLL: { upper: Point[]; middle: Point[]; lower: Point[] } | null;
  MACD: { macd: Point[]; signal: Point[]; histogram: Point[] } | null;
};

/**
 * The active indicators for a Chart Window, computed over the warmup bars
 * and the window's bars together and then cut to the window, so each line
 * starts at the window's first bar once it has enough bars behind it (#224).
 * VWAP is anchored to the window, so it is computed over the window alone.
 * Null when the window holds no bars.
 */
export function windowIndicators(
  warmup: Candle[],
  window: Candle[],
  active: ReadonlySet<Indicator>
): IndicatorData | null {
  if (window.length === 0) return null;
  const served = warmup.length > 0 ? [...warmup, ...window] : window;
  const first = window[0].time;
  const clip = (points: Point[]) => (warmup.length > 0 ? points.filter((p) => p.time >= first) : points);
  const on = (ind: Indicator) => active.has(ind);
  const boll = on("BOLL") ? bollinger(served) : null;
  const m = on("MACD") ? macd(served) : null;
  return {
    SMA20: on("SMA20") ? clip(sma(served, 20)) : null,
    SMA50: on("SMA50") ? clip(sma(served, 50)) : null,
    SMA200: on("SMA200") ? clip(sma(served, 200)) : null,
    EMA20: on("EMA20") ? clip(ema(served, 20)) : null,
    VWAP: on("VWAP") ? vwap(window) : null,
    RSI: on("RSI") ? clip(rsi(served)) : null,
    BOLL: boll && { upper: clip(boll.upper), middle: clip(boll.middle), lower: clip(boll.lower) },
    MACD: m && { macd: clip(m.macd), signal: clip(m.signal), histogram: clip(m.histogram) },
  };
}
