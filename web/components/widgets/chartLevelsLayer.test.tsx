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
