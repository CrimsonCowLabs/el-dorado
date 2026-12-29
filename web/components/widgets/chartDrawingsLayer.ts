// Drawings (#160) on a lightweight-charts chart, as a series primitive on its price series
// (ADR-0028's amendment): it draws whatever scene it is given, in the price pane, under the
// crosshair. The chart's own scales place each Drawing (drawingGeometry.ts), so it follows every
// pan and zoom with no work of ours. The chart widget rebuilds its price series when the chart
// type or Indicators change, and moves the layer onto the new one (attachTo).
import type { IChartApi, IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, Logical, SeriesType, Time } from "lightweight-charts";
import {
  placeDrawings,
  projection,
  timeIndex,
  type ChartScales,
  type PaneSize,
  type Placed,
  type Projection,
  type TimeIndex,
} from "../../lib/drawingGeometry";
import type { Drawing, DrawingDash } from "../../lib/drawings";

/** What the layer draws: the symbol's Drawings (with one being placed or moved in place of its
 * saved copy) and the selected one, whose handles show. */
export type DrawingsScene = { drawings: readonly Drawing[]; selected: string | null };

type CanvasRenderingTarget2D = Parameters<IPrimitivePaneRenderer["draw"]>[0];

const AMBER = "#ffb020";
const WELL = "#0c0d0f";
const MUTED = "#a4a9b0";
const HANDLE_RADIUS = 4.5;

function dashOf(dash: DrawingDash, width: number): number[] {
  if (dash === "dashed") return [6 * width, 4 * width];
  if (dash === "dotted") return [width, 2.5 * width];
  return [];
}

/** The chart's scales for its price pane, from two bars' x and the series' price scale. */
export function chartScales(chart: IChartApi, series: ISeriesApi<SeriesType>): ChartScales | null {
  const scale = chart.timeScale();
  const x0 = scale.logicalToCoordinate(0 as Logical);
  const x1 = scale.logicalToCoordinate(1 as Logical);
  if (x0 === null || x1 === null || x1 === x0) return null;
  const spacing = x1 - x0;
  return {
    xOf: (l) => x0 + l * spacing,
    logicalOf: (x) => (x - x0) / spacing,
    yOf: (p) => series.priceToCoordinate(p),
    priceOf: (y) => series.coordinateToPrice(y),
  };
}

export class DrawingsLayer implements ISeriesPrimitive<Time> {
  private chart: IChartApi;
  private series: ISeriesApi<SeriesType> | null = null;
  private requestUpdate: (() => void) | null = null;
  private scene: DrawingsScene = { drawings: [], selected: null };
  private index: TimeIndex = timeIndex([]);
  private readonly views: readonly IPrimitivePaneView[];

  constructor(chart: IChartApi) {
    this.chart = chart;
    const renderer: IPrimitivePaneRenderer = { draw: (target) => this.draw(target) };
    this.views = [{ renderer: () => renderer, zOrder: () => "top" }];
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

  /** The bars' times, as drawn: what places a Drawing's times. */
  setTimes(times: readonly number[]): void {
    this.index = timeIndex(times);
    this.requestUpdate?.();
  }

  setScene(scene: DrawingsScene): void {
    this.scene = scene;
    this.requestUpdate?.();
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  get timeIndex(): TimeIndex {
    return this.index;
  }

  /** Screen and back, for the price pane as the chart stands now. */
  projection(): Projection | null {
    if (!this.series) return null;
    const scales = chartScales(this.chart, this.series);
    return scales ? projection(this.index, scales) : null;
  }

  /** The price pane's size. */
  paneSize(): PaneSize {
    return { width: this.chart.timeScale().width(), height: this.chart.panes()[0]?.getHeight() ?? 0 };
  }

  /** Where each Drawing of the scene is now. */
  placed(drawings: readonly Drawing[] = this.scene.drawings): Map<string, Placed> {
    const proj = this.projection();
    return proj ? placeDrawings(drawings, proj, this.paneSize()) : new Map();
  }

  private draw(target: CanvasRenderingTarget2D): void {
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const proj = this.projection();
      if (!proj) return;
      const shown = this.scene.drawings.filter((d) => !d.hidden);
      const placed = placeDrawings(shown, proj, mediaSize);
      for (const d of shown) {
        const on = placed.get(d.id);
        if (!on) continue;
        ctx.save();
        ctx.strokeStyle = d.style.color;
        ctx.lineWidth = d.style.width;
        ctx.lineCap = "round";
        ctx.setLineDash(dashOf(d.style.dash, d.style.width));
        ctx.beginPath();
        for (const s of on.shapes) {
          ctx.moveTo(s.a.x, s.a.y);
          ctx.lineTo(s.b.x, s.b.y);
        }
        ctx.stroke();
        ctx.restore();
        if (d.id === this.scene.selected) {
          ctx.save();
          ctx.setLineDash([]);
          ctx.lineWidth = 1.5;
          ctx.strokeStyle = d.locked ? MUTED : AMBER;
          ctx.fillStyle = WELL;
          for (const p of on.points) {
            ctx.beginPath();
            ctx.arc(p.x, p.y, HANDLE_RADIUS, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
          }
          ctx.restore();
        }
      }
    });
  }
}
