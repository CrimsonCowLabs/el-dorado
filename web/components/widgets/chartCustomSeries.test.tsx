import { describe, expect, it } from "vitest";
import type { PaneRendererCustomData, Time } from "lightweight-charts";
import { VOLUME_CANDLE } from "../../lib/chartTypes";
import { VolumeCandlesSeries, type VolumeCandleData } from "./chartCustomSeries";

// #212: the volume candles' renderer on a recording canvas: each bar's wick and body, the body as
// wide as its volume against the bars in view.

type Rect = { x: number; y: number; w: number; h: number; fill: string };
function drawn(bars: VolumeCandleData[], from: number, to: number, barSpacing = 20): Rect[] {
  const series = new VolumeCandlesSeries();
  const data: PaneRendererCustomData<Time, VolumeCandleData> = {
    bars: bars.map((b, i) => ({ x: 10 + i * barSpacing, time: i, originalData: b, barColor: String(b.color) })),
    barSpacing,
    visibleRange: { from, to },
    conflationFactor: 1,
  };
  series.update(data, { ...series.defaultOptions() });
  const rects: Rect[] = [];
  const ctx = {
    fillStyle: "",
    fillRect(x: number, y: number, w: number, h: number) {
      rects.push({ x, y, w, h, fill: String(this.fillStyle) });
    },
  };
  const target = {
    useBitmapCoordinateSpace: (f: (s: unknown) => void) =>
      f({ context: ctx, bitmapSize: { width: 1000, height: 400 }, horizontalPixelRatio: 1, verticalPixelRatio: 1 }),
    useMediaCoordinateSpace: () => {},
  };
  // A price's coordinate is 400 less it, from the top of the pane.
  series.renderer().draw(target as never, (p: number) => (400 - p) as never, true);
  return rects;
}
const candle = (open: number, close: number, volume?: number): VolumeCandleData => ({
  time: 0 as Time,
  open,
  high: Math.max(open, close) + 5,
  low: Math.min(open, close) - 5,
  close,
  volume,
  color: close >= open ? "up" : "down",
});
/** The bodies: every second rect, after each bar's wick. */
const bodies = (rects: Rect[]) => rects.filter((_, i) => i % 2 === 1);

describe("volume candles' renderer", () => {
  it("draws a wick from high to low and a body from open to close, in the bar's colour, centred on the bar", () => {
    const [wick, body] = drawn([candle(100, 120, 10)], 0, 1);
    expect(wick).toEqual({ x: 10, y: 275, w: 1, h: 30, fill: "up" });
    expect(body).toMatchObject({ y: 280, h: 20, fill: "up" });
    expect(body.x + body.w / 2).toBe(10);
  });

  it("widens each body by its volume against the bars in view only, drawing none outside it", () => {
    const bars = [candle(100, 120, 1000), candle(120, 110, 100), candle(110, 130, 200)];
    // 0.9 of the spacing for the most volume, the least at the minimum (0.15 of it), not 0.09.
    expect(bodies(drawn(bars, 0, 3)).map((r) => r.w)).toEqual([18, 3, 3]);
    // The big bar scrolled out: the one with most volume in view now is drawn widest.
    const inView = bodies(drawn(bars, 1, 3));
    expect(inView.map((r) => r.w)).toEqual([9, 18]);
    // Never rounded up past 0.9 of a tight spacing: 2.7 pixels is drawn 2.
    expect(bodies(drawn(bars, 0, 1, 3)).map((r) => r.w)).toEqual([2]);
    expect(inView.map((r) => r.fill)).toEqual(["down", "up"]);
  });

  it("draws every bar at the standard width when none in view has volume", () => {
    expect(bodies(drawn([candle(100, 120, 0), candle(100, 120)], 0, 2)).map((r) => r.w)).toEqual([
      20 * VOLUME_CANDLE.standardShare,
      20 * VOLUME_CANDLE.standardShare,
    ]);
  });

  it("gives the scale the low, the high and, last, the close", () => {
    expect(new VolumeCandlesSeries().priceValueBuilder(candle(100, 120, 1))).toEqual([95, 125, 120]);
  });
});
