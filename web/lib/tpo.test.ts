import { describe, expect, it } from "vitest";
import type { Candle } from "./api";
import { TPO_WARMUP_BARS, bracketLetter, tpoPlacements, tpoProfiles, tpoRowHeight } from "./tpo";

/** Epoch seconds of an ET wall-clock time on a December 2026 day (EST, UTC-5). */
const et = (date: string, hhmm: string) => Date.parse(`${date}T${hhmm}:00-05:00`) / 1000;
const bar = (time: number, low: number, high: number): Candle => ({ time, open: low, high, low, close: high, volume: 100 });

/**
 * Tuesday 2026-12-15, rows of 1, five half hours:
 *   A 09:30, 10 to 12.5: rows 10, 11, 12
 *   B 10:00, 11 to 13.2: rows 11, 12, 13
 *   C 10:30, 12 to 12.8: row 12
 *   D 11:00, 9.5 to 11.5: rows 9, 10, 11
 *   E 11:30, 12.2 to 13.5: rows 12, 13
 * Rows 9 to 13: D, AD, ABD, ABCE, BE; 12 letters. The point of control is row 12 (4). The value
 * area reaches 70% (8.4) by pairs: above, row 13 alone (the day's edge), 2; below, rows 11 and 10,
 * 5. Below is taken: 9. So it is rows 10 to 12.
 */
const DAY = "2026-12-15";
const BARS = [
  bar(et(DAY, "09:30"), 10, 12.5),
  bar(et(DAY, "10:00"), 11, 13.2),
  bar(et(DAY, "10:30"), 12, 12.8),
  bar(et(DAY, "11:00"), 9.5, 11.5),
  bar(et(DAY, "11:30"), 12.2, 13.5),
];

describe("the TPO", () => {
  it("matches a hand-worked reference: letters by row, point of control and the 70% value area", () => {
    const [profile] = tpoProfiles(BARS, { rowHeight: 1 });
    expect(profile.date).toBe(DAY);
    expect(profile.rows).toEqual([
      { low: 9, high: 10, letters: "D" },
      { low: 10, high: 11, letters: "AD" },
      { low: 11, high: 12, letters: "ABD" },
      { low: 12, high: 13, letters: "ABCE" },
      { low: 13, high: 14, letters: "BE" },
    ]);
    expect(profile.total).toBe(12);
    expect(profile.poc).toBe(3);
    expect(profile.valueArea).toEqual({ from: 1, to: 3 });
    expect(profile.brackets).toBe(13);
    expect(profile.start).toBe(et(DAY, "09:30"));
    expect(profile.end).toBe(et(DAY, "16:00"));
  });

  it("letters the brackets A to M over a full day, a bracket without a bar keeping its letter free", () => {
    expect(bracketLetter(0)).toBe("A");
    expect(bracketLetter(12)).toBe("M");
    const [profile] = tpoProfiles([bar(et(DAY, "09:30"), 10, 10.5), bar(et(DAY, "15:30"), 10, 10.5)], { rowHeight: 1 });
    expect(profile.rows).toEqual([{ low: 10, high: 11, letters: "AM" }]);
  });

  it("takes a bracket's finer bars together, by the bracket each starts in", () => {
    const [profile] = tpoProfiles([bar(et(DAY, "09:30"), 10, 10.5), bar(et(DAY, "09:55"), 12, 12.5), bar(et(DAY, "10:00"), 12, 12.5)], { rowHeight: 1 });
    expect(profile.rows.map((r) => r.letters)).toEqual(["A", "A", "AB"]);
  });

  it("keeps to regular hours: extended-hours bars, weekends and holidays have no letters", () => {
    const profiles = tpoProfiles(
      [
        bar(et(DAY, "08:00"), 1, 2),
        bar(et(DAY, "16:00"), 1, 2),
        bar(et(DAY, "09:30"), 10, 10.5),
        bar(et("2026-12-19", "10:00"), 1, 2), // a Saturday
        bar(et("2026-12-25", "10:00"), 1, 2), // Christmas
      ],
      { rowHeight: 1 }
    );
    expect(profiles.map((p) => [p.date, p.rows.map((r) => r.letters)])).toEqual([[DAY, ["A"]]]);
  });

  it("shortens an early close's day: seven brackets, ending at its close", () => {
    const eve = "2026-12-24";
    const [profile] = tpoProfiles([bar(et(eve, "09:30"), 10, 10.5), bar(et(eve, "12:30"), 10, 10.5), bar(et(eve, "13:00"), 10, 10.5)], { rowHeight: 1 });
    expect(profile.brackets).toBe(7);
    expect(profile.end).toBe(et(eve, "13:00"));
    expect(profile.rows[0].letters).toBe("AG");
  });

  it("breaks a tie for the point of control by the middle of the day's range, then the lower row", () => {
    // Rows 10 (AB), 11 (AC), 12 (empty), 13 (D): 10 and 11 tie; the range's middle is 11.75.
    const [profile] = tpoProfiles(
      [bar(et(DAY, "09:30"), 10, 11.5), bar(et(DAY, "10:00"), 10, 10.5), bar(et(DAY, "10:30"), 11, 11.9), bar(et(DAY, "11:00"), 13, 13.5)],
      { rowHeight: 1 }
    );
    expect(profile.rows.map((r) => r.letters)).toEqual(["AB", "AC", "", "D"]);
    expect(profile.poc).toBe(1);
    // Rows 10 (A) and 11 (B) tie, as far from the middle (11): the lower.
    const [even] = tpoProfiles([bar(et(DAY, "09:30"), 10.2, 10.8), bar(et(DAY, "10:00"), 11.2, 11.8)], { rowHeight: 1 });
    expect(even.poc).toBe(0);
  });

  it("takes in both pairs when they are level", () => {
    // Rows 10 to 14: A, A, ABC, B, B. From row 12 (3 of 7; 4.9 wanted), 2 below and 2 above.
    const [profile] = tpoProfiles([bar(et(DAY, "09:30"), 10, 12.5), bar(et(DAY, "10:00"), 12, 14.5), bar(et(DAY, "10:30"), 12, 12.5)], { rowHeight: 1 });
    expect(profile.rows.map((r) => r.letters)).toEqual(["A", "A", "ABC", "B", "B"]);
    expect(profile.valueArea).toEqual({ from: 0, to: 4 });
  });

  it("puts a low on a row's edge in the row above it, a high on one in the row below", () => {
    const [profile] = tpoProfiles([bar(et(DAY, "09:30"), 10, 11), bar(et(DAY, "10:00"), 11, 11)], { rowHeight: 1 });
    expect(profile.rows.map((r) => r.letters)).toEqual(["A", "B"]);
  });

  it("keeps the latest days, each day's rows of one height from the widest day's range", () => {
    const days = ["2026-12-14", "2026-12-15", "2026-12-16"];
    const bars = days.flatMap((d, i) => [bar(et(d, "09:30"), 100, 100 + 3 * (i + 1))]);
    const profiles = tpoProfiles(bars, { days: 2 });
    expect(profiles.map((p) => p.date)).toEqual(["2026-12-15", "2026-12-16"]);
    // The widest range is 9: rows of 0.5 (9 / 30 is 0.3).
    expect(profiles.map((p) => p.rowHeight)).toEqual([0.5, 0.5]);
    // 100 to 109: rows from 100 up to the one ending at 109.
    expect(profiles[1].rows).toHaveLength(18);
  });

  it("leaves out, in replay, every bracket that hadn't ended by its moment", () => {
    const profiles = tpoProfiles(BARS, { rowHeight: 1, until: et(DAY, "10:30") });
    expect(profiles[0].rows.map((r) => r.letters)).toEqual(["A", "AB", "AB", "B"]);
    expect(tpoProfiles(BARS, { until: et(DAY, "09:59") })).toEqual([]);
  });

  it("fetches enough bars before the 5D window for the days shown", () => {
    expect(TPO_WARMUP_BARS).toBe(78);
  });
});

describe("the TPO's row height", () => {
  it("is the smallest 1, 2, 2.5 or 5 times a power of ten that cuts the range into 30 rows or fewer", () => {
    expect(tpoRowHeight(30)).toBe(1);
    expect(tpoRowHeight(3)).toBe(0.1);
    expect(tpoRowHeight(7.5)).toBe(0.25);
    expect(tpoRowHeight(12)).toBe(0.5);
    expect(tpoRowHeight(31)).toBe(2);
    expect(tpoRowHeight(1500)).toBe(50);
    expect(tpoRowHeight(0)).toBe(0.01);
  });
});

describe("where the TPO goes on the chart", () => {
  const [profile] = tpoProfiles(BARS, { rowHeight: 1 });

  it("starts at the day's first regular-hours bar, a bracket as many bars wide as its half hour holds", () => {
    // 5m bars from 09:00 (extended hours drawn) to 10:00.
    const times = Array.from({ length: 13 }, (_, i) => et(DAY, "09:00") + i * 300);
    expect(tpoPlacements([profile], times)).toEqual([{ profile, from: 5.5, column: 6 }]);
    const hourly = [et("2026-12-14", "15:30"), et(DAY, "09:30"), et(DAY, "10:30"), et(DAY, "11:30")];
    expect(tpoPlacements([profile], hourly)).toEqual([{ profile, from: 0.5, column: 0.5 }]);
  });

  it("sits a day in from its first bar when that bar starts after the open", () => {
    // 1h bars stamped on the clock hour: the first in regular hours is 10:00, half a bar after the open.
    const onTheHour = [et("2026-12-14", "15:00"), et(DAY, "10:00"), et(DAY, "11:00"), et(DAY, "12:00")];
    expect(tpoPlacements([profile], onTheHour)).toEqual([{ profile, from: 0, column: 0.5 }]);
    // 5m bars with none at 09:30.
    const late = Array.from({ length: 4 }, (_, i) => et(DAY, "09:35") + i * 300);
    expect(tpoPlacements([profile], late)).toEqual([{ profile, from: -1.5, column: 6 }]);
  });

  it("shares a daily bar among the day's brackets", () => {
    const daily = [Date.parse("2026-12-14T00:00:00Z") / 1000, Date.parse(`${DAY}T00:00:00Z`) / 1000];
    expect(tpoPlacements([profile], daily)).toEqual([{ profile, from: 0.5, column: 1 / 13 }]);
  });

  it("places none at weekly bars, nor a day with no bar drawn", () => {
    const weekly = [0, 1, 2].map((i) => Date.parse("2026-11-30T00:00:00Z") / 1000 + i * 7 * 86_400);
    expect(tpoPlacements([profile], weekly)).toEqual([]);
    expect(tpoPlacements([profile], [et("2026-12-14", "09:30"), et("2026-12-14", "10:30")])).toEqual([]);
  });
});
