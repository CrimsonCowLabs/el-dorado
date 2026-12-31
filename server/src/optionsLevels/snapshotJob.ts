// The Options Levels snapshot job (#195, ADR-0029). Each trading day, SNAPSHOT_DELAY_MINUTES after
// core's close by the market calendar (ADR-0012: a half day's early close, never a holiday or a
// weekend), it works out the Options Levels of every symbol on any User's Watchlists, for its nearest
// expiry still to come (not one that expired at today's close), and stores them for each User whose Watchlists hold it (history.ts): the chart draws them
// as step lines behind the live levels. Market Data Sources are the server's, shared by every User
// (a Broker's market data comes from the first Admin's credentials), so a symbol's levels are
// worked out once and stored for each of its Users.
//
// A snapshot is only ever of the day it is taken: the job snapshots a trading day only that evening,
// on the New York calendar day itself. A day the server was down for is never made up afterwards
// from a later chain, and stays a gap. A symbol that fails (its chain unreachable) is retried every
// SNAPSHOT_RETRY_MINUTES that evening, up to SNAPSHOT_MAX_ATTEMPTS tries in all; the day's try is
// recorded in terminal.db before it starts, so a restart doesn't snapshot it again.
//
// What it reads and writes comes in through SnapshotDeps, so its timing is tested with a fake clock
// and calendar.
import { coreHours, etClock } from "@crimsoncowlabs/el-dorado-market-calendar";
import { mapWithConcurrency } from "../concurrency.js";
import type { OptionsLevelsHistoryStore, OptionsLevelsValues } from "./history.js";

/** How long after core's close the job runs, giving the chains' prices time to settle. */
export const SNAPSHOT_DELAY_MINUTES = 45;
/** How many tries a trading day gets in all, the first included. */
export const SNAPSHOT_MAX_ATTEMPTS = 3;
/** How long the job waits between tries at the symbols it couldn't snapshot. */
export const SNAPSHOT_RETRY_MINUTES = 30;
/** How many symbols' levels are worked out at once: each reads up to 12 chains for its gamma exposure. */
const SNAPSHOT_CONCURRENCY = 2;

/** The market calendar's answers the job needs; the real package's by default, a fake one in tests. */
export interface SnapshotCalendar {
  coreHours(now: Date): { open: number; close: number } | null;
  etClock(now: Date): { date: string; minutes: number };
}
export const MARKET_CALENDAR: SnapshotCalendar = { coreHours, etClock };

export interface SnapshotDeps {
  store: OptionsLevelsHistoryStore;
  /** Each User, with every symbol on any of their Watchlists. */
  users(): Array<{ userId: number; symbols: string[] }>;
  /** A symbol's Options Levels now, for its nearest expiry, or null when it lists no options. Throws when its chain can't be read. */
  levels(symbol: string): Promise<OptionsLevelsValues | null>;
}

export interface SnapshotResult {
  /** The symbols whose levels were stored, for every User whose Watchlists hold them. */
  stored: string[];
  /** The symbols that list no options: nothing to store. */
  none: string[];
  failed: Array<{ symbol: string; problem: string }>;
}

/**
 * The trading day (YYYY-MM-DD, ET) the job should try now, or null: on a trading day, once
 * SNAPSHOT_DELAY_MINUTES past core's close, when the day hasn't been tried yet, or when it has,
 * isn't finished, has tries left and the last one was at least SNAPSHOT_RETRY_MINUTES ago. Only
 * ever the day it is now in New York, so a day missed is never snapshotted later.
 */
export function snapshotDue(now: Date, runFor: OptionsLevelsHistoryStore["run"], calendar: SnapshotCalendar = MARKET_CALENDAR): string | null {
  const core = calendar.coreHours(now);
  if (core === null) return null;
  const { date, minutes } = calendar.etClock(now);
  if (minutes < core.close + SNAPSHOT_DELAY_MINUTES) return null;
  const run = runFor(date);
  if (run === null) return date;
  if (run.finishedAt !== null || run.attempts >= SNAPSHOT_MAX_ATTEMPTS) return null;
  return now.getTime() - new Date(run.lastAttemptAt).getTime() >= SNAPSHOT_RETRY_MINUTES * 60_000 ? date : null;
}

/** Snapshots, for `date`, each User's watched symbols they have no snapshot of that day yet. */
export async function runSnapshots(date: string, deps: SnapshotDeps, at: () => string = () => new Date().toISOString()): Promise<SnapshotResult> {
  const saved = deps.store.savedOn(date);
  const wanting = new Map<string, number[]>();
  for (const { userId, symbols } of deps.users()) {
    for (const raw of symbols) {
      const symbol = raw.trim().toUpperCase();
      if (!symbol || saved.has(`${userId}|${symbol}`)) continue;
      const users = wanting.get(symbol) ?? [];
      if (!users.includes(userId)) users.push(userId);
      wanting.set(symbol, users);
    }
  }
  const result: SnapshotResult = { stored: [], none: [], failed: [] };
  await mapWithConcurrency([...wanting], SNAPSHOT_CONCURRENCY, async ([symbol, users]) => {
    try {
      const values = await deps.levels(symbol);
      if (values === null) return void result.none.push(symbol);
      for (const userId of users) deps.store.save({ userId, symbol, date, ...values }, at());
      result.stored.push(symbol);
    } catch (err) {
      result.failed.push({ symbol, problem: err instanceof Error ? err.message : String(err) });
    }
  });
  return result;
}

/**
 * One tick of the job: when a trading day is due (snapshotDue), records the try before starting,
 * then snapshots what's left. The day is finished when nothing failed or that was its last try.
 * Never throws. Returns the day it tried, or null when nothing was due.
 */
export async function tickSnapshots(
  deps: SnapshotDeps,
  { now = new Date(), calendar = MARKET_CALENDAR }: { now?: Date; calendar?: SnapshotCalendar } = {}
): Promise<{ date: string; result: SnapshotResult | null } | null> {
  let date: string | null = null;
  try {
    date = snapshotDue(now, (d) => deps.store.run(d), calendar);
    if (date === null) return null;
    const run = deps.store.recordAttempt(date, now.toISOString());
    const result = await runSnapshots(date, deps);
    for (const f of result.failed) console.warn(`[options-levels] ${date}: ${f.symbol} not snapshotted (try ${run.attempts}): ${f.problem}`);
    if (result.failed.length === 0 || run.attempts >= SNAPSHOT_MAX_ATTEMPTS) deps.store.finishRun(date, new Date().toISOString());
    return { date, result };
  } catch (err) {
    console.error("[options-levels] snapshot run failed", err);
    return date === null ? null : { date, result: null };
  }
}

/** Starts the job: a tick every `intervalMs` (default 60s, cheap when nothing is due), one at a time, `.unref()`'d. */
export function startOptionsLevelsSnapshots(deps: SnapshotDeps, intervalMs = 60_000): NodeJS.Timeout {
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    void tickSnapshots(deps).finally(() => {
      running = false;
    });
  }, intervalMs);
  timer.unref();
  return timer;
}
