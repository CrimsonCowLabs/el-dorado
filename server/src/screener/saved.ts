// Saved screens (#203, ADR-0029): a User's screens ({ universe, conditions }, screen.ts) kept by
// name in terminal.db, each set to run after each close or not, with the results of its runs
// after the close (savedScreenJob.ts). Every row has its User's id (ADR-0021), so no other User
// sees them, and they go when the User is deleted (usersData.ts, SAVED_SCREEN_TABLES).
//
// A run row is one trading day's run of one saved screen: the job records its try before it
// starts (so a restart never runs the day twice, nor forgets the tries it has left) and its result
// when it is done. A screen keeps its latest SAVED_SCREEN_RUNS_KEPT days' rows.
//
// An edit that changes what a screen runs over or its conditions forgets its runs, as an alert's
// edit forgets what its checks saw: its next run is a first run. Renaming it, or switching its
// run after the close off or on, keeps them. Deleting it deletes them; deleting its Watchlist
// deletes it (watchlistDeleted, routes/watchlists.ts), as it does the list's Watchlist alerts,
// rather than leave a screen on a list no one can see or quietly move it to the S&P 500.
//
// A run's result is the run's answer as the API gives it (resolve.ts's ScreenAnswer) with the
// trading day, the symbols that newly matched and the symbols counted as matching (newlyMatching).
import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { USER_ID_COLUMN_DDL } from "../users.js";
import type { ScreenAnswer } from "./resolve.js";
import { screenInputOf, type ScreenInput, type ScreenRow } from "./screen.js";

/** The most screens a User saves. */
export const SAVED_SCREENS_PER_USER = 50;
/** How many trading days' runs a saved screen keeps, the latest. */
export const SAVED_SCREEN_RUNS_KEPT = 20;
export const SAVED_SCREEN_NAME_MAX_LENGTH = 64;

export interface SavedScreenInput {
  name: string;
  screen: ScreenInput;
  /** Whether it runs after each close, its new matches delivered. */
  runAfterClose: boolean;
}

export interface SavedScreen extends SavedScreenInput {
  id: string;
  createdAt: string;
  updatedAt: string;
}

/** A run after the close as a saved screen keeps it. */
export interface SavedScreenResult extends ScreenAnswer {
  /** The trading day it ran after, YYYY-MM-DD in New York. */
  date: string;
  /** The symbols that newly matched, delivered in its notice, in the universe's order. */
  newMatches: string[];
  /** The symbols counted as matching for the next run's "newly": those that matched, and those
   * missing this run that were counted as matching at the last (newlyMatching). */
  matching: string[];
}

/** One trading day's run of a saved screen: its tries, and its result once one worked. */
export interface SavedScreenRun {
  date: string;
  attempts: number;
  lastAttemptAt: string;
  finishedAt: string | null;
  result: SavedScreenResult | null;
}

/**
 * Which of a run's symbols newly match: those matching now that weren't counted as matching at
 * the screen's last run, and the symbols to count as matching at the next.
 *
 * Decided (#203): at a screen's **first run** (`previous` null: none yet, or none since an edit
 * changed what it runs) every match is new, so the first evening says what matches. A symbol
 * **missing** now (bars it couldn't read, too few, not read in time) is never new: it keeps
 * whether it was counted as matching at the last run, so a symbol that matched, went missing for
 * a day and matches again isn't delivered again, and one that didn't match, went missing and
 * matches now is. A symbol that wasn't in the universe at the last run counts as not matching
 * then, so one added to the Watchlist that matches is new.
 */
export function newlyMatching(rows: readonly ScreenRow[], previous: readonly string[] | null): { newMatches: string[]; matching: string[] } {
  const before = new Set(previous ?? []);
  const newMatches: string[] = [];
  const matching: string[] = [];
  for (const row of rows) {
    if (row.outcome === "match") {
      matching.push(row.symbol);
      if (!before.has(row.symbol)) newMatches.push(row.symbol);
    } else if (row.outcome === "missing" && before.has(row.symbol)) {
      matching.push(row.symbol);
    }
  }
  return { newMatches, matching };
}

export type SavedScreenRefusal = "full";

export interface SavedScreenStore {
  /** The User's saved screens, oldest first. */
  list(userId: number): SavedScreen[];
  get(userId: number, id: string): SavedScreen | null;
  /** Saves a screen; "full" when the User already has SAVED_SCREENS_PER_USER. */
  create(userId: number, input: SavedScreenInput): SavedScreen | SavedScreenRefusal;
  /** Replaces one of the User's saved screens, forgetting its runs when what it runs changed; null when they have none by that id. */
  update(userId: number, id: string, input: SavedScreenInput): SavedScreen | null;
  /** Deletes one, with its runs. */
  remove(userId: number, id: string): boolean;
  /** The Watchlist has been deleted: the User's screens on it go, with their runs. Answers how many. */
  watchlistDeleted(userId: number, watchlistId: number): number;
  /** Every User's screens set to run after the close, by User, then oldest first. */
  scheduled(): Array<{ userId: number; screen: SavedScreen }>;
  /** A screen's run of `date`, or null when it has none. */
  run(userId: number, screenId: string, date: string): SavedScreenRun | null;
  /** Counts a try at `date`, answering the run after it; null when the screen is gone. */
  recordAttempt(userId: number, screenId: string, date: string, at: string): SavedScreenRun | null;
  /** Marks `date`'s run done, with its result (null: its last try failed). False, with nothing
   * changed, when the run is gone: its screen was edited or deleted while it ran. */
  finishRun(userId: number, screenId: string, date: string, at: string, result: SavedScreenResult | null): boolean;
  /** The screen's latest result, or null when no run of it has one. */
  lastResult(userId: number, screenId: string): SavedScreenResult | null;
  /** The screen's latest result from a day before `date`, or null. */
  resultBefore(userId: number, screenId: string, date: string): SavedScreenResult | null;
}

export const SAVED_SCREENS_TABLE = "saved_screens";
export const SAVED_SCREEN_RUNS_TABLE = "saved_screen_runs";
/** The tables a deleted User's rows go from (usersData.ts). */
export const SAVED_SCREEN_TABLES = [SAVED_SCREENS_TABLE, SAVED_SCREEN_RUNS_TABLE] as const;

const TABLES_SQL = `
CREATE TABLE IF NOT EXISTS ${SAVED_SCREENS_TABLE} (
  ${USER_ID_COLUMN_DDL},
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  data TEXT NOT NULL,
  run_after_close INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, id)
);
CREATE TABLE IF NOT EXISTS ${SAVED_SCREEN_RUNS_TABLE} (
  ${USER_ID_COLUMN_DDL},
  screen_id TEXT NOT NULL,
  date TEXT NOT NULL,
  attempts INTEGER NOT NULL,
  last_attempt_at TEXT NOT NULL,
  finished_at TEXT,
  result TEXT,
  PRIMARY KEY (user_id, screen_id, date)
);
`;

type ScreenRowDb = { user_id: number; id: string; name: string; data: string; run_after_close: number; created_at: string; updated_at: string };
type RunRowDb = { date: string; attempts: number; last_attempt_at: string; finished_at: string | null; result: string | null };

const screenOf = (r: ScreenRowDb): SavedScreen => ({
  id: r.id,
  name: r.name,
  screen: JSON.parse(r.data) as ScreenInput,
  runAfterClose: r.run_after_close === 1,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});
const runOf = (r: RunRowDb): SavedScreenRun => ({
  date: r.date,
  attempts: r.attempts,
  lastAttemptAt: r.last_attempt_at,
  finishedAt: r.finished_at,
  result: r.result === null ? null : (JSON.parse(r.result) as SavedScreenResult),
});

/** Opens the saved screens kept in `db`, making their tables on first use. */
export function openSavedScreenStore(db: Database.Database, now: () => number = Date.now): SavedScreenStore {
  db.exec(TABLES_SQL);
  const iso = () => new Date(now()).toISOString();
  const COLUMNS = "user_id, id, name, data, run_after_close, created_at, updated_at";
  const listUser = db.prepare(`SELECT ${COLUMNS} FROM ${SAVED_SCREENS_TABLE} WHERE user_id = ? ORDER BY rowid`);
  const getOne = db.prepare(`SELECT ${COLUMNS} FROM ${SAVED_SCREENS_TABLE} WHERE user_id = ? AND id = ?`);
  const count = db.prepare(`SELECT COUNT(*) AS n FROM ${SAVED_SCREENS_TABLE} WHERE user_id = ?`);
  const insert = db.prepare(
    `INSERT INTO ${SAVED_SCREENS_TABLE} (user_id, id, name, data, run_after_close, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`
  );
  const replace = db.prepare(`UPDATE ${SAVED_SCREENS_TABLE} SET name = ?, data = ?, run_after_close = ?, updated_at = ? WHERE user_id = ? AND id = ?`);
  const del = db.prepare(`DELETE FROM ${SAVED_SCREENS_TABLE} WHERE user_id = ? AND id = ?`);
  const onWatchlist = db.prepare(
    `SELECT id FROM ${SAVED_SCREENS_TABLE} WHERE user_id = ? AND json_extract(data, '$.universe.kind') = 'watchlist' AND json_extract(data, '$.universe.watchlistId') = ?`
  );
  const scheduledAll = db.prepare(`SELECT ${COLUMNS} FROM ${SAVED_SCREENS_TABLE} WHERE run_after_close = 1 ORDER BY user_id, rowid`);
  const delRuns = db.prepare(`DELETE FROM ${SAVED_SCREEN_RUNS_TABLE} WHERE user_id = ? AND screen_id = ?`);
  const RUN_COLUMNS = "date, attempts, last_attempt_at, finished_at, result";
  const getRun = db.prepare(`SELECT ${RUN_COLUMNS} FROM ${SAVED_SCREEN_RUNS_TABLE} WHERE user_id = ? AND screen_id = ? AND date = ?`);
  const upsertRun = db.prepare(
    `INSERT INTO ${SAVED_SCREEN_RUNS_TABLE} (user_id, screen_id, date, attempts, last_attempt_at) VALUES (?, ?, ?, 1, ?)
     ON CONFLICT (user_id, screen_id, date) DO UPDATE SET attempts = attempts + 1, last_attempt_at = excluded.last_attempt_at`
  );
  const finish = db.prepare(`UPDATE ${SAVED_SCREEN_RUNS_TABLE} SET finished_at = ?, result = ? WHERE user_id = ? AND screen_id = ? AND date = ?`);
  const trimRuns = db.prepare(
    `DELETE FROM ${SAVED_SCREEN_RUNS_TABLE} WHERE user_id = ? AND screen_id = ? AND date NOT IN
       (SELECT date FROM ${SAVED_SCREEN_RUNS_TABLE} WHERE user_id = ? AND screen_id = ? ORDER BY date DESC LIMIT ${SAVED_SCREEN_RUNS_KEPT})`
  );
  const latestResult = db.prepare(
    `SELECT ${RUN_COLUMNS} FROM ${SAVED_SCREEN_RUNS_TABLE} WHERE user_id = ? AND screen_id = ? AND result IS NOT NULL ORDER BY date DESC LIMIT 1`
  );
  const latestResultBefore = db.prepare(
    `SELECT ${RUN_COLUMNS} FROM ${SAVED_SCREEN_RUNS_TABLE} WHERE user_id = ? AND screen_id = ? AND result IS NOT NULL AND date < ? ORDER BY date DESC LIMIT 1`
  );

  const get = (userId: number, id: string) => {
    const row = getOne.get(userId, id) as ScreenRowDb | undefined;
    return row ? screenOf(row) : null;
  };
  const run = (userId: number, screenId: string, date: string) => {
    const row = getRun.get(userId, screenId, date) as RunRowDb | undefined;
    return row ? runOf(row) : null;
  };
  const kept = (input: SavedScreenInput) => ({
    name: input.name.trim(),
    data: JSON.stringify(screenInputOf(input.screen)),
    runAfterClose: input.runAfterClose ? 1 : 0,
  });
  const resultOf = (row: RunRowDb | undefined) => (row ? runOf(row).result : null);
  const remove = (userId: number, id: string) => {
    delRuns.run(userId, id);
    return del.run(userId, id).changes > 0;
  };

  return {
    list: (userId) => (listUser.all(userId) as ScreenRowDb[]).map(screenOf),
    get,
    create: db.transaction((userId: number, input: SavedScreenInput): SavedScreen | SavedScreenRefusal => {
      if ((count.get(userId) as { n: number }).n >= SAVED_SCREENS_PER_USER) return "full";
      const id = randomUUID();
      const { name, data, runAfterClose } = kept(input);
      const when = iso();
      insert.run(userId, id, name, data, runAfterClose, when, when);
      return get(userId, id)!;
    }),
    update: db.transaction((userId: number, id: string, input: SavedScreenInput): SavedScreen | null => {
      const before = getOne.get(userId, id) as ScreenRowDb | undefined;
      if (!before) return null;
      const { name, data, runAfterClose } = kept(input);
      replace.run(name, data, runAfterClose, iso(), userId, id);
      // What it runs changed: its past results are of another screen.
      if (data !== JSON.stringify(screenInputOf(JSON.parse(before.data) as ScreenInput))) delRuns.run(userId, id);
      return get(userId, id);
    }),
    remove: db.transaction(remove),
    watchlistDeleted: db.transaction((userId: number, watchlistId: number) => {
      const ids = (onWatchlist.all(userId, watchlistId) as Array<{ id: string }>).map((r) => r.id);
      for (const id of ids) remove(userId, id);
      return ids.length;
    }),
    scheduled: () => (scheduledAll.all() as ScreenRowDb[]).map((r) => ({ userId: r.user_id, screen: screenOf(r) })),
    run,
    recordAttempt: db.transaction((userId: number, screenId: string, date: string, at: string) => {
      if (!getOne.get(userId, screenId)) return null;
      upsertRun.run(userId, screenId, date, at);
      return run(userId, screenId, date);
    }),
    finishRun: db.transaction((userId: number, screenId: string, date: string, at: string, result: SavedScreenResult | null) => {
      if (finish.run(at, result === null ? null : JSON.stringify(result), userId, screenId, date).changes === 0) return false;
      trimRuns.run(userId, screenId, userId, screenId);
      return true;
    }),
    lastResult: (userId, screenId) => resultOf(latestResult.get(userId, screenId) as RunRowDb | undefined),
    resultBefore: (userId, screenId, date) => resultOf(latestResultBefore.get(userId, screenId, date) as RunRowDb | undefined),
  };
}
