import { describe, expect, it } from "vitest";
import type { Candle } from "./api";
import { visibleBars, volumeProfile } from "./volumeProfile";

const bar = (time: number, low: number, high: number, volume: number): Candle => ({ time, open: low, high, low, close: high, volume });

/**
 * Four bars over 10 to 14, in four rows of 1 ([10, 11), [11, 12), [12, 13), [13, 14]), each bar's
 * volume spread evenly over the part of its low-to-high each row covers:
 *   A, 10 to 14, 400: 100 in each row
 *   B, 12 to 13, 100: all in [12, 13)
 *   C, 11 to 13, 200: 100 in [11, 12), 100 in [12, 13)
 *   D, at 13 only, 50: all in the row 13 is in, [13, 14]
 * Rows: 100, 200, 300, 150; 750 in all. The point of control is [12, 13), with 300. The value area
 * reaches 70% (525) from it a row at a time, taking the bigger of the next row below and above:
 * 200 below (500), then 150 above against 100 below (650). So it is [11, 14].
 */
const BARS = [bar(1, 10, 14, 400), bar(2, 12, 13, 100), bar(3, 11, 13, 200), bar(4, 13, 13, 50)];

describe("the visible-range volume profile", () => {
  it("matches a hand-worked reference: rows, point of control and the 70% value area", () => {
    const profile = volumeProfile(BARS, 4)!;
    expect(profile.rows).toEqual([
      { low: 10, high: 11, volume: 100 },
      { low: 11, high: 12, volume: 200 },
      { low: 12, high: 13, volume: 300 },
      { low: 13, high: 14, volume: 150 },
    ]);
    expect(profile.total).toBe(750);
    expect(profile.poc).toBe(2);
    expect(profile.valueArea).toEqual({ from: 1, to: 3 });
  });

  it("keeps the whole volume, whatever the row count", () => {
    for (const rows of [2, 3, 7, 24, 100]) {
      const profile = volumeProfile(BARS, rows)!;
      expect(profile.rows).toHaveLength(rows);
      expect(profile.rows.reduce((sum, r) => sum + r.volume, 0)).toBeCloseTo(750);
      expect(profile.rows[0].low).toBe(10);
      expect(profile.rows[rows - 1].high).toBe(14);
    }
  });

  it("takes both rows into the value area when the next ones below and above are level", () => {
    // Rows of 100, 100, 300, 100, 100 (500 bars of 1 to 6, plus 200 more in the middle row): from 300,
    // the 100 below and the 100 above go in together (500, 71%).
    const bars = [bar(1, 1, 6, 500), bar(2, 3, 4, 200)];
    const profile = volumeProfile(bars, 5)!;
    expect(profile.rows.map((r) => r.volume)).toEqual([100, 100, 300, 100, 100]);
    expect(profile.poc).toBe(2);
    expect(profile.valueArea).toEqual({ from: 1, to: 3 });
  });

  it("puts every bar at one price into one row, and draws nothing without volume", () => {
    const flat = volumeProfile([bar(1, 5, 5, 10), bar(2, 5, 5, 30)], 24)!;
    expect(flat.rows).toEqual([{ low: 5, high: 5, volume: 40 }]);
    expect(flat.poc).toBe(0);
    expect(flat.valueArea).toEqual({ from: 0, to: 0 });
    expect(volumeProfile([], 24)).toBeNull();
    expect(volumeProfile([bar(1, 5, 6, 0)], 24)).toBeNull();
  });

  it("covers the bars in view: those whose index the visible logical range takes in", () => {
    const bars = Array.from({ length: 10 }, (_, i) => bar(i, i, i + 1, 1));
    expect(visibleBars(bars, { from: 2.5, to: 6.2 }).map((b) => b.time)).toEqual([3, 4, 5, 6]);
    expect(visibleBars(bars, { from: -4, to: 3 }).map((b) => b.time)).toEqual([0, 1, 2, 3]);
    expect(visibleBars(bars, { from: 8, to: 14 }).map((b) => b.time)).toEqual([8, 9]);
    expect(visibleBars(bars, null)).toEqual(bars);
    expect(visibleBars(bars, { from: 12, to: 14 })).toEqual([]);
  });
});
