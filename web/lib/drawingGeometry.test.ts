import { describe, expect, it } from "vitest";
import type { Candle } from "./api";
import {
  drawingShapes,
  fibLevelPrices,
  formatSpan,
  hitTest,
  labelBox,
  measureOf,
  placeDrawings,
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
  // The line tools draw only lines.
  const shapes = (tool: DrawingTool, pts: ScreenPoint[]) =>
    drawingShapes(newDrawing("AAPL", tool, pts.map(() => ({ time: T0, price: 1 }))), pts, size) as Extract<Shape, { kind: "line" }>[];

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

// #161: the rest of the first set.

describe("a rectangle", () => {
  const rect = newDrawing("AAPL", "rect", [{ time: hourly[2], price: 150 }, { time: hourly[7], price: 120 }]);
  const proj = projection(timeIndex(hourly), scales);

  it("fills between its corners, edged by four lines", () => {
    const { shapes } = placeDrawings([rect], proj, size).get(rect.id)!;
    expect(shapes[0]).toEqual({ kind: "area", points: [{ x: 50, y: 100 }, { x: 150, y: 100 }, { x: 150, y: 160 }, { x: 50, y: 160 }] });
    expect(shapes.filter((s) => s.kind === "line")).toHaveLength(4);
  });

  it("is hit inside as well as on its edge, and by a corner's handle", () => {
    const placed = placeDrawings([rect], proj, size);
    expect(hitTest([rect], placed, { x: 100, y: 130 }, 6)).toEqual({ id: rect.id, handle: null });
    expect(hitTest([rect], placed, { x: 151, y: 161 }, 6)).toEqual({ id: rect.id, handle: 1 });
    expect(hitTest([rect], placed, { x: 300, y: 130 }, 6)).toBeNull();
  });
});

describe("a Fib retracement", () => {
  const fib = newDrawing("AAPL", "fib", [{ time: hourly[2], price: 100 }, { time: hourly[12], price: 200 }]);
  const index = timeIndex(hourly);
  const proj = projection(index, scales);

  it("puts level 1 at its first anchor, 0 at its second and each other level between, at its ratio", () => {
    const levels = fibLevelPrices(fib);
    expect(levels.find((l) => l.ratio === 1)!.price).toBe(100);
    expect(levels.find((l) => l.ratio === 0)!.price).toBe(200);
    expect(levels.find((l) => l.ratio === 0.618)!.price).toBeCloseTo(138.2);
    expect(levels.find((l) => l.ratio === 1.618)!.price).toBeCloseTo(38.2);
  });

  it("keeps its levels at the right prices when an anchor moves, or it moves whole", () => {
    const moved = moveHandle(fib, 0, { time: hourly[2], price: 150 });
    expect(fibLevelPrices(moved).find((l) => l.ratio === 0.5)!.price).toBeCloseTo(175);
    const whole = moveDrawing(fib, { time: hourly[5], price: 120 }, { time: hourly[6], price: 130 }, index);
    expect(fibLevelPrices(whole).find((l) => l.ratio === 0.5)!.price).toBeCloseTo(160);
  });

  it("draws a labelled line at each level that is on, between its anchors, and none for one that is off", () => {
    const edited = { ...fib, options: { levels: [{ ratio: 0.5, on: true }, { ratio: 0.705, on: true }, { ratio: 1, on: false }] } };
    const { shapes } = placeDrawings([edited], proj, size).get(fib.id)!;
    const levels = shapes.filter((s) => s.kind === "line" && s.dash === undefined);
    expect(levels).toEqual([
      { kind: "line", a: { x: 50, y: 400 - 2 * 150 }, b: { x: 250, y: 400 - 2 * 150 } },
      { kind: "line", a: { x: 50, y: expect.closeTo(400 - 2 * 129.5) }, b: { x: 250, y: expect.closeTo(400 - 2 * 129.5) } },
    ]);
    const labels = shapes.flatMap((s) => (s.kind === "label" ? s.lines : []));
    expect(labels).toEqual(["0.5 (150.00)", "0.705 (129.50)"]);
    // The anchors are joined by a dashed line.
    expect(shapes.some((s) => s.kind === "line" && s.dash === "dashed")).toBe(true);
  });
});

describe("a parallel channel", () => {
  const index = timeIndex(hourly);
  const proj = projection(index, scales);
  // Its line from bar 2 at 100 to bar 10 at 116 (2 a bar), and the parallel through bar 6 at 120.
  const channel = newDrawing("AAPL", "channel", [
    { time: hourly[2], price: 100 },
    { time: hourly[10], price: 116 },
    { time: hourly[6], price: 120 },
  ]);

  it("draws its line, the parallel through its third point, the middle dashed and the band between filled", () => {
    const { shapes } = placeDrawings([channel], proj, size).get(channel.id)!;
    const offset = -2 * 12; // 12 above the line at bar 6, which is at 108.
    const a = { x: 50, y: 200 };
    const b = { x: 210, y: 168 };
    expect(shapes).toEqual([
      { kind: "area", points: [a, b, { x: 210, y: 168 + offset }, { x: 50, y: 200 + offset }] },
      { kind: "line", a, b },
      { kind: "line", a: { x: 50, y: 200 + offset }, b: { x: 210, y: 168 + offset } },
      { kind: "line", a: { x: 50, y: 200 + offset / 2 }, b: { x: 210, y: 168 + offset / 2 }, dash: "dashed" },
    ]);
  });

  it("keeps its width when one end of its line moves, and changes it by the third point's handle", () => {
    const moved = moveHandle(channel, 1, { time: hourly[10], price: 132 }, index);
    // The line now rises 4 a bar, so at bar 6 it is at 116, and the parallel stays 12 above.
    expect(moved.points[2]).toEqual({ time: hourly[6], price: 128 });
    expect(moveHandle(channel, 2, { time: hourly[4], price: 90 }, index).points[2]).toEqual({ time: hourly[4], price: 90 });
  });

  it("is hit inside its band", () => {
    const placed = placeDrawings([channel], proj, size);
    expect(hitTest([channel], placed, { x: 130, y: 175 }, 6)).toEqual({ id: channel.id, handle: null });
  });
});

describe("a text", () => {
  const text = { ...newDrawing("AAPL", "text", [{ time: hourly[5], price: 150 }]), options: { text: "Gap fill\nhere", size: 20 } };
  const proj = projection(timeIndex(hourly), scales);

  it("writes its words from its point down, a line each, at its size", () => {
    const { shapes } = placeDrawings([text], proj, size).get(text.id)!;
    expect(shapes).toEqual([{ kind: "label", at: { x: 110, y: 100 }, lines: ["Gap fill", "here"], size: 20, align: "left", box: false }]);
  });

  it("is hit over its words", () => {
    const placed = placeDrawings([text], proj, size);
    const box = labelBox(placed.get(text.id)!.shapes[0] as Extract<Shape, { kind: "label" }>);
    expect(box.h).toBeGreaterThan(40);
    expect(hitTest([text], placed, { x: 140, y: 130 }, 6)).toEqual({ id: text.id, handle: null });
    expect(hitTest([text], placed, { x: 140, y: 200 }, 6)).toBeNull();
  });
});

describe("a measure", () => {
  // Hourly bars with the night between 22:00 and 14:00 left out, as a stock's would be.
  const session = [...Array.from({ length: 8 }, (_, i) => T0 + i * HOUR), ...Array.from({ length: 8 }, (_, i) => T0 + DAY + i * HOUR)];
  const index = timeIndex(session);
  const measure = newDrawing("AAPL", "measure", [{ time: session[3], price: 100 }, { time: session[12], price: 105 }]);

  it("counts the bars it spans, not the hours, and gives the change, the percent and the time between", () => {
    expect(measureOf(measure, index)).toEqual({ change: 5, percent: expect.closeTo(5), bars: 9, seconds: DAY + 1 * HOUR });
    const down = { ...measure, points: [measure.points[1], { time: session[10], price: 84 }] };
    expect(measureOf(down, index)).toEqual({ change: -21, percent: expect.closeTo(-20), bars: -2, seconds: -2 * HOUR });
  });

  it("labels its numbers under its box", () => {
    const { shapes } = placeDrawings([measure], projection(index, scales), size).get(measure.id)!;
    const label = shapes.find((s) => s.kind === "label")!;
    expect(label).toMatchObject({ lines: ["+5.00 (+5.00%)", "9 bars, 1d 1h"], align: "center", box: true });
  });

  it("writes a time span in days, hours and minutes", () => {
    expect(formatSpan(45 * 60)).toBe("45m");
    expect(formatSpan(5 * HOUR + 30 * 60)).toBe("5h 30m");
    expect(formatSpan(3 * DAY)).toBe("3d");
    expect(formatSpan(-(DAY + 2 * HOUR))).toBe("-1d 2h");
  });
});
