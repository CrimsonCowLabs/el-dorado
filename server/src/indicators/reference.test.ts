import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { IndicatorBar } from "@crimsoncowlabs/el-dorado-plugin-api";
import { registerCoreIndicators } from "./builtins.js";
import { aheadOf, calculateIndicator, createIndicatorRegistry, defaultParams, lookbackOf } from "./registry.js";
import { rmaOf, rsiOf, trueRange } from "./series.js";

// #163: the rest of the core's built-in Indicators, at their default parameters (TradingView's),
// held to published reference values for one fixed series of Price Bars.
//
// The source is TA-Lib (https://ta-lib.org), the open-source library most charting packages check
// themselves against: referenceValues.fixture.json holds the 252 daily bars of TA-Lib's own
// regression tests (src/tools/ta_regtest/test_data.c in github.com/TA-Lib/ta-lib) and TA-Lib
// 0.8.4's output over them, from its Python wrapper:
//
//   WMA(close, 9)   EMA(close, 20)   ATR(10), ATR(14)   MAX(high, 20), MIN(low, 20)
//   MIDPRICE(9), MIDPRICE(26), MIDPRICE(52)   SAR(0.02, 0.2)   STOCH(14, 1, SMA, 3, SMA)
//   STOCHRSI(14, 14, 3, SMA) and SMA(its fastD, 3)   ADX, PLUS_DI, MINUS_DI(14)   CCI(20)
//   OBV   MFI(14)   WILLR(14)   SMA(volume, 20)
//
// To make it again: `pip install TA-Lib numpy`, read the five 252-value arrays of test_data.c
// (TA_SREF_{open,high,low,close,volume}_daily_ref_0_PRIV) and call talib.WMA(close, 9),
// talib.STOCH(high, low, close, 14, 1, 0, 3, 0) and the rest as listed, with NaN as null.
//
// Where TradingView's built-ins and TA-Lib differ, the Indicators follow TradingView (their Pine
// definitions, in the Pine Script reference) and the tests say how:
//   - Wilder's smoothing (ATR, ADX/DMI, Keltner's ATR): TradingView seeds it with the average of
//     the first values, the first bar's range (high - low) included; TA-Lib leaves the first bar
//     out (ATR) or seeds with a sum (DMI). The seeds' difference fades bar by bar, so the values
//     are held to TA-Lib's once it has, and ATR's smoothing is held to TA-Lib's exactly over the
//     same true ranges.
//   - Parabolic SAR: TradingView starts the trend at the second bar from whether it closed up;
//     TA-Lib from the first two bars' directional movement. They agree from the first reversal on.
//   - OBV: TradingView's starts at 0, TA-Lib's at the first bar's volume.
//   - MFI: TradingView counts the first bar as both an up and a down flow, so its first value is
//     a bar before TA-Lib's; from TA-Lib's first on they agree.
//   - Supertrend has no TA-Lib function: its ATR is held to TA-Lib's as above, and its bands and
//     trend to a worked example, by hand, of TradingView's `ta.supertrend` definition.

type Reference = { bars: IndicatorBar[]; talib: Record<string, (number | null)[]> };
const ref: Reference = JSON.parse(readFileSync(new URL("./referenceValues.fixture.json", import.meta.url), "utf8"));
const { bars, talib } = ref;

const registry = createIndicatorRegistry();
registerCoreIndicators(registry);
const definition = (key: string) => {
  const entry = registry.get(key);
  if (!entry) throw new Error(`no Indicator ${key}`);
  return entry.definition;
};
const run = (key: string, over: readonly IndicatorBar[] = bars, params: Record<string, number> = {}) =>
  calculateIndicator(definition(key), over, { ...defaultParams(definition(key)), ...params });

/** Ours holds TA-Lib's value at every bar from `from` (TA-Lib's first by default) to `digits`
 * decimals, and none where TA-Lib has none from there; before its first value it has none. */
function expectReference(ours: readonly (number | null)[], theirs: readonly (number | null)[], { from, digits = 9, offset = 0 }: { from?: number; digits?: number; offset?: number } = {}) {
  const first = theirs.findIndex((v) => v !== null);
  const start = from ?? first;
  expect(ours.slice(0, ours.findIndex((v) => v !== null))).toEqual(Array(ours.findIndex((v) => v !== null)).fill(null));
  for (let i = start; i < theirs.length; i++) {
    if (theirs[i] === null) {
      expect(ours[i], `bar ${i}`).toBeNull();
      continue;
    }
    expect(ours[i], `bar ${i}`).not.toBeNull();
    expect(ours[i]!, `bar ${i}`).toBeCloseTo((theirs[i] as number) + offset, digits);
  }
}

/** Where the first value is. */
const firstAt = (values: readonly (number | null)[]) => values.findIndex((v) => v !== null);

describe("the rest of the core's Indicators against TA-Lib's reference values", () => {
  it("WMA 9 is TA-Lib's WMA(9)", async () => {
    const { wma } = await run("wma");
    expect(firstAt(wma)).toBe(8);
    expectReference(wma, talib.WMA);
  });

  it("Keltner Channels 20, 2, ATR 10: an EMA(20) basis, exactly TA-Lib's, with bands 2 ATR(10) away", async () => {
    const kc = await run("keltner");
    expectReference(kc.basis, talib.EMA20);
    const band = (sign: number) => talib.EMA20.map((e, i) => (e === null || talib.ATR10[i] === null ? null : e + sign * 2 * (talib.ATR10[i] as number)));
    // The ATR's seed (see above) has faded below a millionth by bar 150.
    expectReference(kc.upper, band(1), { from: 150, digits: 6 });
    expectReference(kc.lower, band(-1), { from: 150, digits: 6 });
    // TradingView's ATR starts a bar before TA-Lib's, so the bands do too.
    expect(firstAt(kc.upper)).toBe(19);
  });

  it("Donchian Channels 20 are TA-Lib's MAX(high, 20), MIN(low, 20) and their midpoint", async () => {
    const dc = await run("donchian");
    expectReference(dc.upper, talib.MAX20);
    expectReference(dc.lower, talib.MIN20);
    expectReference(dc.basis, talib.MIDPRICE9.map((_, i) => (talib.MAX20[i] === null ? null : ((talib.MAX20[i] as number) + (talib.MIN20[i] as number)) / 2)));
  });

  it("Ichimoku 9, 26, 52, 26: TA-Lib's MIDPRICE lines, the leading spans 25 bars ahead and the lagging span 25 back", async () => {
    const ich = await run("ichimoku");
    expect(aheadOf(definition("ichimoku"), defaultParams(definition("ichimoku")))).toBe(25);
    for (const series of Object.values(ich)) expect(series).toHaveLength(bars.length + 25);
    const ahead = (values: readonly (number | null)[]) => [...values, ...Array(25).fill(null)];
    expectReference(ich.conversion, ahead(talib.MIDPRICE9));
    expectReference(ich.base, ahead(talib.MIDPRICE26));
    const spanA = talib.MIDPRICE26.map((b, i) => (b === null ? null : (b + (talib.MIDPRICE9[i] as number)) / 2));
    expectReference(ich.span_a, [...Array(25).fill(null), ...spanA]);
    expectReference(ich.span_b, [...Array(25).fill(null), ...talib.MIDPRICE52]);
    // The cloud reaches 25 bars past the last bar: the leading spans there are the last bar's lines.
    expect(ich.span_a[bars.length + 24]).toBeCloseTo(spanA[bars.length - 1]!, 9);
    expect(ich.span_b[bars.length + 24]).toBeCloseTo(talib.MIDPRICE52[bars.length - 1]!, 9);
    expect(ich.conversion.slice(bars.length)).toEqual(Array(25).fill(null));
    // The lagging span is each close, drawn 25 bars before its own.
    expect(ich.lagging.slice(0, bars.length - 25)).toEqual(bars.slice(25).map((b) => b.close));
    expect(ich.lagging.slice(bars.length - 25)).toEqual(Array(50).fill(null));
  });

  it("Parabolic SAR 0.02, 0.02, 0.2 is TA-Lib's SAR(0.02, 0.2) from the first reversal on", async () => {
    const { sar } = await run("psar");
    expect(firstAt(sar)).toBe(1);
    expectReference(sar, talib.SAR, { from: 7 });
    expect(definition("psar").outputs[0].kind).toBe("dots");
  });

  it("Stochastic 14, 1, 3 is TA-Lib's STOCH(14, 1, 3), and its %K is 100 + Williams %R", async () => {
    const st = await run("stoch");
    expectReference(st.k, talib.STOCH_K);
    expectReference(st.d, talib.STOCH_D);
    // TA-Lib gives %K only from %D's first bar; ours has it from its own first, bar 13.
    expect(firstAt(st.k)).toBe(13);
    talib.WILLR.forEach((r, i) => r !== null && expect(st.k[i]!).toBeCloseTo(100 + r, 9));
  });

  it("Stoch RSI 3, 3, 14, 14 is TA-Lib's STOCHRSI(14, 14, 3) fastD as K, and that averaged over 3 as D", async () => {
    const sr = await run("stoch-rsi");
    expectReference(sr.k, talib.STOCHRSI_FASTD);
    expectReference(sr.d, talib.STOCHRSI_FASTD_SMA3);
  });

  it("ATR 14 is TA-Lib's ATR(14), its smoothing exactly over the same true ranges", async () => {
    const { atr } = await run("atr");
    // TradingView counts the first bar's range, so its ATR starts a bar sooner, at bar 13.
    expect(firstAt(atr)).toBe(13);
    expectReference(atr, talib.ATR14, { from: 200, digits: 6 });
    // Over the true ranges from the second bar, as TA-Lib takes them, the smoothing is TA-Lib's.
    expectReference(rmaOf(trueRange(bars, false), 14), talib.ATR14);
  });

  it("ADX/DMI 14, 14 is TA-Lib's ADX, PLUS_DI and MINUS_DI(14), once their seeds have faded", async () => {
    const d = await run("dmi");
    expect([firstAt(d.plus_di), firstAt(d.minus_di), firstAt(d.adx)]).toEqual([14, 14, 27]);
    expectReference(d.plus_di, talib.PLUS_DI, { from: 200, digits: 5 });
    expectReference(d.minus_di, talib.MINUS_DI, { from: 200, digits: 5 });
    expectReference(d.adx, talib.ADX, { from: 220, digits: 4 });
  });

  it("CCI 20 is TA-Lib's CCI(20)", async () => {
    expectReference((await run("cci")).cci, talib.CCI);
  });

  it("OBV is TA-Lib's OBV less the first bar's volume: it starts at 0", async () => {
    const { obv } = await run("obv");
    expect(obv[0]).toBe(0);
    expectReference(obv, talib.OBV, { offset: -bars[0].volume });
  });

  it("MFI 14 is TA-Lib's MFI(14), from a bar sooner", async () => {
    const { mfi } = await run("mfi");
    expect(firstAt(mfi)).toBe(13);
    expectReference(mfi, talib.MFI);
  });

  it("Williams %R 14 is TA-Lib's WILLR(14)", async () => {
    expectReference((await run("willr")).willr, talib.WILLR);
  });

  it("Volume is each bar's volume, by whether it closed up, with TA-Lib's SMA(volume, 20)", async () => {
    const v = await run("volume");
    bars.forEach((b, i) => {
      expect(v.up[i]).toBe(b.close >= b.open ? b.volume : null);
      expect(v.down[i]).toBe(b.close < b.open ? b.volume : null);
    });
    expectReference(v.ma, talib.VOLUME_SMA20);
  });
});

describe("Supertrend", () => {
  it("on TA-Lib's bars, with its ATR 10 once the seed has faded, is each bar's band 3 ATRs from hl2 or the band held from the bar before", async () => {
    const st = await run("supertrend");
    const line = st.up.map((u, i) => u ?? st.down[i]);
    expect(firstAt(line)).toBe(9);
    // Every bar has one trend's value, never both.
    st.up.forEach((u, i) => i >= 9 && expect((u === null) !== (st.down[i] === null)).toBe(true));
    let own = 0;
    for (let i = 150; i < bars.length; i++) {
      const b = bars[i];
      const band = (b.high + b.low) / 2 + (st.up[i] !== null ? -3 : 3) * (talib.ATR10[i] as number);
      const value = line[i] as number;
      const sameTrend = (st.up[i] === null) === (st.up[i - 1] === null);
      if (Math.abs(value - band) < 1e-6) own++;
      // A band only ever closes in on the price while its trend holds: an up line never falls, a down line never rises.
      else if (sameTrend) expect(value, `bar ${i}`).toBe(line[i - 1]);
      else throw new Error(`bar ${i}: a new trend starts at its own band`);
      // The line is under the close in an up trend and over it in a down trend.
      if (st.up[i] !== null) expect(value).toBeLessThanOrEqual(b.close);
      else expect(value).toBeGreaterThanOrEqual(b.close);
    }
    expect(own).toBeGreaterThan(10);
  });

  it("follows TradingView's definition in a worked example: ATR 1, factor 1", async () => {
    // With an ATR of 1 the ATR is each bar's true range, so the bands are hl2 ± its true range.
    //   bar  high low close  TR  hl2  bands    held bands  trend
    //   0    10   8   9      2   9    11 / 7   11 / 7      down (no ATR before): 11
    //   1    11   9   10     2   10   12 / 8   11 / 8      down, 10 not above 11: 11
    //   2    14   12  13.5   4   13   17 / 9   11 / 9      up, 13.5 above 11: 9
    //   3    15   13  14     2   14   16 / 12  16 / 12     up (the upper band let go after the close above it), 14 not below 12: 12
    //   4    13   9   9.5    5   11   16 / 6   16 / 12     down, 9.5 below 12: 16
    const rows = [
      [10, 8, 9],
      [11, 9, 10],
      [14, 12, 13.5],
      [15, 13, 14],
      [13, 9, 9.5],
    ];
    const worked = rows.map(([high, low, close], i) => ({ time: i * 60, open: close, high, low, close, volume: 0 }));
    const st = await run("supertrend", worked, { atr_length: 1, factor: 1 });
    expect(st.up).toEqual([null, null, 9, 12, null]);
    expect(st.down).toEqual([11, 11, null, null, 16]);
  });
});

describe("RSI (Stoch RSI's)", () => {
  it("is 100 with no losses, gains or not, as Pine's ta.rsi is, and 0 with no gains", () => {
    expect(rsiOf([1, 1, 1, 1], 2).slice(2)).toEqual([100, 100]);
    expect(rsiOf([4, 3, 2, 1], 2).slice(2)).toEqual([0, 0]);
  });
});

describe("the whole built-in set", () => {
  it("is registered through the same check as a Plugin's, over the price or in a pane as TradingView draws them", () => {
    expect(registry.list().map((e) => [e.key, e.definition.placement])).toEqual([
      ["sma", "price"],
      ["ema", "price"],
      ["vwap", "price"],
      ["rsi", "pane"],
      ["bb", "price"],
      ["macd", "pane"],
      ["wma", "price"],
      ["keltner", "price"],
      ["donchian", "price"],
      ["ichimoku", "price"],
      ["psar", "price"],
      ["supertrend", "price"],
      ["stoch", "pane"],
      ["stoch-rsi", "pane"],
      ["atr", "pane"],
      ["dmi", "pane"],
      ["cci", "pane"],
      ["obv", "pane"],
      ["mfi", "pane"],
      ["willr", "pane"],
      ["volume", "pane"],
    ]);
  });

  it("has TradingView's default parameters", () => {
    const defaults = Object.fromEntries(registry.list().map((e) => [e.key, defaultParams(e.definition)]));
    expect(defaults).toMatchObject({
      wma: { length: 9 },
      keltner: { length: 20, mult: 2, atr_length: 10 },
      donchian: { length: 20 },
      ichimoku: { conversion: 9, base: 26, span_b: 52, displacement: 26 },
      psar: { start: 0.02, increment: 0.02, max: 0.2 },
      supertrend: { atr_length: 10, factor: 3 },
      stoch: { k_length: 14, k_smoothing: 1, d_smoothing: 3 },
      "stoch-rsi": { k_smoothing: 3, d_smoothing: 3, rsi_length: 14, stoch_length: 14 },
      atr: { length: 14 },
      dmi: { adx_smoothing: 14, di_length: 14 },
      cci: { length: 20 },
      obv: {},
      mfi: { length: 14 },
      willr: { length: 14 },
      volume: { length: 20 },
    });
  });

  it("calculates with edited parameters", async () => {
    const wma5 = (await run("wma", bars, { length: 5 })).wma;
    const weighted = bars.slice(0, 5).reduce((s, b, i) => s + b.close * (i + 1), 0) / 15;
    expect(wma5[4]).toBeCloseTo(weighted, 9);
    const wide = await run("donchian", bars, { length: 50 });
    expect(firstAt(wide.upper)).toBe(49);
    const ich = await run("ichimoku", bars, { displacement: 10 });
    expect(ich.span_a).toHaveLength(bars.length + 9);
  });

  it("looks back as far as each one's values need, up to the 200 warmup bars served", () => {
    const lookback = (key: string, params: Record<string, number> = {}) => lookbackOf(definition(key), { ...defaultParams(definition(key)), ...params });
    expect(lookback("wma")).toBe(9);
    expect(lookback("donchian")).toBe(20);
    // Span B's 52 bars, ending 25 bars before the bar it is drawn at.
    expect(lookback("ichimoku")).toBe(77);
    expect(lookback("stoch")).toBe(16);
    expect(lookback("cci")).toBe(20);
    expect(lookback("mfi")).toBe(14);
    expect(lookback("willr")).toBe(14);
    expect(lookback("volume")).toBe(20);
    expect(lookback("obv")).toBe(0);
    // Wilder's smoothing and the SAR depend on every bar before, so they take all 200.
    for (const key of ["keltner", "psar", "supertrend", "stoch-rsi", "atr", "dmi"]) expect(lookback(key)).toBe(200);
  });

  it("draws Parabolic SAR as dots, Volume as histograms, and fills the channels and Ichimoku's cloud", () => {
    expect(definition("volume").outputs.map((o) => o.kind)).toEqual(["histogram", "histogram", "line"]);
    expect(definition("ichimoku").fills).toEqual([
      { key: "cloud", label: "Cloud", from: "span_a", to: "span_b", color: "#43a047", negativeColor: "#f44336" },
    ]);
    expect(definition("keltner").fills?.[0]).toMatchObject({ from: "upper", to: "lower" });
    expect(definition("donchian").fills?.[0]).toMatchObject({ from: "upper", to: "lower" });
  });
});
