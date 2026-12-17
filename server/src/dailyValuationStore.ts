// Daily Valuations (ADR-0020, #56): the stored record of each Portfolio on each trading day, its
// total value and cash, with one row per Position held. Kept in terminal.db as user data and kept
// forever; deleting a Portfolio deletes its Daily Valuations. Saving never rewrites a live one, and
// only a backfilled one (#57) may be replaced; dailyValuationBackfill.ts makes the backfilled ones.
// A ledger change dated on or before a stored day is the exception: it is queued by triggers on
// `transactions` and `spread_closes`, and dailyValuationRevalue.ts re-values the stored days from it
// on (`revise`), so a Spread Close or Transaction entered late and back-dated reaches the chart.
import type Database from "better-sqlite3";
import { USER_ID_COLUMN_DDL } from "./users.js";

/**
 * The tables, made by db.ts on start-up (IF NOT EXISTS, so an older terminal.db gains them).
 * `kind` is `live` (taken at the close) or `backfilled` (recomputed later, #57), whose cash may be
 * `cash_approximate` and which is `incomplete` when Positions without a price were left out.
 * A Position row's `spread` names the Credit Spread it is a Leg of, the same for both Legs.
 * `daily_valuation_runs` is the job's record of each trading day it ran for, so a restart neither
 * runs it twice nor forgets the retries it has left. A Daily Valuation and its Position rows have
 * the `user_id` of the User whose Portfolio it is (ADR-0021); the runs are the server's.
 */
export const DAILY_VALUATION_TABLES_SQL = `
CREATE TABLE IF NOT EXISTS daily_valuations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  portfolio_id INTEGER NOT NULL REFERENCES portfolios(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  value REAL NOT NULL,
  cash REAL NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('live','backfilled')),
  cash_approximate INTEGER NOT NULL DEFAULT 0,
  incomplete INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  ${USER_ID_COLUMN_DDL},
  UNIQUE (portfolio_id, date)
);
CREATE INDEX IF NOT EXISTS daily_valuations_date_idx ON daily_valuations(date);
CREATE TABLE IF NOT EXISTS daily_valuation_positions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  valuation_id INTEGER NOT NULL REFERENCES daily_valuations(id) ON DELETE CASCADE,
  symbol TEXT NOT NULL,
  instrument_type TEXT NOT NULL,
  option_type TEXT,
  strike REAL,
  expiration TEXT,
  quantity REAL NOT NULL,
  price REAL NOT NULL,
  value REAL NOT NULL,
  stale INTEGER NOT NULL DEFAULT 0,
  spread TEXT,
  ${USER_ID_COLUMN_DDL}
);
CREATE INDEX IF NOT EXISTS daily_valuation_positions_valuation_idx ON daily_valuation_positions(valuation_id);
CREATE TABLE IF NOT EXISTS daily_valuation_runs (
  date TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL,
  last_attempt_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE TABLE IF NOT EXISTS daily_valuation_ledger_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  portfolio_id INTEGER NOT NULL REFERENCES portfolios(id) ON DELETE CASCADE,
  executed_at TEXT NOT NULL,
  ${USER_ID_COLUMN_DDL}
);
`;

/**
 * The triggers that queue every ledger change in `daily_valuation_ledger_changes`: the Portfolio and
 * the `executed_at` of each Transaction or Spread Close inserted, deleted or changed (both its old
 * and new `executed_at`), whichever code wrote it. Made by db.ts after every rebuild of
 * `transactions`, which drops a table's triggers. dailyValuationRevalue.ts works the queue off.
 */
export const DAILY_VALUATION_TRIGGERS_SQL = ["transactions", "spread_closes"]
  .map(
    (table) => `
CREATE TRIGGER IF NOT EXISTS ${table}_queue_insert_for_valuations AFTER INSERT ON ${table} BEGIN
  INSERT INTO daily_valuation_ledger_changes (portfolio_id, executed_at, user_id) VALUES (NEW.portfolio_id, NEW.executed_at, NEW.user_id);
END;
CREATE TRIGGER IF NOT EXISTS ${table}_queue_delete_for_valuations AFTER DELETE ON ${table}
WHEN EXISTS (SELECT 1 FROM portfolios WHERE id = OLD.portfolio_id) BEGIN
  INSERT INTO daily_valuation_ledger_changes (portfolio_id, executed_at, user_id) VALUES (OLD.portfolio_id, OLD.executed_at, OLD.user_id);
END;
CREATE TRIGGER IF NOT EXISTS ${table}_queue_update_for_valuations AFTER UPDATE ON ${table} BEGIN
  INSERT INTO daily_valuation_ledger_changes (portfolio_id, executed_at, user_id) VALUES (OLD.portfolio_id, OLD.executed_at, OLD.user_id);
  INSERT INTO daily_valuation_ledger_changes (portfolio_id, executed_at, user_id) VALUES (NEW.portfolio_id, NEW.executed_at, NEW.user_id);
END;`
  )
  .join("\n");

/** The queued ledger changes, up to and including change `upTo`. */
export interface LedgerChanges {
  upTo: number;
  changes: Array<{ portfolioId: number; executedAt: string }>;
}

export type ValuationKind = "live" | "backfilled";

/** One Position's row in a Daily Valuation: a stock, or one option contract (a Credit Spread is stored as its two Legs). */
export interface ValuedPosition {
  symbol: string;
  instrumentType: "EQUITY" | "OPTION";
  optionType: string | null;
  strike: number | null;
  expiration: string | null;
  /** Negative for a short contract, such as a Credit Spread's sold Leg. */
  quantity: number;
  /** The closing price: a stock's daily close, an option's mid. */
  price: number;
  /** quantity × price × the contract multiplier. */
  value: number;
  /** The price wasn't from that day: an option with no quote, valued at its last known mark. */
  stale: boolean;
  /** The Credit Spread this row is a Leg of, the same for both Legs; null otherwise. */
  spread: string | null;
}

export interface DailyValuation {
  portfolioId: number;
  /** The trading day, YYYY-MM-DD (ET). */
  date: string;
  /** Its Positions' value plus its cash. */
  value: number;
  cash: number;
  kind: ValuationKind;
  cashApproximate: boolean;
  incomplete: boolean;
  positions: ValuedPosition[];
}

/** One Daily Valuation without its Positions, as history lists it. */
export type ValuationPoint = Omit<DailyValuation, "positions">;

/** The job's record of one trading day: how many times it tried, when last, and when it gave up or got every Portfolio. */
export interface ValuationRun {
  date: string;
  attempts: number;
  lastAttemptAt: string;
  finishedAt: string | null;
}

export interface DailyValuationStore {
  /**
   * Stores `valuation`, unless a live one is already stored for its Portfolio and day: a live
   * Daily Valuation is never rewritten. A backfilled one is replaced by either kind. Returns
   * whether it was stored.
   */
  save(valuation: DailyValuation): boolean;
  /** The ids of the Portfolios with a Daily Valuation, of either kind, on `date`. */
  valuedOn(date: string): Set<number>;
  /** One Portfolio's Daily Valuation on `date`, with its Positions, or null. */
  get(portfolioId: number, date: string): DailyValuation | null;
  /** Every Daily Valuation from `from` to `to` (inclusive, either open when null), by date then Portfolio. */
  list(range?: { from?: string | null; to?: string | null; portfolioIds?: readonly number[] }): ValuationPoint[];
  /** The price of one option contract in the Portfolio's latest Daily Valuation before `date`, or null. */
  lastOptionPrice(
    portfolioId: number,
    contract: { symbol: string; optionType: string | null; strike: number; expiration: string | null },
    before: string
  ): number | null;
  /** A stock's or fund's price in the Portfolio's latest Daily Valuation before `date` that holds it, or null. */
  lastEquityPrice(portfolioId: number, symbol: string, before: string): number | null;
  /** The job's record of `date`, or null if it hasn't run for it. */
  run(date: string): ValuationRun | null;
  /** The job's record of every trading day it tried, oldest first (#57 finds the days it missed from them). */
  runs(): ValuationRun[];
  /** Records an attempt at `date`, at `at` (ISO 8601). */
  recordAttempt(date: string, at: string): ValuationRun;
  /** Records that `date` is done: every Portfolio valued, or no retries left. */
  finishRun(date: string, at: string): void;
  /**
   * Re-values a stored Daily Valuation in place after a ledger change: its value, whether it is
   * `incomplete` and its Positions. Its kind, cash and when it was taken stay. False when none is stored.
   */
  revise(valuation: Pick<DailyValuation, "portfolioId" | "date" | "value" | "incomplete" | "positions">): boolean;
  /** Deletes one stored Daily Valuation: a day a ledger change left with a holding it has no price for. */
  remove(portfolioId: number, date: string): void;
  /** The queued ledger changes, oldest first. */
  ledgerChanges(): LedgerChanges;
  /** Forgets the queued ledger changes up to and including `upTo`. */
  clearLedgerChanges(upTo: number): void;
}

type ValuationRow = {
  id: number;
  portfolio_id: number;
  date: string;
  value: number;
  cash: number;
  kind: ValuationKind;
  cash_approximate: number;
  incomplete: number;
};
type PositionRow = {
  symbol: string;
  instrument_type: "EQUITY" | "OPTION";
  option_type: string | null;
  strike: number | null;
  expiration: string | null;
  quantity: number;
  price: number;
  value: number;
  stale: number;
  spread: string | null;
};
type RunRow = { date: string; attempts: number; last_attempt_at: string; finished_at: string | null };

const point = (r: ValuationRow): ValuationPoint => ({
  portfolioId: r.portfolio_id,
  date: r.date,
  value: r.value,
  cash: r.cash,
  kind: r.kind,
  cashApproximate: r.cash_approximate === 1,
  incomplete: r.incomplete === 1,
});
const position = (r: PositionRow): ValuedPosition => ({
  symbol: r.symbol,
  instrumentType: r.instrument_type,
  optionType: r.option_type,
  strike: r.strike,
  expiration: r.expiration,
  quantity: r.quantity,
  price: r.price,
  value: r.value,
  stale: r.stale === 1,
  spread: r.spread,
});
const run = (r: RunRow): ValuationRun => ({ date: r.date, attempts: r.attempts, lastAttemptAt: r.last_attempt_at, finishedAt: r.finished_at });

/** The Daily Valuations in `db`, whose tables db.ts has made. */
export function openDailyValuationStore(db: Database.Database, { now = () => new Date() }: { now?: () => Date } = {}): DailyValuationStore {
  const VALUATION_COLUMNS = "id, portfolio_id, date, value, cash, kind, cash_approximate, incomplete";
  const selectOne = db.prepare(`SELECT ${VALUATION_COLUMNS} FROM daily_valuations WHERE portfolio_id = ? AND date = ?`);
  const deleteOne = db.prepare("DELETE FROM daily_valuations WHERE id = ?");
  const insertValuation = db.prepare(
    `INSERT INTO daily_valuations (portfolio_id, user_id, date, value, cash, kind, cash_approximate, incomplete, created_at)
     VALUES (?, (SELECT user_id FROM portfolios WHERE id = ?), ?, ?, ?, ?, ?, ?, ?)`
  );
  const insertPosition = db.prepare(
    `INSERT INTO daily_valuation_positions
       (valuation_id, user_id, symbol, instrument_type, option_type, strike, expiration, quantity, price, value, stale, spread)
     VALUES (?, (SELECT user_id FROM daily_valuations WHERE id = ?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const selectPositions = db.prepare(
    `SELECT symbol, instrument_type, option_type, strike, expiration, quantity, price, value, stale, spread
     FROM daily_valuation_positions WHERE valuation_id = ? ORDER BY id`
  );
  const selectRun = db.prepare("SELECT date, attempts, last_attempt_at, finished_at FROM daily_valuation_runs WHERE date = ?");

  const insertPositions = (id: number | bigint, positions: readonly ValuedPosition[]) => {
    for (const p of positions) {
      insertPosition.run(id, id, p.symbol, p.instrumentType, p.optionType, p.strike, p.expiration, p.quantity, p.price, p.value, p.stale ? 1 : 0, p.spread);
    }
  };

  const save = db.transaction((v: DailyValuation): boolean => {
    const existing = selectOne.get(v.portfolioId, v.date) as ValuationRow | undefined;
    if (existing?.kind === "live") return false;
    if (existing) deleteOne.run(existing.id);
    const id = insertValuation.run(
      v.portfolioId,
      v.portfolioId,
      v.date,
      v.value,
      v.cash,
      v.kind,
      v.cashApproximate ? 1 : 0,
      v.incomplete ? 1 : 0,
      now().toISOString()
    ).lastInsertRowid;
    insertPositions(id, v.positions);
    return true;
  });

  const revise = db.transaction((v: Pick<DailyValuation, "portfolioId" | "date" | "value" | "incomplete" | "positions">): boolean => {
    const existing = selectOne.get(v.portfolioId, v.date) as ValuationRow | undefined;
    if (!existing) return false;
    db.prepare("UPDATE daily_valuations SET value = ?, incomplete = ? WHERE id = ?").run(v.value, v.incomplete ? 1 : 0, existing.id);
    db.prepare("DELETE FROM daily_valuation_positions WHERE valuation_id = ?").run(existing.id);
    insertPositions(existing.id, v.positions);
    return true;
  });

  return {
    save: (v) => save(v),
    revise: (v) => revise(v),
    remove(portfolioId, date) {
      db.prepare("DELETE FROM daily_valuations WHERE portfolio_id = ? AND date = ?").run(portfolioId, date);
    },
    ledgerChanges() {
      const rows = db.prepare("SELECT id, portfolio_id, executed_at FROM daily_valuation_ledger_changes ORDER BY id").all() as Array<{
        id: number;
        portfolio_id: number;
        executed_at: string;
      }>;
      return { upTo: rows.at(-1)?.id ?? 0, changes: rows.map((r) => ({ portfolioId: r.portfolio_id, executedAt: r.executed_at })) };
    },
    clearLedgerChanges(upTo) {
      db.prepare("DELETE FROM daily_valuation_ledger_changes WHERE id <= ?").run(upTo);
    },
    valuedOn(date) {
      const rows = db.prepare("SELECT portfolio_id FROM daily_valuations WHERE date = ?").all(date) as Array<{ portfolio_id: number }>;
      return new Set(rows.map((r) => r.portfolio_id));
    },
    get(portfolioId, date) {
      const row = selectOne.get(portfolioId, date) as ValuationRow | undefined;
      if (!row) return null;
      return { ...point(row), positions: (selectPositions.all(row.id) as PositionRow[]).map(position) };
    },
    list({ from = null, to = null, portfolioIds } = {}) {
      const where: string[] = [];
      const params: Array<string | number> = [];
      if (from !== null) {
        where.push("date >= ?");
        params.push(from);
      }
      if (to !== null) {
        where.push("date <= ?");
        params.push(to);
      }
      if (portfolioIds) {
        if (portfolioIds.length === 0) return [];
        where.push(`portfolio_id IN (${portfolioIds.map(() => "?").join(",")})`);
        params.push(...portfolioIds);
      }
      const sql = `SELECT ${VALUATION_COLUMNS} FROM daily_valuations ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY date, portfolio_id`;
      return (db.prepare(sql).all(...params) as ValuationRow[]).map(point);
    },
    lastOptionPrice(portfolioId, c, before) {
      const row = db
        .prepare(
          `SELECT p.price FROM daily_valuation_positions p JOIN daily_valuations v ON v.id = p.valuation_id
           WHERE v.portfolio_id = ? AND v.date < ? AND p.instrument_type = 'OPTION' AND p.symbol = ?
             AND p.option_type IS ? AND p.strike = ? AND p.expiration IS ?
           ORDER BY v.date DESC, p.id DESC LIMIT 1`
        )
        .get(portfolioId, before, c.symbol, c.optionType, c.strike, c.expiration) as { price: number } | undefined;
      return row?.price ?? null;
    },
    lastEquityPrice(portfolioId, symbol, before) {
      const row = db
        .prepare(
          `SELECT p.price FROM daily_valuation_positions p JOIN daily_valuations v ON v.id = p.valuation_id
           WHERE v.portfolio_id = ? AND v.date < ? AND p.instrument_type = 'EQUITY' AND p.symbol = ?
           ORDER BY v.date DESC, p.id DESC LIMIT 1`
        )
        .get(portfolioId, before, symbol) as { price: number } | undefined;
      return row?.price ?? null;
    },
    run(date) {
      const row = selectRun.get(date) as RunRow | undefined;
      return row ? run(row) : null;
    },
    runs() {
      return (db.prepare("SELECT date, attempts, last_attempt_at, finished_at FROM daily_valuation_runs ORDER BY date").all() as RunRow[]).map(run);
    },
    recordAttempt(date, at) {
      db.prepare(
        `INSERT INTO daily_valuation_runs (date, attempts, last_attempt_at) VALUES (?, 1, ?)
         ON CONFLICT (date) DO UPDATE SET attempts = attempts + 1, last_attempt_at = excluded.last_attempt_at`
      ).run(date, at);
      return run(selectRun.get(date) as RunRow);
    },
    finishRun(date, at) {
      db.prepare("UPDATE daily_valuation_runs SET finished_at = ? WHERE date = ? AND finished_at IS NULL").run(at, date);
    },
  };
}
