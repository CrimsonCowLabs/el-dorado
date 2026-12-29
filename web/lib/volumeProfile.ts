import type { Candle } from "./api";

/**
 * The visible-range volume profile (#169, ADR-0028): volume by price over the bars in view, drawn
 * by the chart as a series primitive (chartProfileLayer.ts) and worked out again as the view moves.
 *
 * The bars in view span from the lowest low to the highest high, cut into `rows` rows of the same
 * height. The Price Bar store holds no trades inside a bar, so each bar's volume is spread evenly
 * over its low-to-high: every row takes the share of it that the row's part of that span is (a bar
 * at one price, high equal to low, puts it all in the row that price is in).
 *
 * The point of control is the row with the most volume (the lowest such row, should two tie). The
 * value area is the rows around it holding 70% of the volume, the standard way: from the point of
 * control, it takes in the next row below or the next row above, whichever has more volume (both,
 * when level), until it holds 70% or more.
 */

/** The share of the volume the value area holds. */
export const VALUE_AREA_SHARE = 0.7;

export type ProfileRow = { low: number; high: number; volume: number };

export type VolumeProfile = {
  /** Lowest price first; every row as high as the next, and the last one's high the highest high. */
  rows: ProfileRow[];
  /** All the volume. */
  total: number;
  /** The point of control: the index of the row with the most volume. */
  poc: number;
  /** The value area, as the indexes of its lowest and highest rows. */
  valueArea: { from: number; to: number };
};

/** The bars a visible logical range takes in (each bar is at its index); all of them with no range. */
export function visibleBars<T>(bars: readonly T[], range: { from: number; to: number } | null): T[] {
  if (!range) return [...bars];
  const from = Math.max(0, Math.ceil(range.from));
  const to = Math.min(bars.length - 1, Math.floor(range.to));
  return to >= from ? bars.slice(from, to + 1) : [];
}

/** The profile of `bars` in `rows` rows; null when they have no volume to show. */
export function volumeProfile(bars: readonly Candle[], rows: number): VolumeProfile | null {
  const counted = bars.filter((b) => b.volume > 0 && Number.isFinite(b.high) && Number.isFinite(b.low));
  if (counted.length === 0) return null;
  const min = Math.min(...counted.map((b) => b.low));
  const max = Math.max(...counted.map((b) => b.high));
  // Every bar at one price: one row there.
  const count = max > min ? Math.max(1, Math.floor(rows)) : 1;
  const step = (max - min) / count;
  const out: ProfileRow[] = Array.from({ length: count }, (_, i) => ({
    low: min + i * step,
    high: i === count - 1 ? max : min + (i + 1) * step,
    volume: 0,
  }));
  const rowOf = (price: number) => (step > 0 ? Math.min(count - 1, Math.max(0, Math.floor((price - min) / step))) : 0);

  for (const b of counted) {
    const low = Math.min(b.low, b.high);
    const high = Math.max(b.low, b.high);
    if (high === low) {
      out[rowOf(low)].volume += b.volume;
      continue;
    }
    for (let i = rowOf(low); i <= rowOf(high); i++) {
      const overlap = Math.min(high, out[i].high) - Math.max(low, out[i].low);
      if (overlap > 0) out[i].volume += (b.volume * overlap) / (high - low);
    }
  }

  const total = out.reduce((sum, r) => sum + r.volume, 0);
  let poc = 0;
  for (let i = 1; i < count; i++) if (out[i].volume > out[poc].volume) poc = i;

  let from = poc;
  let to = poc;
  let held = out[poc].volume;
  const target = total * VALUE_AREA_SHARE;
  while (held < target && (from > 0 || to < count - 1)) {
    const below = from > 0 ? out[from - 1].volume : -1;
    const above = to < count - 1 ? out[to + 1].volume : -1;
    if (below >= above) held += out[--from].volume;
    if (above >= below) held += out[++to].volume;
  }
  return { rows: out, total, poc, valueArea: { from, to } };
}
