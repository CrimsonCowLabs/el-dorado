import { describe, expect, it } from "vitest";
import { drawnLevels, histogramBars, historySteps, mergeLevels, type DrawnHistogram, type DrawnHistory } from "./chartLevels";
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
  history: [
    { part: "max-pain", color: "#e040fb", points: [{ date: "2027-01-04", price: 180 }] },
    { part: "implied-move", points: [{ date: "2027-01-04", price: 186 }] },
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
      history: [
        { overlay: "options-levels", color: "#e040fb", points: [{ date: "2027-01-04", price: 180 }] },
        { overlay: "options-levels", color: "#26c6da", points: [{ date: "2027-01-04", price: 186 }] },
      ],
    });
  });

  it("leaves out the parts switched off", () => {
    expect(drawnLevels(info, levels, ["max-pain"], 190)).toMatchObject({ lines: [], notes: ["From Nasdaq"] });
    expect(drawnLevels(info, levels, ["implied-move"], 190).bands).toEqual([]);
    expect(drawnLevels(info, levels, ["open-interest"], 190).histograms).toEqual([]);
    // A part's past days switch with it (#195).
    expect(drawnLevels(info, levels, ["max-pain"], 190).history.map((h) => h.color)).toEqual(["#26c6da"]);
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

describe("historySteps (#195)", () => {
  const line = (points: DrawnHistory["points"]): DrawnHistory => ({ overlay: "options-levels", color: "#e040fb", points });
  const utc = (day: string) => Date.parse(`${day}T00:00:00Z`) / 1000;
  // Daily bars: Monday 4 January to Friday 8 January 2027.
  const daily = ["2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08"].map(utc);

  it("holds each day's price across its own daily bar, stepping to the next day's, a day without one a gap", () => {
    const steps = historySteps([line([{ date: "2027-01-04", price: 100 }, { date: "2027-01-05", price: 102 }, { date: "2027-01-07", price: 101 }])], daily);
    expect(steps).toEqual([
      {
        color: "#e040fb",
        runs: [
          [
            { from: -0.5, to: 0.5, price: 100 },
            { from: 0.5, to: 1.5, price: 102 },
          ],
          [{ from: 2.5, to: 3.5, price: 101 }],
        ],
      },
    ]);
  });

  it("leaves out days before the first bar and lines with no day among the bars", () => {
    expect(historySteps([line([{ date: "2026-12-31", price: 99 }])], daily)).toEqual([]);
    expect(historySteps([line([{ date: "2026-12-31", price: 99 }, { date: "2027-01-08", price: 98 }])], daily)[0].runs).toEqual([[{ from: 3.5, to: 4.5, price: 98 }]]);
    expect(historySteps([], daily)).toEqual([]);
    expect(historySteps([line([{ date: "2027-01-04", price: 1 }])], [])).toEqual([]);
  });

  it("spans every bar of a New York day at an intraday interval", () => {
    // Hourly bars from 14:30 UTC (09:30 New York) on two days.
    const hours = (day: string) => [0, 1, 2].map((h) => Date.parse(`${day}T14:30:00Z`) / 1000 + h * 3600);
    const steps = historySteps([line([{ date: "2027-01-04", price: 100 }, { date: "2027-01-05", price: 103 }])], [...hours("2027-01-04"), ...hours("2027-01-05")]);
    expect(steps[0].runs).toEqual([
      [
        { from: -0.5, to: 2.5, price: 100 },
        { from: 2.5, to: 5.5, price: 103 },
      ],
    ]);
  });

  it("draws a week's bar at the latest day's price in it at 1W", () => {
    const weekly = ["2026-12-28", "2027-01-04", "2027-01-11"].map(utc);
    const steps = historySteps([line([{ date: "2027-01-05", price: 100 }, { date: "2027-01-08", price: 104 }, { date: "2027-01-12", price: 103 }])], weekly);
    expect(steps[0].runs).toEqual([
      [
        { from: 0.5, to: 1.5, price: 104 },
        { from: 1.5, to: 2.5, price: 103 },
      ],
    ]);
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
