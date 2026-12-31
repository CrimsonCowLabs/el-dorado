import { describe, expect, it } from "vitest";
import type { Candle } from "./api";
import { chartCsv, chartCsvFileName, csvField, isoInNewYork } from "./chartCsv";
import type { CopyValues, ShownIndicator } from "./chartIndicators";
import type { IndicatorInfo } from "./indicatorsApi";

// #206: a chart's loaded bars and its Indicators' values as CSV.

const sma: IndicatorInfo = {
  key: "sma",
  name: "Simple Moving Average",
  shortName: "SMA",
  placement: "price",
  parameters: [{ key: "length", label: "Length", type: "integer", default: 20, min: 1 }],
  outputs: [{ key: "sma", label: "SMA", kind: "line", color: "#ffd966" }],
};
const bands: IndicatorInfo = {
  key: "example:bands",
  pluginId: "example",
  name: "Bands",
  shortName: "Bands, wide",
  placement: "price",
  parameters: [
    { key: "length", label: "Length", type: "integer", default: 20 },
    { key: "mult", label: "Mult", type: "number", default: 2 },
  ],
  outputs: [
    { key: "upper", label: 'Upper "outer"', kind: "line", color: "#2962ff" },
    { key: "lower", label: "Lower", kind: "line", color: "#2962ff" },
  ],
};
const shown = (id: string, info: IndicatorInfo, params: Record<string, number> = {}): ShownIndicator => ({
  copy: { id, indicator: info.key, params, styles: {} },
  info,
});
const bar = (time: number, close: number): Candle => ({ time, open: close - 1, high: close + 1, low: close - 2, close, volume: 1000 });

// 2026-07-01 and 2026-07-02 (New York on EDT), stamped at UTC midnight as daily bars are.
const JUL1 = Date.UTC(2026, 6, 1) / 1000;
const JUL2 = Date.UTC(2026, 6, 2) / 1000;
const DAY = 86_400;

describe("isoInNewYork", () => {
  it("writes an intraday bar's moment on New York's wall clock with its offset", () => {
    // 13:30 UTC is 09:30 EDT in July, 08:30 EST in January.
    expect(isoInNewYork(Date.UTC(2026, 6, 1, 13, 30) / 1000, true)).toBe("2026-07-01T09:30:00-04:00");
    expect(isoInNewYork(Date.UTC(2026, 0, 5, 13, 30, 15) / 1000, true)).toBe("2026-01-05T08:30:15-05:00");
    // Across New York's midnight: 02:00 UTC is still the day before there.
    expect(isoInNewYork(Date.UTC(2026, 6, 2, 2, 0) / 1000, true)).toBe("2026-07-01T22:00:00-04:00");
  });

  it("writes a daily bar as its trading day's New York midnight, the offset that day's", () => {
    expect(isoInNewYork(JUL1, false)).toBe("2026-07-01T00:00:00-04:00");
    expect(isoInNewYork(Date.UTC(2026, 0, 5) / 1000, false)).toBe("2026-01-05T00:00:00-05:00");
    // The clocks go forward at 02:00 on 2026-03-08 and back at 02:00 on 2026-11-01: midnight is
    // still on the offset before each.
    expect(isoInNewYork(Date.UTC(2026, 2, 8) / 1000, false)).toBe("2026-03-08T00:00:00-05:00");
    expect(isoInNewYork(Date.UTC(2026, 10, 1) / 1000, false)).toBe("2026-11-01T00:00:00-04:00");
  });
});

describe("csvField", () => {
  it("quotes a field with a comma, a quote or a line break, doubling its quotes", () => {
    expect(csvField("SMA 20: SMA")).toBe("SMA 20: SMA");
    expect(csvField("a,b")).toBe('"a,b"');
    expect(csvField('say "hi"')).toBe('"say ""hi"""');
    expect(csvField("two\nlines")).toBe('"two\nlines"');
  });
});

describe("chartCsv", () => {
  it("writes OHLCV for every bar with no Indicators", () => {
    expect(chartCsv([bar(JUL1, 10), bar(JUL2, 11.5)], [], null)).toBe(
      [
        "time,open,high,low,close,volume",
        "2026-07-01T00:00:00-04:00,9,11,8,10,1000",
        "2026-07-02T00:00:00-04:00,10.5,12.5,9.5,11.5,1000",
        "",
      ].join("\r\n")
    );
  });

  it("names a column after the Indicator, its parameters and its output, escaped, with empty cells where it has no value", () => {
    const copies = [shown("a", sma, { length: 2 }), shown("b", bands, { length: 3 })];
    const values = new Map<string, CopyValues>([
      ["a", { outputs: { sma: new Map([[JUL2, 10.75]]) }, ahead: [] }],
      ["b", { outputs: { upper: new Map([[JUL1, 12]]), lower: new Map() }, ahead: [] }],
    ]);
    const lines = chartCsv([bar(JUL1, 10), bar(JUL2, 11.5)], copies, values).split("\r\n");
    expect(lines[0]).toBe('time,open,high,low,close,volume,SMA 2: SMA,"Bands, wide 3 2: Upper ""outer""","Bands, wide 3 2: Lower"');
    expect(lines[1]).toBe("2026-07-01T00:00:00-04:00,9,11,8,10,1000,,12,");
    expect(lines[2]).toBe("2026-07-02T00:00:00-04:00,10.5,12.5,9.5,11.5,1000,10.75,,");
  });

  it("tells two copies of one name apart", () => {
    const lines = chartCsv([bar(JUL1, 10)], [shown("a", sma), shown("b", sma)], null).split("\r\n");
    expect(lines[0]).toBe("time,open,high,low,close,volume,SMA 20: SMA,SMA 20: SMA (2)");
    expect(lines[1]).toBe("2026-07-01T00:00:00-04:00,9,11,8,10,1000,,");
  });

  it("leaves a copy the server couldn't calculate empty", () => {
    const values = new Map<string, CopyValues>([["a", { error: "Not enough bars" }]]);
    expect(chartCsv([bar(JUL1, 10)], [shown("a", sma)], values).split("\r\n")[1]).toBe("2026-07-01T00:00:00-04:00,9,11,8,10,1000,");
  });

  it("adds a row with empty OHLCV for each time an Indicator has values past the last bar", () => {
    const ahead = [JUL2 + DAY, JUL2 + 2 * DAY];
    const values = new Map<string, CopyValues>([
      ["a", { outputs: { sma: new Map([[JUL2, 11], [ahead[0], 12], [ahead[1], 13]]) }, ahead }],
    ]);
    const lines = chartCsv([bar(JUL1, 10), bar(JUL2, 11.5)], [shown("a", sma)], values).split("\r\n");
    expect(lines.slice(3)).toEqual(["2026-07-03T00:00:00-04:00,,,,,,12", "2026-07-04T00:00:00-04:00,,,,,,13", ""]);
  });

  it("leaves out values ahead of the last bar when the bars end before them (a replay's values kept up)", () => {
    const values = new Map<string, CopyValues>([["a", { outputs: { sma: new Map([[JUL1, 9]]) }, ahead: [JUL1] }]]);
    expect(chartCsv([bar(JUL1, 10), bar(JUL2, 11)], [shown("a", sma)], values).split("\r\n").length).toBe(4);
  });

  it("writes intraday bars' times with their minutes", () => {
    const t = Date.UTC(2026, 6, 1, 13, 30) / 1000;
    const lines = chartCsv([bar(t, 10), bar(t + 300, 11)], [], null).split("\r\n");
    expect(lines[1].split(",")[0]).toBe("2026-07-01T09:30:00-04:00");
    expect(lines[2].split(",")[0]).toBe("2026-07-01T09:35:00-04:00");
  });
});

describe("chartCsvFileName", () => {
  it("names the file after the symbol, the Bar Interval and New York's date", () => {
    // 02:00 UTC on 2027-01-01 is still 2026-12-31 in New York.
    const now = new Date(Date.UTC(2027, 0, 1, 2, 0));
    expect(chartCsvFileName("AAPL", "1D", now)).toBe("AAPL_1D_2026-12-31.csv");
    expect(chartCsvFileName("^VIX", "1D", now)).toBe("VIX_1D_2026-12-31.csv");
    expect(chartCsvFileName("BTC/USD", "5m", now)).toBe("BTC-USD_5m_2026-12-31.csv");
  });
});
