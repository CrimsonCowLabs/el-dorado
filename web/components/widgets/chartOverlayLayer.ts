// Chart Overlays (#164, ADR-0028) on a lightweight-charts chart, as a series primitive on its
// price series, like the Drawings (chartDrawingsLayer.ts): a marker for each overlay's events at
// a bar, in a row per overlay up from the bottom of the price pane, over the volume. The chart's
// own scale places each one (chartOverlays.ts), so it follows every pan and zoom with no work of
// ours. The chart widget rebuilds its price series when the chart type or Indicators change, and
// moves the layer onto the new one (attachTo).
import type { IChartApi, IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, SeriesType, Time } from "lightweight-charts";
import { layoutMarkers, type MarkerSpot, type OverlayGroup } from "../../lib/chartOverlays";
import { chartScales } from "./chartDrawingsLayer";

type CanvasRenderingTarget2D = Parameters<IPrimitivePaneRenderer["draw"]>[0];

const INK = "#0c0d0f";
const AMBER = "#ffb020";
const FONT = '600 9px "Public Sans", system-ui, sans-serif';

export class OverlayLayer implements ISeriesPrimitive<Time> {
  private series: ISeriesApi<SeriesType> | null = null;
  private requestUpdate: (() => void) | null = null;
  private groups: readonly OverlayGroup[] = [];
  private hovered: string | null = null;
  private readonly views: readonly IPrimitivePaneView[];

  constructor(private readonly chart: IChartApi) {
    const renderer: IPrimitivePaneRenderer = { draw: (target) => this.draw(target) };
    // Under the Drawings and the crosshair, over the bars and volume.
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

  /** The markers to draw, placed among the drawn bars. */
  setGroups(groups: readonly OverlayGroup[]): void {
    this.groups = groups;
    this.requestUpdate?.();
  }

  /** The marker the pointer is over or that was tapped, ringed. */
  setHovered(id: string | null): void {
    if (this.hovered === id) return;
    this.hovered = id;
    this.requestUpdate?.();
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  /** Where each marker is on the price pane as the chart stands now. */
  spots(pane?: { width: number; height: number }): MarkerSpot[] {
    if (this.groups.length === 0 || !this.series) return [];
    const scales = chartScales(this.chart, this.series);
    if (!scales) return [];
    const size = pane ?? { width: this.chart.timeScale().width(), height: this.chart.panes()[0]?.getHeight() ?? 0 };
    return layoutMarkers(this.groups, scales.xOf, size);
  }

  private draw(target: CanvasRenderingTarget2D): void {
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const spots = this.spots(mediaSize);
      if (spots.length === 0) return;
      ctx.save();
      ctx.font = FONT;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      for (const { group, x, y, r } of spots) {
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        // One still to come is hollow.
        if (group.ahead) {
          ctx.fillStyle = INK;
          ctx.fill();
          ctx.lineWidth = 1.5;
          ctx.strokeStyle = group.color;
          ctx.stroke();
        } else {
          ctx.fillStyle = group.color;
          ctx.fill();
        }
        if (group.id === this.hovered) {
          ctx.beginPath();
          ctx.arc(x, y, r + 2.5, 0, Math.PI * 2);
          ctx.lineWidth = 1.5;
          ctx.strokeStyle = AMBER;
          ctx.stroke();
        }
        ctx.fillStyle = group.ahead ? group.color : INK;
        ctx.fillText(group.label, x, y + 0.5);
      }
      ctx.restore();
    });
  }
}
