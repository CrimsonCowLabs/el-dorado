import { describe, expect, it } from "vitest";
import { drawnLevels, mergeLevels } from "./chartLevels";
import type { ChartOverlayLevels } from "./chartOverlaysApi";

// #192: what a levels Chart Overlay, such as the Options Levels, draws.

const info = { key: "options-levels", color: "#26c6da" };
const levels: ChartOverlayLevels = {
  lines: [{ part: "max-pain", price: 185, title: "Max pain 185", color: "#e040fb" }],
  bands: [{ part: "implied-move", halfWidth: 5.5, title: "Implied move ±5.50" }],
  choices: [],
  notes: [{ part: "max-pain", text: "Max pain counts 2 contracts as none open." }, { text: "From Nasdaq" }],
};

describe("drawnLevels", () => {
  it("draws each line at its price and each band about the last close, in the Overlay's colour unless the level has its own", () => {
    expect(drawnLevels(info, levels, [], 190)).toEqual({
      notes: ["Max pain counts 2 contracts as none open.", "From Nasdaq"],
      lines: [{ overlay: "options-levels", price: 185, title: "Max pain 185", color: "#e040fb" }],
      bands: [{ overlay: "options-levels", from: 184.5, to: 195.5, title: "Implied move ±5.50", color: "#26c6da" }],
    });
  });

  it("leaves out the parts switched off", () => {
    expect(drawnLevels(info, levels, ["max-pain"], 190)).toMatchObject({ lines: [], notes: ["From Nasdaq"] });
    expect(drawnLevels(info, levels, ["implied-move"], 190).bands).toEqual([]);
  });

  it("shows a note naming several parts while any of them is on (#193)", () => {
    const gamma: ChartOverlayLevels = { ...levels, notes: [{ part: ["call-wall", "put-wall"], text: "Gamma exposure sums 3 expiries." }] };
    expect(drawnLevels(info, gamma, ["call-wall"], 190).notes).toEqual(["Gamma exposure sums 3 expiries."]);
    expect(drawnLevels(info, gamma, ["call-wall", "put-wall"], 190).notes).toEqual([]);
  });

  it("draws no band with no last close to draw it about", () => {
    expect(drawnLevels(info, levels, [], null)).toMatchObject({ lines: [{ price: 185 }], bands: [] });
  });
});

describe("mergeLevels", () => {
  it("puts every Overlay's levels together, in order", () => {
    const a = drawnLevels(info, levels, [], 190);
    const b = drawnLevels({ key: "example:pivots", color: "#ffffff" }, { ...levels, bands: [] }, [], 190);
    expect(mergeLevels([a, b]).lines.map((l) => l.overlay)).toEqual(["options-levels", "example:pivots"]);
  });
});
