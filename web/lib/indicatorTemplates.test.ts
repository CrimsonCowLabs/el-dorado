import { describe, expect, it } from "vitest";
import { MAX_CHART_INDICATORS, type ChartIndicator } from "./chartState";
import type { IndicatorInfo } from "./indicatorsApi";
import { appliedMessage, applyTemplate, templateOfChart, type IndicatorTemplate } from "./indicatorTemplates";

// Indicator templates (#208): a chart's Indicators saved by name and applied to any chart.

const length = (def: number) => ({ key: "length", label: "Length", type: "integer" as const, default: def });
const INFOS: IndicatorInfo[] = [
  { key: "sma", name: "Simple Moving Average", shortName: "SMA", placement: "price", parameters: [length(20)], outputs: [{ key: "sma", label: "SMA", kind: "line", color: "#ffd966" }] },
  { key: "rsi", name: "Relative Strength Index", shortName: "RSI", placement: "pane", parameters: [length(14)], outputs: [{ key: "rsi", label: "RSI", kind: "line", color: "#ff9900" }] },
];
const copy = (id: string, indicator: string, params: Record<string, number> = {}, styles: ChartIndicator["styles"] = {}): ChartIndicator => ({ id, indicator, params, styles });

const template = (over: Partial<IndicatorTemplate> = {}): IndicatorTemplate => ({
  id: 1,
  name: "Momentum",
  createdAt: "",
  updatedAt: "",
  indicators: [copy("sma-1", "sma", { length: 50 }, { sma: { color: "#4fc3f7" } }), copy("rsi-1", "rsi"), copy("mom", "example:momentum")],
  paneSizes: { price: 3, "rsi-1": 0.5, mom: 0.7 },
  unavailable: [{ id: "mom", indicator: "example:momentum", name: "Momentum", reason: "the example Plugin is switched off" }],
  ...over,
});

describe("templateOfChart", () => {
  it("holds every copy on the chart and the sizes of the price pane and its copies' panes only", () => {
    const chart = { indicators: [copy("SMA20", "sma"), copy("gone", "example:momentum")], paneSizes: { price: 2, gone: 0.5, RSI: 0.4 } };
    expect(templateOfChart(chart)).toEqual({ indicators: chart.indicators, paneSizes: { price: 2, gone: 0.5 } });
  });
});

describe("applyTemplate", () => {
  const chart = { indicators: [copy("SMA20", "sma"), copy("rsi-1", "rsi", { length: 7 })], paneSizes: { price: 2, "rsi-1": 0.4 } };

  it("replaces the chart's Indicators and panes' sizes with the template's, leaving out a switched-off Plugin's and saying why", () => {
    const applied = applyTemplate(chart, template(), INFOS, "replace");
    expect(applied.next).toEqual({
      indicators: [copy("sma-1", "sma", { length: 50 }, { sma: { color: "#4fc3f7" } }), copy("rsi-1", "rsi")],
      paneSizes: { price: 3, "rsi-1": 0.5 },
    });
    expect(applied.leftOut).toEqual(["Momentum (the example Plugin is switched off)"]);
    expect(appliedMessage("Momentum", applied)).toBe('Applied "Momentum". Left out: Momentum (the example Plugin is switched off).');
  });

  it("adds after the chart's, keeping its panes' sizes, giving a taken id a new one, and skipping one the chart shows at the same parameters", () => {
    const applied = applyTemplate(chart, template({ indicators: [...template().indicators, copy("s20", "sma", { length: 20 }, { sma: { color: "#000000" } })] }), INFOS, "add");
    expect(applied.next.indicators.map((c) => [c.id, c.indicator, c.params])).toEqual([
      ["SMA20", "sma", {}],
      ["rsi-1", "rsi", { length: 7 }],
      ["sma-1", "sma", { length: 50 }],
      ["rsi-2", "rsi", {}],
    ]);
    // The added RSI's pane keeps the template's size under its new id; the chart's keep theirs.
    expect(applied.next.paneSizes).toEqual({ price: 2, "rsi-1": 0.4, "rsi-2": 0.5 });
    // SMA 20 (a default length, written out in the template) is on the chart already.
    expect(applied.alreadyShown).toEqual(["SMA 20"]);
    expect(appliedMessage("Momentum", applied)).toBe(
      'Applied "Momentum". Left out: Momentum (the example Plugin is switched off). Already on the chart: SMA 20.'
    );
  });

  it("names an Indicator no longer registered, and leaves out what won't fit on the chart", () => {
    const gone = applyTemplate(chart, template({ indicators: [copy("x", "old:thing")], unavailable: [] }), INFOS, "add");
    expect(gone.leftOut).toEqual(["old:thing (not available)"]);
    expect(gone.next).toEqual(chart);

    const full = { indicators: Array.from({ length: MAX_CHART_INDICATORS }, (_, i) => copy(`s${i}`, "sma", { length: i + 100 })), paneSizes: {} };
    const over = applyTemplate(full, template({ indicators: [copy("r", "rsi")], unavailable: [] }), INFOS, "add");
    expect(over.next.indicators).toHaveLength(MAX_CHART_INDICATORS);
    expect(over.leftOut).toEqual([`RSI 14 (a chart shows at most ${MAX_CHART_INDICATORS} Indicators)`]);
  });
});

describe("applyTemplate with copies on another's output (#209)", () => {
  const smaOf = (id: string, source: string, length = 9): ChartIndicator => ({ ...copy(id, "sma", { length }), source: { copy: source, output: "rsi" } });

  it("round-trips a chain, and on Add reads a re-id'd source by its new id", () => {
    const chain = [copy("rsi-1", "rsi"), smaOf("sma-1", "rsi-1")];
    expect(templateOfChart({ indicators: chain, paneSizes: {} }).indicators).toEqual(chain);
    const t = template({ indicators: chain, paneSizes: {}, unavailable: [] });
    expect(applyTemplate({ indicators: [], paneSizes: {} }, t, INFOS, "replace").next.indicators).toEqual(chain);
    // The chart has a different RSI as rsi-1 and an sma-1, so both come in under new ids.
    const chart = { indicators: [copy("rsi-1", "rsi", { length: 7 }), copy("sma-1", "sma")], paneSizes: {} };
    const added = applyTemplate(chart, t, INFOS, "add");
    expect(added.next.indicators.slice(2)).toEqual([copy("rsi-2", "rsi"), smaOf("sma-2", "rsi-2")]);
  });

  it("on Add reads the chart's own copy where it matched one, and matches only a copy reading the same", () => {
    const t = template({ indicators: [copy("r", "rsi"), smaOf("s", "r")], paneSizes: {}, unavailable: [] });
    const chart = { indicators: [copy("rsi-1", "rsi"), copy("sma-1", "sma", { length: 9 })], paneSizes: {} };
    const added = applyTemplate(chart, t, INFOS, "add");
    expect(added.alreadyShown).toEqual(["RSI 14"]);
    expect(added.next.indicators.slice(2)).toEqual([smaOf("s", "rsi-1")]);
    // Applied again, the SMA of that RSI is on the chart too.
    expect(applyTemplate(added.next, t, INFOS, "add").alreadyShown).toEqual(["RSI 14", "SMA 9 (RSI 14)"]);
  });

  it("leaves out a copy whose source is left out, saying so", () => {
    const mom = copy("mom", "example:momentum");
    const t = template({ indicators: [mom, { ...smaOf("s", "mom"), source: { copy: "mom", output: "value" } }], paneSizes: {} });
    const applied = applyTemplate({ indicators: [], paneSizes: {} }, t, INFOS, "replace");
    expect(applied.next.indicators).toEqual([]);
    expect(applied.leftOut).toEqual(["Momentum (the example Plugin is switched off)", "SMA 9 (its source was left out)"]);
  });
});
