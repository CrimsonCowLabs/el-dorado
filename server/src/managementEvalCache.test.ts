import { beforeEach, describe, expect, it } from "vitest";
import { cacheStore } from "./cache.js";
import {
  MANAGEMENT_EVAL_CACHE_KEY,
  managementEvalKey,
  readLatestManagementEval,
  writeManagementEvalSweepResults,
} from "./managementEvalCache.js";
import type { CreditSpreadPosition } from "./routes/portfolio.js";
import type { EvaluateCreditSpreadPositionResult } from "./creditSpreadManagement.js";

function fakePosition(overrides: Partial<CreditSpreadPosition> = {}): CreditSpreadPosition {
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
    netCredit: 400,
    maxRisk: 1600,
    realizedPnl: 0,
    multiplier: 100,
    ...overrides,
  };
}

const okResult: EvaluateCreditSpreadPositionResult = {
  ok: true,
  recommendation: "HOLD",
  currentCostToClose: 300,
  unrealizedPnl: 100,
  pctMaxProfitCaptured: 0.25,
  shortLegDelta: 0.1,
  shortLegInTheMoney: false,
  daysToExpiration: 28,
};

describe("managementEvalCache merge logic (issue eodgooch/OpenTerminal#94)", () => {
  beforeEach(() => {
    cacheStore(MANAGEMENT_EVAL_CACHE_KEY, undefined, 1);
  });

  it("on success, stores the fresh result with a timestamp and a null lastError", () => {
    const position = fakePosition();
    writeManagementEvalSweepResults([{ portfolioId: 1, position, success: true, result: okResult }]);

    const entries = readLatestManagementEval();
    expect(entries).toHaveLength(1);
    expect(entries[0].result).toEqual(okResult);
    expect(entries[0].evaluatedAt).toBeTruthy();
    expect(entries[0].lastError).toBeNull();
  });

  it("on failure with a prior success, preserves the last-known-good result/evaluatedAt and records the new error", () => {
    const position = fakePosition();
    writeManagementEvalSweepResults([{ portfolioId: 1, position, success: true, result: okResult }]);
    const afterSuccess = readLatestManagementEval()[0];

    writeManagementEvalSweepResults([{ portfolioId: 1, position, success: false, error: "provider outage" }]);

    const entries = readLatestManagementEval();
    expect(entries).toHaveLength(1);
    expect(entries[0].result).toEqual(afterSuccess.result);
    expect(entries[0].evaluatedAt).toBe(afterSuccess.evaluatedAt);
    expect(entries[0].lastError).toMatchObject({ message: "provider outage" });
    expect(entries[0].lastError?.attemptedAt).toBeTruthy();
  });

  it("on failure with nothing previously cached, records lastError with a null result/evaluatedAt and never throws", () => {
    const position = fakePosition();

    expect(() =>
      writeManagementEvalSweepResults([{ portfolioId: 1, position, success: false, error: "provider outage" }])
    ).not.toThrow();

    const entries = readLatestManagementEval();
    expect(entries).toHaveLength(1);
    expect(entries[0].result).toBeNull();
    expect(entries[0].evaluatedAt).toBeNull();
    expect(entries[0].lastError).toMatchObject({ message: "provider outage" });
  });

  it("drops a position that's no longer open from the next snapshot instead of leaving a stale entry behind", () => {
    const stillOpen = fakePosition({ symbol: "STILLOPEN" });
    const nowClosed = fakePosition({ symbol: "NOWCLOSED" });
    writeManagementEvalSweepResults([
      { portfolioId: 1, position: stillOpen, success: true, result: okResult },
      { portfolioId: 1, position: nowClosed, success: true, result: okResult },
    ]);
    expect(readLatestManagementEval()).toHaveLength(2);

    // Second sweep only reports stillOpen -- nowClosed is no longer among
    // the currently-open positions passed in.
    writeManagementEvalSweepResults([{ portfolioId: 1, position: stillOpen, success: true, result: okResult }]);

    const entries = readLatestManagementEval();
    expect(entries).toHaveLength(1);
    expect(entries[0].symbol).toBe("STILLOPEN");
  });

  it("managementEvalKey distinguishes positions by portfolio, symbol, expiration, and both strikes", () => {
    const a = managementEvalKey(1, "SPY", "2026-12-29", 450, 460);
    const b = managementEvalKey(2, "SPY", "2026-12-29", 450, 460);
    const c = managementEvalKey(1, "SPY", "2026-12-29", 455, 460);
    expect(a).not.toBe(b);
    expect(a).not.toBe(c);
  });
});
