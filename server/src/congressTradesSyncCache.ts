import { cacheGet, cacheStore, staleGet } from "./cache.js";
import type { BackfillResult } from "./congressTradesIngest.js";

// Shared between scheduler.ts (writer, via writeCongressTradesSyncSuccess /
// writeCongressTradesSyncFailure below) and ... nothing yet, on purpose
// (issue eodgooch/OpenTerminal#112 is server-only: no HTTP route exposes this status yet, per
// that issue's scoping note). It exists so a failed scheduled sync is
// visible somewhere other than stdout -- mirroring universeScanCache.ts's
// reasoning for why "just log it" isn't enough: a server operator restarting
// the process, or checking in days later, would otherwise have no way to
// tell the daily sync has been silently failing.
//
// Lives in its own module rather than inside scheduler.ts, same reasoning as
// universeScanCache.ts/managementEvalCache.ts: keeps scheduler.ts the only
// thing that needs to import congressTradesIngest.js's write path.
export const CONGRESS_TRADES_SYNC_CACHE_KEY = "scheduler:congress-trades-sync";

// Comfortably longer than the ~24h gap between scheduled runs, so a healthy
// cache entry is still served as "fresh" right up until the next run
// overwrites it, rather than tipping into the stale-fallback path on its own
// just from the clock. Matches UNIVERSE_SCAN_CACHE_TTL's reasoning.
const CONGRESS_TRADES_SYNC_CACHE_TTL = 25 * 3_600_000;

export type CongressTradesSyncCacheEntry = {
  /** The most recent successful run's result, or null if the daily sync has
   * never yet succeeded. */
  lastResult: BackfillResult | null;
  /** When `lastResult` was produced, or null if it's never succeeded. */
  lastSuccessAt: string | null;
  /** Set when the most recent attempt failed. Cleared back to null on the
   * next success. Preserved independently of `lastResult`/`lastSuccessAt` so
   * a failed run never silently discards the last genuinely good result,
   * while still making the failure itself visible to anything that reads
   * this cache. */
  lastError: { message: string; attemptedAt: string } | null;
};

/** Records a successful scheduled sync: the new result becomes current, and
 * any previous failure is cleared. */
export function writeCongressTradesSyncSuccess(result: BackfillResult): void {
  const entry: CongressTradesSyncCacheEntry = {
    lastResult: result,
    lastSuccessAt: new Date().toISOString(),
    lastError: null,
  };
  cacheStore(CONGRESS_TRADES_SYNC_CACHE_KEY, entry, CONGRESS_TRADES_SYNC_CACHE_TTL);
}

/** Records a failed scheduled sync without discarding the last genuinely
 * good result: keeps whatever lastResult/lastSuccessAt were last written by
 * writeCongressTradesSyncSuccess (so a prior success is never silently
 * dropped), while recording `lastError` so a consumer can tell the most
 * recent attempt failed. */
export function writeCongressTradesSyncFailure(message: string): void {
  // staleGet (not cacheGet) on purpose: it has no TTL, so it still holds the
  // last genuinely-successful result even if this failure happens long after
  // that result's TTL would otherwise have lapsed.
  const previous = staleGet<CongressTradesSyncCacheEntry>(CONGRESS_TRADES_SYNC_CACHE_KEY);
  const entry: CongressTradesSyncCacheEntry = {
    lastResult: previous?.lastResult ?? null,
    lastSuccessAt: previous?.lastSuccessAt ?? null,
    lastError: { message, attemptedAt: new Date().toISOString() },
  };
  cacheStore(CONGRESS_TRADES_SYNC_CACHE_KEY, entry, CONGRESS_TRADES_SYNC_CACHE_TTL);
}

/** Reads the scheduler's congress-trades-sync status. No HTTP route reads
 * this yet (see this module's top comment); prefers the fresh (non-expired)
 * cache entry, falls back to the stale copy (e.g. right after this entry's
 * TTL lapses but before the next scheduled run), and finally falls back to
 * an empty "never run yet" shape (e.g. right after a fresh server start,
 * before the first scheduled run has happened). */
export function readLatestCongressTradesSync(): CongressTradesSyncCacheEntry {
  const hit =
    cacheGet<CongressTradesSyncCacheEntry>(CONGRESS_TRADES_SYNC_CACHE_KEY) ??
    staleGet<CongressTradesSyncCacheEntry>(CONGRESS_TRADES_SYNC_CACHE_KEY);
  return hit ?? { lastResult: null, lastSuccessAt: null, lastError: null };
}
