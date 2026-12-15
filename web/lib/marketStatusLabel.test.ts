import { describe, expect, it } from "vitest";
import { compactMarketStatusLabel, equitySessionLabel, marketStatusLabel } from "./marketStatusLabel";

describe("marketStatusLabel", () => {
  it("shows the equity session and the options state", () => {
    expect(marketStatusLabel({ equity: "overnight", optionsOpen: false })).toEqual({
      text: "NYSE ARCA OVERNIGHT · OPTIONS CLOSED",
      className: "amber",
    });
  });

  it("is green in core with options open", () => {
    expect(marketStatusLabel({ equity: "core", optionsOpen: true })).toEqual({
      text: "NYSE ARCA CORE · OPTIONS OPEN",
      className: "up",
    });
  });

  it("is amber in the early and late sessions", () => {
    expect(marketStatusLabel({ equity: "early", optionsOpen: false }).className).toBe("amber");
    expect(marketStatusLabel({ equity: "late", optionsOpen: false })).toEqual({
      text: "NYSE ARCA LATE · OPTIONS CLOSED",
      className: "amber",
    });
  });

  it("is red when closed", () => {
    expect(marketStatusLabel({ equity: "closed", optionsOpen: false })).toEqual({
      text: "NYSE ARCA CLOSED · OPTIONS CLOSED",
      className: "down",
    });
  });
});

describe("equitySessionLabel", () => {
  it("names the equity session alone, for the order ticket", () => {
    expect(equitySessionLabel("late")).toEqual({ text: "NYSE ARCA LATE", className: "amber" });
    expect(equitySessionLabel("core")).toEqual({ text: "NYSE ARCA CORE", className: "up" });
  });
});

describe("compactMarketStatusLabel", () => {
  it("abbreviates both parts, for a laptop-width top bar", () => {
    expect(compactMarketStatusLabel({ equity: "core", optionsOpen: true })).toEqual({
      text: "CORE · OPT OPEN",
      className: "up",
    });
    expect(compactMarketStatusLabel({ equity: "overnight", optionsOpen: false })).toEqual({
      text: "OVERNIGHT · OPT CLOSED",
      className: "amber",
    });
  });

  it("is coloured as the full label in every session", () => {
    for (const equity of ["core", "overnight", "early", "late", "closed"] as const) {
      for (const optionsOpen of [true, false]) {
        expect(compactMarketStatusLabel({ equity, optionsOpen }).className).toBe(
          marketStatusLabel({ equity, optionsOpen }).className
        );
      }
    }
  });
});
