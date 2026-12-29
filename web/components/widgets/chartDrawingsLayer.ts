// Drawings (#160, #161) on a lightweight-charts chart, as a series primitive on its price series
// (ADR-0028's amendment): it draws whatever scene it is given, in the price pane, under the
// crosshair. The chart's own scales place each Drawing (drawingGeometry.ts), so it follows every
// pan and zoom with no work of ours. The chart widget rebuilds its price series when the chart
// type or Indicators change, and moves the layer onto the new one (attachTo).
import type { IChartApi, IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, Logical, SeriesType, Time } from "lightweight-charts";
import {
  LABEL_LINE,
  LABEL_PAD,
  labelBox,
  placeDrawings,
  projection,
  timeIndex,
  type ChartScales,
  type PaneSize,
  type LabelShape,
  type Placed,
  type Projection,
  type Shape,
  type TimeIndex,
} from "../../lib/drawingGeometry";
import type { Drawing, DrawingDash } from "../../lib/drawings";

/** What the layer draws: the symbol's Drawings (with one being placed or moved in place of its
 * saved copy), the selected one, whose handles show, and those with an active Price Alert on
 * them (#166), each marked "Alert" in amber at its last point. */
export type DrawingsScene = { drawings: readonly Drawing[]; selected: string | null; alerted?: ReadonlySet<string> };

type CanvasRenderingTarget2D = Parameters<IPrimitivePaneRenderer["draw"]>[0];

const AMBER = "#ffb020";
const WELL = "#0c0d0f";
const MUTED = "#a4a9b0";
const TEXT = "#ebe8e0";
const HANDLE_RADIUS = 4.5;
const FONT = '"Public Sans", system-ui, sans-serif';
/** How strongly an area (a rectangle, a channel's band, a measure) is filled with its colour. */
const AREA_ALPHA = "26"; // 0x26 / 255, about 15%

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

  /** Areas under lines under labels, so a fill never covers an edge or words. */
  private drawShapes(ctx: CanvasRenderingContext2D, d: Drawing, shapes: readonly Shape[]): void {
    ctx.save();
    ctx.fillStyle = d.style.color + AREA_ALPHA;
    for (const s of shapes) {
      if (s.kind !== "area" || s.points.length < 3) continue;
      ctx.beginPath();
      ctx.moveTo(s.points[0].x, s.points[0].y);
      for (const p of s.points.slice(1)) ctx.lineTo(p.x, p.y);
      ctx.closePath();
      ctx.fill();
    }
    ctx.strokeStyle = d.style.color;
    ctx.lineWidth = d.style.width;
    ctx.lineCap = "round";
    for (const s of shapes) {
      if (s.kind !== "line") continue;
      ctx.setLineDash(dashOf(s.dash ?? d.style.dash, s.dash ? 1 : d.style.width));
      ctx.lineWidth = s.dash ? 1 : d.style.width;
      ctx.beginPath();
      ctx.moveTo(s.a.x, s.a.y);
      ctx.lineTo(s.b.x, s.b.y);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    for (const s of shapes) if (s.kind === "label") this.drawLabel(ctx, d, s);
    ctx.restore();
  }

  private drawLabel(ctx: CanvasRenderingContext2D, d: Drawing, s: LabelShape): void {
    ctx.font = `${s.size}px ${FONT}`;
    ctx.textBaseline = "top";
    ctx.textAlign = s.align;
    const lineHeight = s.size * LABEL_LINE;
    const pad = s.box ? LABEL_PAD : 0;
    if (s.box) {
      const w = Math.max(...s.lines.map((l) => ctx.measureText(l).width)) + pad * 2;
      const { h } = labelBox(s);
      const x = s.align === "left" ? s.at.x : s.align === "right" ? s.at.x - w : s.at.x - w / 2;
      ctx.fillStyle = WELL;
      ctx.fillRect(x, s.at.y, w, h);
      ctx.lineWidth = 1;
      ctx.strokeStyle = d.style.color;
      ctx.strokeRect(x + 0.5, s.at.y + 0.5, w - 1, h - 1);
    }
    ctx.fillStyle = s.box ? TEXT : d.style.color;
    const x = s.align === "left" ? s.at.x + pad : s.align === "right" ? s.at.x - pad : s.at.x;
    s.lines.forEach((line, i) => ctx.fillText(line, x, s.at.y + pad + i * lineHeight + (lineHeight - s.size) / 2));
  }

  /** "Alert", amber on the well, at the Drawing's last point, kept within the pane. */
  private drawAlertMark(ctx: CanvasRenderingContext2D, points: readonly { x: number; y: number }[], width: number): void {
    const at = points.at(-1);
    if (!at) return;
    ctx.save();
    ctx.font = `10px ${FONT}`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    const w = ctx.measureText("Alert").width + LABEL_PAD * 2;
    const h = 14;
    const x = Math.min(Math.max(at.x + 6, 2), width - w - 2);
    const y = at.y - h - 4;
    ctx.fillStyle = WELL;
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = AMBER;
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    ctx.fillStyle = AMBER;
    ctx.fillText("Alert", x + LABEL_PAD, y + h / 2);
    ctx.restore();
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
        this.drawShapes(ctx, d, on.shapes);
        if (this.scene.alerted?.has(d.id)) this.drawAlertMark(ctx, on.points, mediaSize.width);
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
