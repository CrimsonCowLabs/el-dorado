import { cacheGet, cacheStore, staleGet } from "./cache.js";
import type { Candidate } from "./routes/market.js";

// Shared between scheduler.ts (writer, via writeUniverseScanSuccess /
// writeUniverseScanFailure below) and routes/market.ts's
// GET /credit-spread-candidates/latest route (reader, via
// readLatestUniverseScan) -- the one cache key + shape both sides agree on.
//
// Lives in its own module rather than inside scheduler.ts so that
// routes/market.ts never has to import scheduler.ts: scheduler.ts already
// imports routes/market.ts (for scanUniverse + marketLikelyOpenedToday), and
// the reverse import would make the two modules circular.
export const UNIVERSE_SCAN_CACHE_KEY = "scheduler:universe-scan";

// Comfortably longer than the ~24h gap between scheduled runs, so a healthy
// cache entry is still served as "fresh" (via cacheGet) right up until the
// next run overwrites it, rather than tipping into the stale-fallback path
// on its own just from the clock.
const UNIVERSE_SCAN_CACHE_TTL = 25 * 3_600_000;

export type UniverseScanCacheEntry = {
  candidates: Candidate[];
  scannedAt: string | null;
  lastError: { message: string; attemptedAt: string } | null;
};

/** Records a successful scheduled scan: the new candidates become current,
 * and any previous failure is cleared. */
export function writeUniverseScanSuccess(candidates: Candidate[]): void {
  const entry: UniverseScanCacheEntry = {
    candidates,
    scannedAt: new Date().toISOString(),
    lastError: null,
  };
  cacheStore(UNIVERSE_SCAN_CACHE_KEY, entry, UNIVERSE_SCAN_CACHE_TTL);
}

/** Records a failed scheduled scan without discarding the last genuinely
 * good result: keeps whatever candidates/scannedAt were last written by
 * writeUniverseScanSuccess (so stale results are never silently dropped),
 * while recording `lastError` so a consumer can tell the most recent
 * attempt failed rather than assuming the results are fresh. */
export function writeUniverseScanFailure(message: string): void {
  // staleGet (not cacheGet) on purpose: it has no TTL, so it still holds the
  // last genuinely-successful result even if this failure happens long after
  // that result's TTL would otherwise have lapsed.
  const previous = staleGet<UniverseScanCacheEntry>(UNIVERSE_SCAN_CACHE_KEY);
  const entry: UniverseScanCacheEntry = {
    candidates: previous?.candidates ?? [],
    scannedAt: previous?.scannedAt ?? null,
    lastError: { message, attemptedAt: new Date().toISOString() },
  };
  cacheStore(UNIVERSE_SCAN_CACHE_KEY, entry, UNIVERSE_SCAN_CACHE_TTL);
}

/** Reads the scheduler's cache entry for the `/latest` read route -- prefers
 * the fresh (non-expired) cache entry, falls back to the stale copy (e.g.
 * right after this entry's TTL lapses but before the next scheduled run),
 * and finally falls back to an empty "no scan yet" shape (e.g. right after a
 * fresh server start, before the first scheduled run has happened). */
export function readLatestUniverseScan(): UniverseScanCacheEntry {
  const hit =
    cacheGet<UniverseScanCacheEntry>(UNIVERSE_SCAN_CACHE_KEY) ??
    staleGet<UniverseScanCacheEntry>(UNIVERSE_SCAN_CACHE_KEY);
  return hit ?? { candidates: [], scannedAt: null, lastError: null };
}
