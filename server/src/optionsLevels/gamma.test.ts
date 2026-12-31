import { describe, expect, it } from "vitest";
import { blackScholesGamma } from "../optionGreeks.js";
import { expiryClose, gammaExposure, type GammaChain, type GammaRow } from "./gamma.js";

// The Options Levels' gamma exposure (#193, ADR-0029): summed over several expiries' chains, per
// strike, in dollars per 1% move of the underlying, dealers taken as long calls and short puts.

const NOW = Date.parse("2027-01-04T15:00:00Z"); // 10:00 in New York
const row = (strike: number | null, fields: Partial<GammaRow> = {}): GammaRow => ({ strike, openInterest: null, ...fields });
const opts = { spot: 100, now: NOW, riskFreeRate: 0.04 };

describe("gammaExposure", () => {
  // The hand-checked fixture. Spot 100, so each contract's exposure is
  // gamma × open interest × 100 shares × 100² × 1% = gamma × open interest × 10,000.
  //   calls: 95: 0.02 × 100 → 20,000   100: 0.05 × 200 → 100,000   105: 0.03 × 500 → 150,000
  //   puts:  95: 0.03 × 600 → −180,000 100: 0.05 × 100 → −50,000   105: 0.02 × 50  → −10,000
  // Spread over two expiries, which sum. Net per strike: 95 −160,000, 100 +50,000, 105 +140,000.
  const fixture: GammaChain[] = [
    {
      expiry: "2027-01-08",
      calls: [row(95, { gamma: 0.02, openInterest: 60 }), row(100, { gamma: 0.05, openInterest: 200 }), row(105, { gamma: 0.03, openInterest: 500 })],
      puts: [row(95, { gamma: 0.03, openInterest: 600 }), row(100, { gamma: 0.05, openInterest: 100 })],
    },
    {
      expiry: "2027-01-15",
      calls: [row(95, { gamma: 0.02, openInterest: 40 })],
      puts: [row(105, { gamma: 0.02, openInterest: 50 })],
    },
  ];

  it("sums each strike's call and put exposure over the expiries, calls up and puts down", () => {
    const gex = gammaExposure(fixture, opts);
    const rounded = gex.strikes.map((s) => ({ strike: s.strike, call: Math.round(s.call), put: Math.round(s.put), net: Math.round(s.net) }));
    expect(rounded).toEqual([
      { strike: 95, call: 20_000, put: -180_000, net: -160_000 },
      { strike: 100, call: 100_000, put: -50_000, net: 50_000 },
      { strike: 105, call: 150_000, put: -10_000, net: 140_000 },
    ]);
  });

  it("puts the call wall and put wall at the strikes of largest call and put exposure", () => {
    const gex = gammaExposure(fixture, opts);
    expect(gex.callWall).toEqual({ strike: 105, exposure: expect.closeTo(150_000, 6) });
    expect(gex.putWall).toEqual({ strike: 95, exposure: expect.closeTo(-180_000, 6) });
  });

  it("puts the flip where net exposure changes sign, between the two strikes", () => {
    // From −160,000 at 95 to +50,000 at 100: zero at 95 + 5 × 160/210 = 98.8095.
    expect(gammaExposure(fixture, opts).flip).toBeCloseTo(98.8095, 4);
  });

  it("takes the change of sign nearest the underlying's price when there are several", () => {
    const chains: GammaChain[] = [
      {
        expiry: "2027-01-08",
        // Net: 80 +1, 90 −1, 100 −1, 110 +1. Changes at 85 and 105; spot 104 is nearer 105.
        calls: [row(80, { gamma: 0.01, openInterest: 1 }), row(110, { gamma: 0.01, openInterest: 1 })],
        puts: [row(90, { gamma: 0.01, openInterest: 1 }), row(100, { gamma: 0.01, openInterest: 1 })],
      },
    ];
    expect(gammaExposure(chains, { ...opts, spot: 104 }).flip).toBeCloseTo(105, 6);
    expect(gammaExposure(chains, { ...opts, spot: 86 }).flip).toBeCloseTo(85, 6);
  });

  it("has no flip when net exposure keeps one sign, and no wall for a side with none", () => {
    const gex = gammaExposure([{ expiry: "2027-01-08", calls: [row(100, { gamma: 0.05, openInterest: 10 })], puts: [row(100, { gamma: 0.05, openInterest: 0 })] }], opts);
    expect(gex.flip).toBeNull();
    expect(gex.callWall?.strike).toBe(100);
    expect(gex.putWall).toBeNull();
  });

  it("works gamma out from the implied volatility where the chain serves none", () => {
    const gex = gammaExposure([{ expiry: "2027-01-08", calls: [row(100, { impliedVolatility: 0.3, openInterest: 10 })], puts: [] }], opts);
    const years = (expiryClose("2027-01-08") - NOW) / (365 * 86_400_000);
    const gamma = blackScholesGamma({ spot: 100, strike: 100, yearsToExpiry: years, riskFreeRate: 0.04, volatility: 0.3, optionType: "call" })!;
    expect(gex.strikes[0].call).toBeCloseTo(gamma * 10 * 10_000, 6);
    expect(gex.contracts).toMatchObject({ fromChain: 0, fromVolatility: 1, noGamma: 0 });
  });

  it("solves the implied volatility from the mid when the chain serves neither", () => {
    const gex = gammaExposure([{ expiry: "2027-01-08", calls: [], puts: [row(100, { bid: 1.4, ask: 1.6, openInterest: 10 })] }], opts);
    expect(gex.strikes[0].put).toBeLessThan(0);
    expect(gex.contracts).toMatchObject({ fromChain: 0, fromVolatility: 1, noGamma: 0 });
  });

  it("prefers the chain's own gamma to working one out", () => {
    const gex = gammaExposure([{ expiry: "2027-01-08", calls: [row(100, { gamma: 0.05, impliedVolatility: 0.3, openInterest: 1 })], puts: [] }], opts);
    expect(gex.strikes[0].call).toBeCloseTo(0.05 * 10_000, 6);
    expect(gex.contracts).toMatchObject({ fromChain: 1, fromVolatility: 0 });
  });

  it("counts the contracts it has no gamma or open interest for, never guessing either", () => {
    const gex = gammaExposure(
      [
        {
          expiry: "2027-01-08",
          calls: [row(100, { openInterest: 10 }), row(105, { gamma: 0.02, openInterest: null }), row(110, { gamma: 0.01, openInterest: 3 })],
          puts: [row(null, { gamma: 0.02, openInterest: 5 })],
        },
      ],
      opts
    );
    expect(gex.contracts).toEqual({ fromChain: 2, fromVolatility: 0, noGamma: 1, unknownOpenInterest: 1 });
    expect(gex.strikes.map((s) => s.strike)).toEqual([110]);
  });

  it("leaves out an expiry whose close has passed", () => {
    const after = Date.parse("2027-01-08T21:30:00Z"); // 16:30 in New York
    const gex = gammaExposure([{ expiry: "2027-01-08", calls: [row(100, { impliedVolatility: 0.3, openInterest: 10 })], puts: [] }], { ...opts, now: after });
    expect(gex.strikes).toEqual([]);
  });
});

describe("expiryClose", () => {
  it("is 16:00 in New York on the day, in winter and in summer", () => {
    expect(new Date(expiryClose("2027-01-08")).toISOString()).toBe("2027-01-08T21:00:00.000Z");
    expect(new Date(expiryClose("2027-07-16")).toISOString()).toBe("2027-07-16T20:00:00.000Z");
  });
});
