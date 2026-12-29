import type { Candle } from "./api";
import { bollinger, ema, macd, rsi, sma, vwap, type Point } from "./indicators";

export const INDICATORS = ["SMA20", "SMA50", "SMA200", "EMA20", "VWAP", "BOLL", "RSI", "MACD"] as const;
export type Indicator = (typeof INDICATORS)[number];

/**
 * How many warmup bars (eodgooch/OpenTerminal#224) the chart asks `/history` for, on every Chart
 * Window: the longest lookback among its indicators (SMA200). The server
 * serves up to that many Price Bars from before the window's start, so the
 * indicators are warmed up from the window's first bar. Which windows can
 * serve them is the server's call alone (eodgooch/OpenTerminal#232): MAX, already all the history
 * there is, is served with none.
 */
export const INDICATOR_WARMUP_BARS = 200;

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
 * starts at the window's first bar once it has enough bars behind it (eodgooch/OpenTerminal#224).
 * VWAP is anchored to the window, so it is computed over the window alone (`vwapAnchor`).
 * Null when the window holds no bars.
 */
export function windowIndicators(
  warmup: Candle[],
  window: Candle[],
  active: ReadonlySet<Indicator>,
  /** The bars VWAP is anchored to: the Chart Window's own, when older bars are drawn before
   * them (#158). Defaults to `window`. */
  vwapAnchor: Candle[] = window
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
    VWAP: on("VWAP") ? vwap(vwapAnchor) : null,
    RSI: on("RSI") ? clip(rsi(served)) : null,
    BOLL: boll && { upper: clip(boll.upper), middle: clip(boll.middle), lower: clip(boll.lower) },
    MACD: m && { macd: clip(m.macd), signal: clip(m.signal), histogram: clip(m.histogram) },
  };
}
