import { describe, expect, it } from "vitest";
import { dayBarStart, intervalWindow, intradayBarStart, isBarInterval, parseBarInterval, tradingViewInterval } from "./barIntervals.js";

const at = (iso: string) => Date.parse(iso) / 1000;
const spec = (name: string) => {
  const s = parseBarInterval(name);
  if (!s) throw new Error(`not an interval: ${name}`);
  return s;
};

describe("parseBarInterval: typed Bar Intervals (#207)", () => {
  it.each([
    ["3m", "3m", "1m"],
    ["3", "3m", "1m"],
    ["10m", "10m", "5m"],
    ["90m", "90m", "5m"],
    ["120m", "2h", "1h"],
    ["60m", "1h", "1h"],
    ["2H", "2h", "1h"],
    ["2d", "2D", "1d"],
    ["3w", "3W", "1d"],
    ["1M", "1M", "1d"],
    [" 4h ", "4h", "1h"],
  ])("reads %s as %s, built from %s", (typed, name, base) => {
    expect(parseBarInterval(typed)).toMatchObject({ name, base });
  });

  it("knows the built-in intervals from custom ones", () => {
    expect(parseBarInterval("4h")?.builtIn).toBe(true);
    expect(parseBarInterval("240m")?.builtIn).toBe(true);
    expect(parseBarInterval("2h")?.builtIn).toBe(false);
  });

  it.each(["", "0m", "x", "2.5h", "3M", "721m", "61m", "13h", "61D", "53W", "1Y", "-2h", "2 hours", 5])(
    "refuses %s",
    (typed) => {
      expect(parseBarInterval(typed)).toBeNull();
    }
  );
});

describe("intervalWindow: the Chart Window an interval loads (#207)", () => {
  it.each([
    ["1m", "1D"],
    ["3m", "1D"],
    ["10m", "1D"],
    ["15m", "5D"],
    ["45m", "5D"],
    ["1h", "1M"],
    ["90m", "1M"],
    ["12h", "1M"],
    ["2D", "1Y"],
    ["3W", "5Y"],
    ["1M", "MAX"],
  ])("%s loads %s", (name, window) => {
    expect(intervalWindow(spec(name))).toBe(window);
  });
});

describe("tradingViewInterval (#207)", () => {
  it("writes minutes as a number and days, weeks and months by name", () => {
    expect(["3m", "2h", "2D", "3W", "1M"].map((n) => tradingViewInterval(spec(n)))).toEqual(["3", "120", "2D", "3W", "1M"]);
  });
});

describe("intradayBarStart: bars aligned to the Market Session open (#207)", () => {
  it("counts 2h bars from 09:30 ET in regular hours, the session's last one short", () => {
    // 2026-12-02 is a Wednesday; ET is UTC-5.
    expect(intradayBarStart(at("2026-12-02T14:30:00Z"), 120, "market")).toBe(at("2026-12-02T14:30:00Z"));
    expect(intradayBarStart(at("2026-12-02T16:29:00Z"), 120, "market")).toBe(at("2026-12-02T14:30:00Z"));
    expect(intradayBarStart(at("2026-12-02T20:45:00Z"), 120, "market")).toBe(at("2026-12-02T20:30:00Z"));
  });

  it("counts 45m bars from 09:30 ET, not the clock's grid", () => {
    expect(intradayBarStart(at("2026-12-02T15:20:00Z"), 45, "market")).toBe(at("2026-12-02T15:15:00Z"));
  });

  it("starts the late session's bars at 16:00 ET, so no bar spans the close", () => {
    expect(intradayBarStart(at("2026-12-02T21:10:00Z"), 120, "market")).toBe(at("2026-12-02T21:00:00Z"));
  });

  it("steps crypto's bars from UTC midnight", () => {
    expect(intradayBarStart(at("2026-12-02T23:50:00Z"), 7, "utc")).toBe(at("2026-12-02T23:48:00Z"));
    expect(intradayBarStart(at("2026-12-03T00:03:00Z"), 7, "utc")).toBe(at("2026-12-03T00:00:00Z"));
  });
});

describe("dayBarStart: multi-day and multi-week bars (#207)", () => {
  it("counts a stock's 2D bars in trading days from the year's first", () => {
    // 2026's first trading days: Fri Jan 2, Mon 5, Tue 6, Wed 7, Thu 8.
    expect(dayBarStart(spec("2D"), "2026-01-02", false)).toBe("2026-01-02");
    expect(dayBarStart(spec("2D"), "2026-01-05", false)).toBe("2026-01-02");
    expect(dayBarStart(spec("2D"), "2026-01-06", false)).toBe("2026-01-06");
    expect(dayBarStart(spec("2D"), "2026-01-07", false)).toBe("2026-01-06");
    expect(dayBarStart(spec("3D"), "2026-01-08", false)).toBe("2026-01-07");
  });

  it("skips a holiday when counting (Thanksgiving 2026)", () => {
    // Wednesday the 25th and Friday the 27th are one bar's two trading days.
    expect(dayBarStart(spec("2D"), "2026-11-25", false)).toBe("2026-11-25");
    expect(dayBarStart(spec("2D"), "2026-11-27", false)).toBe("2026-11-25");
    expect(dayBarStart(spec("2D"), "2026-11-26", false)).toBe("2026-11-25");
  });

  it("counts crypto's 2D bars in UTC days from January 1st", () => {
    expect(dayBarStart(spec("2D"), "2026-01-01", true)).toBe("2026-01-01");
    expect(dayBarStart(spec("2D"), "2026-01-02", true)).toBe("2026-01-01");
    expect(dayBarStart(spec("2D"), "2026-01-03", true)).toBe("2026-01-03");
  });

  it("counts 2W bars in ISO weeks from the ISO year's first", () => {
    // ISO 2026's week 1 starts Mon 2025-12-29.
    expect(dayBarStart(spec("2W"), "2025-12-31", false)).toBe("2025-12-29");
    expect(dayBarStart(spec("2W"), "2026-01-08", false)).toBe("2025-12-29");
    expect(dayBarStart(spec("2W"), "2026-01-14", false)).toBe("2026-01-12");
    expect(dayBarStart(spec("1W"), "2026-01-14", false)).toBe("2026-01-12");
  });
});

describe("isBarInterval (#207)", () => {
  it("is an interval only as the chart writes it", () => {
    expect(["3m", "2h", "2D", "3W", "1M", "4h"].every(isBarInterval)).toBe(true);
    expect([undefined, null, "3", "2d", "120m", "13h"].some(isBarInterval)).toBe(false);
  });
});
