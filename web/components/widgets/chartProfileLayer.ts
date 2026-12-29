// The visible-range volume profile (#169, ADR-0028) as a series primitive on the chart's price
// series: a bar of volume for each price row, out from the right edge of the price pane and under
// the price bars, the value area's rows in amber and the others in steel, with the point of control
// as an amber line across the pane. volumeProfile.ts works the profile out; the chart widget sets it
// again whenever the bars in view change, and moves the layer onto a rebuilt price series (attachTo).
import type { IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive, SeriesType, Time } from "lightweight-charts";
import type { VolumeProfile } from "../../lib/volumeProfile";

type Target = Parameters<IPrimitivePaneRenderer["draw"]>[0];

/** How much of the pane's width the row with the most volume reaches across. */
const WIDTH_SHARE = 0.3;
// DESIGN.md's amber and steel, see-through so the bars show over them.
const VALUE_AREA = "rgba(255,176,32,0.32)";
const OUTSIDE = "rgba(157,163,171,0.18)";
const POC = "#ffb020";

export class ProfileLayer implements ISeriesPrimitive<Time> {
  private series: ISeriesApi<SeriesType> | null = null;
  private requestUpdate: (() => void) | null = null;
  private shown: VolumeProfile | null = null;
  private readonly views: readonly IPrimitivePaneView[];

  constructor() {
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

  /** Takes the layer off its series (the profile turned off). */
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

  /** The profile to draw; null draws none. */
  setProfile(profile: VolumeProfile | null): void {
    this.shown = profile;
    this.requestUpdate?.();
  }

  /** The profile drawn now. */
  profile(): VolumeProfile | null {
    return this.shown;
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return this.views;
  }

  private draw(target: Target): void {
    const profile = this.shown;
    const series = this.series;
    if (!profile || !series) return;
    const most = Math.max(...profile.rows.map((r) => r.volume));
    if (!(most > 0)) return;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const reach = mediaSize.width * WIDTH_SHARE;
      profile.rows.forEach((row, i) => {
        const top = series.priceToCoordinate(row.high);
        const bottom = series.priceToCoordinate(row.low);
        if (top === null || bottom === null) return;
        const width = (row.volume / most) * reach;
        // A pixel's gap between rows, so each reads as its own; a row at one price is a pixel high.
        const height = Math.max(1, Math.abs(bottom - top) - 1);
        ctx.fillStyle = i >= profile.valueArea.from && i <= profile.valueArea.to ? VALUE_AREA : OUTSIDE;
        ctx.fillRect(mediaSize.width - width, Math.min(top, bottom), width, height);
      });
      const poc = profile.rows[profile.poc];
      const y = series.priceToCoordinate((poc.low + poc.high) / 2);
      if (y === null) return;
      ctx.strokeStyle = POC;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, Math.round(y) + 0.5);
      ctx.lineTo(mediaSize.width, Math.round(y) + 0.5);
      ctx.stroke();
    });
  }
}
