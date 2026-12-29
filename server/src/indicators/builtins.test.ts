import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { IndicatorBar } from "@crimsoncowlabs/el-dorado-plugin-api";
import { CORE_INDICATORS, registerCoreIndicators } from "./builtins.js";
import { calculateIndicator, createIndicatorRegistry, defaultParams, lookbackOf, MAX_LOOKBACK_BARS, resolveParams } from "./registry.js";

// #162: the eight fixed toggles before #162 move onto registered Indicators. legacyValues.fixture.json holds
// what the chart's own code (web/lib/chartIndicators.ts's windowIndicators, before #162) computed
// over a fixed series of bars, so these tests show the registered Indicators give the same values.

type Point = { time: number; value: number };
type Legacy = {
  bars: IndicatorBar[];
  cases: Array<{
    name: string;
    /** Index of the first warmup bar in `bars`. */
    first: number;
    warmup: number;
    windowBars: number;
    values: {
      SMA20: Point[];
      SMA50: Point[];
      SMA200: Point[];
      EMA20: Point[];
      VWAP: Point[];
      RSI: Point[];
      BOLL: { upper: Point[]; middle: Point[]; lower: Point[] };
      MACD: { macd: Point[]; signal: Point[]; histogram: Point[] };
    };
  }>;
};
const legacy: Legacy = JSON.parse(readFileSync(new URL("./legacyValues.fixture.json", import.meta.url), "utf8"));

const registry = createIndicatorRegistry();
registerCoreIndicators(registry);
const definition = (key: string) => registry.get(key)!.definition;

describe.each(legacy.cases)("the core's Indicators on $name", ({ first, warmup, windowBars, values }) => {
  // What the chart now posts: the warmup bars and the window's, the window's first bar the anchor.
  const bars = legacy.bars.slice(first, first + warmup + windowBars);
  const windowTimes = new Set(bars.slice(warmup).map((b) => b.time));
  /** The chart draws the window's bars only, as the old code clipped its lines to them. */
  const drawn = (series: (number | null)[]): Point[] =>
    bars.flatMap((b, i) => (windowTimes.has(b.time) && series[i] !== null ? [{ time: b.time, value: series[i]! }] : []));
  const run = async (key: string, params: Record<string, number> = {}) =>
    calculateIndicator(definition(key), bars, { ...defaultParams(definition(key)), ...params }, warmup);

  it("SMA at 20, 50 and 200 is SMA20, SMA50 and SMA200", async () => {
    expect(drawn((await run("sma", { length: 20 })).sma)).toEqual(values.SMA20);
    expect(drawn((await run("sma", { length: 50 })).sma)).toEqual(values.SMA50);
    expect(drawn((await run("sma", { length: 200 })).sma)).toEqual(values.SMA200);
  });

  it("EMA at its default 20 is EMA20", async () => {
    expect(drawn((await run("ema")).ema)).toEqual(values.EMA20);
  });

  it("VWAP is anchored to the Chart Window's first bar", async () => {
    expect(drawn((await run("vwap")).vwap)).toEqual(values.VWAP);
  });

  it("RSI at its default 14 is RSI", async () => {
    expect(drawn((await run("rsi")).rsi)).toEqual(values.RSI);
  });

  it("Bollinger Bands at their defaults are BOLL", async () => {
    const bb = await run("bb");
    expect({ upper: drawn(bb.upper), middle: drawn(bb.middle), lower: drawn(bb.lower) }).toEqual(values.BOLL);
  });

  it("MACD at its defaults is MACD", async () => {
    const m = await run("macd");
    expect({ macd: drawn(m.macd), signal: drawn(m.signal), histogram: drawn(m.histogram) }).toEqual(values.MACD);
  });
});

describe("the core's Indicators", () => {
  it("start with the six of today's eight, registered through the same check as a Plugin's", () => {
    expect(registry.list().slice(0, 6).map((e) => [e.key, e.pluginId, e.definition.placement])).toEqual([
      ["sma", undefined, "price"],
      ["ema", undefined, "price"],
      ["vwap", undefined, "price"],
      ["rsi", undefined, "pane"],
      ["bb", undefined, "price"],
      ["macd", undefined, "pane"],
    ]);
    // #163 adds the rest of the built-in set after them (reference.test.ts).
    expect(CORE_INDICATORS).toHaveLength(21);
    expect(registry.list().every((e) => e.pluginId === undefined)).toBe(true);
  });

  it("calculate with edited parameters", async () => {
    const bars = legacy.bars;
    const sma5 = (await calculateIndicator(definition("sma"), bars, { length: 5 })).sma;
    expect(sma5.slice(0, 4)).toEqual([null, null, null, null]);
    expect(sma5[4]).toBeCloseTo(bars.slice(0, 5).reduce((s, b) => s + b.close, 0) / 5, 10);
    const wide = (await calculateIndicator(definition("bb"), bars, { length: 20, mult: 3 })).upper;
    const narrow = (await calculateIndicator(definition("bb"), bars, { length: 20, mult: 1 })).upper;
    expect(wide[30]!).toBeGreaterThan(narrow[30]!);
  });

  it("refuse a MACD whose fast length isn't shorter than its slow one, and take every other (#174)", () => {
    const macd = definition("macd");
    expect(resolveParams(macd, {})).toEqual({ fast: 12, slow: 26, signal: 9 });
    expect(resolveParams(macd, { fast: 25, slow: 26 })).toEqual({ fast: 25, slow: 26, signal: 9 });
    expect(resolveParams(macd, { fast: 1, slow: 1000, signal: 50 })).toEqual({ fast: 1, slow: 1000, signal: 50 });
    expect(() => resolveParams(macd, { fast: 26, slow: 26 })).toThrow("Fast length must be less than Slow length");
    expect(() => resolveParams(macd, { fast: 40 })).toThrow("Fast length must be less than Slow length");
    expect(() => resolveParams(macd, { slow: 5 })).toThrow("Fast length must be less than Slow length");
  });

  it("look back as far as their longest length needs, up to the 200 warmup bars the chart is served", () => {
    const lookback = (key: string, params: Record<string, number> = {}) =>
      lookbackOf(definition(key), { ...defaultParams(definition(key)), ...params });
    expect(lookback("sma", { length: 20 })).toBe(20);
    expect(lookback("sma", { length: 200 })).toBe(200);
    expect(lookback("sma", { length: 500 })).toBe(MAX_LOOKBACK_BARS);
    expect(lookback("vwap")).toBe(0);
    expect(lookback("bb")).toBe(20);
    // The smoothed ones take every warmup bar served, as the chart always gave them.
    expect(lookback("ema")).toBe(200);
    expect(lookback("rsi")).toBe(200);
    expect(lookback("macd")).toBe(200);
  });
});
