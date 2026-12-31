import { describe, expect, it } from "vitest";
import { applyLiveTick, shouldApplyLiveTick, ticksLive } from "./liveTick";
import type { Candle } from "./api";

const baseCandle: Candle = { time: 1_700_000_000, open: 100, high: 102, low: 99, close: 101, volume: 1000 };

describe("applyLiveTick", () => {
  it("moves the close to the new price", () => {
    const next = applyLiveTick(baseCandle, 101.5);
    expect(next.close).toBe(101.5);
  });

  it("extends the high when the tick exceeds it", () => {
    const next = applyLiveTick(baseCandle, 103);
    expect(next.high).toBe(103);
    expect(next.low).toBe(99);
  });

  it("extends the low when the tick is below it", () => {
    const next = applyLiveTick(baseCandle, 98);
    expect(next.low).toBe(98);
    expect(next.high).toBe(102);
  });

  it("leaves high/low untouched when the tick is within range", () => {
    const next = applyLiveTick(baseCandle, 100.5);
    expect(next.high).toBe(102);
    expect(next.low).toBe(99);
  });

  it("leaves open, time, and volume unchanged", () => {
    const next = applyLiveTick(baseCandle, 105);
    expect(next.open).toBe(baseCandle.open);
    expect(next.time).toBe(baseCandle.time);
    expect(next.volume).toBe(baseCandle.volume);
  });

  it("does not mutate the input candle", () => {
    const original = { ...baseCandle };
    applyLiveTick(baseCandle, 999);
    expect(baseCandle).toEqual(original);
  });
});

// Mon 2026-12-07 (EST): a core bar at 10:00 ET and an early one at 09:25 ET.
const coreCandle: Candle = { ...baseCandle, time: Date.parse("2026-12-07T15:00:00Z") / 1000 };
const earlyCandle: Candle = { ...baseCandle, time: Date.parse("2026-12-07T14:25:00Z") / 1000 };

describe("shouldApplyLiveTick", () => {
  it("is true for a normal 1D tick with a baseline candle and a valid price", () => {
    expect(shouldApplyLiveTick({ equitySession: "core", range: "1D", lastCandle: coreCandle, price: 101.5 })).toBe(true);
  });

  it("is true for a normal 5D tick too (also intraday)", () => {
    expect(shouldApplyLiveTick({ equitySession: "core", range: "5D", lastCandle: coreCandle, price: 101.5 })).toBe(true);
  });

  it("is false outside the intraday ranges", () => {
    expect(shouldApplyLiveTick({ equitySession: "core", range: "6M", lastCandle: coreCandle, price: 101.5 })).toBe(false);
    expect(shouldApplyLiveTick({ equitySession: "core", range: "1M", lastCandle: coreCandle, price: 101.5 })).toBe(false);
  });

  it("is true at 1m, 30m and 4h (#159), and so for 4h on 1M, whose own 1h bars don't tick", () => {
    expect(shouldApplyLiveTick({ equitySession: "core", range: "1M", interval: "4h", lastCandle: coreCandle, price: 101.5 })).toBe(true);
    expect(shouldApplyLiveTick({ equitySession: "core", range: "1D", interval: "1m", lastCandle: coreCandle, price: 101.5 })).toBe(true);
    expect(shouldApplyLiveTick({ equitySession: "core", range: "5D", interval: "30m", lastCandle: coreCandle, price: 101.5 })).toBe(true);
    expect(shouldApplyLiveTick({ equitySession: "late", range: "1M", interval: "4h", lastCandle: coreCandle, price: 101.5 })).toBe(false);
  });

  it("is false without a baseline candle", () => {
    expect(shouldApplyLiveTick({ equitySession: "core", range: "1D", lastCandle: null, price: 101.5 })).toBe(false);
    expect(shouldApplyLiveTick({ equitySession: "core", range: "1D", lastCandle: undefined, price: 101.5 })).toBe(false);
  });

  it("is false for a null or undefined price", () => {
    expect(shouldApplyLiveTick({ equitySession: "core", range: "1D", lastCandle: coreCandle, price: null })).toBe(false);
    expect(shouldApplyLiveTick({ equitySession: "core", range: "1D", lastCandle: coreCandle, price: undefined })).toBe(false);
  });

  it("is false for a non-finite or non-positive price", () => {
    expect(shouldApplyLiveTick({ equitySession: "core", range: "1D", lastCandle: coreCandle, price: NaN })).toBe(false);
    expect(shouldApplyLiveTick({ equitySession: "core", range: "1D", lastCandle: coreCandle, price: Infinity })).toBe(false);
    expect(shouldApplyLiveTick({ equitySession: "core", range: "1D", lastCandle: coreCandle, price: 0 })).toBe(false);
    expect(shouldApplyLiveTick({ equitySession: "core", range: "1D", lastCandle: coreCandle, price: -5 })).toBe(false);
  });

  it("lets a Spread's price of 0 or less through (#210), but never a non-finite one", () => {
    expect(shouldApplyLiveTick({ equitySession: "core", range: "1D", lastCandle: coreCandle, price: -5, signed: true })).toBe(true);
    expect(shouldApplyLiveTick({ equitySession: "core", range: "1D", lastCandle: coreCandle, price: 0, signed: true })).toBe(true);
    expect(shouldApplyLiveTick({ equitySession: "core", range: "1D", lastCandle: coreCandle, price: NaN, signed: true })).toBe(false);
  });

  // eodgooch/OpenTerminal#216: quotes carry only the regular-market price, so ticking a bar outside `core`
  // with it would show the wrong price as LIVE.
  it.each(["overnight", "early", "late", "closed"] as const)("is false in the %s session", (equitySession) => {
    expect(shouldApplyLiveTick({ equitySession, range: "1D", lastCandle: coreCandle, price: 101.5 })).toBe(false);
  });

  it("is false in core when the last bar is an extended-hours one (EXT on, before the first core bar)", () => {
    expect(shouldApplyLiveTick({ equitySession: "core", range: "1D", lastCandle: earlyCandle, price: 101.5 })).toBe(false);
  });
});

describe("ticksLive (#207)", () => {
  it("ticks a typed minutes or hours interval live on its window, not a typed days one", () => {
    expect(ticksLive("1M", "2h")).toBe(true);
    expect(ticksLive("5D", "20m")).toBe(true);
    expect(ticksLive("1M")).toBe(false);
    expect(ticksLive("1Y", "2D")).toBe(false);
  });
});
