import type { Candle } from "./api";
import { isIntradayInterval } from "./barInterval";
import { isCustomInterval, type ChartView } from "./chartState";
import { MAX_WARMUP_BARS } from "./chartIndicators";

/**
 * The chart's Price Bars once it can scroll left past its Chart Window (#158), and how its
 * view is carried across a change of them. Pure, so the chart widget's imperative
 * lightweight-charts code only applies what these work out.
 *
 * A chart loads its window's bars with warmup bars ahead of them (eodgooch/OpenTerminal#224), then,
 * each time it is scrolled near its first drawn bar, a page of older bars at the same Bar
 * Interval. Indicators are computed over every loaded bar, but the oldest warmup bars (as many
 * as the chart's Indicators look back, #162) stay hidden, so a line drawn from the first drawn
 * bar is warmed up there. Once the symbol's history runs out, nothing more is hidden.
 */

/** How many older bars one scroll-back asks for. */
export const OLDER_PAGE_BARS = 500;

/** How close (in bars) the view's left edge may come to the first drawn bar before older ones load. */
export const LOAD_OLDER_MARGIN = 20;

/** The older pages loaded for one chart load (symbol, Chart Window and sessions). */
export type OlderBars = {
  /** Oldest first, all before the loaded window's own bars and their warmup. */
  bars: Candle[];
  /** The symbol's history ran out: a page came back with fewer bars than asked. */
  exhausted: boolean;
};

export const NO_OLDER_BARS: OlderBars = { bars: [], exhausted: false };

export type ChartBars = {
  /** What the chart draws, oldest first. */
  drawn: Candle[];
  /** The loaded bars before them, never drawn: the indicators' warmup. */
  hidden: Candle[];
};

/**
 * The bars to draw and to keep hidden. With no older page loaded this is exactly the
 * window and its warmup bars, as before #158. Older pages are merged under them by time
 * (the window's own bar wins), and the oldest `warmupBars` of what lies before the
 * window are hidden, unless history has run out, when every loaded bar is drawn.
 */
export function chartBars(
  window: { candles: Candle[]; warmup?: Candle[] },
  older: OlderBars,
  warmupBars = MAX_WARMUP_BARS
): ChartBars {
  const warmup = window.warmup ?? [];
  if (older.bars.length === 0 && !older.exhausted) return { drawn: window.candles, hidden: warmup };
  const byTime = new Map<number, Candle>();
  for (const c of [...older.bars, ...warmup, ...window.candles]) byTime.set(c.time, c);
  const all = [...byTime.values()].sort((a, b) => a.time - b.time);
  if (older.exhausted) return { drawn: all, hidden: [] };
  const beforeWindow = all.length - window.candles.length;
  const hiddenCount = Math.max(0, Math.min(warmupBars, beforeWindow));
  return { drawn: all.slice(hiddenCount), hidden: all.slice(0, hiddenCount) };
}

/** The time of the oldest loaded bar, which the next older page is asked to end before. */
export function oldestLoaded(bars: ChartBars): number | null {
  return (bars.hidden[0] ?? bars.drawn[0])?.time ?? null;
}

/** A visible span in bar indexes, as lightweight-charts' logical range counts them. */
export type LogicalRange = { from: number; to: number };

/** Whether a view's right edge reaches the newest of `count` bars. */
export function atLatest(range: LogicalRange, count: number): boolean {
  return range.to >= count - 1;
}

/** Index of the first time >= `time` in `times` (ascending); `times.length` when none is. */
function lowerBound(times: readonly number[], time: number): number {
  let lo = 0;
  let hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] < time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Where the view goes when the drawn bars change from `prevTimes` to `nextTimes`, so it
 * doesn't jump. A view at the newest bar stays there as bars are added (a live chart keeps
 * following them); any other keeps the same bars in view, which is what keeps a scroll-back
 * from jumping as older bars are put in front. Null when there was no view to carry.
 */
export function carriedRange(prev: LogicalRange, prevTimes: readonly number[], nextTimes: readonly number[]): LogicalRange | null {
  if (prevTimes.length === 0 || nextTimes.length === 0) return null;
  const shift = atLatest(prev, prevTimes.length)
    ? nextTimes.length - prevTimes.length
    : lowerBound(nextTimes, prevTimes[0]);
  return { from: prev.from + shift, to: prev.to + shift };
}

/** The view to save for a visible span of the drawn bars: following the newest bar when it
 * reaches it, otherwise the span of bar times. */
export function viewOf(range: LogicalRange, times: readonly number[]): ChartView | null {
  if (times.length === 0 || !(range.to > range.from)) return null;
  if (atLatest(range, times.length)) return { latest: { bars: Math.round((range.to - range.from) * 100) / 100 } };
  return spanOf(range, times);
}

/** A visible span as the bar times it covers, always: what a Bar Interval change keeps,
 * since the new interval's bars are others. */
export function spanOf(range: LogicalRange, times: readonly number[]): ChartView | null {
  if (times.length === 0) return null;
  const from = barTimeAt(range.from, times);
  const to = barTimeAt(range.to, times);
  return from < to ? { range: { from, to } } : null;
}

/** The view a Bar Interval pick keeps, as bar times since the new interval's bars are others:
 * one reaching the newest bar follows it from its first bar's time (#184), any other is its
 * span (spanOf). */
export function pickedViewOf(range: LogicalRange, times: readonly number[]): ChartView | null {
  if (times.length === 0) return null;
  if (!atLatest(range, times.length)) return spanOf(range, times);
  return { latest: { from: barTimeAt(range.from, times) } };
}

/** The time of the bar nearest a logical index, clamped to the drawn bars (at least one). */
function barTimeAt(index: number, times: readonly number[]): number {
  return times[Math.min(times.length - 1, Math.max(0, Math.round(index)))];
}

/** The fewest bars a restored view shows: a span kept from a shorter Bar Interval (a day of
 * 5m bars, picked over to 1D) would otherwise show one bar across the whole chart. */
export const MIN_VISIBLE_BARS = 10;

/** The visible span for a saved view over the drawn bars, at least MIN_VISIBLE_BARS wide: its
 * span of times, its count of the newest bars, or from its time to the newest bar. One reaching
 * further back than they do starts at the first of them, until older ones load (needsOlderFor). */
export function rangeOf(view: ChartView, times: readonly number[]): LogicalRange | null {
  if (times.length === 0) return null;
  const newest = times.length - 1 + 0.5;
  // From the first bar at or after `from`, to `to`.
  const startingAt = (from: number, to: (first: number) => number): LogicalRange => {
    const first = Math.min(lowerBound(times, from), times.length - 1);
    const end = to(first);
    return { from: Math.min(first - 0.5, end - MIN_VISIBLE_BARS), to: end };
  };
  if ("range" in view) {
    const { from, to } = view.range;
    return startingAt(from, (first) => Math.max(first, lowerBound(times, to + 1) - 1) + 0.5);
  }
  const latest = view.latest;
  if ("from" in latest) return startingAt(latest.from, () => newest);
  return { from: newest - Math.max(MIN_VISIBLE_BARS, latest.bars), to: newest };
}

/** The bar time a saved view starts at: null for one following the newest bar by a count of bars. */
function startOf(view: ChartView): number | null {
  if ("range" in view) return view.range.from;
  return "from" in view.latest ? view.latest.from : null;
}

/** A Chart Window's own span, its zoom preset: every bar of the window. */
export function presetRange(windowCandles: readonly Candle[], times: readonly number[]): LogicalRange | null {
  if (windowCandles.length === 0) return null;
  return rangeOf({ range: { from: windowCandles[0].time, to: windowCandles[windowCandles.length - 1].time } }, times);
}

/** A view the code sets that ends at the newest of `count` bars, widened to the last of the
 * `ahead` values an Indicator draws past it (Ichimoku's cloud, #177), its left edge kept. One
 * ending before the newest bar, or with nothing ahead, is left as it is. */
export function withRoomAhead(range: LogicalRange, count: number, ahead: number): LogicalRange {
  if (ahead <= 0 || !atLatest(range, count)) return range;
  return { from: range.from, to: count - 1 + 0.5 + ahead };
}

/** A view without the room past the newest of `count` bars (#177): what it shows of them, to
 * save, or to start a replay from. */
export function withoutRoomAhead(range: LogicalRange, count: number): LogicalRange {
  return { from: range.from, to: Math.min(range.to, count - 1 + 0.5) };
}

/** Whether a saved view reaches back before the first drawn bar, so older bars must load to show it. */
export function needsOlderFor(view: ChartView, times: readonly number[]): boolean {
  const from = startOf(view);
  return from !== null && times.length > 0 && from < times[0];
}

/** Whether a visible span is near enough the first drawn bar to load older ones. */
export function nearFirstBar(range: LogicalRange): boolean {
  return range.from < LOAD_OLDER_MARGIN;
}

const SERVED_INTERVALS: Array<[number, string]> = [
  [60, "1m"],
  [300, "5m"],
  [900, "15m"],
  [1_800, "30m"],
  [3_600, "1h"],
  [14_400, "4h"],
  [86_400, "1D"],
  [7 * 86_400, "1W"],
];

/**
 * The Bar Interval the drawn bars are actually at, by their median spacing, for the legend:
 * mostly the chart's own, but VIX is daily closes on every window and crypto's 6M is 4h
 * bars. Null for fewer than two bars or a spacing that is none of these.
 */
export function servedIntervalLabel(times: readonly number[]): string | null {
  if (times.length < 2) return null;
  const gaps = times
    .slice(1)
    .map((t, i) => t - times[i])
    .sort((a, b) => a - b);
  const gap = gaps[Math.floor(gaps.length / 2)];
  if (gap >= 28 * 86_400 && gap <= 31 * 86_400) return "1M";
  return SERVED_INTERVALS.find(([seconds]) => seconds === gap)?.[1] ?? null;
}

/**
 * The Bar Interval the legend and the CSV's file name give the drawn bars (#207): what their spacing
 * says (servedIntervalLabel), else the chart's own. At a typed interval, the chart's own, since a
 * typed one's spacing can pass for a built-in one's (a stock's 5D bars a week apart, 4W a month);
 * unless it is intraday and the bars are daily or longer, as VIX's are on every window.
 */
export function shownIntervalLabel(times: readonly number[], interval: string): string {
  const served = servedIntervalLabel(times);
  if (!isCustomInterval(interval)) return served ?? interval;
  const daily = served === "1D" || served === "1W" || served === "1M";
  return daily && isIntradayInterval(interval) ? served : interval;
}
