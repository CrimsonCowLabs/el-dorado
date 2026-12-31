import { describe, expect, it, vi } from "vitest";
import { registerCoreIndicators } from "./builtins.js";
import { chainCalculator, chainLineName, chainLookback, chainShapeProblem, chainUnavailable, MAX_CHAIN_LENGTH, type IndicatorChainSpec } from "./chain.js";
import { calculateIndicator, createIndicatorRegistry, defineIndicator, MAX_LOOKBACK_BARS, resolveParams } from "./registry.js";

// #209: an Indicator calculated from another Indicator's output, the chain calculated in order.

const closes = Array.from({ length: 80 }, (_, i) => 100 + 10 * Math.sin(i / 5) + i * 0.2);
const bars = closes.map((close, i) => ({ time: i * 86_400, open: close - 1, high: close + 2, low: close - 2, close, volume: 1000 + i }));

function setup() {
  const registry = createIndicatorRegistry();
  registerCoreIndicators(registry);
  let exampleOn = true;
  const calculate = vi.fn(({ bars: b }: { bars: readonly { close: number }[] }) => ({ value: b.map((x, i) => (i % 3 === 0 ? null : x.close * 2)) }));
  registry.register({
    key: "example:gappy",
    pluginId: "example",
    pluginName: "Example",
    enabled: () => exampleOn,
    definition: defineIndicator({
      id: "gappy",
      name: "Gappy",
      placement: "pane",
      parameters: [],
      outputs: [{ key: "value", label: "Gappy", color: "#ffffff" }],
      lookback: () => 3,
      calculate,
    }),
  });
  return { registry, calculate, switchOff: () => (exampleOn = false) };
}

const rsi14 = { indicator: "rsi", params: { length: 14 }, output: "rsi" };
const smaOfRsi: IndicatorChainSpec = { indicator: "sma", params: { length: 9 }, source: rsi14 };

describe("a chain's values", () => {
  it("are the Indicator calculated over its source's values, where the source has them", async () => {
    const { registry } = setup();
    const calc = chainCalculator(registry, bars, 0);
    const rsi = (await calc(rsi14)).rsi;
    const sma = (await calc(smaOfRsi)).sma;
    expect(sma).toHaveLength(bars.length);
    // By hand: the RSI's values as bars, an SMA 9 over them, put back at their bars.
    const first = rsi.findIndex((v) => v !== null);
    const rsiBars = bars.slice(first).map((b, i) => ({ ...b, open: rsi[first + i]!, high: rsi[first + i]!, low: rsi[first + i]!, close: rsi[first + i]! }));
    const sma9 = registry.get("sma")!.definition;
    const byHand = (await calculateIndicator(sma9, rsiBars, resolveParams(sma9, { length: 9 }))).sma;
    expect(sma.slice(first)).toEqual(byHand);
    expect(sma.slice(0, first + 8).every((v) => v === null)).toBe(true);
    expect(sma[first + 8]!).toBeCloseTo(rsi.slice(first, first + 9).reduce<number>((a, v) => a + v!, 0) / 9, 10);
  });

  it("leave out the bars where the source has a gap, and have none there", async () => {
    const { registry } = setup();
    const calc = chainCalculator(registry, bars, 0);
    const gappy = (await calc({ indicator: "example:gappy" })).value;
    const sma = (await calc({ indicator: "sma", params: { length: 2 }, source: { indicator: "example:gappy", output: "value" } })).sma;
    sma.forEach((v, i) => {
      if (gappy[i] === null) expect(v).toBeNull();
    });
    // Bars 1 and 2 have values, 3 doesn't; bar 4's SMA 2 is over bars 2 and 4, the gap skipped.
    expect(sma[2]).toBeCloseTo((gappy[1]! + gappy[2]!) / 2, 10);
    expect(sma[4]).toBeCloseTo((gappy[2]! + gappy[4]!) / 2, 10);
  });

  it("calculate each Indicator once, however many chains read it", async () => {
    const { registry, calculate } = setup();
    const calc = chainCalculator(registry, bars, 0);
    const source = { indicator: "example:gappy", output: "value" };
    await Promise.all([calc({ indicator: "example:gappy" }), calc({ indicator: "sma", params: { length: 2 }, source }), calc({ indicator: "ema", source })]);
    expect(calculate).toHaveBeenCalledTimes(1);
  });

  it("can't be calculated when the source can't, saying which and why", async () => {
    const { registry, switchOff } = setup();
    switchOff();
    const spec = { indicator: "sma", params: { length: 2 }, source: { indicator: "example:gappy", output: "value" } };
    await expect(chainCalculator(registry, bars, 0)(spec)).rejects.toThrow("its source Gappy can't be calculated: the Example Plugin is switched off");
    expect(chainUnavailable(registry, spec)).toBe("the Example Plugin is switched off");
    expect(chainUnavailable(registry, smaOfRsi)).toBeNull();
    await expect(chainCalculator(registry, bars, 0)({ indicator: "sma", source: { ...rsi14, output: "nope" } })).rejects.toThrow('its source RSI 14 has no output "nope"');
    await expect(chainCalculator(registry, bars, 0)({ indicator: "sma", source: { ...rsi14, params: { length: 0 } } })).rejects.toThrow(
      "its source RSI 0 can't be calculated: Length must be from 1 to 1000"
    );
  });
});

describe("a chain's warmup", () => {
  it("is its Indicators' lookbacks added up, up to the most the chart is served", () => {
    const { registry } = setup();
    expect(chainLookback(registry, { indicator: "sma", params: { length: 5 }, source: { indicator: "sma", params: { length: 20 }, output: "sma" } })).toBe(25);
    expect(chainLookback(registry, smaOfRsi)).toBe(MAX_LOOKBACK_BARS);
  });
});

describe("a chain's shape", () => {
  const deep = (n: number): IndicatorChainSpec => (n === 1 ? { indicator: "sma" } : { indicator: "sma", source: { ...deep(n - 1), output: "sma" } });

  it("is at most MAX_CHAIN_LENGTH Indicators, each source naming an Indicator and an output", () => {
    expect(chainShapeProblem(deep(MAX_CHAIN_LENGTH))).toBeNull();
    expect(chainShapeProblem(deep(MAX_CHAIN_LENGTH + 1))).toMatch(/at most 4 deep/);
    expect(chainShapeProblem({ indicator: "sma", source: { indicator: "rsi" } })).toMatch(/another Indicator's output/);
    expect(chainShapeProblem({ indicator: "sma", source: "rsi" })).toMatch(/another Indicator's output/);
  });

  it("is named as the legend names it, its source in brackets", () => {
    const { registry } = setup();
    expect(chainLineName(registry, { ...smaOfRsi, output: "sma" })).toBe("SMA 9 (RSI 14)");
    expect(chainLineName(registry, { indicator: "sma", params: { length: 9 }, output: "sma", source: { indicator: "macd", params: {}, output: "signal" } })).toBe(
      "SMA 9 (MACD 12 26 9 Signal)"
    );
  });
});
