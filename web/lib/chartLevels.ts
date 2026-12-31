/**
 * What a levels Chart Overlay (#192), such as the Options Levels, draws on a chart: its lines at
 * their prices, its bands about the last close the chart shows, and its histograms out from the
 * right edge (#194), such as open interest by strike, of the parts switched on. A line or band is
 * in the Overlay's colour unless it names its own; a histogram's series each name theirs.
 * chartLevelsLayer.ts draws them.
 */
import type { ChartOverlayInfo, ChartOverlayLevels } from "./chartOverlaysApi";

export type DrawnLine = { overlay: string; price: number; title: string; color: string };
export type DrawnBand = { overlay: string; from: number; to: number; title: string; color: string };
export type DrawnHistogram = { overlay: string } & Omit<ChartOverlayLevels["histograms"][number], "part">;
export type DrawnLevels = { lines: DrawnLine[]; bands: DrawnBand[]; histograms: DrawnHistogram[] };
/** One Overlay's levels as drawn, with the notes of its parts that are on, for its legend row. */
export type OverlayDrawnLevels = DrawnLevels & { notes: string[] };

/**
 * One Overlay's levels as drawn: its lines, and each band from `lastClose − halfWidth` to
 * `lastClose + halfWidth`, leaving out the parts in `off`. With no last close (no bars yet) there
 * is nothing for a band to be about, so none is drawn.
 */
export function drawnLevels(info: Pick<ChartOverlayInfo, "key" | "color">, levels: ChartOverlayLevels, off: readonly string[], lastClose: number | null): OverlayDrawnLevels {
  const on = (part: string) => !off.includes(part);
  return {
    notes: levels.notes.filter((n) => n.part === undefined || (Array.isArray(n.part) ? n.part.some(on) : on(n.part))).map((n) => n.text),
    lines: levels.lines.filter((l) => on(l.part)).map((l) => ({ overlay: info.key, price: l.price, title: l.title, color: l.color ?? info.color })),
    histograms: levels.histograms.filter((h) => on(h.part)).map(({ part: _part, ...h }) => ({ overlay: info.key, ...h })),
    bands:
      lastClose === null || !Number.isFinite(lastClose)
        ? []
        : levels.bands
            .filter((b) => on(b.part))
            .map((b) => ({ overlay: info.key, from: lastClose - b.halfWidth, to: lastClose + b.halfWidth, title: b.title, color: b.color ?? info.color })),
  };
}

/** Every shown Overlay's levels together, in the order they were turned on. */
export function mergeLevels(all: readonly OverlayDrawnLevels[]): DrawnLevels {
  return { lines: all.flatMap((l) => l.lines), bands: all.flatMap((l) => l.bands), histograms: all.flatMap((l) => l.histograms) };
}

/** How much of the pane's width a histogram's largest value reaches across from the right edge. */
export const HISTOGRAM_WIDTH_SHARE = 0.25;
/** A row's height as a share of the gap to its nearest neighbour, so rows read apart. */
const ROW_SHARE = 0.8;
/** A row's height with no neighbour to measure against, and the most any row is. */
const LONE_ROW_HEIGHT = 12;
const MAX_ROW_HEIGHT = 24;

export type HistogramBar = { x: number; y: number; width: number; height: number; color: string };

/**
 * A histogram's bars on a pane `width` wide, `y` placing a price as the price scale does now, so
 * the bars follow every zoom: each row centred on its price, as high as 80% of the gap to its
 * nearest neighbour (at least a pixel a series), split down the row one band per series in order
 * (calls above puts), each bar out from the right edge as long as its value against the
 * histogram's largest. A value that isn't known (null), or is 0, has no bar.
 */
export function histogramBars(histogram: Pick<DrawnHistogram, "series" | "rows">, y: (price: number) => number | null, width: number): HistogramBar[] {
  const most = Math.max(0, ...histogram.rows.flatMap((r) => r.values.filter((v): v is number => v !== null)));
  if (!(most > 0)) return [];
  const placed = histogram.rows.flatMap((row) => {
    const at = y(row.price);
    return at === null || !Number.isFinite(at) ? [] : [{ row, at }];
  });
  const ys = placed.map((p) => p.at).sort((a, b) => a - b);
  let gap = Infinity;
  for (let i = 1; i < ys.length; i++) if (ys[i] > ys[i - 1]) gap = Math.min(gap, ys[i] - ys[i - 1]);
  const n = histogram.series.length;
  const rowHeight = Math.max(n, Math.min(MAX_ROW_HEIGHT, gap === Infinity ? LONE_ROW_HEIGHT : gap * ROW_SHARE));
  const each = rowHeight / n;
  const reach = width * HISTOGRAM_WIDTH_SHARE;
  return placed.flatMap(({ row, at }) =>
    row.values.flatMap((value, i) => {
      if (value === null || !(value > 0) || i >= n) return [];
      const length = (value / most) * reach;
      return [{ x: width - length, y: at - rowHeight / 2 + i * each, width: length, height: each, color: histogram.series[i].color }];
    })
  );
}
