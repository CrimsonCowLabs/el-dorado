import { describe, expect, it } from "vitest";
import type { Candle } from "./api";
import {
  barsFingerprint,
  calculationBars,
  calculationWait,
  CALCULATION_INTERVAL_MS,
  indicatorLabel,
  indicatorSpecs,
  lookbackSpecs,
  outputStyle,
  paramsOf,
  paramsProblem,
  paramValueProblem,
  resolvedParamsProblem,
  shownIndicators,
  valuesByCopy,
  aheadTimes,
  mostBarsAhead,
  fillStyle,
  indicatorLineChoices,
  paneOf,
} from "./chartIndicators";
import type { ChartIndicator } from "./chartState";
import type { IndicatorInfo } from "./indicatorsApi";

// #162: the chart's saved Indicator copies, matched with the registered Indicators the server
// lists, and the values it calculates for them.

const sma: IndicatorInfo = {
  key: "sma",
  name: "Simple Moving Average",
  shortName: "SMA",
  placement: "price",
  parameters: [{ key: "length", label: "Length", type: "integer", default: 20, min: 1 }],
  outputs: [{ key: "sma", label: "SMA", kind: "line", color: "#ffd966" }],
};
const macd: IndicatorInfo = {
  key: "macd",
  name: "MACD",
  shortName: "MACD",
  placement: "pane",
  parameters: [
    { key: "fast", label: "Fast", type: "integer", default: 12, lessThan: "slow" },
    { key: "slow", label: "Slow", type: "integer", default: 26 },
    { key: "signal", label: "Signal", type: "integer", default: 9 },
  ],
  outputs: [
    { key: "histogram", label: "Histogram", kind: "histogram", color: "#057d38", negativeColor: "#9e2a2a" },
    { key: "macd", label: "MACD", kind: "line", color: "#ff9900" },
  ],
};
const copy = (id: string, indicator: string, params: Record<string, number> = {}, styles = {}): ChartIndicator => ({ id, indicator, params, styles });
const copies = [copy("a", "sma", { length: 50 }), copy("b", "example:momentum"), copy("c", "macd", { fast: 5 })];

describe("paramsProblem (#174)", () => {
  it("names the rule a parameter breaks by not being less than the one its lessThan names", () => {
    expect(paramsProblem(macd, { fast: 12, slow: 26, signal: 9 })).toBeNull();
    expect(paramsProblem(macd, { fast: 25, slow: 26, signal: 9 })).toBeNull();
    expect(paramsProblem(macd, { fast: 26, slow: 26, signal: 9 })).toBe("Fast must be less than Slow");
    expect(paramsProblem(macd, { fast: 40, slow: 26, signal: 9 })).toBe("Fast must be less than Slow");
    expect(paramsProblem(sma, { length: 20 })).toBeNull();
  });
});

describe("paramValueProblem and resolvedParamsProblem (#180)", () => {
  it("say why a parameter's value isn't one it can take, as the server words it", () => {
    const length = { key: "length", label: "Length", type: "integer" as const, default: 20, min: 1, max: 1000 };
    expect(paramValueProblem(length, 20)).toBeNull();
    expect(paramValueProblem(length, 2.5)).toBe("Length must be a whole number");
    expect(paramValueProblem(length, Number.NaN)).toBe("Length must be a whole number");
    expect(paramValueProblem(length, 0)).toBe("Length must be from 1 to 1000");
    expect(paramValueProblem({ ...length, max: undefined }, 0)).toBe("Length must be 1 or more");
    expect(paramValueProblem({ ...length, type: "number", min: undefined }, Number.POSITIVE_INFINITY)).toBe("Length must be a finite number");
  });

  it("check each parameter, then the rules between them, a parameter left out taken as its default", () => {
    expect(resolvedParamsProblem(sma, { length: 0 })).toBe("Length must be 1 or more");
    expect(resolvedParamsProblem(macd, { fast: 26 })).toBe("Fast must be less than Slow");
    expect(resolvedParamsProblem(macd, {})).toBeNull();
  });
});

describe("shownIndicators", () => {
  it("keeps the copies whose Indicator is listed, in order, until the list has come", () => {
    expect(shownIndicators(copies, undefined)).toEqual([]);
    expect(shownIndicators(copies, [sma, macd]).map((s) => s.copy.id)).toEqual(["a", "c"]);
  });
});

describe("a shown copy", () => {
  const [a, c] = shownIndicators(copies, [sma, macd]);

  it("has its own parameters over the Indicator's defaults", () => {
    expect(paramsOf(c)).toEqual({ fast: 5, slow: 26, signal: 9 });
    expect(indicatorSpecs([a, c])).toEqual([
      { indicator: "sma", params: { length: 50 } },
      { indicator: "macd", params: { fast: 5, slow: 26, signal: 9 } },
    ]);
  });

  it("is labelled by its short name and parameters", () => {
    expect(indicatorLabel(a)).toBe("SMA 50");
    expect(indicatorLabel(c)).toBe("MACD 5 26 9");
  });

  it("draws an output in the User's style over the Indicator's own", () => {
    expect(outputStyle(a.copy, sma.outputs[0])).toEqual({ color: "#ffd966", negativeColor: "#ffd966", width: 1 });
    expect(outputStyle(copy("x", "sma", {}, { sma: { color: "#123456", width: 3 } }), sma.outputs[0])).toEqual({
      color: "#123456",
      negativeColor: "#123456",
      width: 3,
    });
    expect(outputStyle(c.copy, macd.outputs[0])).toMatchObject({ color: "#057d38", negativeColor: "#9e2a2a" });
  });
});

describe("lookbackSpecs", () => {
  it("asks for every saved copy, listed or not, with its own parameters", () => {
    expect(lookbackSpecs(copies)).toEqual([
      { indicator: "sma", params: { length: 50 } },
      { indicator: "example:momentum", params: {} },
      { indicator: "macd", params: { fast: 5 } },
    ]);
  });
});

describe("valuesByCopy", () => {
  it("keys each output's values by its bar's time, leaving out bars with none, and keeps an error", () => {
    const shown = shownIndicators([copy("a", "sma"), copy("c", "macd")], [sma, macd]);
    const values = valuesByCopy(shown, [10, 20, 30], [{ values: { sma: [null, 1.5, 2.5] } }, { error: "no data" }]);
    expect(values.get("a")).toEqual({ outputs: { sma: new Map([[20, 1.5], [30, 2.5]]) }, ahead: [] });
    expect(values.get("c")).toEqual({ error: "no data" });
  });

  it("keys values past the last bar by the times ahead of it, a Bar Interval apart (#163)", () => {
    const shown = shownIndicators([copy("a", "sma")], [sma]);
    const values = valuesByCopy(shown, [60, 120, 180], [{ values: { sma: [1, 2, 3, 4, null, 6] } }]);
    expect(values.get("a")).toEqual({ outputs: { sma: new Map([[60, 1], [120, 2], [180, 3], [240, 4], [360, 6]]) }, ahead: [240, 300, 360] });
  });
});

describe("aheadTimes (#163)", () => {
  const DAY = 86_400;
  // 2026-12-21 is a Monday.
  const monday = Date.UTC(2026, 11, 21) / 1000;

  it("steps on from the last bar by the bars' interval", () => {
    expect(aheadTimes([0, 300, 600, 900], 3)).toEqual([1200, 1500, 1800]);
    // A gap (the night, say) doesn't widen the step.
    expect(aheadTimes([0, 300, 10_000, 10_300], 2)).toEqual([10_600, 10_900]);
    expect(aheadTimes([0, 300], 0)).toEqual([]);
  });

  it("skips weekends for daily bars, as the bars do", () => {
    const week = [0, 1, 2, 3, 4].map((d) => monday + d * DAY);
    expect(aheadTimes(week, 3)).toEqual([monday + 7 * DAY, monday + 8 * DAY, monday + 9 * DAY]);
  });

  it("keeps weekends for daily bars that have them, as crypto's do", () => {
    const days = [0, 1, 2, 3, 4, 5, 6].map((d) => monday + d * DAY);
    expect(aheadTimes(days, 2)).toEqual([monday + 7 * DAY, monday + 8 * DAY]);
  });

  it("has no times to step from with fewer than two bars", () => {
    expect(aheadTimes([100], 2)).toEqual([]);
  });
});

describe("mostBarsAhead (#177)", () => {
  const outputs = { a: new Map<number, number>() };
  it("is the most bars any copy draws past the last bar", () => {
    const values = new Map([
      ["sma", { outputs, ahead: [] }],
      ["ich", { outputs, ahead: [1, 2, 3] }],
      ["bad", { error: "no" }],
    ]);
    expect(mostBarsAhead(values)).toBe(3);
  });

  it("is none without values, or with none ahead", () => {
    expect(mostBarsAhead(null)).toBe(0);
    expect(mostBarsAhead(new Map([["sma", { outputs, ahead: [] }]]))).toBe(0);
  });
});

describe("fillStyle (#163)", () => {
  const cloud = { key: "cloud", label: "Cloud", from: "a", to: "b", color: "#43a047", negativeColor: "#f44336" };

  it("is the Indicator's colours, or the User's over them, and one colour for both sides with no negativeColor", () => {
    expect(fillStyle(copy("a", "ichimoku"), cloud)).toEqual({ color: "#43a047", negativeColor: "#f44336" });
    const edited = { ...copy("a", "ichimoku"), styles: { cloud: { color: "#000000" } } };
    expect(fillStyle(edited, cloud)).toEqual({ color: "#000000", negativeColor: "#f44336" });
    expect(fillStyle(copy("a", "kc"), { key: "bg", label: "Background", from: "a", to: "b", color: "#2962ff" })).toEqual({
      color: "#2962ff",
      negativeColor: "#2962ff",
    });
  });
});

describe("calculationBars", () => {
  const bar = (time: number, close = 10): Candle => ({ time, open: 10, high: 12, low: 9, close, volume: 1 });
  const hidden = [bar(1), bar(2)];
  const drawn = [bar(3), bar(4)];

  it("is the hidden warmup bars, then the drawn ones", () => {
    expect(calculationBars(hidden, drawn, null)).toEqual([...hidden, ...drawn]);
  });

  it("takes the live bar in place of the last drawn one when it is that bar, so the Indicators tick", () => {
    const live = bar(4, 11.5);
    expect(calculationBars(hidden, drawn, live)).toEqual([...hidden, bar(3), live]);
    expect(calculationBars(hidden, drawn, bar(5, 11.5))).toEqual([...hidden, ...drawn]);
  });
});

describe("calculationWait (#173)", () => {
  const bar = (time: number, close = 10): Candle => ({ time, open: 10, high: 12, low: 9, close, volume: 1 });
  const bars = [bar(1), bar(2), bar(3)];
  const sent = { key: "AAPL|sma", bars, at: 1_000 };
  const soon = sent.at + 100;

  it("sends the first calculation, and another chart's, symbol's or Indicators', at once", () => {
    expect(calculationWait(null, { key: "AAPL|sma", bars }, soon, false)).toBe(0);
    expect(calculationWait(sent, { key: "AAPL|ema", bars }, soon, true)).toBe(0);
  });

  it("sends bars that aren't the last ones carried on at once: older bars loaded, a replay started earlier", () => {
    expect(calculationWait(sent, { key: sent.key, bars: [bar(0), ...bars] }, soon, true)).toBe(0);
    expect(calculationWait(sent, { key: sent.key, bars: bars.slice(0, 2) }, soon, true)).toBe(0);
    // An earlier bar revised by a refetch.
    expect(calculationWait(sent, { key: sent.key, bars: [bar(1), bar(2, 11), bar(3)] }, soon, true)).toBe(0);
  });

  it("holds a live tick or a replay step until the last calculation is answered and the interval since it has passed", () => {
    const ticked = { key: sent.key, bars: [bar(1), bar(2), bar(3, 10.5)] };
    const stepped = { key: sent.key, bars: [...bars, bar(4)] };
    for (const wanted of [ticked, stepped]) {
      expect(calculationWait(sent, wanted, soon, true)).toBeNull();
      expect(calculationWait(sent, wanted, soon, false)).toBe(CALCULATION_INTERVAL_MS - 100);
      expect(calculationWait(sent, wanted, sent.at + CALCULATION_INTERVAL_MS, false)).toBe(0);
    }
  });

  it("takes the same bars at once, as they ask for no calculation", () => {
    expect(calculationWait(sent, { key: sent.key, bars: bars.map((b) => ({ ...b })) }, soon, true)).toBe(0);
  });
});

describe("barsFingerprint", () => {
  it("changes when any bar does, and not otherwise", () => {
    const bars: Candle[] = [1, 2, 3].map((time) => ({ time, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 }));
    expect(barsFingerprint(bars)).toBe(barsFingerprint(bars.map((b) => ({ ...b }))));
    expect(barsFingerprint(bars)).not.toBe(barsFingerprint([bars[0], { ...bars[1], close: 1.6 }, bars[2]]));
    expect(barsFingerprint(bars)).not.toBe(barsFingerprint(bars.slice(1)));
  });
});

describe("indicatorLineChoices (#171)", () => {
  it("names each shown copy's lines as the legend does, with its value at the last bar", () => {
    const shown = shownIndicators([copy("a", "sma", { length: 50 }), copy("c", "macd", { fast: 5 })], [sma, macd]);
    const values = new Map([
      ["a", { outputs: { sma: new Map([[100, 12.5]]) }, ahead: [] }],
      ["c", { error: "failed" }],
    ]);
    expect(indicatorLineChoices(shown, values, 100)).toEqual([
      { key: "a:sma", copyId: "a", ref: { indicator: "sma", params: { length: 50 }, output: "sma" }, label: "SMA 50", last: 12.5 },
      { key: "c:histogram", copyId: "c", ref: { indicator: "macd", params: { fast: 5, slow: 26, signal: 9 }, output: "histogram" }, label: "MACD 5 26 9 Histogram", last: null },
      { key: "c:macd", copyId: "c", ref: { indicator: "macd", params: { fast: 5, slow: 26, signal: 9 }, output: "macd" }, label: "MACD 5 26 9 MACD", last: null },
    ]);
  });
});

describe("a copy on another's output (#209)", () => {
  const rsi: IndicatorInfo = { ...sma, key: "rsi", shortName: "RSI", placement: "pane", parameters: [{ ...sma.parameters[0], default: 14 }], outputs: [{ key: "rsi", label: "RSI", kind: "line", color: "#ff9900" }] };
  const on = (c: ChartIndicator, source: string, output: string): ChartIndicator => ({ ...c, source: { copy: source, output } });
  const chart = [copy("r", "rsi"), on(copy("s", "sma", { length: 9 }), "r", "rsi"), on(copy("m", "sma"), "c", "macd"), copy("c", "macd"), on(copy("x", "sma"), "b", "value"), copy("b", "example:momentum")];

  it("is shown with what it reads while that is shown, and named with it", () => {
    const shown = shownIndicators(chart, [sma, rsi, macd]);
    // x reads the momentum copy, which isn't listed, so it isn't shown either.
    expect(shown.map((s) => s.copy.id)).toEqual(["r", "s", "m", "c"]);
    expect(shown.map(indicatorLabel)).toEqual(["RSI 14", "SMA 9 (RSI 14)", "SMA 20 (MACD 12 26 9 MACD)", "MACD 12 26 9"]);
    // Drawn in its source's pane, a pane Indicator in its own.
    expect(shown.map(paneOf)).toEqual(["r", "r", "c", "c"]);
  });

  it("is calculated with the chain it reads, nested, for the chart, its warmup and its alerts", () => {
    const shown = shownIndicators(chart, [sma, rsi, macd]);
    const rsiSpec = { indicator: "rsi", params: { length: 14 } };
    expect(indicatorSpecs(shown)[1]).toEqual({ indicator: "sma", params: { length: 9 }, source: { ...rsiSpec, output: "rsi" } });
    expect(lookbackSpecs(chart)[1]).toEqual({ indicator: "sma", params: { length: 9 }, source: { indicator: "rsi", params: {}, output: "rsi" } });
    expect(lookbackSpecs(chart)[4]).toEqual({ indicator: "sma", params: {}, source: { indicator: "example:momentum", params: {}, output: "value" } });
    const [, line] = indicatorLineChoices(shown, null, null);
    expect(line).toMatchObject({ copyId: "s", label: "SMA 9 (RSI 14)", ref: { indicator: "sma", params: { length: 9 }, output: "sma", source: { ...rsiSpec, output: "rsi" } } });
  });
});
