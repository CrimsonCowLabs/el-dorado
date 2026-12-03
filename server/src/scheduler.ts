import { etMinutesSinceMidnight, getOptionChain, marketLikelyOpenedToday, scanUniverse } from "./routes/market.js";
import { allOpenCreditSpreadPositions, heldCreditSpreadPairs } from "./routes/portfolio.js";
import {
  readLatestUniverseScan,
  writeUniverseScanFailure,
  writeUniverseScanSuccess,
  type UniverseScanCacheEntry,
} from "./universeScanCache.js";
import { writeManagementEvalSweepResults, type ManagementEvalOutcome } from "./managementEvalCache.js";
import { writeCongressTradesSyncFailure, writeCongressTradesSyncSuccess } from "./congressTradesSyncCache.js";
import { evaluateCreditSpreadPosition } from "./creditSpreadManagement.js";
import { dailyCongressTradesSync } from "./congressTradesIngest.js";
import { mapWithConcurrency } from "./concurrency.js";
import universe from "./data/sp500-nasdaq100.json" with { type: "json" };

// How long after 09:30 ET to wait before running the scan (default 5 minutes,
// i.e. ~09:35 ET) -- gives the market a few minutes to actually start quoting
// before the scanner hits option chains for ~500 tickers. Inline env lookup,
// matching this repo's existing convention (see index.ts's API_PORT) rather
// than a central config module.
const SCAN_SCHEDULE_DELAY_MINUTES = Number(process.env.SCAN_SCHEDULE_DELAY_MINUTES ?? 5);

// Issue #94: scheduled re-evaluation of every open Credit Spread Position.
// 16:00 ET -- the first time a market-close concept exists anywhere in
// server/ (routes/market.ts's marketLikelyOpenedToday only ever checked an
// open-side lower bound; web/lib/marketHours.ts has its own close-time
// check, but that's the other npm workspace and not importable from here).
const MARKET_CLOSE_MINUTES = 960;
// How long after 09:30 ET to wait before the first intraday management-eval
// run (default 5 minutes), same reasoning as SCAN_SCHEDULE_DELAY_MINUTES.
const MANAGEMENT_EVAL_OPEN_DELAY_MINUTES = Number(process.env.MANAGEMENT_EVAL_OPEN_DELAY_MINUTES ?? 5);
// How often, in minutes, the intraday sweep re-runs during market hours
// (default once an hour, per issue #94's cadence change).
const MANAGEMENT_EVAL_INTERVAL_MINUTES = Number(process.env.MANAGEMENT_EVAL_INTERVAL_MINUTES ?? 60);
// How long after market close to wait before the one extra after-close run
// (default 10 minutes), giving quotes a few minutes to settle after 16:00 ET.
const MANAGEMENT_EVAL_AFTER_CLOSE_DELAY_MINUTES = Number(process.env.MANAGEMENT_EVAL_AFTER_CLOSE_DELAY_MINUTES ?? 10);
// Mirrors UNIVERSE_SCAN_CONCURRENCY's reasoning (routes/market.ts's
// scanUniverse) -- caps how many option-chain fetches the sweep fires at
// once rather than hitting the provider with every open position at once.
const MANAGEMENT_EVAL_CONCURRENCY = 8;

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
 * Issue #128: the ET date key of the most recent scan *attempt* recorded in
 * the universe-scan cache entry -- the later of its last success
 * (`scannedAt`) and its last failure (`lastError.attemptedAt`) -- or null if
 * neither exists. Used to seed startDailyUniverseScan's dedup state, since
 * the cache entry (persisted across restarts, see cachePersistence.ts) is
 * the only record of whether today's scan already ran.
 *
 * A failure counts as "ran today" on purpose: a restart after today's run
 * failed does NOT retry. The in-process scheduler already guarantees a
 * persistent failure retries at most once per day (it sets lastRunDateKey
 * before the scan starts), and seeding from the failure keeps that
 * guarantee across restarts -- otherwise a crash loop or repeated restarts
 * during a provider outage would each fire another ~500-ticker burst at the
 * provider that is already failing. `lastError` stays visible on the
 * `/latest` route, and the next ET day runs normally.
 */
function lastScanAttemptDateKey(entry: UniverseScanCacheEntry): string | null {
  const times = [entry.scannedAt, entry.lastError?.attemptedAt]
    .filter((t): t is string => typeof t === "string")
    .map((t) => new Date(t).getTime())
    .filter((ms) => Number.isFinite(ms));
  if (times.length === 0) return null;
  return etDateKey(new Date(Math.max(...times)));
}

/**
 * Starts the in-process daily-scan scheduler: ticks every `intervalMs`
 * (default 60s, cheap to check) and runs the scan once it's past the
 * delayed market-open time and hasn't already run for today's ET calendar
 * date. `.unref()`'d like rateLimit.ts's sweep, so it never keeps the
 * process alive on its own.
 *
 * `lastRunDateKey` lives in memory, but is seeded at start from the cached
 * scan result (issue #128, see lastScanAttemptDateKey), so a restart after
 * today's run -- successful or failed -- doesn't run it again. That relies on
 * the cache persisting across restarts (index.ts wires setCachePersistence
 * before starting this); without it, a restart still re-runs the scan.
 * Two restarts can still re-run it, by design or accepted: one mid-scan
 * (nothing is recorded until the scan finishes, so it runs again), and a hard
 * kill (SIGKILL/OOM) within cachePersistence.ts's ~2s write-flush window
 * after the scan finishes.
 */
export function startDailyUniverseScan(intervalMs = 60_000): NodeJS.Timeout {
  let lastRunDateKey: string | null = lastScanAttemptDateKey(readLatestUniverseScan());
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

// ---- Issue #94: scheduled Credit Spread management-eval sweep ----

/**
 * Pure decision function: should the intraday (hourly) management-eval
 * sweep run right now? Market-hours only (false once past
 * MARKET_CLOSE_MINUTES -- the after-close run below covers the period past
 * that), gated by the same delayed-open pattern as shouldRunDailyScan, and
 * then re-fires every MANAGEMENT_EVAL_INTERVAL_MINUTES rather than once a
 * day: `lastRunAt` (not an ET-calendar-day key) is the right dedup shape
 * here since this cadence can fire more than once per day.
 */
export function shouldRunIntradayManagementEval(now: Date, lastRunAt: Date | null): boolean {
  if (!marketLikelyOpenedToday(now)) return false;
  const mins = etMinutesSinceMidnight(now);
  if (mins >= MARKET_CLOSE_MINUTES) return false;
  if (mins < 570 + MANAGEMENT_EVAL_OPEN_DELAY_MINUTES) return false;
  return lastRunAt === null || now.getTime() - lastRunAt.getTime() >= MANAGEMENT_EVAL_INTERVAL_MINUTES * 60_000;
}

/**
 * Pure decision function: should the single once-a-day after-close
 * management-eval run fire right now? Shaped like shouldRunDailyScan (an
 * ET-calendar-day dedup key, since this is a once-per-day cadence, not an
 * hourly one), but gated on being past market close (plus a short delay)
 * instead of past market open.
 */
export function shouldRunAfterCloseManagementEval(now: Date, lastRunDateKey: string | null): boolean {
  if (!marketLikelyOpenedToday(now)) return false;
  if (etMinutesSinceMidnight(now) < MARKET_CLOSE_MINUTES + MANAGEMENT_EVAL_AFTER_CLOSE_DELAY_MINUTES) return false;
  return lastRunDateKey !== etDateKey(now);
}

/**
 * Re-evaluates every open Credit Spread Position (across every portfolio)
 * against live option data, reusing #92's evaluateCreditSpreadPosition and
 * the exact fetch-then-evaluate sequence routes/portfolio.ts's
 * GET /:id/positions/evaluate-credit-spread route uses. Never throws:
 *   - Enumerating open positions (allOpenCreditSpreadPositions, which can
 *     theoretically throw on a DB error) is wrapped in its own try/catch so
 *     a DB hiccup can't crash this interval's callback.
 *   - Each position's fetch+evaluate runs independently via
 *     mapWithConcurrency; one position's failure (provider outage, a chain
 *     missing a leg's strike, the yahoo-fallback wrong-expiry case, or
 *     evaluateCreditSpreadPosition's own `ok: false`) is caught right there
 *     and recorded as that position's own outcome -- it must not abort or
 *     fail the other positions in the sweep.
 * All outcomes (success and per-position failure) are written to
 * managementEvalCache.ts in one call after the fan-out completes, so a
 * partially-failed sweep still updates every position that did succeed.
 */
export async function runManagementEvaluationSweep(): Promise<void> {
  let openPositions: ReturnType<typeof allOpenCreditSpreadPositions>;
  try {
    openPositions = allOpenCreditSpreadPositions();
  } catch (err) {
    console.error("[scheduler] management eval sweep failed to enumerate open positions", err);
    return;
  }

  // Multiple open positions can share the same underlying+expiration (e.g.
  // two strikes on the same SPY expiration, or the same spread held across
  // portfolios) -- getOptionChain's own cache only writes after its fetch
  // resolves, so without this, concurrent mapWithConcurrency workers in the
  // same sweep would each issue a redundant provider fetch for identical
  // data. Memoize the in-flight promise per symbol+expiration for the
  // duration of this one sweep.
  const chainFetches = new Map<string, Promise<Awaited<ReturnType<typeof getOptionChain>>>>();
  function fetchChainOnce(symbol: string, expiration: string) {
    const key = `${symbol}|${expiration}`;
    let promise = chainFetches.get(key);
    if (!promise) {
      promise = getOptionChain(symbol, expiration);
      chainFetches.set(key, promise);
    }
    return promise;
  }

  const outcomes: ManagementEvalOutcome[] = await mapWithConcurrency(
    openPositions,
    MANAGEMENT_EVAL_CONCURRENCY,
    async ({ portfolioId, position }): Promise<ManagementEvalOutcome> => {
      try {
        const chain = await fetchChainOnce(position.symbol, position.expiration as string);
        // Same "did we actually get the requested expiry" guard as the
        // evaluate-credit-spread route -- the yahoo fallback path ignores
        // the requested expiry and always returns front-month data, which
        // would silently evaluate the wrong expiration's chain.
        if (chain.selectedDate !== position.expiration) {
          return {
            portfolioId,
            position,
            success: false,
            error: `option chain provider returned expiration ${chain.selectedDate} instead of the requested ${position.expiration}`,
          };
        }
        const result = evaluateCreditSpreadPosition(position, chain);
        if (!result.ok) {
          return { portfolioId, position, success: false, error: result.error };
        }
        return { portfolioId, position, success: true, result };
      } catch (err) {
        console.error(
          `[scheduler] management eval failed for ${position.symbol} ${position.expiration}`,
          err
        );
        const message = err instanceof Error ? err.message : String(err);
        return { portfolioId, position, success: false, error: message };
      }
    }
  );

  writeManagementEvalSweepResults(outcomes);
}

/**
 * Starts the in-process management-eval scheduler: a single setInterval
 * (ticks every `intervalMs`, default 60s) that checks both the intraday and
 * after-close predicates against the same `now` on each tick, updates
 * whichever dedup state(s) apply synchronously (before the sweep starts --
 * same anti-double-fire ordering as startDailyUniverseScan), and calls
 * runManagementEvaluationSweep() at most once per tick even if both
 * predicates are true simultaneously (e.g. right at the after-close delay
 * boundary, in principle). `.unref()`'d the same way.
 *
 * Known limitation: both `lastIntradayRunAt` and `lastAfterCloseRunDateKey`
 * are in-memory only -- not persisted across a restart, so a restart re-runs
 * the sweep on its first in-window tick. Accepted: the sweep is small (one
 * chain fetch per open position). Unlike startDailyUniverseScan (issue #128),
 * it isn't seeded from its cache.
 */
export function startManagementEvalScheduler(intervalMs = 60_000): NodeJS.Timeout {
  let lastIntradayRunAt: Date | null = null;
  let lastAfterCloseRunDateKey: string | null = null;
  const timer = setInterval(() => {
    const now = new Date();
    const runIntraday = shouldRunIntradayManagementEval(now, lastIntradayRunAt);
    const runAfterClose = shouldRunAfterCloseManagementEval(now, lastAfterCloseRunDateKey);
    if (!runIntraday && !runAfterClose) return;
    if (runIntraday) lastIntradayRunAt = now;
    if (runAfterClose) lastAfterCloseRunDateKey = etDateKey(now);
    // Only one sweep per tick even if both predicates fired together.
    runManagementEvaluationSweep().catch((err) => {
      // runManagementEvaluationSweep is written to never throw -- this is
      // just a backstop so a future change there can't crash this
      // interval's callback and silently stop the scheduler.
      console.error("[scheduler] unexpected error running management eval sweep", err);
    });
  }, intervalMs);
  timer.unref();
  return timer;
}

// ---- Issue #112: scheduled daily run of #111's congress-trades ingest ----

/**
 * Pure decision function: should the daily congress-trades ingest sync run
 * right now? Unlike shouldRunDailyScan/shouldRunIntradayManagementEval/
 * shouldRunAfterCloseManagementEval above, there is deliberately no
 * market-hours (or any other time-of-day) gate here: congressional
 * disclosure filings have nothing to do with market hours, and the STOCK
 * Act's up-to-45-day disclosure lag means once a day is already more than
 * frequent enough. The only thing that should gate this job is "hasn't
 * already run today" -- reusing etDateKey for that calendar-day dedup, for
 * consistency with the rest of this file, even though the timezone choice
 * doesn't really matter for this use case.
 */
export function shouldRunCongressTradesSync(now: Date, lastRunDateKey: string | null): boolean {
  return lastRunDateKey !== etDateKey(now);
}

/**
 * Runs #111/#131's dailyCongressTradesSync() and records the outcome in
 * congressTradesSyncCache.ts. Never throws: a failure (e.g. the House
 * Clerk site being unreachable, or both Bargo and the Senate EFD scraper
 * failing/rate-limiting for this run -- see congressTradesIngest.ts's
 * fetchSenateTradesForDailySync) is caught, logged, and recorded as
 * `lastError` while preserving whatever result was last successfully
 * synced, so a failed run is never silently dropped and never leaves stale
 * data without indication. Re-running this daily (even after a prior
 * successful run) is always safe and cheap-ish: dailyCongressTradesSync
 * re-fetches the current+prior-year House window and a recent Senate window
 * every time, relying on congress_trades' own UNIQUE(dedup_key) constraint
 * (via ingestCongressTrades' `INSERT OR IGNORE`) to silently no-op on
 * anything already stored -- no smarter "only fetch what's new" mechanism
 * is needed here.
 *
 * Deliberately calls dailyCongressTradesSync, not backfillCongressTrades:
 * the latter is the historical-backfill entry point (Senate always via the
 * direct senateefd.ts scraper, never Bargo) and is not wired into this
 * scheduler at all.
 */
export async function runCongressTradesSync(): Promise<void> {
  try {
    const result = await dailyCongressTradesSync();
    writeCongressTradesSyncSuccess(result);
  } catch (err) {
    console.error("[scheduler] daily congress-trades sync failed", err);
    const message = err instanceof Error ? err.message : String(err);
    writeCongressTradesSyncFailure(message);
  }
}

/**
 * Starts the in-process daily congress-trades-sync scheduler: ticks every
 * `intervalMs` (default 60s, cheap to check) and runs the sync once it
 * hasn't already run for today's ET calendar date. `.unref()`'d like the
 * other schedulers in this file, so it never keeps the process alive on its
 * own.
 *
 * Known limitation: `lastRunDateKey` here is in-memory only, not persisted
 * (unlike startDailyUniverseScan's, which issue #128 seeds from its cache) --
 * a server restart forgets it, so a restart shortly after today's run could
 * trigger a second (harmless, self-deduping) run the same day.
 */
export function startCongressTradesSync(intervalMs = 60_000): NodeJS.Timeout {
  let lastRunDateKey: string | null = null;
  const timer = setInterval(() => {
    const now = new Date();
    if (!shouldRunCongressTradesSync(now, lastRunDateKey)) return;
    // Updated synchronously, before the sync even starts -- same
    // anti-double-fire/anti-retry-storm ordering as startDailyUniverseScan.
    lastRunDateKey = etDateKey(now);
    runCongressTradesSync().catch((err) => {
      // runCongressTradesSync is written to never throw -- this is just a
      // backstop so a future change there can't crash this interval's
      // callback and silently stop the scheduler.
      console.error("[scheduler] unexpected error running congress-trades sync", err);
    });
  }, intervalMs);
  timer.unref();
  return timer;
}
