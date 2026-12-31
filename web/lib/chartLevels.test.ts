import { describe, expect, it } from "vitest";
import { drawnLevels, histogramBars, mergeLevels, type DrawnHistogram } from "./chartLevels";
import type { ChartOverlayLevels } from "./chartOverlaysApi";

// #192: what a levels Chart Overlay, such as the Options Levels, draws.

const info = { key: "options-levels", color: "#26c6da" };
const levels: ChartOverlayLevels = {
  lines: [{ part: "max-pain", price: 185, title: "Max pain 185", color: "#e040fb" }],
  bands: [{ part: "implied-move", halfWidth: 5.5, title: "Implied move ±5.50" }],
  histograms: [
    {
      part: "open-interest",
      title: "Open interest 2027-01-15",
      series: [
        { name: "Calls", color: "#ffb020" },
        { name: "Puts", color: "#9da3ab" },
      ],
      rows: [{ price: 185, values: [1200, null] }],
    },
  ],
  choices: [],
  notes: [{ part: "max-pain", text: "Max pain counts 2 contracts as none open." }, { text: "From Nasdaq" }],
};

describe("drawnLevels", () => {
  it("draws each line at its price, each band about the last close and each histogram, in the Overlay's colour unless the level has its own", () => {
    expect(drawnLevels(info, levels, [], 190)).toEqual({
      notes: ["Max pain counts 2 contracts as none open.", "From Nasdaq"],
      lines: [{ overlay: "options-levels", price: 185, title: "Max pain 185", color: "#e040fb" }],
      bands: [{ overlay: "options-levels", from: 184.5, to: 195.5, title: "Implied move ±5.50", color: "#26c6da" }],
      histograms: [
        {
          overlay: "options-levels",
          title: "Open interest 2027-01-15",
          series: [
            { name: "Calls", color: "#ffb020" },
            { name: "Puts", color: "#9da3ab" },
          ],
          rows: [{ price: 185, values: [1200, null] }],
        },
      ],
    });
  });

  it("leaves out the parts switched off", () => {
    expect(drawnLevels(info, levels, ["max-pain"], 190)).toMatchObject({ lines: [], notes: ["From Nasdaq"] });
    expect(drawnLevels(info, levels, ["implied-move"], 190).bands).toEqual([]);
    expect(drawnLevels(info, levels, ["open-interest"], 190).histograms).toEqual([]);
  });

  it("shows a note naming several parts while any of them is on (#193)", () => {
    const gamma: ChartOverlayLevels = { ...levels, notes: [{ part: ["call-wall", "put-wall"], text: "Gamma exposure sums 3 expiries." }] };
    expect(drawnLevels(info, gamma, ["call-wall"], 190).notes).toEqual(["Gamma exposure sums 3 expiries."]);
    expect(drawnLevels(info, gamma, ["call-wall", "put-wall"], 190).notes).toEqual([]);
  });

  it("draws no band with no last close to draw it about", () => {
    expect(drawnLevels(info, levels, [], null)).toMatchObject({ lines: [{ price: 185 }], bands: [], histograms: [{ title: "Open interest 2027-01-15" }] });
  });
});

describe("mergeLevels", () => {
  it("puts every Overlay's levels together, in order", () => {
    const a = drawnLevels(info, levels, [], 190);
    const b = drawnLevels({ key: "example:pivots", color: "#ffffff" }, { ...levels, bands: [] }, [], 190);
    expect(mergeLevels([a, b]).lines.map((l) => l.overlay)).toEqual(["options-levels", "example:pivots"]);
    expect(mergeLevels([a, b]).histograms.map((h) => h.overlay)).toEqual(["options-levels", "example:pivots"]);
  });
});

describe("histogramBars (#194)", () => {
  const histogram: DrawnHistogram = {
    overlay: "options-levels",
    title: "Open interest",
    series: [
      { name: "Calls", color: "#ffb020" },
      { name: "Puts", color: "#9da3ab" },
    ],
    rows: [
      { price: 100, values: [500, 1000] },
      { price: 105, values: [250, null] },
      { price: 110, values: [0, 100] },
    ],
  };
  // 2px a dollar, 110 at the top: 100 at y 220, 105 at 210, 110 at 200.
  const y = (price: number) => 420 - 2 * price;

  it("draws each row's bars out from the right edge, against the largest value, calls above puts across the row", () => {
    // Rows 10px apart, so each row is 8px high, 4px a series; the largest, 1000, reaches 250px (a quarter of 1000px).
    expect(histogramBars(histogram, y, 1000)).toEqual([
      { x: 875, y: 216, width: 125, height: 4, color: "#ffb020" },
      { x: 750, y: 220, width: 250, height: 4, color: "#9da3ab" },
      { x: 937.5, y: 206, width: 62.5, height: 4, color: "#ffb020" },
      { x: 975, y: 200, width: 25, height: 4, color: "#9da3ab" },
    ]);
  });

  it("follows the price scale: zoomed in, the same rows are further apart and taller", () => {
    const zoomed = histogramBars(histogram, (price) => 840 - 4 * price, 1000);
    expect(zoomed[0]).toEqual({ x: 875, y: 432, width: 125, height: 8, color: "#ffb020" });
  });

  it("draws no bar where a value isn't known, and nothing when nothing is open or a row is off the scale", () => {
    expect(histogramBars({ ...histogram, rows: [{ price: 100, values: [0, null] }] }, y, 1000)).toEqual([]);
    expect(histogramBars(histogram, () => null, 1000)).toEqual([]);
  });

  it("keeps a lone row, or rows crowded together, a few pixels high", () => {
    const lone = histogramBars({ ...histogram, rows: [{ price: 100, values: [5, 5] }] }, y, 1000);
    expect(lone.map((b) => b.height)).toEqual([6, 6]);
    const crowded = histogramBars(histogram, (price) => 1000 - 0.1 * price, 1000);
    expect(crowded.every((b) => b.height === 1)).toBe(true);
  });
});
