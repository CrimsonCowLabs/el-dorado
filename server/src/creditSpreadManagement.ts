// Pure roll/close/expire decision engine for one open Credit Spread Position
// (issue eodgooch/OpenTerminal#92). No network/IO here -- recommendAction is a deterministic
// function of already-computed inputs, and evaluateCreditSpreadPosition
// derives those inputs from a CreditSpreadPosition plus an already-fetched,
// already-delta-annotated NasdaqChain (the route layer, routes/portfolio.ts,
// owns fetching that chain). Keeping this pure (like creditSpreadScanner.ts
// and optionGreeks.ts) makes it unit testable without mocking providers.

import type { CreditSpreadPosition } from "./routes/portfolio.js";
import type { NasdaqChain, NasdaqOptionRow } from "./providers/nasdaq.js";
import { midOrLastPrice } from "./optionGreeks.js";
import { daysToExpiration as daysToExpirationOf } from "./creditSpreadScanner.js";

/** `pctMaxProfitCaptured` at or above this fraction of net credit recommends CLOSE. */
export const PROFIT_CAPTURE_CLOSE_THRESHOLD = 0.5;

/** Short leg |delta| at or above this value (or the short leg going ITM) recommends ROLL. */
export const SHORT_DELTA_ROLL_THRESHOLD = 0.35;

/** Short leg |delta| at or below this value, in the final week, recommends LET_EXPIRE. */
export const SHORT_DELTA_EXPIRE_THRESHOLD = 0.05;

/** Days-to-expiration at or below this value counts as "the final week". */
export const FINAL_WEEK_DTE_THRESHOLD = 7;

export type RecommendActionInput = {
  /** unrealizedPnl / netCredit. Can exceed 1 (spread worth more than the
   * credit received, i.e. a loss) or be negative. */
  pctMaxProfitCaptured: number;
  /** The short leg's current Black-Scholes delta. Calls are positive,
   * puts are negative (optionGreeks.ts's convention) -- compared against
   * the thresholds below by absolute value. */
  shortLegDelta: number;
  /** Whether the short leg is currently in the money (NasdaqOptionRow.inTheMoney). */
  shortLegInTheMoney: boolean;
  daysToExpiration: number;
};

export type RecommendedAction = "CLOSE" | "ROLL" | "LET_EXPIRE" | "HOLD";

/**
 * Recommends an action for one open Credit Spread Position, in this exact
 * precedence order (deliberate -- do not reorder; e.g. a position that's
 * simultaneously ≥50% profit-captured and past the roll delta threshold
 * recommends CLOSE, not ROLL):
 *   1) CLOSE if pctMaxProfitCaptured >= PROFIT_CAPTURE_CLOSE_THRESHOLD
 *   2) ROLL if |shortLegDelta| >= SHORT_DELTA_ROLL_THRESHOLD, or the short leg is ITM
 *   3) LET_EXPIRE if in the final week (daysToExpiration <= FINAL_WEEK_DTE_THRESHOLD)
 *      and |shortLegDelta| <= SHORT_DELTA_EXPIRE_THRESHOLD
 *   4) HOLD otherwise
 */
export function recommendAction(input: RecommendActionInput): RecommendedAction {
  if (input.pctMaxProfitCaptured >= PROFIT_CAPTURE_CLOSE_THRESHOLD) return "CLOSE";
  if (Math.abs(input.shortLegDelta) >= SHORT_DELTA_ROLL_THRESHOLD || input.shortLegInTheMoney) return "ROLL";
  if (
    input.daysToExpiration <= FINAL_WEEK_DTE_THRESHOLD &&
    Math.abs(input.shortLegDelta) <= SHORT_DELTA_EXPIRE_THRESHOLD
  )
    return "LET_EXPIRE";
  return "HOLD";
}

// ---- evaluateCreditSpreadPosition ----

export type EvaluateCreditSpreadPositionResult =
  | {
      ok: true;
      recommendation: RecommendedAction;
      /** What it would cost right now to close the spread (buy back the
       * short leg, sell the long leg) -- the Position's "current value".
       * Mirrors web/lib/creditSpreadPnl.ts's computeCreditSpreadPnl formula
       * (duplicated server-side on purpose: separate npm workspaces, no
       * shared package -- see that file for the client-side version). */
      currentCostToClose: number;
      /** netCredit minus currentCostToClose. */
      unrealizedPnl: number;
      /** unrealizedPnl / netCredit. 0 when netCredit <= 0 (a degenerate/
       * historical-data case -- see the netCredit <= 0 guard below) rather
       * than dividing by zero or producing Infinity/NaN. */
      pctMaxProfitCaptured: number;
      shortLegDelta: number;
      shortLegInTheMoney: boolean;
      daysToExpiration: number;
    }
  | { ok: false; error: string };

/** Finds the chain row for one leg's strike, or `undefined` if that strike isn't listed. */
function findLegRow(rows: NasdaqOptionRow[], strike: number): NasdaqOptionRow | undefined {
  return rows.find((r) => r.strike === strike);
}

/**
 * Evaluates one open Credit Spread Position against an already-fetched,
 * already-delta-annotated option chain for its expiration (see
 * routes/market.ts's getOptionChain, which calls annotateChainWithDelta
 * internally -- callers must not annotate a second time). Computes the
 * spread's current cost to close and unrealized P&L (ported from
 * web/lib/creditSpreadPnl.ts's formula, since server/ and web/ are separate
 * npm workspaces with no shared package), the % of max profit captured, the
 * short leg's current delta/ITM status, and days to expiration, then calls
 * recommendAction. Returns `{ ok: false, error }` rather than throwing when
 * the position's optionType is missing/invalid, either leg's strike isn't
 * listed in the chain, either leg has no usable live price, the short leg's
 * delta couldn't be computed, or the position has no expiration -- all
 * cases this pure function can't recover from using only its inputs.
 */
export function evaluateCreditSpreadPosition(
  position: CreditSpreadPosition,
  chain: NasdaqChain,
  asOf: Date = new Date()
): EvaluateCreditSpreadPositionResult {
  if (position.optionType !== "CALL" && position.optionType !== "PUT") {
    return { ok: false, error: `credit spread position has no usable optionType (got ${position.optionType})` };
  }
  if (position.expiration === null) {
    return { ok: false, error: "credit spread position has no expiration" };
  }

  const rows = position.optionType === "CALL" ? chain.calls : chain.puts;
  const shortRow = findLegRow(rows, position.shortStrike);
  const longRow = findLegRow(rows, position.longStrike);
  if (!shortRow) {
    return { ok: false, error: `short leg strike ${position.shortStrike} not found in chain` };
  }
  if (!longRow) {
    return { ok: false, error: `long leg strike ${position.longStrike} not found in chain` };
  }

  const shortPrice = midOrLastPrice(shortRow);
  const longPrice = midOrLastPrice(longRow);
  if (shortPrice === null) {
    return { ok: false, error: `no usable live price for short leg strike ${position.shortStrike}` };
  }
  if (longPrice === null) {
    return { ok: false, error: `no usable live price for long leg strike ${position.longStrike}` };
  }

  if (shortRow.delta === null) {
    return { ok: false, error: `short leg strike ${position.shortStrike} has no computable delta` };
  }

  // Mirrors web/lib/creditSpreadPnl.ts's computeCreditSpreadPnl formula.
  const currentCostToClose = (shortPrice - longPrice) * position.multiplier * position.quantity;
  const unrealizedPnl = position.netCredit - currentCostToClose;
  // netCredit <= 0 is a degenerate/historical-data case (e.g. a spread
  // entered or scaled to a net debit) where "% of max profit" isn't
  // meaningful -- treat it as 0% captured rather than dividing by zero or
  // producing Infinity/NaN, so recommendAction still gets a sane number
  // instead of one that could spuriously force CLOSE or crash a comparison.
  const pctMaxProfitCaptured = position.netCredit > 0 ? unrealizedPnl / position.netCredit : 0;
  const daysToExpiration = daysToExpirationOf(position.expiration, asOf);

  const recommendation = recommendAction({
    pctMaxProfitCaptured,
    shortLegDelta: shortRow.delta,
    shortLegInTheMoney: shortRow.inTheMoney,
    daysToExpiration,
  });

  return {
    ok: true,
    recommendation,
    currentCostToClose,
    unrealizedPnl,
    pctMaxProfitCaptured,
    shortLegDelta: shortRow.delta,
    shortLegInTheMoney: shortRow.inTheMoney,
    daysToExpiration,
  };
}
