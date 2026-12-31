// A chart's order and position lines (#214) as a series primitive on its price series, like the
// levels Chart Overlays' lines (chartLevelsLayer.ts): each working order a dashed line across the
// price pane at its price in its side's colour (buy up, sell down), each open Position a solid line
// at its average price coloured by its unrealized P&L, each with its title in a tag at the pane's
// right edge and its price on the price axis. The chart's own scale places them, so they follow
// every pan and zoom. It only draws: each line keeps its stable key (web/lib/chartBrokerLines.ts)
// for placing and dragging orders from the chart later (#215, #216).
import type { IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, ISeriesPrimitiveAxisView, SeriesType, Time } from "lightweight-charts";
import type { BrokerLine } from "../../lib/chartBrokerLines";

type CanvasRenderingTarget2D = Parameters<IPrimitivePaneRenderer["draw"]>[0];

const INK = "#0c0d0f";
const FONT = '600 10px "Public Sans", system-ui, sans-serif';
/** A title's tag: its padding, height and gap from the pane's right edge. */
export const TAG = { pad: 4, height: 14, right: 6 };

export class BrokerLinesLayer implements ISeriesPrimitive<Time> {
  private series: ISeriesApi<SeriesType> | null = null;
  private requestUpdate: (() => void) | null = null;
  private shown: readonly BrokerLine[] = [];
  private readonly views: readonly IPrimitivePaneView[];

  constructor() {
    const renderer: IPrimitivePaneRenderer = { draw: (target) => this.draw(target) };
    // Over the bars, under the Drawings and the crosshair.
    this.views = [{ renderer: () => renderer, zOrder: () => "normal" }];
  }

  /** Moves the layer onto the chart's (new) price series. */
  attachTo(series: ISeriesApi<SeriesType>): void {
    if (this.series === series) return;
    this.detach();
    this.series = series;
    series.attachPrimitive(this);
  }

  /** Takes the layer off its series, while the lines are switched off or there are none. */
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

  /** The lines to draw. */
  setLines(lines: readonly BrokerLine[]): void {
    this.shown = lines;
    this.requestUpdate?.();
  }

  /** What is drawn now, for the chart widget's tests (and the order interactions to come). */
  lines(): readonly BrokerLine[] {
    return this.shown;
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  /** Each line's price on the price axis, in its colour. */
  priceAxisViews(): readonly ISeriesPrimitiveAxisView[] {
    const series = this.series;
    if (!series) return [];
    return this.shown.map((line) => ({
      coordinate: () => series.priceToCoordinate(line.price) ?? -1,
      text: () => series.priceFormatter().format(line.price),
      textColor: () => INK,
      backColor: () => line.color,
      visible: () => series.priceToCoordinate(line.price) !== null,
      tickVisible: () => true,
    }));
  }

  private draw(target: CanvasRenderingTarget2D): void {
    const series = this.series;
    if (!series || this.shown.length === 0) return;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      ctx.save();
      ctx.font = FONT;
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      ctx.lineWidth = 1;
      for (const line of this.shown) {
        const at = series.priceToCoordinate(line.price);
        if (at === null) continue;
        const y = Math.round(at) + 0.5;
        ctx.strokeStyle = line.color;
        ctx.setLineDash(line.dashed ? [6, 4] : []);
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(mediaSize.width, y);
        ctx.stroke();
        // The title in a tag on the line, at the right edge by the price axis.
        const width = ctx.measureText(line.title).width + TAG.pad * 2;
        const x = mediaSize.width - TAG.right - width;
        ctx.setLineDash([]);
        ctx.fillStyle = INK;
        ctx.fillRect(x, y - TAG.height / 2, width, TAG.height);
        ctx.strokeRect(x, y - TAG.height / 2, width, TAG.height);
        ctx.fillStyle = line.color;
        ctx.fillText(line.title, mediaSize.width - TAG.right - TAG.pad, y);
      }
      ctx.restore();
    });
  }
}
