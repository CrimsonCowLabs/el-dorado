import { marketLikelyOpenedToday, scanUniverse } from "./routes/market.js";
import { heldCreditSpreadPairs } from "./routes/portfolio.js";
import { writeUniverseScanFailure, writeUniverseScanSuccess } from "./universeScanCache.js";
import universe from "./data/sp500-nasdaq100.json" with { type: "json" };

// How long after 09:30 ET to wait before running the scan (default 5 minutes,
// i.e. ~09:35 ET) -- gives the market a few minutes to actually start quoting
// before the scanner hits option chains for ~500 tickers. Inline env lookup,
// matching this repo's existing convention (see index.ts's API_PORT) rather
// than a central config module.
const SCAN_SCHEDULE_DELAY_MINUTES = Number(process.env.SCAN_SCHEDULE_DELAY_MINUTES ?? 5);

/** ET calendar-day key (YYYY-MM-DD), used to dedup "already ran today" regardless
 * of how often the scheduler's interval ticks. */
export function etDateKey(now: Date): string {
  const ny = new Date(now.toLocaleString("en-US", { timeZone: "America/New_York" }));
  const y = ny.getFullYear();
  const m = String(ny.getMonth() + 1).padStart(2, "0");
  const d = String(ny.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Pure decision function: should the daily universe scan run right now?
 * Reuses marketLikelyOpenedToday's weekday + 09:30 ET gate (routes/market.ts),
 * adds a configurable extra delay past that, and dedups via an ET-calendar-day
 * key so it only fires once per day no matter how often the caller's interval
 * ticks.
 */
export function shouldRunDailyScan(now: Date, lastRunDateKey: string | null): boolean {
  if (!marketLikelyOpenedToday(now)) return false;
  const ny = new Date(now.toLocaleString("en-US", { timeZone: "America/New_York" }));
  const mins = ny.getHours() * 60 + ny.getMinutes();
  if (mins < 570 + SCAN_SCHEDULE_DELAY_MINUTES) return false;
  return lastRunDateKey !== etDateKey(now);
}

/**
 * Runs #3/#90's universe scan and pushes the result into the shared cache
 * entry (UNIVERSE_SCAN_CACHE_KEY) for the `/credit-spread-candidates/latest`
 * route to read. Never throws: a total scan failure (e.g. a data-provider
 * outage -- not a per-ticker failure, which scanUniverse already swallows)
 * is caught, logged, and recorded as `lastError` while preserving whatever
 * candidates were last successfully scanned, so stale results are never
 * silently presented as fresh and a failed run is never silently dropped.
 */
export async function runDailyUniverseScan(): Promise<void> {
  try {
    const heldPairs = heldCreditSpreadPairs();
    const candidates = await scanUniverse(universe.tickers, heldPairs);
    writeUniverseScanSuccess(candidates);
  } catch (err) {
    console.error("[scheduler] daily universe scan failed", err);
    const message = err instanceof Error ? err.message : String(err);
    writeUniverseScanFailure(message);
  }
}

/**
 * Starts the in-process daily-scan scheduler: ticks every `intervalMs`
 * (default 60s, cheap to check) and runs the scan once it's past the
 * delayed market-open time and hasn't already run for today's ET calendar
 * date. `.unref()`'d like rateLimit.ts's sweep, so it never keeps the
 * process alive on its own.
 *
 * Known limitation: `lastRunDateKey` is in-memory only, not persisted. A
 * server restart forgets it, so a restart shortly after today's run could
 * in principle trigger a second run the same day -- no precedent for
 * persisting this kind of state exists in this repo today, and the issue
 * doesn't call for it, so this is accepted rather than solved here.
 */
export function startDailyUniverseScan(intervalMs = 60_000): NodeJS.Timeout {
  let lastRunDateKey: string | null = null;
  const timer = setInterval(() => {
    const now = new Date();
    if (!shouldRunDailyScan(now, lastRunDateKey)) return;
    // Updated synchronously, before the scan even starts, for two reasons:
    // it stops a second interval tick from starting a concurrent run while
    // this one is still in flight, and it guarantees a persistent failure
    // still only retries once per day rather than on every tick for the
    // rest of the day.
    lastRunDateKey = etDateKey(now);
    runDailyUniverseScan().catch((err) => {
      // runDailyUniverseScan is written to never throw -- this is just a
      // backstop so a future change there can't crash this interval's
      // callback and silently stop the scheduler.
      console.error("[scheduler] unexpected error running daily universe scan", err);
    });
  }, intervalMs);
  timer.unref();
  return timer;
}
