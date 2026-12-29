import { describe, expect, it } from "vitest";
import { alignCloses, baseIndex, comparisonLine, formatPercent, mergeBars, percentFrom } from "./chartCompare";

const bar = (time: number, close: number) => ({ time, open: close, high: close, low: close, close, volume: 0 });

describe("alignCloses", () => {
  it("takes the compared symbol's close at each of the chart's bar times", () => {
    expect(alignCloses([10, 20, 30], [bar(10, 1), bar(20, 2), bar(30, 3)])).toEqual([1, 2, 3]);
  });

  it("carries the last close over a bar the compared symbol doesn't have (a stock over a crypto weekend)", () => {
    // BTC trades days 1 to 5; SPY has no day 3 or 4.
    expect(alignCloses([1, 2, 3, 4, 5], [bar(1, 10), bar(2, 11), bar(5, 12)])).toEqual([10, 11, 11, 11, 12]);
  });

  it("drops the compared symbol's bars at times the chart has none (crypto's weekend on a stock chart)", () => {
    expect(alignCloses([1, 2, 5], [bar(1, 10), bar(2, 11), bar(3, 99), bar(4, 98), bar(5, 12)])).toEqual([10, 11, 12]);
  });

  it("takes the bar a chart bar starts in when the two key their bars at other times of day", () => {
    // Daily bars at 14:30 against ones at midnight.
    expect(alignCloses([100 + 52, 200 + 52], [bar(100, 1), bar(200, 2)])).toEqual([1, 2]);
  });

  it("has nothing before the compared symbol's first bar", () => {
    expect(alignCloses([1, 2, 3], [bar(2, 5), bar(3, 6)])).toEqual([null, 5, 6]);
    expect(alignCloses([1, 2], [])).toEqual([null, null]);
  });
});

describe("baseIndex", () => {
  it("is the first bar in view", () => {
    expect(baseIndex({ from: 10, to: 40 }, 50)).toBe(10);
    expect(baseIndex({ from: 10.4, to: 40 }, 50)).toBe(11);
  });

  it("is the first bar when the view starts before it, and the last when it starts after it", () => {
    expect(baseIndex({ from: -5, to: 40 }, 50)).toBe(0);
    expect(baseIndex({ from: 60, to: 80 }, 50)).toBe(49);
  });

  it("is the first bar with no view yet, and none with no bars", () => {
    expect(baseIndex(null, 50)).toBe(0);
    expect(baseIndex({ from: 3, to: 9 }, 0)).toBeNull();
  });
});

describe("comparisonLine", () => {
  const times = [1, 2, 3, 4];

  it("draws the compared closes in the chart's price, both 0% at the base bar", () => {
    // AAPL is 200 at the base bar; SPY 400 there and 440 a bar later, +10%: drawn at 220.
    const line = comparisonLine(times, [380, 400, 440, 420], 1, 200);
    expect(line).toEqual([
      { time: 1, value: 190 },
      { time: 2, value: 200 },
      { time: 3, value: 220 },
      { time: 4, value: 210 },
    ]);
  });

  it("starts from its first close after the base bar when it has none there", () => {
    expect(comparisonLine(times, [null, null, 50, 55], 1, 100)).toEqual([{ time: 1 }, { time: 2 }, { time: 3, value: 100 }, { time: 4, value: 110 }]);
  });

  it("is blank when it has no close from the base bar on", () => {
    expect(comparisonLine(times, [10, null, null, null], 1, 100)).toEqual([{ time: 1 }, { time: 2 }, { time: 3 }, { time: 4 }]);
  });
});

describe("percentFrom and formatPercent", () => {
  it("is the change from the base, signed, to two places", () => {
    expect(formatPercent(percentFrom(110, 100))).toBe("+10.00%");
    expect(formatPercent(percentFrom(95, 100))).toBe("\u22125.00%");
    expect(formatPercent(percentFrom(100, 100))).toBe("0.00%");
  });

  it("is nothing without a base", () => {
    expect(percentFrom(100, 0)).toBeNull();
    expect(percentFrom(null, 100)).toBeNull();
    expect(formatPercent(null)).toBe("\u2014");
  });
});

describe("mergeBars", () => {
  it("puts older pages before the window's bars, each time once, oldest first", () => {
    expect(mergeBars([bar(1, 1), bar(2, 2)], [bar(2, 9), bar(3, 3)]).map((b) => [b.time, b.close])).toEqual([
      [1, 1],
      [2, 9],
      [3, 3],
    ]);
  });
});
