import { describe, expect, it } from "vitest";
import type { Candle } from "./api";
import { historyWarmup, windowIndicators } from "./chartIndicators";
import { bollinger, ema, macd, rsi, sma, vwap } from "./indicators";

// #224: the chart computes its indicators over the warmup bars and the window
// together, then draws only the window.

const DAY = 86_400;
const bars = (n: number, start = 1_700_000_000): Candle[] =>
  Array.from({ length: n }, (_, i) => {
    const close = 100 + Math.sin(i / 5) * 10 + i * 0.05;
    return { time: start + i * DAY, open: close - 1, high: close + 2, low: close - 2, close, volume: 1000 + i };
  });
const all = new Set(["SMA20", "SMA50", "SMA200", "EMA20", "VWAP", "BOLL", "RSI", "MACD"] as const);

describe("historyWarmup", () => {
  it.each(["6M", "YTD", "1Y"])("asks for 200 warmup bars on %s", (range) => {
    expect(historyWarmup(range)).toBe(200);
  });

  it.each(["1D", "5D", "1M", "5Y", "MAX"])("asks for none on %s, not yet covered", (range) => {
    expect(historyWarmup(range)).toBe(0);
  });
});

describe("windowIndicators", () => {
  const served = bars(330);
  const warmup = served.slice(0, 200);
  const window = served.slice(200);
  const first = window[0].time;
  const inWindow = <T extends { time: number }>(pts: T[]) => pts.filter((p) => p.time >= first);

  it("draws SMA20, SMA50 and SMA200 from the window's first bar", () => {
    const data = windowIndicators(warmup, window, all)!;

    for (const line of [data.SMA20!, data.SMA50!, data.SMA200!]) {
      expect(line[0].time).toBe(first);
      expect(line).toHaveLength(window.length);
    }
    // The window's first SMA200 averages the last 199 warmup bars and the window's first bar.
    const expected = served.slice(1, 201).reduce((s, c) => s + c.close, 0) / 200;
    expect(data.SMA200![0].value).toBeCloseTo(expected, 10);
  });

  it("warms up EMA20, BOLL, RSI and MACD over the warmup bars, then draws only the window", () => {
    const data = windowIndicators(warmup, window, all)!;

    expect(data.EMA20).toEqual(inWindow(ema(served, 20)));
    expect(data.RSI).toEqual(inWindow(rsi(served)));
    const b = bollinger(served);
    expect(data.BOLL).toEqual({ upper: inWindow(b.upper), middle: inWindow(b.middle), lower: inWindow(b.lower) });
    const m = macd(served);
    expect(data.MACD).toEqual({ macd: inWindow(m.macd), signal: inWindow(m.signal), histogram: inWindow(m.histogram) });
    for (const line of [data.EMA20!, data.RSI!, data.BOLL!.middle, data.MACD!.signal]) expect(line[0].time).toBe(first);
  });

  it("keeps VWAP anchored to the window", () => {
    expect(windowIndicators(warmup, window, all)!.VWAP).toEqual(vwap(window));
  });

  it("computes only the active indicators", () => {
    const data = windowIndicators(warmup, window, new Set(["SMA50"] as const))!;

    expect(data.SMA50).not.toBeNull();
    expect(data.SMA20).toBeNull();
    expect(data.MACD).toBeNull();
  });

  it("computes over the window alone when no warmup bars were served", () => {
    const data = windowIndicators([], window, all)!;

    expect(data.SMA20).toEqual(sma(window, 20));
    expect(data.SMA200).toEqual([]);
  });

  it("starts the indicators where a short history allows", () => {
    const short = bars(260);
    const longWindow = short.slice(60);
    const data = windowIndicators(short.slice(0, 60), longWindow, all)!;

    // 60 warmup bars: SMA50 is drawn from the window's first bar, SMA200 from its 140th.
    expect(data.SMA50![0].time).toBe(longWindow[0].time);
    expect(data.SMA200![0].time).toBe(longWindow[139].time);
  });

  it("is null with no window bars", () => {
    expect(windowIndicators(warmup, [], all)).toBeNull();
  });
});
