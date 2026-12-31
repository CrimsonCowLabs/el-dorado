import { describe, expect, it, vi } from "vitest";
import type { ISeriesApi, SeriesType } from "lightweight-charts";
import { LevelsLayer } from "./chartLevelsLayer";

// #194: the levels layer draws a histogram out from the price pane's right edge, under the bars,
// placed by the price series' scale, so it follows the chart as it zooms.

function fakeSeries(scale: { pxPerDollar: number }) {
  return {
    attachPrimitive: vi.fn(),
    detachPrimitive: vi.fn(),
    priceToCoordinate: (price: number) => 500 - scale.pxPerDollar * price,
    priceFormatter: () => ({ format: (p: number) => String(p) }),
  } as unknown as ISeriesApi<SeriesType>;
}

function fakeTarget() {
  const fills: Array<{ style: string; rect: number[] }> = [];
  const ctx = {
    fillStyle: "",
    fillRect: (...rect: number[]) => fills.push({ style: ctx.fillStyle, rect }),
  };
  const target = { useMediaCoordinateSpace: (fn: (scope: unknown) => void) => fn({ context: ctx, mediaSize: { width: 400, height: 500 } }) };
  return { target, fills };
}

describe("LevelsLayer's histograms (#194)", () => {
  it("draws each known value as a see-through bar out from the right edge, and redraws them at the new scale on a zoom", () => {
    const scale = { pxPerDollar: 2 };
    const layer = new LevelsLayer();
    layer.attachTo(fakeSeries(scale));
    layer.setLevels({
      lines: [],
      bands: [],
      histograms: [
        {
          overlay: "options-levels",
          title: "Open interest",
          series: [
            { name: "Calls", color: "#ffb020" },
            { name: "Puts", color: "#9da3ab" },
          ],
          rows: [
            { price: 100, values: [50, 100] },
            { price: 105, values: [null, 25] },
          ],
        },
      ],
      history: [],
    });
    const background = () => {
      const { target, fills } = fakeTarget();
      layer.paneViews()[0].renderer()!.drawBackground!(target as never);
      return fills;
    };
    // Rows 10px apart: 8px high, 4px a series; 100 reaches a quarter of the 400px pane.
    expect(background()).toEqual([
      { style: "#ffb02059", rect: [350, 296, 50, 4] },
      { style: "#9da3ab59", rect: [300, 300, 100, 4] },
      { style: "#9da3ab59", rect: [375, 290, 25, 4] },
    ]);
    scale.pxPerDollar = 1;
    expect(background()[0]).toEqual({ style: "#ffb02059", rect: [350, 398, 50, 2] });
  });
});

describe("LevelsLayer's past days (#195)", () => {
  it("strokes each run of steps as one path behind the live lines, placed by the chart's time scale, a gap between runs", () => {
    const chart = { timeScale: () => ({ logicalToCoordinate: (l: number) => 10 + l * 20 }) };
    const layer = new LevelsLayer(chart as never);
    layer.attachTo(fakeSeries({ pxPerDollar: 2 }));
    const day = (d: string) => Date.parse(`${d}T00:00:00Z`) / 1000;
    layer.setLevels(
      {
        lines: [{ overlay: "options-levels", price: 105, title: "Max pain 105", color: "#e040fb" }],
        bands: [],
        histograms: [],
        history: [{ overlay: "options-levels", color: "#e040fb", points: [{ date: "2027-01-04", price: 100 }, { date: "2027-01-05", price: 102 }, { date: "2027-01-07", price: 101 }] }],
      },
      ["2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07"].map(day)
    );
    const ops: string[] = [];
    const ctx = {
      save: () => {},
      restore: () => {},
      setLineDash: () => {},
      fillText: () => {},
      beginPath: () => ops.push("begin"),
      moveTo: (x: number, y: number) => ops.push(`move ${x},${y}`),
      lineTo: (x: number, y: number) => ops.push(`line ${x},${y}`),
      stroke: () => ops.push(`stroke ${ctx.strokeStyle}`),
      strokeStyle: "",
    };
    const target = { useMediaCoordinateSpace: (fn: (scope: unknown) => void) => fn({ context: ctx, mediaSize: { width: 400, height: 500 } }) };
    layer.paneViews()[0].renderer()!.draw(target as never);
    // Bars at x 10, 30, 50, 70, each 20px wide; 100 is at y 300.
    expect(ops.slice(0, 9)).toEqual([
      "begin",
      "move 0,300",
      "line 20,300",
      "line 20,296",
      "line 40,296",
      "stroke #e040fb8c",
      "begin",
      "move 60,298",
      "line 80,298",
    ]);
    // Then the live line over them.
    expect(ops.slice(9)).toEqual(["stroke #e040fb8c", "begin", "move 0,290.5", "line 400,290.5", "stroke #e040fb"]);
  });
});
