/**
 * Symbol Comparison (#168): other symbols drawn on a chart as percent-change lines from the first
 * bar in view, which moves as the view scrolls.
 *
 * The chart doesn't use lightweight-charts' `PriceScaleMode.Percentage` for it. That mode takes
 * each series' own first visible value as its 0%, so a price-pane Indicator (an SMA) would be
 * drawn as its own change from its own first value rather than where it is against the price.
 * Instead every series stays in the chart symbol's prices: Drawings, Price Alert lines and
 * Indicators are untouched, and a compared symbol is drawn rescaled into those prices, its close
 * at the base bar put at the chart symbol's close there. The price scale then only labels each
 * price as its change from that close. Both start from the same bar by construction.
 */
import type { Candle } from "./api";

/** The most symbols one chart compares. */
export const MAX_COMPARED = 6;

/** Each compared symbol's line colour, by its place in the chart's list. */
export const COMPARE_COLORS = ["#4fc3f7", "#ba68c8", "#81c784", "#f06292", "#ff8a65", "#80cbc4"] as const;

/** A compared symbol's line colour, by its place in the chart's saved list. */
export const compareColor = (compared: readonly string[], symbol: string) =>
  COMPARE_COLORS[Math.max(0, compared.indexOf(symbol)) % COMPARE_COLORS.length];

/**
 * The compared symbol's close at each of the chart's bar times (oldest first, as both are): its
 * bar that the chart's bar starts in, the latest at or before it. A bar it doesn't have (a stock's
 * weekend on a crypto chart, a holiday) carries its last close; its bars at times the chart has
 * none (crypto's weekend on a stock chart) are left out, so the chart's time scale is the chart
 * symbol's. Null before its first bar.
 */
export function alignCloses(times: readonly number[], bars: readonly Candle[]): (number | null)[] {
  const out: (number | null)[] = [];
  let j = -1;
  for (const t of times) {
    while (j + 1 < bars.length && bars[j + 1].time <= t) j++;
    out.push(j >= 0 ? bars[j].close : null);
  }
  return out;
}

/** The first bar in view, the comparison's 0%: clamped to the bars there are; null with none. */
export function baseIndex(range: { from: number; to: number } | null, count: number): number | null {
  if (count === 0) return null;
  if (!range) return 0;
  return Math.min(count - 1, Math.max(0, Math.ceil(range.from)));
}

/** A compared symbol's 0%: its close at bar `base`, or its first one after it; null with none. */
export function baseClose(closes: readonly (number | null)[], base: number): number | null {
  for (let i = base; i < closes.length; i++) {
    const c = closes[i];
    if (c !== null && c > 0) return c;
  }
  return null;
}

/**
 * A compared symbol's line, in the chart symbol's prices: `closes` (alignCloses) scaled so its
 * close at bar `base` is drawn at `basePrice`, the chart symbol's close there. One that has no close
 * at the base bar starts from its first one after it. A bar with no value is whitespace.
 */
export function comparisonLine(
  times: readonly number[],
  closes: readonly (number | null)[],
  base: number,
  basePrice: number
): Array<{ time: number; value?: number }> {
  const from = baseClose(closes, base);
  return times.map((time, i) => {
    const c = closes[i];
    return from === null || c === null || c === undefined ? { time } : { time, value: (c * basePrice) / from };
  });
}

/** The change, in percent, from `base` to `value`; null without both. */
export function percentFrom(value: number | null | undefined, base: number | null | undefined): number | null {
  if (value === null || value === undefined || !base || !Number.isFinite(value)) return null;
  return (value / base - 1) * 100;
}

/** A percent change as the chart shows it: signed, to two places ("+1.25%", "−0.40%", "0.00%"). */
export function formatPercent(p: number | null): string {
  if (p === null) return "\u2014";
  const rounded = Math.round(p * 100) / 100;
  if (rounded === 0) return "0.00%";
  return `${rounded > 0 ? "+" : "\u2212"}${Math.abs(rounded).toFixed(2)}%`;
}

/** A compared symbol's bars: the older pages loaded for it, then its window's, each time once. */
export function mergeBars(older: readonly Candle[], window: readonly Candle[]): Candle[] {
  const byTime = new Map<number, Candle>();
  for (const c of older) byTime.set(c.time, c);
  for (const c of window) byTime.set(c.time, c);
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}
