// The Options Levels' history (#195, ADR-0029): after each close, the snapshot job
// (snapshotJob.ts) stores the Options Levels of every symbol on any of a User's Watchlists, one row
// per User, symbol and trading day, here in terminal.db as that User's data. The chart draws a
// symbol's past days as step lines behind its live levels.
//
// A row records what was known that day: the expiry max pain and the implied move were for, the
// underlying price the implied move is about, and the source the chain came from and whether it was
// delayed. A row is never rewritten, and a day the job missed stays missing: nothing here makes one
// up afterwards from a later chain. The runs table is the job's record of each trading day it tried,
// so a restart neither snapshots a day twice nor forgets the tries it has left.
import type Database from "better-sqlite3";
import { MAX_OVERLAY_HISTORY_POINTS } from "../chartOverlays/registry.js";
import { USER_ID_COLUMN_DDL } from "../users.js";

/** One User's Options Levels for one symbol on one trading day, each level null where it couldn't be worked out. */
export interface OptionsLevelsSnapshot {
  userId: number;
  symbol: string;
  /** The trading day, YYYY-MM-DD in New York. */
  date: string;
  /** The expiry max pain and the implied move were worked out for. */
  expiry: string;
  underlyingPrice: number | null;
  maxPain: number | null;
  /** The implied move's half-width about `underlyingPrice`. */
  impliedMove: number | null;
  callWall: number | null;
  putWall: number | null;
  gammaFlip: number | null;
  /** `plugin:<id>`, `nasdaq` or `yahoo`, as the chain names it. */
  source: string;
  delayed: boolean;
}

/** What the snapshot job works out for a symbol, the same for every User who watches it. */
export type OptionsLevelsValues = Omit<OptionsLevelsSnapshot, "userId" | "symbol" | "date">;

/** The job's record of a trading day it tried. */
export interface SnapshotRun {
  date: string;
  attempts: number;
  lastAttemptAt: string;
  finishedAt: string | null;
}

export const OPTIONS_LEVELS_SNAPSHOTS_TABLE = "options_levels_snapshots";
const RUNS_TABLE = "options_levels_snapshot_runs";

const TABLES_SQL = `
CREATE TABLE IF NOT EXISTS ${OPTIONS_LEVELS_SNAPSHOTS_TABLE} (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ${USER_ID_COLUMN_DDL},
  symbol TEXT NOT NULL,
  date TEXT NOT NULL,
  expiry TEXT NOT NULL,
  underlying_price REAL,
  max_pain REAL,
  implied_move REAL,
  call_wall REAL,
  put_wall REAL,
  gamma_flip REAL,
  source TEXT NOT NULL,
  delayed INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (user_id, symbol, date)
);
CREATE TABLE IF NOT EXISTS ${RUNS_TABLE} (
  date TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL,
  last_attempt_at TEXT NOT NULL,
  finished_at TEXT
);
`;

/** The most past days a symbol's history answers, the latest: as many as a Chart Overlay's history line may have (MAX_OVERLAY_HISTORY_POINTS). */
export const MAX_HISTORY_DAYS = MAX_OVERLAY_HISTORY_POINTS;

export interface OptionsLevelsHistoryStore {
  /** Stores a day's snapshot, unless the User already has one for that symbol and day: a stored one is never rewritten. */
  save(snapshot: OptionsLevelsSnapshot, at: string): void;
  /** Which `userId|symbol` pairs already have a snapshot on `date`. */
  savedOn(date: string): Set<string>;
  /** The User's snapshots of `symbol` on days before `before`, the latest MAX_HISTORY_DAYS, oldest first. */
  history(userId: number, symbol: string, before: string): OptionsLevelsSnapshot[];
  /** The job's record of `date`, or null if it hasn't tried it. */
  run(date: string): SnapshotRun | null;
  /** Counts a try at `date`, answering the record after it. */
  recordAttempt(date: string, at: string): SnapshotRun;
  /** Marks `date` done: it is tried no more. */
  finishRun(date: string, at: string): void;
}

type Row = {
  user_id: number;
  symbol: string;
  date: string;
  expiry: string;
  underlying_price: number | null;
  max_pain: number | null;
  implied_move: number | null;
  call_wall: number | null;
  put_wall: number | null;
  gamma_flip: number | null;
  source: string;
  delayed: number;
};
type RunRow = { date: string; attempts: number; last_attempt_at: string; finished_at: string | null };

const snapshotOf = (r: Row): OptionsLevelsSnapshot => ({
  userId: r.user_id,
  symbol: r.symbol,
  date: r.date,
  expiry: r.expiry,
  underlyingPrice: r.underlying_price,
  maxPain: r.max_pain,
  impliedMove: r.implied_move,
  callWall: r.call_wall,
  putWall: r.put_wall,
  gammaFlip: r.gamma_flip,
  source: r.source,
  delayed: r.delayed === 1,
});
const runOf = (r: RunRow): SnapshotRun => ({ date: r.date, attempts: r.attempts, lastAttemptAt: r.last_attempt_at, finishedAt: r.finished_at });

/** Opens the Options Levels' history kept in `db`, making its tables on first use. */
export function openOptionsLevelsHistoryStore(db: Database.Database): OptionsLevelsHistoryStore {
  db.exec(TABLES_SQL);
  const insert = db.prepare(
    `INSERT OR IGNORE INTO ${OPTIONS_LEVELS_SNAPSHOTS_TABLE}
       (user_id, symbol, date, expiry, underlying_price, max_pain, implied_move, call_wall, put_wall, gamma_flip, source, delayed, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const onDate = db.prepare(`SELECT user_id, symbol FROM ${OPTIONS_LEVELS_SNAPSHOTS_TABLE} WHERE date = ?`);
  const selectBefore = db.prepare(
    `SELECT * FROM (SELECT * FROM ${OPTIONS_LEVELS_SNAPSHOTS_TABLE} WHERE user_id = ? AND symbol = ? AND date < ? ORDER BY date DESC LIMIT ?) ORDER BY date`
  );
  const getRun = db.prepare(`SELECT * FROM ${RUNS_TABLE} WHERE date = ?`);
  const upsertRun = db.prepare(
    `INSERT INTO ${RUNS_TABLE} (date, attempts, last_attempt_at) VALUES (?, 1, ?)
     ON CONFLICT (date) DO UPDATE SET attempts = attempts + 1, last_attempt_at = excluded.last_attempt_at`
  );
  const finish = db.prepare(`UPDATE ${RUNS_TABLE} SET finished_at = ? WHERE date = ?`);
  const run = (date: string) => {
    const row = getRun.get(date) as RunRow | undefined;
    return row ? runOf(row) : null;
  };
  return {
    save(s, at) {
      insert.run(s.userId, s.symbol, s.date, s.expiry, s.underlyingPrice, s.maxPain, s.impliedMove, s.callWall, s.putWall, s.gammaFlip, s.source, s.delayed ? 1 : 0, at);
    },
    savedOn: (date) => new Set((onDate.all(date) as Array<{ user_id: number; symbol: string }>).map((r) => `${r.user_id}|${r.symbol}`)),
    history: (userId, symbol, before) => (selectBefore.all(userId, symbol, before, MAX_HISTORY_DAYS) as Row[]).map(snapshotOf),
    run,
    recordAttempt(date, at) {
      upsertRun.run(date, at);
      return run(date)!;
    },
    finishRun(date, at) {
      finish.run(at, date);
    },
  };
}
