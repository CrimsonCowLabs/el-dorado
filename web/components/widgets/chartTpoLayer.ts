// The TPO (#213) as a series primitive on the chart's price series, as the Volume Profile is
// (chartProfileLayer.ts): each day's profile at that day on the time axis, under the price bars,
// from its first regular-hours bar, a column for each half hour. Each row's letters are packed
// from the left in bracket order, the value area's in amber and the others in steel, with the
// point of control an amber line across the day's columns (a box round its row where the letters
// are drawn). Zoomed out until a letter wouldn't be
// read, each letter is a block instead, so a row is a bar as long as its letters; smaller still,
// the day isn't drawn. tpo.ts works the profiles and their places out; the chart's own scales put
// them on the pane, so they follow every pan and zoom. The chart widget moves the layer onto a
// rebuilt price series (attachTo).
import type { IChartApi, IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, SeriesType, Time } from "lightweight-charts";
import type { TpoPlacement } from "../../lib/tpo";
import { chartScales } from "./chartDrawingsLayer";

type Target = Parameters<IPrimitivePaneRenderer["draw"]>[0];

// DESIGN.md's amber and steel, as the Volume Profile's.
const VALUE_AREA = "rgba(255,176,32,0.85)";
const OUTSIDE = "rgba(157,163,171,0.7)";
const VALUE_AREA_BLOCK = "rgba(255,176,32,0.32)";
const OUTSIDE_BLOCK = "rgba(157,163,171,0.22)";
const POC = "#ffb020";
const FONT = '"Public Sans", system-ui, sans-serif';
/** The narrowest column, and the lowest row, a letter is drawn in, in pixels. */
const LETTER_WIDTH = 7;
const LETTER_HEIGHT = 8;
const MAX_LETTER_SIZE = 11;
/** A day narrower than this, in pixels, isn't drawn. */
const MIN_DAY_WIDTH = 4;

/** How a day's profile is drawn at a column width and row height (pixels). */
export function tpoDetail(column: number, row: number, brackets: number): "letters" | "blocks" | "none" {
  if (column * brackets < MIN_DAY_WIDTH) return "none";
  return column >= LETTER_WIDTH && row >= LETTER_HEIGHT ? "letters" : "blocks";
}

export class TpoLayer implements ISeriesPrimitive<Time> {
  private series: ISeriesApi<SeriesType> | null = null;
  private requestUpdate: (() => void) | null = null;
  private shown: TpoPlacement[] = [];
  private readonly views: readonly IPrimitivePaneView[];

  constructor(private readonly chart: IChartApi) {
    const renderer: IPrimitivePaneRenderer = { draw: () => {}, drawBackground: (target) => this.draw(target) };
    this.views = [{ renderer: () => renderer, zOrder: () => "bottom" }];
  }

  /** Moves the layer onto the chart's (new) price series. */
  attachTo(series: ISeriesApi<SeriesType>): void {
    if (this.series === series) return;
    this.detach();
    this.series = series;
    series.attachPrimitive(this);
  }

  /** Takes the layer off its series (the TPO turned off). */
  detach(): void {
    if (!this.series) return;
    try {
      this.series.detachPrimitive(this);
    } catch {
      // The series was removed with its primitives.
    }
    this.series = null;
  }

  attached(param: { requestUpdate: () => void }): void {
    this.requestUpdate = param.requestUpdate;
  }

  detached(): void {
    this.requestUpdate = null;
  }

  /** The placed profiles to draw; none draws nothing. */
  setPlacements(placements: TpoPlacement[]): void {
    this.shown = placements;
    this.requestUpdate?.();
  }

  /** The placed profiles drawn now, for the chart widget's tests. */
  placements(): TpoPlacement[] {
    return this.shown;
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  private draw(target: Target): void {
    const series = this.series;
    if (!series || this.shown.length === 0) return;
    const scales = chartScales(this.chart, series);
    if (!scales) return;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      ctx.save();
      for (const { profile, from, column } of this.shown) {
        const left = scales.xOf(from);
        const next = scales.xOf(from + column);
        if (left === null || next === null) continue;
        const width = next - left;
        const right = left + width * profile.brackets;
        if (right < 0 || left > mediaSize.width) continue;
        const top = scales.yOf(profile.rows[0].high);
        const bottom = scales.yOf(profile.rows[0].low);
        if (top === null || bottom === null) continue;
        const rowHeight = Math.abs(bottom - top);
        const detail = tpoDetail(width, rowHeight, profile.brackets);
        if (detail === "none") continue;
        const size = Math.min(MAX_LETTER_SIZE, rowHeight - 1, width);
        ctx.font = `600 ${Math.floor(size)}px ${FONT}`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        profile.rows.forEach((row, i) => {
          if (row.letters.length === 0) return;
          const high = scales.yOf(row.high);
          const low = scales.yOf(row.low);
          if (high === null || low === null) return;
          const inValue = i >= profile.valueArea.from && i <= profile.valueArea.to;
          const y = Math.min(high, low);
          if (detail === "blocks") {
            ctx.fillStyle = inValue ? VALUE_AREA_BLOCK : OUTSIDE_BLOCK;
            // A pixel's gap between rows, so each reads as its own.
            ctx.fillRect(left, y, width * row.letters.length, Math.max(1, Math.abs(low - high) - 1));
            return;
          }
          ctx.fillStyle = inValue ? VALUE_AREA : OUTSIDE;
          [...row.letters].forEach((letter, k) => ctx.fillText(letter, left + width * (k + 0.5), y + Math.abs(low - high) / 2));
        });
        // The point of control: a line through its row, or round it where its letters are drawn.
        const poc = profile.rows[profile.poc];
        const pocHigh = scales.yOf(poc.high);
        const pocLow = scales.yOf(poc.low);
        if (pocHigh === null || pocLow === null) continue;
        ctx.strokeStyle = POC;
        ctx.lineWidth = 1;
        if (detail === "letters") {
          ctx.strokeRect(Math.round(left) + 0.5, Math.round(Math.min(pocHigh, pocLow)) + 0.5, Math.round(right - left), Math.round(Math.abs(pocLow - pocHigh)));
          continue;
        }
        const y = Math.round((pocHigh + pocLow) / 2) + 0.5;
        ctx.beginPath();
        ctx.moveTo(left, y);
        ctx.lineTo(right, y);
        ctx.stroke();
      }
      ctx.restore();
    });
  }
}
