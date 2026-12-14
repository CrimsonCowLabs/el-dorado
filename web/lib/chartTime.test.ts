import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TickMarkType, type UTCTimestamp } from "lightweight-charts";
import { chartTimeOptions, hasIntradayBars, localCrosshairTimeFormatter, localTickMarkFormatter } from "./chartTime";

// 2026-10-16T13:30:00Z — Yahoo's actual 1D/5D bar convention: a real intraday
// moment (9:30am US/Eastern, market open), not a nominal UTC-midnight label.
const MARKET_OPEN_UTC = 1792157400 as UTCTimestamp;

describe("localTickMarkFormatter / localCrosshairTimeFormatter (America/New_York)", () => {
  const originalTz = process.env.TZ;

  beforeEach(() => {
    process.env.TZ = "America/New_York";
  });

  afterEach(() => {
    process.env.TZ = originalTz;
  });

  it("formats a Time tick mark in local wall-clock time, not UTC", () => {
    expect(localTickMarkFormatter(MARKET_OPEN_UTC, TickMarkType.Time)).toBe("09:30");
  });

  it("formats a TimeWithSeconds tick mark with seconds included", () => {
    expect(localTickMarkFormatter(MARKET_OPEN_UTC, TickMarkType.TimeWithSeconds)).toBe("09:30:00");
  });

  it("falls back to the default formatter (null) for day/month/year tick marks", () => {
    expect(localTickMarkFormatter(MARKET_OPEN_UTC, TickMarkType.DayOfMonth)).toBeNull();
    expect(localTickMarkFormatter(MARKET_OPEN_UTC, TickMarkType.Month)).toBeNull();
    expect(localTickMarkFormatter(MARKET_OPEN_UTC, TickMarkType.Year)).toBeNull();
  });

  it("formats the crosshair label with the local date and time", () => {
    expect(localCrosshairTimeFormatter(MARKET_OPEN_UTC)).toBe("Oct 16, 09:30");
  });
});

// Issue eodgooch/OpenTerminal#167: whether the chart labels times is decided from the bars
// themselves, not the range — equity 1M is hourly, VIX 1M is daily.
const HOUR = 3600;
const DAY = 86_400;
const bars = (times: number[]) => times.map((time) => ({ time }));

/** n consecutive trading-hour bars starting at `start`, `step` seconds apart. */
const series = (start: number, step: number, n: number) => Array.from({ length: n }, (_, i) => start + i * step);

// 2026-10-16T00:00:00Z — a daily bar's nominal UTC-midnight label.
const UTC_MIDNIGHT = 1792108800;

describe("hasIntradayBars", () => {
  it("is true for hourly bars (equity 1M), including the overnight/weekend gaps", () => {
    // Two sessions of 7 hourly bars from 13:30Z, a day apart.
    const times = [...series(MARKET_OPEN_UTC, HOUR, 7), ...series(MARKET_OPEN_UTC + DAY, HOUR, 7)];
    expect(hasIntradayBars(bars(times))).toBe(true);
  });

  it("is true for 5- and 15-minute bars (1D/5D)", () => {
    expect(hasIntradayBars(bars(series(MARKET_OPEN_UTC, 5 * 60, 78)))).toBe(true);
    expect(hasIntradayBars(bars(series(MARKET_OPEN_UTC, 15 * 60, 26)))).toBe(true);
  });

  it("is true for crypto's hourly bars, even the one stamped at UTC midnight", () => {
    expect(hasIntradayBars(bars(series(UTC_MIDNIGHT, HOUR, 48)))).toBe(true);
  });

  it("is false for daily UTC-midnight bars (VIX 1M), weekends included", () => {
    // Mon–Fri, skip the weekend, Mon–Fri.
    const week = [0, 1, 2, 3, 4].map((d) => UTC_MIDNIGHT + d * DAY);
    const times = [...week, ...week.map((t) => t + 7 * DAY)];
    expect(hasIntradayBars(bars(times))).toBe(false);
  });

  it("is false for weekly and monthly bars", () => {
    expect(hasIntradayBars(bars(series(UTC_MIDNIGHT, 7 * DAY, 20)))).toBe(false);
    expect(hasIntradayBars(bars(series(UTC_MIDNIGHT, 30 * DAY, 20)))).toBe(false);
  });

  it("is false with no bars", () => {
    expect(hasIntradayBars([])).toBe(false);
  });

  it("with a single bar, decides by whether it sits at UTC midnight", () => {
    expect(hasIntradayBars(bars([MARKET_OPEN_UTC]))).toBe(true);
    expect(hasIntradayBars(bars([UTC_MIDNIGHT]))).toBe(false);
  });
});

describe("chartTimeOptions", () => {
  it("shows times and the local crosshair formatter for intraday bars", () => {
    const opts = chartTimeOptions(bars(series(MARKET_OPEN_UTC, HOUR, 7)));
    expect(opts.timeScale.timeVisible).toBe(true);
    expect(opts.timeScale.tickMarkFormatter).toBe(localTickMarkFormatter);
    expect(opts.localization.timeFormatter).toBe(localCrosshairTimeFormatter);
  });

  it("keeps date-only labels and the default crosshair for daily bars", () => {
    const opts = chartTimeOptions(bars(series(UTC_MIDNIGHT, DAY, 22)));
    expect(opts.timeScale.timeVisible).toBe(false);
    expect(opts.timeScale.tickMarkFormatter).toBe(localTickMarkFormatter);
    expect(opts.localization).toEqual({});
  });
});

describe("daily UTC-midnight bars west of UTC (America/Los_Angeles)", () => {
  const originalTz = process.env.TZ;

  beforeEach(() => {
    process.env.TZ = "America/Los_Angeles";
  });

  afterEach(() => {
    process.env.TZ = originalTz;
  });

  it("never route through the local crosshair formatter, which would show the previous day", () => {
    // The hazard this guards against: local conversion moves the date back.
    expect(localCrosshairTimeFormatter(UTC_MIDNIGHT as UTCTimestamp)).toMatch(/^Oct 15/);
    const daily = bars(series(UTC_MIDNIGHT, DAY, 22));
    expect(chartTimeOptions(daily).localization.timeFormatter).toBeUndefined();
  });
});
