// A Backtest's trades (#205) on a lightweight-charts chart, as a series primitive on its price
// series, like the Chart Overlays' markers (chartOverlayLayer.ts): each fill an arrow at its bar
// and price, pointing up for a buy and down for a sell, the trade's number by its entry, and a
// dashed line from entry to exit coloured by its P&L. An open trade's line runs on to the last bar
// at the price it is marked to, ending in a hollow ring. The trade picked in the report is drawn
// in amber. The chart's own scale places everything, so it follows every pan and zoom.
import type { IChartApi, IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, SeriesType, Time } from "lightweight-charts";
import type { TradeMark } from "../../lib/backtestChart";
import { DOWN, UP } from "../../lib/chartTypes";
import { chartScales } from "./chartDrawingsLayer";

type CanvasRenderingTarget2D = Parameters<IPrimitivePaneRenderer["draw"]>[0];
type Ctx = CanvasRenderingContext2D;

const AMBER = "#ffb020";
const FONT = '600 9px "Public Sans", system-ui, sans-serif';
/** An arrow's height and half its width, and its gap from the fill's price. */
export const ARROW = { height: 8, half: 5, gap: 2 };

export class TradesLayer implements ISeriesPrimitive<Time> {
  private series: ISeriesApi<SeriesType> | null = null;
  private requestUpdate: (() => void) | null = null;
  private marks: readonly TradeMark[] = [];
  /** The last drawn bar, where an open trade's line ends. */
  private last = -1;
  private focused: number | null = null;
  private readonly views: readonly IPrimitivePaneView[];

  constructor(private readonly chart: IChartApi) {
    const renderer: IPrimitivePaneRenderer = { draw: (target) => this.draw(target) };
    // Over the bars, under the Drawings and the crosshair.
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

  /** The trades to mark, placed among the drawn bars, the last of which is `last`; none when switched off. */
  setMarks(marks: readonly TradeMark[], last: number): void {
    this.marks = marks;
    this.last = last;
    this.requestUpdate?.();
  }

  /** The trade picked in the report, drawn in amber. */
  setFocused(id: number | null): void {
    if (this.focused === id) return;
    this.focused = id;
    this.requestUpdate?.();
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  private draw(target: CanvasRenderingTarget2D): void {
    if (this.marks.length === 0 || !this.series) return;
    const scales = chartScales(this.chart, this.series);
    if (!scales) return;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const at = (logical: number | null, price: number) => {
        if (logical === null) return null;
        const x = scales.xOf(logical);
        const y = scales.yOf(price);
        return x === null || y === null ? null : { x, y };
      };
      const onScreen = (x: number) => x >= -50 && x <= mediaSize.width + 50;
      ctx.save();
      ctx.font = FONT;
      ctx.textAlign = "center";
      // The picked one last, over the others.
      const marks = [...this.marks].sort((a, b) => Number(a.trade.id === this.focused) - Number(b.trade.id === this.focused));
      for (const { trade, entry, exit } of marks) {
        const focused = trade.id === this.focused;
        const buyIn = trade.side === "long";
        const inAt = at(entry, trade.entryPrice);
        const outAt = at(exit ?? (trade.open && entry !== null ? this.last : null), trade.exitPrice);
        if (inAt && outAt && (onScreen(inAt.x) || onScreen(outAt.x) || (inAt.x < 0 && outAt.x > mediaSize.width))) {
          ctx.beginPath();
          ctx.setLineDash(focused ? [] : [4, 3]);
          ctx.lineWidth = focused ? 2 : 1;
          ctx.strokeStyle = focused ? AMBER : trade.open ? AMBER : trade.pnl > 0 ? UP : DOWN;
          ctx.globalAlpha = focused ? 1 : 0.7;
          ctx.moveTo(inAt.x, inAt.y);
          ctx.lineTo(outAt.x, outAt.y);
          ctx.stroke();
          ctx.globalAlpha = 1;
          ctx.setLineDash([]);
        }
        if (inAt && onScreen(inAt.x)) {
          arrow(ctx, inAt, buyIn, focused);
          ctx.fillStyle = focused ? AMBER : buyIn ? UP : DOWN;
          ctx.textBaseline = buyIn ? "top" : "bottom";
          const off = ARROW.gap + ARROW.height + 2;
          ctx.fillText(String(trade.id), inAt.x, buyIn ? inAt.y + off : inAt.y - off);
        }
        if (outAt && onScreen(outAt.x)) {
          if (trade.open) {
            ctx.beginPath();
            ctx.arc(outAt.x, outAt.y, 3.5, 0, Math.PI * 2);
            ctx.lineWidth = 1.5;
            ctx.strokeStyle = AMBER;
            ctx.stroke();
          } else {
            arrow(ctx, outAt, !buyIn, focused);
          }
        }
      }
      ctx.restore();
    });
  }
}

/** A fill's arrow at its price: a buy's under it pointing up, a sell's over it pointing down. */
function arrow(ctx: Ctx, at: { x: number; y: number }, buy: boolean, focused: boolean): void {
  const { height, half, gap } = ARROW;
  const tip = buy ? at.y + gap : at.y - gap;
  const base = buy ? tip + height : tip - height;
  ctx.beginPath();
  ctx.moveTo(at.x, tip);
  ctx.lineTo(at.x - half, base);
  ctx.lineTo(at.x + half, base);
  ctx.closePath();
  ctx.fillStyle = buy ? UP : DOWN;
  ctx.fill();
  if (focused) {
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = AMBER;
    ctx.stroke();
  }
}
