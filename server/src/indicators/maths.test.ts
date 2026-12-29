import { describe, expect, it } from "vitest";
import { bollinger, macd, rsi } from "./maths.js";

// Moved from the web app with the maths itself (#162).
type Candle = { time: number; open: number; high: number; low: number; close: number; volume: number };

function makeCandles(n: number): Candle[] {
  const out: Candle[] = [];
  let price = 100;
  for (let i = 0; i < n; i++) {
    price += Math.sin(i) * 0.5;
    out.push({ time: 1_700_000_000 + i * 300, open: price, high: price + 1, low: price - 1, close: price + 0.2, volume: 1000 + i });
  }
  return out;
}

// Regression for: switching to a timeframe with fewer candles than an
// indicator's default lookback (BOLL 20, RSI 14+1, MACD slow 26 — e.g. early
// in a 1D session, or the first day of a 5D window) produced zero points,
// so the line never appeared at all.
describe("indicators on thin candle windows", () => {
  it("bollinger still plots with fewer candles than its period", () => {
    expect(bollinger(makeCandles(20)).middle.length).toBeGreaterThan(0);
    expect(bollinger(makeCandles(5)).middle.length).toBeGreaterThan(0);
    expect(bollinger(makeCandles(2)).middle.length).toBeGreaterThan(0);
  });

  it("rsi still plots with fewer candles than its period", () => {
    expect(rsi(makeCandles(14)).length).toBeGreaterThan(0);
    expect(rsi(makeCandles(5)).length).toBeGreaterThan(0);
    expect(rsi(makeCandles(2)).length).toBeGreaterThan(0);
  });

  it("macd still plots with fewer candles than its slow period", () => {
    expect(macd(makeCandles(26)).macd.length).toBeGreaterThan(0);
    expect(macd(makeCandles(10)).macd.length).toBeGreaterThan(0);
    expect(macd(makeCandles(2)).macd.length).toBeGreaterThan(0);
  });

  it("a single candle: rsi has nothing to diff against, but boll/macd still plot a degenerate point", () => {
    expect(bollinger(makeCandles(1)).middle.length).toBe(1);
    expect(rsi(makeCandles(1)).length).toBe(0);
    expect(macd(makeCandles(1)).macd.length).toBe(1);
  });

  it("matches the original, unclamped output once there's enough history", () => {
    const candles = makeCandles(78);
    expect(bollinger(candles).middle.length).toBe(59);
    expect(rsi(candles).length).toBe(64);
    expect(macd(candles).macd.length).toBe(53);
  });
});
