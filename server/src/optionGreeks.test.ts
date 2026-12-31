import { describe, expect, it } from "vitest";
import {
  blackScholesDelta,
  blackScholesGamma,
  blackScholesPrice,
  solveImpliedVolatility,
  annotateChainWithDelta,
} from "./optionGreeks.js";
import type { NasdaqChain } from "./providers/nasdaq.js";

describe("blackScholesDelta", () => {
  it("is near 0.5 for an at-the-money call", () => {
    const delta = blackScholesDelta({
      spot: 100,
      strike: 100,
      yearsToExpiry: 0.5,
      riskFreeRate: 0.03,
      volatility: 0.2,
      optionType: "call",
    });
    expect(delta).not.toBeNull();
    expect(delta as number).toBeGreaterThan(0.45);
    expect(delta as number).toBeLessThan(0.65);
  });

  it("is near 0 for a deep out-of-the-money call", () => {
    const delta = blackScholesDelta({
      spot: 100,
      strike: 200,
      yearsToExpiry: 0.5,
      riskFreeRate: 0.03,
      volatility: 0.2,
      optionType: "call",
    });
    expect(delta).not.toBeNull();
    expect(delta as number).toBeLessThan(0.05);
    expect(delta as number).toBeGreaterThanOrEqual(0);
  });

  it("is near 1 for a deep in-the-money call", () => {
    const delta = blackScholesDelta({
      spot: 200,
      strike: 100,
      yearsToExpiry: 0.5,
      riskFreeRate: 0.03,
      volatility: 0.2,
      optionType: "call",
    });
    expect(delta).not.toBeNull();
    expect(delta as number).toBeGreaterThan(0.95);
    expect(delta as number).toBeLessThanOrEqual(1);
  });

  it("is negative and within [-1, 0] for a put", () => {
    const delta = blackScholesDelta({
      spot: 100,
      strike: 100,
      yearsToExpiry: 0.5,
      riskFreeRate: 0.03,
      volatility: 0.2,
      optionType: "put",
    });
    expect(delta).not.toBeNull();
    expect(delta as number).toBeLessThan(0);
    expect(delta as number).toBeGreaterThanOrEqual(-1);
  });

  it("returns null for non-positive time-to-expiration", () => {
    const delta = blackScholesDelta({
      spot: 100,
      strike: 100,
      yearsToExpiry: 0,
      riskFreeRate: 0.03,
      volatility: 0.2,
      optionType: "call",
    });
    expect(delta).toBeNull();
  });

  it("returns null for non-positive volatility", () => {
    const delta = blackScholesDelta({
      spot: 100,
      strike: 100,
      yearsToExpiry: 0.5,
      riskFreeRate: 0.03,
      volatility: 0,
      optionType: "call",
    });
    expect(delta).toBeNull();
  });
});

describe("blackScholesGamma (#193)", () => {
  it("matches the hand-worked value, the same for a call and a put", () => {
    // S = K = 100, T = 1, r = 0, σ = 0.2: d1 = 0.1, φ(0.1) = 0.3969525, Γ = φ(d1) / (S σ √T) = 0.0198476.
    const inputs = { spot: 100, strike: 100, yearsToExpiry: 1, riskFreeRate: 0, volatility: 0.2 };
    expect(blackScholesGamma({ ...inputs, optionType: "call" })).toBeCloseTo(0.0198476, 6);
    expect(blackScholesGamma({ ...inputs, optionType: "put" })).toBeCloseTo(0.0198476, 6);
  });

  it("is null for degenerate inputs", () => {
    expect(blackScholesGamma({ spot: 100, strike: 100, yearsToExpiry: 0, riskFreeRate: 0, volatility: 0.2, optionType: "call" })).toBeNull();
    expect(blackScholesGamma({ spot: 100, strike: 100, yearsToExpiry: 1, riskFreeRate: 0, volatility: 0, optionType: "call" })).toBeNull();
  });
});

describe("solveImpliedVolatility", () => {
  it("recovers a known volatility via a Black-Scholes price round trip (call)", () => {
    const knownVol = 0.35;
    const params = {
      spot: 100,
      strike: 110,
      yearsToExpiry: 0.75,
      riskFreeRate: 0.04,
      optionType: "call" as const,
    };
    const price = blackScholesPrice({ ...params, volatility: knownVol });
    expect(price).not.toBeNull();
    const solved = solveImpliedVolatility({ ...params, price: price as number });
    expect(solved).not.toBeNull();
    expect(solved as number).toBeCloseTo(knownVol, 3);
  });

  it("recovers a known volatility via a Black-Scholes price round trip (put)", () => {
    const knownVol = 0.6;
    const params = {
      spot: 50,
      strike: 45,
      yearsToExpiry: 0.25,
      riskFreeRate: 0.02,
      optionType: "put" as const,
    };
    const price = blackScholesPrice({ ...params, volatility: knownVol });
    expect(price).not.toBeNull();
    const solved = solveImpliedVolatility({ ...params, price: price as number });
    expect(solved).not.toBeNull();
    expect(solved as number).toBeCloseTo(knownVol, 3);
  });

  it("returns null for non-positive time-to-expiration", () => {
    const solved = solveImpliedVolatility({
      spot: 100,
      strike: 100,
      yearsToExpiry: 0,
      riskFreeRate: 0.03,
      price: 5,
      optionType: "call",
    });
    expect(solved).toBeNull();
  });

  it("returns null for non-positive price", () => {
    const solved = solveImpliedVolatility({
      spot: 100,
      strike: 100,
      yearsToExpiry: 0.5,
      riskFreeRate: 0.03,
      price: 0,
      optionType: "call",
    });
    expect(solved).toBeNull();
  });

  it("returns null when the price is unreachable by any volatility (e.g. above the max possible price)", () => {
    const solved = solveImpliedVolatility({
      spot: 100,
      strike: 100,
      yearsToExpiry: 0.5,
      riskFreeRate: 0.03,
      price: 1000,
      optionType: "call",
    });
    expect(solved).toBeNull();
  });
});

describe("annotateChainWithDelta", () => {
  const asOf = new Date("2024-01-01T00:00:00Z");

  function makeChain(): NasdaqChain {
    return {
      symbol: "TEST",
      underlyingPrice: 100,
      expirationDates: ["2024-07-01"],
      selectedDate: "2024-07-01",
      calls: [
        { strike: 100, lastPrice: 10, bid: 9.8, ask: 10.2, volume: 10, openInterest: 100, inTheMoney: false, delta: null },
      ],
      puts: [
        { strike: 100, lastPrice: 8, bid: 7.8, ask: 8.2, volume: 5, openInterest: 50, inTheMoney: false, delta: null },
      ],
    };
  }

  it("solves IV from price and attaches a delta when the row has no impliedVolatility", () => {
    const chain = makeChain();
    const annotated = annotateChainWithDelta(chain, 0.04, asOf);
    expect(annotated.calls[0].delta).not.toBeNull();
    expect(annotated.calls[0].delta as number).toBeGreaterThan(0);
    expect(annotated.calls[0].delta as number).toBeLessThanOrEqual(1);
    expect(annotated.puts[0].delta).not.toBeNull();
    expect(annotated.puts[0].delta as number).toBeLessThan(0);
    expect(annotated.puts[0].delta as number).toBeGreaterThanOrEqual(-1);
  });

  it("uses the row's own impliedVolatility when present instead of solving it", () => {
    const chain = makeChain();
    (chain.calls[0] as any).impliedVolatility = 0.3;
    const annotated = annotateChainWithDelta(chain, 0.04, asOf);
    const expected = blackScholesDelta({
      spot: 100,
      strike: 100,
      yearsToExpiry: annotatedYears(asOf, "2024-07-01"),
      riskFreeRate: 0.04,
      volatility: 0.3,
      optionType: "call",
    });
    expect(annotated.calls[0].delta).toBeCloseTo(expected as number, 6);
  });

  it("attaches null delta when strike is missing", () => {
    const chain = makeChain();
    chain.calls[0].strike = null;
    const annotated = annotateChainWithDelta(chain, 0.04, asOf);
    expect(annotated.calls[0].delta).toBeNull();
  });

  it("attaches null delta when underlyingPrice is missing", () => {
    const chain = makeChain();
    chain.underlyingPrice = null;
    const annotated = annotateChainWithDelta(chain, 0.04, asOf);
    expect(annotated.calls[0].delta).toBeNull();
    expect(annotated.puts[0].delta).toBeNull();
  });

  it("attaches null delta when there is no price to solve IV from (missing bid/ask/lastPrice)", () => {
    const chain = makeChain();
    chain.calls[0].lastPrice = null;
    chain.calls[0].bid = null;
    chain.calls[0].ask = null;
    const annotated = annotateChainWithDelta(chain, 0.04, asOf);
    expect(annotated.calls[0].delta).toBeNull();
  });

  it("attaches null delta for a degenerate (already expired) selectedDate", () => {
    const chain = makeChain();
    chain.selectedDate = "2023-01-01"; // before asOf
    const annotated = annotateChainWithDelta(chain, 0.04, asOf);
    expect(annotated.calls[0].delta).toBeNull();
    expect(annotated.puts[0].delta).toBeNull();
  });

  it("prefers the mid of bid/ask over lastPrice when solving IV", () => {
    const chain = makeChain();
    // lastPrice is stale/way off; bid/ask should be used for the mid instead.
    chain.calls[0].lastPrice = 50;
    chain.calls[0].bid = 9.8;
    chain.calls[0].ask = 10.2;
    const annotated = annotateChainWithDelta(chain, 0.04, asOf);
    const solvedFromMid = solveImpliedVolatility({
      spot: 100,
      strike: 100,
      yearsToExpiry: annotatedYears(asOf, "2024-07-01"),
      riskFreeRate: 0.04,
      price: 10, // mid of 9.8/10.2
      optionType: "call",
    });
    const expectedDelta = blackScholesDelta({
      spot: 100,
      strike: 100,
      yearsToExpiry: annotatedYears(asOf, "2024-07-01"),
      riskFreeRate: 0.04,
      volatility: solvedFromMid as number,
      optionType: "call",
    });
    expect(annotated.calls[0].delta).toBeCloseTo(expectedDelta as number, 6);
  });
});

function annotatedYears(asOf: Date, isoDate: string): number {
  const expiry = new Date(isoDate + "T00:00:00Z");
  return (expiry.getTime() - asOf.getTime()) / (365 * 86_400_000);
}
