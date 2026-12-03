import type { EtradePosition } from "./client.js";

/**
 * Reconciliation check for issue #95: does an open Credit Spread Position's two
 * option Legs still both appear among the live positions the linked E*TRADE
 * account (#4) reports? This module never computes credit, P&L, or a recommended
 * action -- those stay on OpenTerminal's own ledger (creditSpreadManagement.ts) --
 * it only answers "does this still look like it's actually on at the broker."
 */
export interface CreditSpreadLeg {
  symbol: string;
  expiration: string; // "YYYY-MM-DD"
  strike: number;
  optionType: "CALL" | "PUT";
  side: "SHORT" | "LONG";
}

/** Splits a Credit Spread Position's natural key into its two Legs -- the short Leg
 * (sold to open, at shortStrike) and the long Leg (bought to open, at longStrike) --
 * mirroring the same short/long split classifySpreadGroup and computePositions
 * already use server-side (routes/portfolio.ts), just recast as E*TRADE's own
 * positionType vocabulary (LONG/SHORT) instead of this app's SELL/BUY Transaction
 * sides. */
export function legsForCreditSpread(position: {
  symbol: string;
  expiration: string;
  shortStrike: number;
  longStrike: number;
  optionType: "CALL" | "PUT";
}): [CreditSpreadLeg, CreditSpreadLeg] {
  const shortLeg: CreditSpreadLeg = {
    symbol: position.symbol,
    expiration: position.expiration,
    strike: position.shortStrike,
    optionType: position.optionType,
    side: "SHORT",
  };
  const longLeg: CreditSpreadLeg = {
    symbol: position.symbol,
    expiration: position.expiration,
    strike: position.longStrike,
    optionType: position.optionType,
    side: "LONG",
  };
  return [shortLeg, longLeg];
}

const STRIKE_TOLERANCE = 0.001;

/** Does one Leg have a matching live E*TRADE position? "Matching" means: an option
 * position (`securityType === "OPTN"` -- an equity position sharing the same
 * underlying `symbol` must not count), same underlying `symbol`, same `callPut` as
 * the Leg's `optionType`, same `positionType` as the Leg's `side`, same
 * `expirationDate`, and `strikePrice` within STRIKE_TOLERANCE of the Leg's `strike`
 * (not strict `===` -- both values may have passed through JSON/float parsing). */
function legHasMatch(leg: CreditSpreadLeg, etradePositions: EtradePosition[]): boolean {
  return etradePositions.some(
    (p) =>
      p.securityType === "OPTN" &&
      p.symbol === leg.symbol &&
      p.callPut === leg.optionType &&
      p.positionType === leg.side &&
      p.expirationDate === leg.expiration &&
      p.strikePrice !== undefined &&
      Math.abs(p.strikePrice - leg.strike) < STRIKE_TOLERANCE
  );
}

/** Reconciliation check (issue #95's acceptance criteria): true only if *every* Leg
 * still has a matching E*TRADE position -- if even one Leg's match is gone (manually
 * closed, assigned, or expired away from OpenTerminal's own ledger without a matching
 * Transaction here), the whole spread no longer matches. */
export function creditSpreadMatchesEtradePositions(legs: CreditSpreadLeg[], etradePositions: EtradePosition[]): boolean {
  return legs.every((leg) => legHasMatch(leg, etradePositions));
}
