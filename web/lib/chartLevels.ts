/**
 * What a levels Chart Overlay (#192), such as the Options Levels, draws on a chart: its lines at
 * their prices and its bands about the last close the chart shows, of the parts switched on, in
 * the Overlay's colour unless a level names its own. chartLevelsLayer.ts draws them.
 */
import type { ChartOverlayInfo, ChartOverlayLevels } from "./chartOverlaysApi";

export type DrawnLine = { overlay: string; price: number; title: string; color: string };
export type DrawnBand = { overlay: string; from: number; to: number; title: string; color: string };
export type DrawnLevels = { lines: DrawnLine[]; bands: DrawnBand[] };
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
  return { lines: all.flatMap((l) => l.lines), bands: all.flatMap((l) => l.bands) };
}
