import { describe, expect, it } from "vitest";
import { legsForCreditSpread, creditSpreadMatchesEtradePositions, type CreditSpreadLeg } from "./reconciliation.js";
import type { EtradePosition } from "./client.js";

describe("legsForCreditSpread", () => {
  it("builds the short leg (at shortStrike) and long leg (at longStrike) sharing the position's symbol/expiration/optionType", () => {
    const [shortLeg, longLeg] = legsForCreditSpread({
      symbol: "AAPL",
      expiration: "2026-01-16",
      shortStrike: 150,
      longStrike: 145,
      optionType: "PUT",
    });

    expect(shortLeg).toEqual({
      symbol: "AAPL",
      expiration: "2026-01-16",
      strike: 150,
      optionType: "PUT",
      side: "SHORT",
    });
    expect(longLeg).toEqual({
      symbol: "AAPL",
      expiration: "2026-01-16",
      strike: 145,
      optionType: "PUT",
      side: "LONG",
    });
  });
});

describe("creditSpreadMatchesEtradePositions", () => {
  const shortLeg: CreditSpreadLeg = {
    symbol: "AAPL",
    expiration: "2026-01-16",
    strike: 150,
    optionType: "PUT",
    side: "SHORT",
  };
  const longLeg: CreditSpreadLeg = {
    symbol: "AAPL",
    expiration: "2026-01-16",
    strike: 145,
    optionType: "PUT",
    side: "LONG",
  };

  function etradeLegPosition(leg: CreditSpreadLeg): EtradePosition {
    return {
      symbol: leg.symbol,
      quantity: 1,
      pricePaid: 1,
      marketValue: 1,
      securityType: "OPTN",
      callPut: leg.optionType,
      strikePrice: leg.strike,
      expirationDate: leg.expiration,
      positionType: leg.side,
    };
  }

  it("returns true when both legs have a matching E*TRADE position", () => {
    const etradePositions = [etradeLegPosition(shortLeg), etradeLegPosition(longLeg)];

    expect(creditSpreadMatchesEtradePositions([shortLeg, longLeg], etradePositions)).toBe(true);
  });

  it("returns false when one leg (e.g. the short leg) was manually closed and no longer has a matching E*TRADE position", () => {
    const etradePositions = [etradeLegPosition(longLeg)];

    expect(creditSpreadMatchesEtradePositions([shortLeg, longLeg], etradePositions)).toBe(false);
  });

  it("returns false when a position has the right strike/expiration but the wrong positionType (E*TRADE shows the opposite side)", () => {
    const flippedShortLeg = { ...etradeLegPosition(shortLeg), positionType: "LONG" as const };
    const etradePositions = [flippedShortLeg, etradeLegPosition(longLeg)];

    expect(creditSpreadMatchesEtradePositions([shortLeg, longLeg], etradePositions)).toBe(false);
  });

  it("ignores an equity position that happens to share the same underlying symbol, rather than letting it count as a match", () => {
    const equityPosition: EtradePosition = {
      symbol: shortLeg.symbol,
      quantity: 10,
      pricePaid: 150,
      marketValue: 1500,
      securityType: "EQ",
    };
    const etradePositions = [equityPosition, etradeLegPosition(longLeg)];

    expect(creditSpreadMatchesEtradePositions([shortLeg, longLeg], etradePositions)).toBe(false);
  });

  it("tolerates small float differences in strikePrice instead of requiring exact equality", () => {
    const etradePositions = [
      { ...etradeLegPosition(shortLeg), strikePrice: shortLeg.strike + 0.0001 },
      etradeLegPosition(longLeg),
    ];

    expect(creditSpreadMatchesEtradePositions([shortLeg, longLeg], etradePositions)).toBe(true);
  });
});
