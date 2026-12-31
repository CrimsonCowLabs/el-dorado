// The saved screens' run after the close (#203, ADR-0029). Each trading day,
// SAVED_SCREEN_DELAY_MINUTES after core's close by the market calendar (ADR-0012: a half day's
// early close, never a holiday or a weekend), every saved screen set to run after the close is
// run on that day's 1D Price Bars, one screen at a time, and the symbols that newly match
// (saved.ts's newlyMatching) are delivered: one notice per screen, kept in the User's list of
// notices with their Price Alerts' and sent by the channels they have set up (ntfy, Telegram),
// as a fired alert's is (priceAlerts/job.ts's deliverNotice). A run with no new matches is kept
// and delivers nothing. A Price Alert's webhook is the alert's own, so a screen has none.
//
// It runs after the Daily Valuation job has brought the watched symbols' daily bars up to date
// (30 minutes after the close) and staggered after the Options Levels snapshot (45 minutes), so
// the three don't start together.
//
// A screen's run is only ever of the day it is: the job runs a trading day only that evening, on
// the New York calendar day itself, and a day the server was down for stays without a run (the
// next run's "newly" is against the last one there is). Each screen's try is recorded in
// terminal.db before it starts, so a restart doesn't run (or deliver) it again; one that fails (an
// Indicator whose Plugin is switched off, a Watchlist read that throws) is tried again every
// SAVED_SCREEN_RETRY_MINUTES that evening, up to SAVED_SCREEN_MAX_ATTEMPTS tries in all. A screen
// saved, or edited so its runs are forgotten, after the job ran that evening runs at its next tick.
//
// Decided (#203): the job doesn't take a User's manual-run lock (routes/screens.ts), so it never
// holds a User up from running a screen of their own; it runs every User's screens one at a time,
// waiting for each run's reads to settle (those past its time bound too) before the next, so the
// job itself reads at most SCREEN_CONCURRENCY symbols at once beside whatever a User runs. As no
// one waits on it, its runs have a longer time bound (SAVED_SCREEN_TIME_BOUND_MS) than one the
// User asks for.
import type { ScreenAnswer, ResolvedScreen, ScreenRefusal } from "./resolve.js";
import { isScreenRefusal } from "./resolve.js";
import type { ScreenInput, ScreenResult } from "./screen.js";
import type { Condition } from "../priceAlerts/conditions.js";
import { MARKET_CALENDAR, type SnapshotCalendar } from "../optionsLevels/snapshotJob.js";
import { newlyMatching, type SavedScreen, type SavedScreenResult, type SavedScreenRun, type SavedScreenStore } from "./saved.js";

/** How long after core's close the job runs: after the Daily Valuation job's daily bars (30) and the Options Levels snapshot (45). */
export const SAVED_SCREEN_DELAY_MINUTES = 60;
/** How many tries a screen's trading day gets in all, the first included. */
export const SAVED_SCREEN_MAX_ATTEMPTS = 3;
/** How long the job waits before trying a screen that failed again. */
export const SAVED_SCREEN_RETRY_MINUTES = 30;
/** How long one scheduled run may take: no one waits on it, so its reads have time to fetch. */
export const SAVED_SCREEN_TIME_BOUND_MS = 10 * 60_000;
/** How many new matches a notice names; the rest are counted. */
export const NOTICE_SYMBOLS_NAMED = 20;

export interface SavedScreenJobDeps {
  store: SavedScreenStore;
  /** The screen's universe and conditions now, or why it can't run (resolve.ts). */
  resolve: (userId: number, screen: ScreenInput) => ResolvedScreen | ScreenRefusal;
  /** Runs resolved conditions over symbols (screen.ts's runScreen with the job's time bound). */
  run: (conditions: Condition[], symbols: readonly string[]) => Promise<ScreenResult>;
  /** The run's answer, as the API gives it (resolve.ts's screenAnswer). */
  answer: (screen: ScreenInput, resolved: ResolvedScreen, run: { ranAt: number; rows: ScreenResult["rows"]; timedOut: boolean }) => ScreenAnswer;
  /** Keeps the day's result and, with `message`, a notice of the new matches, together; false
   * when the run is gone (its screen edited or deleted while it ran), nothing kept. */
  record: (userId: number, screen: SavedScreen, date: string, result: SavedScreenResult, message: string | null) => { recorded: boolean; noticeId: number | null };
  /** Sends a kept notice of the named screen by the User's channels. Never throws. */
  deliver: (userId: number, noticeId: number, screenName: string, message: string) => Promise<void>;
  now?: () => number;
  log?: (line: string) => void;
}

/** The trading day (YYYY-MM-DD, ET) the job runs screens for now, or null: on a trading day, once
 * SAVED_SCREEN_DELAY_MINUTES past core's close, until midnight in New York. */
export function savedScreensDay(now: Date, calendar: SnapshotCalendar = MARKET_CALENDAR): string | null {
  const core = calendar.coreHours(now);
  if (core === null) return null;
  const { date, minutes } = calendar.etClock(now);
  return minutes < core.close + SAVED_SCREEN_DELAY_MINUTES ? null : date;
}

/** Whether a screen's run of the day is due: never tried, or failed with tries left and the last
 * at least SAVED_SCREEN_RETRY_MINUTES ago. */
export function screenRunDue(run: SavedScreenRun | null, now: Date): boolean {
  if (run === null) return true;
  if (run.finishedAt !== null || run.attempts >= SAVED_SCREEN_MAX_ATTEMPTS) return false;
  return now.getTime() - new Date(run.lastAttemptAt).getTime() >= SAVED_SCREEN_RETRY_MINUTES * 60_000;
}

/** The notice of a run's new matches: "Screen "Oversold" on S&P 500: 2 new matches: AAPL, MSFT". */
export function screenNoticeMessage(name: string, universe: string, newMatches: readonly string[]): string {
  const named = newMatches.slice(0, NOTICE_SYMBOLS_NAMED).join(", ");
  const more = newMatches.length > NOTICE_SYMBOLS_NAMED ? ` and ${newMatches.length - NOTICE_SYMBOLS_NAMED} more` : "";
  return `Screen "${name}" on ${universe}: ${newMatches.length} new ${newMatches.length === 1 ? "match" : "matches"}: ${named}${more}`;
}

export type ScreenRunOutcome =
  | { screenId: string; userId: number; outcome: "ran"; newMatches: string[]; noticeId: number | null }
  | { screenId: string; userId: number; outcome: "failed"; problem: string }
  | { screenId: string; userId: number; outcome: "gone" };

/** Runs one saved screen's day: records the try, runs it, keeps its result and delivers its new matches. Never throws. */
async function runSavedScreen(deps: SavedScreenJobDeps, userId: number, screen: SavedScreen, date: string, now: () => Date): Promise<ScreenRunOutcome> {
  const log = deps.log ?? console.error;
  const at = () => now().toISOString();
  // Tried at the time it starts, not the tick's: a long tick's later screens wait their full retry time.
  const tried = deps.store.recordAttempt(userId, screen.id, date, at());
  if (!tried) return { screenId: screen.id, userId, outcome: "gone" };
  const fail = (problem: string): ScreenRunOutcome => {
    log(`[screens] ${date}: User ${userId}'s screen "${screen.name}" didn't run (try ${tried.attempts}): ${problem}`);
    try {
      if (tried.attempts >= SAVED_SCREEN_MAX_ATTEMPTS) deps.store.finishRun(userId, screen.id, date, at(), null);
    } catch (err) {
      log(`[screens] ${date}: couldn't record User ${userId}'s screen "${screen.name}" as done: ${err instanceof Error ? err.message : String(err)}`);
    }
    return { screenId: screen.id, userId, outcome: "failed", problem };
  };
  try {
    const resolved = deps.resolve(userId, screen.screen);
    if (isScreenRefusal(resolved)) return fail(resolved.error);
    const ranAt = now().getTime();
    const run = await deps.run(resolved.conditions, resolved.symbols);
    // Its reads past the time bound are done before the next screen starts, but a read that
    // never settles doesn't hold up the evening's other screens past a second time bound.
    let wait: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([run.settled, new Promise<void>((r) => (wait = setTimeout(r, SAVED_SCREEN_TIME_BOUND_MS)))]);
    clearTimeout(wait);
    const previous = deps.store.resultBefore(userId, screen.id, date);
    const { newMatches, matching } = newlyMatching(run.rows, previous ? previous.matching : null);
    const result: SavedScreenResult = { ...deps.answer(screen.screen, resolved, { ranAt, rows: run.rows, timedOut: run.timedOut }), date, newMatches, matching };
    const message = newMatches.length > 0 ? screenNoticeMessage(screen.name, resolved.name, newMatches) : null;
    const { recorded, noticeId } = deps.record(userId, screen, date, result, message);
    if (!recorded) return { screenId: screen.id, userId, outcome: "gone" };
    if (noticeId !== null && message !== null) await deps.deliver(userId, noticeId, screen.name, message);
    return { screenId: screen.id, userId, outcome: "ran", newMatches, noticeId };
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err));
  }
}

/**
 * One tick of the job: when a trading day is due (savedScreensDay), runs each scheduled screen
 * whose day's run is due (screenRunDue), one at a time. Never throws. Returns what each did, or
 * null when no day was due.
 */
export async function tickSavedScreens(
  deps: SavedScreenJobDeps,
  { now = new Date((deps.now ?? Date.now)()), calendar = MARKET_CALENDAR }: { now?: Date; calendar?: SnapshotCalendar } = {}
): Promise<{ date: string; outcomes: ScreenRunOutcome[] } | null> {
  try {
    const date = savedScreensDay(now, calendar);
    if (date === null) return null;
    const outcomes: ScreenRunOutcome[] = [];
    // The time as the tick goes on, from `now` at its start, by the deps' clock (a test's stands still).
    const clock = deps.now ?? Date.now;
    const started = clock();
    const current = () => new Date(now.getTime() + (clock() - started));
    for (const { userId, screen } of deps.store.scheduled()) {
      if (!screenRunDue(deps.store.run(userId, screen.id, date), current())) continue;
      outcomes.push(await runSavedScreen(deps, userId, screen, date, current));
    }
    return { date, outcomes };
  } catch (err) {
    (deps.log ?? console.error)(`[screens] The saved screens' run failed: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

/** Starts the job: a tick every `intervalMs` (default 60s, cheap when nothing is due), one at a time, `.unref()`'d. */
export function startSavedScreenRuns(deps: SavedScreenJobDeps, intervalMs = 60_000): NodeJS.Timeout {
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    void tickSavedScreens(deps).finally(() => {
      running = false;
    });
  }, intervalMs);
  timer.unref();
  return timer;
}
