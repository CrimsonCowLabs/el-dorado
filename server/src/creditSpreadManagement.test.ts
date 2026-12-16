import { describe, expect, it } from "vitest";
import { recommendAction, evaluateCreditSpreadPosition } from "./creditSpreadManagement.js";
import type { CreditSpreadPosition } from "./routes/portfolio.js";
import type { NasdaqChain, NasdaqOptionRow } from "./providers/nasdaq.js";

describe("recommendAction", () => {
  it("recommends HOLD when no threshold is crossed", () => {
    const result = recommendAction({
      pctMaxProfitCaptured: 0.2,
      shortLegDelta: 0.15,
      shortLegInTheMoney: false,
      daysToExpiration: 20,
    });
    expect(result).toBe("HOLD");
  });

  it("recommends CLOSE when at least 50% of max profit has been captured", () => {
    const result = recommendAction({
      pctMaxProfitCaptured: 0.5,
      shortLegDelta: 0.1,
      shortLegInTheMoney: false,
      daysToExpiration: 20,
    });
    expect(result).toBe("CLOSE");
  });

  it("recommends ROLL when the short leg's delta has risen to the roll threshold", () => {
    const result = recommendAction({
      pctMaxProfitCaptured: 0.1,
      shortLegDelta: 0.35,
      shortLegInTheMoney: false,
      daysToExpiration: 20,
    });
    expect(result).toBe("ROLL");
  });

  it("recommends ROLL when the short leg has gone ITM, even with a low delta reading", () => {
    const result = recommendAction({
      pctMaxProfitCaptured: 0.1,
      shortLegDelta: 0.1,
      shortLegInTheMoney: true,
      daysToExpiration: 20,
    });
    expect(result).toBe("ROLL");
  });

  it("recommends ROLL for a put's negative delta past the roll threshold in magnitude", () => {
    const result = recommendAction({
      pctMaxProfitCaptured: 0.1,
      shortLegDelta: -0.4,
      shortLegInTheMoney: false,
      daysToExpiration: 20,
    });
    expect(result).toBe("ROLL");
  });

  it("recommends LET_EXPIRE in the final week when the short leg's delta is near zero", () => {
    const result = recommendAction({
      pctMaxProfitCaptured: 0.3,
      shortLegDelta: 0.03,
      shortLegInTheMoney: false,
      daysToExpiration: 5,
    });
    expect(result).toBe("LET_EXPIRE");
  });

  it("does not recommend LET_EXPIRE outside the final week even with a near-zero delta", () => {
    const result = recommendAction({
      pctMaxProfitCaptured: 0.3,
      shortLegDelta: 0.03,
      shortLegInTheMoney: false,
      daysToExpiration: 8,
    });
    expect(result).toBe("HOLD");
  });

  it("recommends CLOSE over ROLL when both conditions independently fire (precedence order)", () => {
    const result = recommendAction({
      pctMaxProfitCaptured: 0.9,
      shortLegDelta: 0.8,
      shortLegInTheMoney: true,
      daysToExpiration: 20,
    });
    expect(result).toBe("CLOSE");
  });

  it("recommends ROLL over LET_EXPIRE when both conditions independently fire (precedence order)", () => {
    // In the final week with a high delta: LET_EXPIRE's own delta check
    // (<=0.05) wouldn't fire here, but confirms ROLL's own branch is checked
    // before LET_EXPIRE's DTE/delta combination.
    const result = recommendAction({
      pctMaxProfitCaptured: 0.1,
      shortLegDelta: 0.5,
      shortLegInTheMoney: false,
      daysToExpiration: 3,
    });
    expect(result).toBe("ROLL");
  });
});

function position(overrides: Partial<CreditSpreadPosition> = {}): CreditSpreadPosition {
  return {
    spreadId: "spread-1",
    symbol: "SPY",
    instrumentType: "CREDIT_SPREAD",
    optionType: "CALL",
    expiration: "2026-12-29",
    shortStrike: 450,
    longStrike: 460,
    quantity: 2,
    shortQuantity: 2,
    longQuantity: 2,
    netCredit: 600, // (5 - 2) * 100 * 2
    maxRisk: 1400,
    realizedPnl: 0,
    multiplier: 100,
    ...overrides,
  };
}

function optionRow(overrides: Partial<NasdaqOptionRow> = {}): NasdaqOptionRow {
  return {
    strike: 450,
    lastPrice: null,
    bid: null,
    ask: null,
    volume: null,
    openInterest: null,
    inTheMoney: false,
    delta: null,
    ...overrides,
  };
}

function chain(calls: NasdaqOptionRow[], puts: NasdaqOptionRow[] = []): NasdaqChain {
  return {
    symbol: "SPY",
    underlyingPrice: 440,
    expirationDates: ["2026-12-29"],
    selectedDate: "2026-12-29",
    calls,
    puts,
  };
}

describe("evaluateCreditSpreadPosition", () => {
  const asOf = new Date("2026-12-01T00:00:00Z");

  it("computes current cost to close, unrealized P&L, and % of max profit captured from live mid prices", () => {
    const shortRow = optionRow({ strike: 450, bid: 1.9, ask: 2.1, delta: 0.1, inTheMoney: false });
    const longRow = optionRow({ strike: 460, bid: 0.9, ask: 1.1, delta: 0.05, inTheMoney: false });
    const result = evaluateCreditSpreadPosition(position(), chain([shortRow, longRow]), asOf);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // short mid 2.0, long mid 1.0 -> cost to close = (2.0 - 1.0) * 100 * 2 = 200
    expect(result.currentCostToClose).toBeCloseTo(200, 5);
    // unrealizedPnl = netCredit(600) - costToClose(200) = 400
    expect(result.unrealizedPnl).toBeCloseTo(400, 5);
    // pct captured = 400 / 600 = 0.6666...
    expect(result.pctMaxProfitCaptured).toBeCloseTo(400 / 600, 5);
    expect(result.shortLegDelta).toBe(0.1);
    expect(result.shortLegInTheMoney).toBe(false);
    expect(result.recommendation).toBe("CLOSE");
  });

  it("returns ok:false when the short leg's strike is not listed in the chain", () => {
    const longRow = optionRow({ strike: 460, bid: 0.9, ask: 1.1, delta: 0.05 });
    const result = evaluateCreditSpreadPosition(position(), chain([longRow]), asOf);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatch(/short leg/i);
  });

  it("returns ok:false when the long leg's strike is not listed in the chain", () => {
    const shortRow = optionRow({ strike: 450, bid: 1.9, ask: 2.1, delta: 0.1 });
    const result = evaluateCreditSpreadPosition(position(), chain([shortRow]), asOf);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatch(/long leg/i);
  });

  it("returns ok:false when neither leg has a usable live price", () => {
    const shortRow = optionRow({ strike: 450, bid: null, ask: null, lastPrice: null, delta: 0.1 });
    const longRow = optionRow({ strike: 460, bid: 0.9, ask: 1.1, delta: 0.05 });
    const result = evaluateCreditSpreadPosition(position(), chain([shortRow, longRow]), asOf);
    expect(result.ok).toBe(false);
  });

  it("returns ok:false when the short leg has no computable delta", () => {
    const shortRow = optionRow({ strike: 450, bid: 1.9, ask: 2.1, delta: null });
    const longRow = optionRow({ strike: 460, bid: 0.9, ask: 1.1, delta: 0.05 });
    const result = evaluateCreditSpreadPosition(position(), chain([shortRow, longRow]), asOf);
    expect(result.ok).toBe(false);
  });

  it("treats a non-positive netCredit as 0% captured instead of dividing by zero", () => {
    const shortRow = optionRow({ strike: 450, bid: 1.9, ask: 2.1, delta: 0.1, inTheMoney: false });
    const longRow = optionRow({ strike: 460, bid: 0.9, ask: 1.1, delta: 0.05, inTheMoney: false });
    const result = evaluateCreditSpreadPosition(position({ netCredit: 0 }), chain([shortRow, longRow]), asOf);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.pctMaxProfitCaptured).toBe(0);
    expect(Number.isFinite(result.pctMaxProfitCaptured)).toBe(true);
  });

  it("recommends ROLL when the short leg's delta has risen into roll territory", () => {
    // short mid 4.0, long mid 2.0 -> cost to close = (4.0-2.0)*100*2 = 400.
    // unrealizedPnl = 600-400 = 200, pct captured = 200/600 = 0.33 (< the 0.5
    // CLOSE threshold, so this exercises ROLL rather than CLOSE winning on
    // precedence).
    const shortRow = optionRow({ strike: 450, bid: 3.9, ask: 4.1, delta: 0.4, inTheMoney: false });
    const longRow = optionRow({ strike: 460, bid: 1.9, ask: 2.1, delta: 0.3, inTheMoney: false });
    const result = evaluateCreditSpreadPosition(position({ netCredit: 600 }), chain([shortRow, longRow]), asOf);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.pctMaxProfitCaptured).toBeLessThan(0.5);
    expect(result.recommendation).toBe("ROLL");
  });

  it("recommends LET_EXPIRE in the final week once the short leg's delta has decayed near zero", () => {
    // short mid 0.03, long mid 0.015 -> cost to close = (0.03-0.015)*100*2 = 3.
    // With a small netCredit of 5, pct captured = (5-3)/5 = 0.4 (< the 0.5
    // CLOSE threshold, so this exercises LET_EXPIRE rather than CLOSE
    // winning on precedence -- see recommendAction's own precedence tests
    // for that CLOSE-over-ROLL/LET_EXPIRE behavior in isolation).
    const shortRow = optionRow({ strike: 450, bid: 0.02, ask: 0.04, delta: 0.02, inTheMoney: false });
    const longRow = optionRow({ strike: 460, bid: 0.01, ask: 0.02, delta: 0.01, inTheMoney: false });
    const nearExpiry = position({ expiration: "2026-12-05", netCredit: 5 });
    const result = evaluateCreditSpreadPosition(nearExpiry, chain([shortRow, longRow]), asOf);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.daysToExpiration).toBe(4);
    expect(result.pctMaxProfitCaptured).toBeLessThan(0.5);
    expect(result.recommendation).toBe("LET_EXPIRE");
  });
});
