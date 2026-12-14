import { cacheGet, cacheStore, staleGet } from "./cache.js";
import type { CreditSpreadPosition } from "./routes/portfolio.js";
import type { EvaluateCreditSpreadPositionResult } from "./creditSpreadManagement.js";

// Shared between scheduler.ts (writer, via writeManagementEvalSweepResults
// below) and ... nothing yet, on purpose (issue eodgooch/OpenTerminal#94 is server-only: this
// cache is write-only infrastructure for now, with no HTTP route reading it
// and no change to web/'s PortfolioWidget, which already fetches each open
// credit spread's evaluation live on mount with a 30s refetchInterval --
// see that issue's scoping note).
//
// Lives in its own module rather than inside scheduler.ts, mirroring
// universeScanCache.ts's reasoning: so a future reader in routes/portfolio.ts
// never has to import scheduler.ts (scheduler.ts already imports
// routes/portfolio.ts, and the reverse import would make the two modules
// circular).
export const MANAGEMENT_EVAL_CACHE_KEY = "scheduler:management-eval";

// Comfortably longer than the ~1h gap between scheduled intraday runs, so a
// healthy cache entry is still served as "fresh" (via cacheGet) right up
// until the next run overwrites it, rather than tipping into the
// stale-fallback path on its own just from the clock.
const MANAGEMENT_EVAL_CACHE_TTL = 2 * 3_600_000;

/** Composite key identifying one Credit Spread Position across sweeps --
 * same natural key (symbol/expiration/shortStrike/longStrike) the
 * evaluate-credit-spread route and heldCreditSpreadPairs already use,
 * plus portfolioId since the same symbol/expiration/strikes pair could in
 * principle be held in more than one portfolio. JSON-encoded (rather than a
 * plain joined string) for the same collision-avoidance reason as
 * computePositions's composite position key in routes/portfolio.ts. */
export function managementEvalKey(
  portfolioId: number,
  symbol: string,
  expiration: string,
  shortStrike: number,
  longStrike: number
): string {
  return JSON.stringify([portfolioId, symbol, expiration, shortStrike, longStrike]);
}

export type ManagementEvalCacheEntry = {
  portfolioId: number;
  symbol: string;
  expiration: string;
  shortStrike: number;
  longStrike: number;
  /** The last-known-good evaluation result, or null if this position has
   * never been successfully evaluated by the sweep. */
  result: EvaluateCreditSpreadPositionResult | null;
  /** When `result` was produced, or null if it's never succeeded. */
  evaluatedAt: string | null;
  /** Set when the most recent attempt for this position failed (a chain
   * fetch/expiry-mismatch error, or evaluateCreditSpreadPosition returning
   * `ok: false`). Cleared back to null on the next success. Preserved
   * independently of `result`/`evaluatedAt` so a failed run never silently
   * discards the last genuinely good evaluation. */
  lastError: { message: string; attemptedAt: string } | null;
};

/** One position's outcome from a single sweep pass: either a fresh
 * evaluation result, or an error string (chain fetch failure, expiry
 * mismatch, or evaluateCreditSpreadPosition's own `ok: false`). */
export type ManagementEvalOutcome =
  | { portfolioId: number; position: CreditSpreadPosition; success: true; result: EvaluateCreditSpreadPositionResult }
  | { portfolioId: number; position: CreditSpreadPosition; success: false; error: string };

/**
 * Merges one sweep's per-position outcomes into the cache's whole snapshot
 * and writes it back. `outcomes` must contain exactly one entry per
 * currently-open Credit Spread Position (the sweep's full fan-out, success
 * and failure alike) -- any key from the *previous* snapshot that isn't
 * represented in `outcomes` is dropped, since that position is no longer
 * open. Reads the previous snapshot via staleGet (not cacheGet), matching
 * universeScanCache.ts's reasoning: this entry's TTL expiring must never by
 * itself lose a last-known-good result that a later failed attempt should
 * still be able to carry forward.
 */
export function writeManagementEvalSweepResults(outcomes: ManagementEvalOutcome[]): void {
  const previous = staleGet<ManagementEvalCacheEntry[]>(MANAGEMENT_EVAL_CACHE_KEY) ?? [];
  const previousByKey = new Map(
    previous.map((e) => [managementEvalKey(e.portfolioId, e.symbol, e.expiration, e.shortStrike, e.longStrike), e])
  );

  const merged: ManagementEvalCacheEntry[] = outcomes.map((outcome) => {
    const { portfolioId, position } = outcome;
    const expiration = position.expiration as string; // allOpenCreditSpreadPositions only yields positions with a non-null expiration
    const key = managementEvalKey(portfolioId, position.symbol, expiration, position.shortStrike, position.longStrike);
    const prior = previousByKey.get(key);

    if (outcome.success) {
      return {
        portfolioId,
        symbol: position.symbol,
        expiration,
        shortStrike: position.shortStrike,
        longStrike: position.longStrike,
        result: outcome.result,
        evaluatedAt: new Date().toISOString(),
        lastError: null,
      };
    }

    return {
      portfolioId,
      symbol: position.symbol,
      expiration,
      shortStrike: position.shortStrike,
      longStrike: position.longStrike,
      result: prior?.result ?? null,
      evaluatedAt: prior?.evaluatedAt ?? null,
      lastError: { message: outcome.error, attemptedAt: new Date().toISOString() },
    };
  });

  cacheStore(MANAGEMENT_EVAL_CACHE_KEY, merged, MANAGEMENT_EVAL_CACHE_TTL);
}

/** Reads the scheduler's whole management-eval snapshot. No HTTP route or
 * widget reads this yet (issue eodgooch/OpenTerminal#94 is server-only -- see this module's top
 * comment); prefers the fresh (non-expired) cache entry, falls back to the
 * stale copy, and finally falls back to an empty list (e.g. right after a
 * fresh server start, before the first scheduled sweep has run). */
export function readLatestManagementEval(): ManagementEvalCacheEntry[] {
  const hit =
    cacheGet<ManagementEvalCacheEntry[]>(MANAGEMENT_EVAL_CACHE_KEY) ??
    staleGet<ManagementEvalCacheEntry[]>(MANAGEMENT_EVAL_CACHE_KEY);
  return hit ?? [];
}
