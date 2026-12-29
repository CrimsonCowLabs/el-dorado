import { describe, expect, it } from "vitest";
import type { LayoutItem, WidgetInstance } from "../store/terminal";
import { gridRowsFor, tileCharts } from "./chartTiling";

const widgets: WidgetInstance[] = [
  { id: "w-news", type: "news", link: "amber" },
  { id: "w-chart-b", type: "chart", link: "amber" },
  { id: "w-chart-a", type: "chart", link: "blue" },
];
const layout: LayoutItem[] = [
  { i: "w-news", x: 0, y: 12, w: 7, h: 7 },
  { i: "w-chart-b", x: 7, y: 0, w: 5, h: 12 },
  { i: "w-chart-a", x: 0, y: 0, w: 7, h: 12 },
];
const newChart = (n: number): WidgetInstance => ({ id: `w-new-${n}`, type: "chart", link: "amber" });

describe("tileCharts", () => {
  it("tiles 4 charts two by two over the rows, the ones there first in reading order, then new ones", () => {
    const out = tileCharts({ widgets, layout }, 4, 24, newChart);
    expect(out.widgets.map((w) => w.id)).toEqual(["w-news", "w-chart-b", "w-chart-a", "w-new-0", "w-new-1"]);
    expect(out.layout).toEqual([
      { i: "w-chart-a", x: 0, y: 0, w: 6, h: 12 },
      { i: "w-chart-b", x: 6, y: 0, w: 6, h: 12 },
      { i: "w-new-0", x: 0, y: 12, w: 6, h: 12 },
      { i: "w-new-1", x: 6, y: 12, w: 6, h: 12 },
      // The rest keep their place and size, under the tiles.
      { i: "w-news", x: 0, y: 36, w: 7, h: 7 },
    ]);
  });

  it("tiles 2 side by side at full height, and 6 three across", () => {
    expect(tileCharts({ widgets, layout }, 2, 20, newChart).layout.slice(0, 2)).toEqual([
      { i: "w-chart-a", x: 0, y: 0, w: 6, h: 20 },
      { i: "w-chart-b", x: 6, y: 0, w: 6, h: 20 },
    ]);
    const six = tileCharts({ widgets, layout }, 6, 20, newChart).layout;
    expect(six.slice(0, 6).map(({ x, y, w, h }) => [x, y, w, h])).toEqual([
      [0, 0, 4, 10], [4, 0, 4, 10], [8, 0, 4, 10],
      [0, 10, 4, 10], [4, 10, 4, 10], [8, 10, 4, 10],
    ]);
  });

  it("leaves a chart beyond the preset's count below the tiles, and never makes tiles too short", () => {
    const four = tileCharts({ widgets, layout }, 4, 24, newChart);
    const two = tileCharts(four, 2, 10, newChart);
    expect(two.widgets).toHaveLength(5);
    expect(two.layout).toEqual([
      { i: "w-chart-a", x: 0, y: 0, w: 6, h: 10 },
      { i: "w-chart-b", x: 6, y: 0, w: 6, h: 10 },
      { i: "w-new-0", x: 0, y: 22, w: 6, h: 12 },
      { i: "w-new-1", x: 6, y: 22, w: 6, h: 12 },
      { i: "w-news", x: 0, y: 46, w: 7, h: 7 },
    ]);
    expect(tileCharts(two, 4, 10, newChart).layout.find((l) => l.i === "w-chart-a")).toMatchObject({ h: 8 });
  });
});

describe("gridRowsFor", () => {
  it("counts the grid rows that fit a height", () => {
    expect(gridRowsFor(34 * 20 + 4)).toBe(20);
    expect(gridRowsFor(34 * 20 + 3)).toBe(19);
  });
});
