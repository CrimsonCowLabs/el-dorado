import { describe, expect, it } from "vitest";
import { isBarIntervalName, isIntradayInterval, parseBarInterval, windowOfInterval } from "./barInterval";

describe("parseBarInterval (#207)", () => {
  it.each([
    ["3m", "3m"],
    ["3", "3m"],
    ["120m", "2h"],
    ["2H", "2h"],
    ["2d", "2D"],
    ["3w", "3W"],
    ["1M", "1M"],
  ])("reads %s as %s", (typed, name) => {
    expect(parseBarInterval(typed)?.name).toBe(name);
  });

  it.each(["", "0m", "x", "2.5h", "3M", "721m", "61m", "13h", "61D", "53W"])("refuses %s", (typed) => {
    expect(parseBarInterval(typed)).toBeNull();
  });

  it("names an interval only as the chart writes it", () => {
    expect(isBarIntervalName("2h")).toBe(true);
    expect(isBarIntervalName("120m")).toBe(false);
    expect(isBarIntervalName(undefined)).toBe(false);
  });

  it("knows intraday intervals", () => {
    expect(["3m", "2h"].every(isIntradayInterval)).toBe(true);
    expect(["2D", "3W", "1M"].some(isIntradayInterval)).toBe(false);
  });
});

describe("windowOfInterval (#207)", () => {
  it.each([
    ["3m", "1D"],
    ["10m", "1D"],
    ["20m", "5D"],
    ["2h", "1M"],
    ["90m", "1M"],
    ["2D", "1Y"],
    ["3W", "5Y"],
  ])("loads %s on %s", (interval, window) => {
    expect(windowOfInterval(interval)).toBe(window);
  });

  it("is none for what isn't an interval", () => {
    expect(windowOfInterval("120m")).toBeNull();
    expect(windowOfInterval("13h")).toBeNull();
  });
});
