import { describe, expect, it } from "vitest";
import type { Candle } from "./api";
import {
  drawingShapes,
  hitTest,
  magnetSnap,
  moveDrawing,
  moveHandle,
  projection,
  screenPoints,
  timeIndex,
  type ChartScales,
  type ScreenPoint,
  type Shape,
} from "./drawingGeometry";
import { newDrawing, type Drawing, type DrawingTool } from "./drawings";

// #160: a Drawing's points are times and prices, placed among whatever bars a chart draws.

const HOUR = 3_600;
const DAY = 86_400;
const T0 = 1_765_375_200; // 2025-12-10 14:00 UTC
const hourly = Array.from({ length: 24 }, (_, i) => T0 + i * HOUR);

describe("timeIndex", () => {
  it("puts a bar's own time at its index and a time between bars between them", () => {
    const index = timeIndex(hourly);
    expect(index.toLogical(hourly[5])).toBe(5);
    expect(index.toLogical(hourly[5] + HOUR / 4)).toBeCloseTo(5.25);
    expect(index.toTime(5.25)).toBeCloseTo(hourly[5] + HOUR / 4);
  });

  it("carries on past the first and last bars at the bars' usual spacing, not a weekend's", () => {
    // Daily bars with a weekend gap in the middle.
    const days = [0, 1, 2, 5, 6, 7, 8].map((d) => T0 + d * DAY);
    const index = timeIndex(days);
    expect(index.toLogical(days[6] + 2 * DAY)).toBeCloseTo(8);
    expect(index.toLogical(days[0] - DAY)).toBeCloseTo(-1);
    expect(index.toTime(8)).toBeCloseTo(days[6] + 2 * DAY);
    expect(index.toTime(-1)).toBeCloseTo(days[0] - DAY);
  });

  it("turns a time to an index and back to the same time anywhere", () => {
    const index = timeIndex(hourly);
    for (const t of [T0 - 3 * DAY, T0 + 7_777, T0 + 30 * HOUR]) {
      expect(index.toTime(index.toLogical(t)!)).toBeCloseTo(t);
    }
  });

  it("has no index with no bars", () => {
    expect(timeIndex([]).toLogical(T0)).toBeNull();
  });
});

/** A pane 1000 by 400: bar i's centre at x = 10 + 20i, price p at y = 400 - 2p. */
const scales: ChartScales = {
  xOf: (l) => 10 + 20 * l,
  logicalOf: (x) => (x - 10) / 20,
  yOf: (p) => 400 - 2 * p,
  priceOf: (y) => (400 - y) / 2,
};
const size = { width: 1000, height: 400 };

describe("a trend line across Bar Intervals", () => {
  it("drawn on 1h sits at the same prices and times among 5m and 1D bars", () => {
    const trend = newDrawing("AAPL", "trend", [
      { time: hourly[2], price: 100 },
      { time: hourly[10], price: 120 },
    ]);
    const fiveMinute = Array.from({ length: 24 * 12 }, (_, i) => T0 + i * 300);
    const daily = [-3, -2, -1, 0, 1, 2].map((d) => T0 - 14 * HOUR + d * DAY);

    for (const times of [hourly, fiveMinute, daily]) {
      const proj = projection(timeIndex(times), scales);
      const back = screenPoints(trend, proj)!.map((s) => proj.fromScreen(s)!);
      back.forEach((p, i) => {
        expect(p.time).toBeCloseTo(trend.points[i].time);
        expect(p.price).toBeCloseTo(trend.points[i].price);
      });
    }
    // On 5m the 1h points fall on the 5m bars of the same times.
    const on5m = screenPoints(trend, projection(timeIndex(fiveMinute), scales))!;
    expect(on5m[0].x).toBeCloseTo(scales.xOf(2 * 12)!);
    expect(on5m[1].x).toBeCloseTo(scales.xOf(10 * 12)!);
  });
});

describe("drawingShapes", () => {
  const a = { x: 100, y: 200 };
  const b = { x: 200, y: 100 };
  const shapes = (tool: DrawingTool, pts: ScreenPoint[]) =>
    drawingShapes(newDrawing("AAPL", tool, pts.map(() => ({ time: T0, price: 1 }))), pts, size);

  it("a trend line runs between its points", () => {
    expect(shapes("trend", [a, b])).toEqual([{ kind: "line", a, b }]);
  });

  it("a ray runs from its first point through its second and off the pane", () => {
    const [ray] = shapes("ray", [a, b]);
    expect(ray.a).toEqual(a);
    expect(ray.b.x).toBeGreaterThan(size.width);
    expect(ray.b.y).toBeLessThan(0);
  });

  it("an extended line runs off the pane both ways", () => {
    const [line] = shapes("extended", [a, b]);
    expect(line.a.x).toBeLessThan(0);
    expect(line.b.x).toBeGreaterThan(size.width);
  });

  it("horizontal and vertical lines cross the pane, a horizontal ray only to the right", () => {
    expect(shapes("hline", [a])).toEqual([{ kind: "line", a: { x: 0, y: 200 }, b: { x: 1000, y: 200 } }]);
    expect(shapes("hray", [a])).toEqual([{ kind: "line", a, b: { x: 1000, y: 200 } }]);
    expect(shapes("vline", [a])).toEqual([{ kind: "line", a: { x: 100, y: 0 }, b: { x: 100, y: 400 } }]);
  });
});

describe("hitTest", () => {
  const lower = newDrawing("AAPL", "trend", [{ time: 0, price: 0 }, { time: 0, price: 0 }]);
  const upper = newDrawing("AAPL", "hline", [{ time: 0, price: 0 }]);
  const placed = new Map<string, { points: ScreenPoint[]; shapes: Shape[] }>([
    [lower.id, { points: [{ x: 100, y: 100 }, { x: 300, y: 100 }], shapes: [{ kind: "line", a: { x: 100, y: 100 }, b: { x: 300, y: 100 } }] }],
    [upper.id, { points: [{ x: 500, y: 103 }], shapes: [{ kind: "line", a: { x: 0, y: 103 }, b: { x: 1000, y: 103 } }] }],
  ]);

  it("finds the topmost Drawing's body near the pointer", () => {
    expect(hitTest([lower, upper], placed, { x: 200, y: 101 }, 6)).toEqual({ id: upper.id, handle: null });
    expect(hitTest([lower, upper], placed, { x: 200, y: 120 }, 6)).toBeNull();
  });

  it("prefers a handle to a body", () => {
    expect(hitTest([upper, lower], placed, { x: 299, y: 102 }, 6)).toEqual({ id: lower.id, handle: 1 });
  });

  it("never hits a hidden Drawing", () => {
    expect(hitTest([lower, { ...upper, hidden: true }], placed, { x: 200, y: 101 }, 6)).toEqual({ id: lower.id, handle: null });
  });

  it("reaches further for a finger", () => {
    expect(hitTest([lower], placed, { x: 200, y: 112 }, 6)).toBeNull();
    expect(hitTest([lower], placed, { x: 200, y: 112 }, 14)).toEqual({ id: lower.id, handle: null });
  });
});

describe("magnetSnap", () => {
  const bars: Candle[] = hourly.slice(0, 4).map((time, i) => ({ time, open: 10 + i, high: 15 + i, low: 8 + i, close: 12 + i, volume: 1 }));
  const index = timeIndex(bars.map((b) => b.time));

  it("snaps to the nearest bar's nearest open, high, low or close", () => {
    expect(magnetSnap({ time: hourly[1] + 0.4 * HOUR, price: 16.6 }, bars, index)).toEqual({ time: hourly[1], price: 16 });
    expect(magnetSnap({ time: hourly[2] + 0.6 * HOUR, price: 10.2 }, bars, index)).toEqual({ time: hourly[3], price: 11 });
  });

  it("leaves a point off the bars where it is", () => {
    const off = { time: hourly[3] + 5 * HOUR, price: 20 };
    expect(magnetSnap(off, bars, index)).toEqual(off);
  });
});

describe("moving a Drawing", () => {
  const index = timeIndex(hourly);
  const trend: Drawing = newDrawing("AAPL", "trend", [
    { time: hourly[2], price: 100 },
    { time: hourly[6], price: 110 },
  ]);

  it("moves every point by the same bars and price", () => {
    const moved = moveDrawing(trend, { time: hourly[3], price: 105 }, { time: hourly[5], price: 101 }, index);
    expect(moved.points).toEqual([
      { time: hourly[4], price: 96 },
      { time: hourly[8], price: 106 },
    ]);
    expect(moved.id).toBe(trend.id);
  });

  it("moves one handle, a horizontal line's only in price and a vertical line's only in time", () => {
    const to = { time: hourly[9], price: 90 };
    expect(moveHandle(trend, 1, to).points).toEqual([trend.points[0], to]);
    const h = newDrawing("AAPL", "hline", [{ time: hourly[1], price: 50 }]);
    expect(moveHandle(h, 0, to).points).toEqual([{ time: hourly[1], price: 90 }]);
    const v = newDrawing("AAPL", "vline", [{ time: hourly[1], price: 50 }]);
    expect(moveHandle(v, 0, to).points).toEqual([{ time: hourly[9], price: 50 }]);
  });
});
