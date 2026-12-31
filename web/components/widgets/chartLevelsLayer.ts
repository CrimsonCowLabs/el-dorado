// A levels Chart Overlay's lines and bands (#192), such as the Options Levels' max pain and implied
// move, as a series primitive on the chart's price series, like the event markers
// (chartOverlayLayer.ts): each line dashed across the price pane at its price, with its title at the
// left and its price on the price axis, and each band shaded between its two prices, edged and
// titled. A histogram (#194), such as open interest by strike, is drawn as the Volume Profile is
// (chartProfileLayer.ts): bars out from the price pane's right edge under the price bars, a row at
// each price, its series (calls and puts) apart down the row. A level's past days (#195) are step
// lines behind the live lines, each day's price across that day's bars, a day without one a gap.
// The chart's own scales place them all, so they follow every pan and zoom. The chart widget moves
// the layer onto a rebuilt price series (attachTo).
import type {
  IChartApi,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesApi,
  ISeriesPrimitive,
  ISeriesPrimitiveAxisView,
  SeriesType,
  Time,
} from "lightweight-charts";
import { histogramBars, historySteps, type DrawnLevels, type DrawnSteps } from "../../lib/chartLevels";
import { chartScales } from "./chartDrawingsLayer";

type CanvasRenderingTarget2D = Parameters<IPrimitivePaneRenderer["draw"]>[0];

const INK = "#0c0d0f";
const FONT = '600 10px "Public Sans", system-ui, sans-serif';
/** How strongly a band is shaded with its colour. */
const BAND_ALPHA = "1f"; // 0x1f / 255, 12%
/** How strongly a histogram's bars are filled, see-through so the price bars show over them, as the Volume Profile's are. */
const HISTOGRAM_ALPHA = "59"; // 0x59 / 255, 35%
/** How strongly a past day's step line is drawn, so it reads as behind the live line. */
const HISTORY_ALPHA = "8c"; // 0x8c / 255, 55%

export class LevelsLayer implements ISeriesPrimitive<Time> {
  private series: ISeriesApi<SeriesType> | null = null;
  private requestUpdate: (() => void) | null = null;
  private levels: DrawnLevels = { lines: [], bands: [], histograms: [], history: [] };
  private steps: DrawnSteps[] = [];
  private readonly views: readonly IPrimitivePaneView[];

  /** `chart`'s time scale places the past days' steps; without it (the histogram tests) none are drawn. */
  constructor(private readonly chart?: IChartApi) {
    const renderer: IPrimitivePaneRenderer = { draw: (target) => this.draw(target), drawBackground: (target) => this.drawUnderBars(target) };
    // The histograms and bands under the bars, the lines and titles over them, under the Drawings and crosshair.
    this.views = [{ renderer: () => renderer, zOrder: () => "normal" }];
  }

  /** Moves the layer onto the chart's (new) price series. */
  attachTo(series: ISeriesApi<SeriesType>): void {
    if (this.series === series) return;
    if (this.series) {
      try {
        this.series.detachPrimitive(this);
      } catch {
        // The series was removed with its primitives.
      }
    }
    this.series = series;
    series.attachPrimitive(this);
  }

  attached(param: { requestUpdate: () => void }): void {
    this.requestUpdate = param.requestUpdate;
  }

  detached(): void {
    this.requestUpdate = null;
  }

  /** The levels to draw, the past days' steps placed among the drawn bars' `times`. */
  setLevels(levels: DrawnLevels, times: readonly number[] = []): void {
    this.levels = levels;
    this.steps = historySteps(levels.history, times);
    this.requestUpdate?.();
  }

  /** What is drawn now, for the chart widget's tests. */
  drawn(): DrawnLevels {
    return this.levels;
  }

  /** The past days' steps drawn now, for the chart widget's tests. */
  drawnSteps(): DrawnSteps[] {
    return this.steps;
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  /** Each line's price on the price axis, in its colour. */
  priceAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    const series = this.series;
    if (!series) return [];
    return this.levels.lines.map((line) => ({
      coordinate: () => series.priceToCoordinate(line.price) ?? -1,
      text: () => series.priceFormatter().format(line.price),
      textColor: () => INK,
      backColor: () => line.color,
      visible: () => series.priceToCoordinate(line.price) !== null,
      tickVisible: () => true,
    }));
  }

  private drawUnderBars(target: CanvasRenderingTarget2D): void {
    const series = this.series;
    if (!series || (this.levels.bands.length === 0 && this.levels.histograms.length === 0)) return;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      for (const histogram of this.levels.histograms) {
        for (const bar of histogramBars(histogram, (price) => series.priceToCoordinate(price), mediaSize.width)) {
          ctx.fillStyle = bar.color + HISTOGRAM_ALPHA;
          ctx.fillRect(bar.x, bar.y, bar.width, bar.height);
        }
      }
      for (const band of this.levels.bands) {
        const top = series.priceToCoordinate(band.to);
        const bottom = series.priceToCoordinate(band.from);
        if (top === null || bottom === null) continue;
        ctx.fillStyle = band.color + BAND_ALPHA;
        ctx.fillRect(0, top, mediaSize.width, bottom - top);
      }
    });
  }

  private draw(target: CanvasRenderingTarget2D): void {
    const series = this.series;
    if (!series) return;
    const { lines, bands } = this.levels;
    const steps = this.steps;
    if (lines.length === 0 && bands.length === 0 && steps.length === 0) return;
    const scales = steps.length > 0 && this.chart ? chartScales(this.chart, series) : null;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      ctx.save();
      // The past days first, behind the live lines: each run of steps one path, a gap between runs.
      if (scales) {
        ctx.lineWidth = 1.5;
        ctx.setLineDash([]);
        for (const line of steps) {
          ctx.strokeStyle = line.color + HISTORY_ALPHA;
          for (const run of line.runs) {
            ctx.beginPath();
            let started = false;
            for (const step of run) {
              const y = scales.yOf(step.price);
              const from = scales.xOf(step.from);
              const to = scales.xOf(step.to);
              if (y === null || from === null || to === null) continue;
              if (started) ctx.lineTo(from, y);
              else ctx.moveTo(from, y);
              ctx.lineTo(to, y);
              started = true;
            }
            ctx.stroke();
          }
        }
      }
      ctx.font = FONT;
      ctx.textAlign = "left";
      ctx.lineWidth = 1;
      const across = (y: number, color: string, dash: number[]) => {
        ctx.strokeStyle = color;
        ctx.setLineDash(dash);
        ctx.beginPath();
        ctx.moveTo(0, Math.round(y) + 0.5);
        ctx.lineTo(mediaSize.width, Math.round(y) + 0.5);
        ctx.stroke();
      };
      for (const band of bands) {
        const top = series.priceToCoordinate(band.to);
        const bottom = series.priceToCoordinate(band.from);
        if (top === null || bottom === null) continue;
        across(top, band.color, [2, 3]);
        across(bottom, band.color, [2, 3]);
        ctx.fillStyle = band.color;
        ctx.textBaseline = "top";
        ctx.fillText(band.title, 6, top + 3);
      }
      for (const line of lines) {
        const y = series.priceToCoordinate(line.price);
        if (y === null) continue;
        across(y, line.color, [6, 4]);
        ctx.fillStyle = line.color;
        ctx.textBaseline = "bottom";
        ctx.fillText(line.title, 6, y - 3);
      }
      ctx.restore();
    });
  }
}
