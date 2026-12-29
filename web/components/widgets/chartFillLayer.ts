// An Indicator's fill (#163), such as Ichimoku's cloud or a channel's band, as a series primitive
// on the line it is drawn from: lightweight-charts has no fill between two lines of its own. It
// shades between the two outputs' values at each time they both have one (chartFill.ts works out
// the areas), on that line's price scale, under the lines, so it follows every pan and zoom.
import type { IChartApi, IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, SeriesType, Time } from "lightweight-charts";
import { fillAreas, type FillPoint } from "../../lib/chartFill";

/** How strongly a fill is shaded with its colour. */
const FILL_ALPHA = "33"; // 0x33 / 255, 20%

/** What a fill shades: both outputs' values at each time, in time order. */
export type FillData = { times: readonly number[]; from: ReadonlyMap<number, number>; to: ReadonlyMap<number, number> };

export class FillLayer implements ISeriesPrimitive<Time> {
  private series: ISeriesApi<SeriesType> | null = null;
  private requestUpdate: (() => void) | null = null;
  private data: FillData = { times: [], from: new Map(), to: new Map() };
  private readonly views: readonly IPrimitivePaneView[];

  constructor(
    private readonly chart: IChartApi,
    private readonly colors: { color: string; negativeColor: string }
  ) {
    const renderer: IPrimitivePaneRenderer = { draw: () => {}, drawBackground: (target) => this.draw(target) };
    this.views = [{ renderer: () => renderer, zOrder: () => "bottom" }];
  }

  attached(param: { series: ISeriesApi<SeriesType>; requestUpdate: () => void }): void {
    this.series = param.series;
    this.requestUpdate = param.requestUpdate;
  }

  detached(): void {
    this.series = null;
    this.requestUpdate = null;
  }

  setData(data: FillData): void {
    this.data = data;
    this.requestUpdate?.();
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  private draw(target: Parameters<IPrimitivePaneRenderer["draw"]>[0]): void {
    const series = this.series;
    if (!series) return;
    const scale = this.chart.timeScale();
    const points = this.data.times.map((t): FillPoint | null => {
      const from = this.data.from.get(t);
      const to = this.data.to.get(t);
      if (from === undefined || to === undefined) return null;
      const x = scale.timeToCoordinate(t as Time);
      const yFrom = series.priceToCoordinate(from);
      const yTo = series.priceToCoordinate(to);
      if (x === null || yFrom === null || yTo === null) return null;
      return { x, from, to, yFrom, yTo };
    });
    const areas = fillAreas(points);
    if (areas.length === 0) return;
    target.useMediaCoordinateSpace(({ context: ctx }) => {
      for (const area of areas) {
        ctx.fillStyle = (area.above ? this.colors.color : this.colors.negativeColor) + FILL_ALPHA;
        ctx.beginPath();
        ctx.moveTo(area.points[0].x, area.points[0].y);
        for (const pt of area.points.slice(1)) ctx.lineTo(pt.x, pt.y);
        ctx.closePath();
        ctx.fill();
      }
    });
  }
}
