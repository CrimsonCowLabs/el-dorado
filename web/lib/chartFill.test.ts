import { describe, expect, it } from "vitest";
import { fillAreas, type FillPoint } from "./chartFill";

// #163: the areas a fill between two of an Indicator's outputs shades, such as Ichimoku's cloud,
// split where the two cross so each side takes its own colour.

const p = (x: number, from: number, to: number): FillPoint => ({ x, from, to, yFrom: -from, yTo: -to });

describe("fillAreas", () => {
  it("is one area along the from line and back along the to line while from stays above", () => {
    expect(fillAreas([p(0, 3, 1), p(10, 4, 2), p(20, 5, 1)])).toEqual([
      { above: true, points: [{ x: 0, y: -3 }, { x: 10, y: -4 }, { x: 20, y: -5 }, { x: 20, y: -1 }, { x: 10, y: -2 }, { x: 0, y: -1 }] },
    ]);
  });

  it("splits where the two cross, each side its own area", () => {
    // from - to goes 2 -> -2, so they cross halfway, at x 5 and value 2.
    const areas = fillAreas([p(0, 3, 1), p(10, 1, 3)]);
    expect(areas).toEqual([
      { above: true, points: [{ x: 0, y: -3 }, { x: 5, y: -2 }, { x: 5, y: -2 }, { x: 0, y: -1 }] },
      { above: false, points: [{ x: 5, y: -2 }, { x: 10, y: -1 }, { x: 10, y: -3 }, { x: 5, y: -2 }] },
    ]);
  });

  it("breaks where either has no value, and leaves out a lone point", () => {
    const areas = fillAreas([p(0, 3, 1), p(10, 3, 1), null, p(30, 3, 1), null, p(50, 3, 1), p(60, 3, 1)]);
    expect(areas.map((a) => a.points.map((pt) => pt.x))).toEqual([
      [0, 10, 10, 0],
      [50, 60, 60, 50],
    ]);
  });

  it("counts lines that touch as above", () => {
    expect(fillAreas([p(0, 2, 2), p(10, 3, 1)]).map((a) => a.above)).toEqual([true]);
  });
});
