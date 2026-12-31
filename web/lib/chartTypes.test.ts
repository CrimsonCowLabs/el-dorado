import { describe, expect, it } from "vitest";
import type { Candle } from "./api";
import { CHART_TYPES, heikinAshi, nextHeikinAshi, priceSeriesData, UP, DOWN, HOLLOW, VOLUME_CANDLE, volumeCandleWidths } from "./chartTypes";

const DAY = 86_400;
const START = 1_700_006_400; // a UTC midnight, a regular-hours (core) bar's time for daily bars
const bar = (k: number, open: number, high: number, low: number, close: number): Candle => ({
  time: START + k * DAY,
  open,
  high,
  low,
  close,
  volume: 1000,
});

/** Four bars, and their Heikin Ashi bars worked out by hand (TradingView's definition: the first
 * open is the bar's (open + close) / 2, each later one the last Heikin Ashi bar's (open + close) / 2;
 * the close is (O + H + L + C) / 4, the high and low the extremes of the bar's and both of those). */
const BARS = [bar(0, 10, 12, 9, 11), bar(1, 11, 14, 10, 13), bar(2, 13, 13.5, 11, 12), bar(3, 12, 12, 8, 9)];
const HEIKIN_ASHI = [
  { open: 10.5, high: 12, low: 9, close: 10.5 },
  { open: 10.5, high: 14, low: 10, close: 12 },
  { open: 11.25, high: 13.5, low: 11, close: 12.375 },
  { open: 11.8125, high: 12, low: 8, close: 10.25 },
];

describe("Heikin Ashi", () => {
  it("matches a hand-worked reference series, keeping each bar's time and volume", () => {
    const ha = heikinAshi(BARS);
    expect(ha.map(({ open, high, low, close }) => ({ open, high, low, close }))).toEqual(HEIKIN_ASHI);
    expect(ha.map((c) => c.time)).toEqual(BARS.map((c) => c.time));
    expect(ha.map((c) => c.volume)).toEqual(BARS.map((c) => c.volume));
  });

  it("works out one more bar from the last Heikin Ashi bar, as a live tick does", () => {
    const ha = heikinAshi(BARS.slice(0, 3));
    expect(nextHeikinAshi(ha[2], BARS[3])).toMatchObject(HEIKIN_ASHI[3]);
    expect(nextHeikinAshi(undefined, BARS[0])).toMatchObject(HEIKIN_ASHI[0]);
  });

  it("is drawn as candles of its own values, coloured by its own close against its own open", () => {
    const data = priceSeriesData("heikinAshi", BARS, false);
    expect(data).toEqual(
      HEIKIN_ASHI.map((h, i) => ({ time: BARS[i].time, ...h }))
    );
  });
});

describe("each chart type's price series data", () => {
  it("draws candles and bars from the bars' own OHLC", () => {
    for (const type of ["candles", "bars"] as const) {
      expect(priceSeriesData(type, BARS, false)).toEqual(BARS.map(({ time, open, high, low, close }) => ({ time, open, high, low, close })));
    }
  });

  it("draws line, step line, area and baseline at each close", () => {
    for (const type of ["line", "step", "area", "baseline"] as const) {
      expect(priceSeriesData(type, BARS, false)).toEqual(BARS.map((c) => ({ time: c.time, value: c.close })));
    }
  });

  it("draws hollow candles hollow when they close above their open, coloured by the close against the last close", () => {
    // Bar 0 has no last close, so its own open is: up. Bar 1 is up and closes above its open (hollow
    // green). Bar 2 closes down on the day (red) and below its open (filled). A bar that closes below
    // its open but above the last close is green and filled.
    const bars = [...BARS.slice(0, 3), bar(3, 13, 14, 12, 12.5)];
    expect(priceSeriesData("hollow", bars, false)).toEqual([
      { time: bars[0].time, open: 10, high: 12, low: 9, close: 11, color: HOLLOW, borderColor: UP, wickColor: UP },
      { time: bars[1].time, open: 11, high: 14, low: 10, close: 13, color: HOLLOW, borderColor: UP, wickColor: UP },
      { time: bars[2].time, open: 13, high: 13.5, low: 11, close: 12, color: DOWN, borderColor: DOWN, wickColor: DOWN },
      { time: bars[3].time, open: 13, high: 14, low: 12, close: 12.5, color: UP, borderColor: UP, wickColor: UP },
    ]);
  });

  it("draws high-low bars from each bar's low to its high", () => {
    expect(priceSeriesData("highLow", BARS, false)).toEqual(BARS.map((c) => ({ time: c.time, high: c.high, low: c.low, close: c.close })));
  });

  it("draws columns at each close, coloured by the close against the last close", () => {
    expect(priceSeriesData("columns", BARS, false)).toEqual([
      { time: BARS[0].time, close: 11, color: UP },
      { time: BARS[1].time, close: 13, color: UP },
      { time: BARS[2].time, close: 12, color: DOWN },
      { time: BARS[3].time, close: 9, color: DOWN },
    ]);
  });

  it("dims extended-hours bars on every bar-shaped type with EXT on, and leaves regular-hours bars alone", () => {
    // 2023-11-15 13:00 UTC is 08:00 New York, in the early session; 15:00 UTC is 10:00, in core.
    const early = { time: 1_700_053_200, open: 10, high: 11, low: 9, close: 10.5, volume: 1 };
    const core = { ...early, time: 1_700_060_400, close: 9.5 };
    for (const type of CHART_TYPES) {
      const data = priceSeriesData(type, [early, core], true) as Array<Record<string, unknown>>;
      if (["line", "step", "area", "baseline"].includes(type)) {
        expect(data[0].color, type).toBeUndefined();
        continue;
      }
      // A hollow candle's body is empty, so its border carries the colour.
      const ink = (d: Record<string, unknown>) => String(d.borderColor ?? d.color ?? "");
      expect(ink(data[0]), type).toMatch(/0\.35\)$/);
      expect(ink(data[1]), type).not.toMatch(/0\.35\)$/);
    }
  });
});

describe("volume candles", () => {
  it("draws each bar's own OHLC with its volume, coloured by its close against its open", () => {
    const bars = [bar(0, 10, 12, 9, 11), { ...bar(1, 11, 12, 8, 9), volume: 0 }];
    expect(priceSeriesData("volumeCandles", bars, false)).toEqual([
      { time: bars[0].time, open: 10, high: 12, low: 9, close: 11, volume: 1000, color: UP, wickColor: UP },
      { time: bars[1].time, open: 11, high: 12, low: 8, close: 9, volume: 0, color: DOWN, wickColor: DOWN },
    ]);
  });
});

describe("volumeCandleWidths", () => {
  const SPACING = 20;
  const max = SPACING * VOLUME_CANDLE.maxShare;
  const min = SPACING * VOLUME_CANDLE.minShare;
  const standard = SPACING * VOLUME_CANDLE.standardShare;

  it("makes the bar with the most volume in view the widest, the rest in proportion to it", () => {
    expect(volumeCandleWidths([400, 200, 1000, 500], SPACING)).toEqual([0.4 * max, 0.2 * max, max, 0.5 * max]);
  });

  it("never draws a bar wider than the bar spacing, so neighbours never overlap", () => {
    for (const w of volumeCandleWidths([1, 5, 9], SPACING)) expect(w).toBeLessThanOrEqual(SPACING);
    expect(VOLUME_CANDLE.maxShare).toBeLessThanOrEqual(1);
  });

  it("keeps a bar with very little volume visible at a minimum width", () => {
    expect(volumeCandleWidths([1, 1_000_000], SPACING)).toEqual([min, max]);
    // However tightly zoomed out, a bar is at least a pixel wide.
    expect(volumeCandleWidths([1, 1_000_000], 0.5)[0]).toBe(1);
  });

  it("draws a bar with no volume at the minimum among bars with volume, so it is never wider than one of a single share", () => {
    expect(volumeCandleWidths([0, 500, Number.NaN, undefined, -3, 1], SPACING)).toEqual([min, max, min, min, min, min]);
  });

  it("draws every bar at the standard candle width when none in view has volume, as a Spread's", () => {
    expect(volumeCandleWidths([0, 0, undefined], SPACING)).toEqual([standard, standard, standard]);
  });

  it("is relative to the bars given (those in view), so the same bar widens when a bigger one scrolls out", () => {
    const [first] = volumeCandleWidths([100, 1000], SPACING);
    const [alone] = volumeCandleWidths([100, 200], SPACING);
    expect(alone).toBeGreaterThan(first);
  });

  it("gives nothing for no bars", () => {
    expect(volumeCandleWidths([], SPACING)).toEqual([]);
  });
});
