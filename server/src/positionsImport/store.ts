// The record of each Positions Import (ADR-0024, #103): one row per positions file account applied
// to a Portfolio, with every parsed row (last price and cost basis included), the changes it
// planned, and the Cash Balance it replaced, so undo can reverse it and the Daily Valuation job can
// fall back on its last prices. The Transactions it wrote point back at it (transactions.
// positions_import_id). Undo marks it undone rather than deleting it. Kept apart from db.ts, which
// creates the table from POSITIONS_IMPORTS_TABLE_SQL, so it takes the database it reads.
import type Database from "better-sqlite3";
import { USER_ID_COLUMN_DDL } from "../users.js";
import type { PositionsRow } from "./format.js";
import type { AccountPlan } from "./reconcile.js";

export const POSITIONS_IMPORTS_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS positions_imports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  portfolio_id INTEGER NOT NULL REFERENCES portfolios(id) ON DELETE CASCADE,
  broker TEXT NOT NULL,
  account_number TEXT NOT NULL,
  account_name TEXT NOT NULL,
  -- The file's ET date (YYYY-MM-DD) and its download time (ISO 8601, UTC), which orders imports.
  file_date TEXT NOT NULL,
  downloaded_at TEXT NOT NULL,
  -- JSON: the account's parsed rows, and the plan it applied (changes, cash, skipped rows).
  rows TEXT NOT NULL,
  plan TEXT NOT NULL,
  -- The Cash Balance and when it was set, before this import set it; NULL when it didn't.
  cash_before REAL,
  cash_before_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  undone_at TEXT,
  ${USER_ID_COLUMN_DDL}
);
CREATE INDEX IF NOT EXISTS positions_imports_portfolio_idx ON positions_imports(portfolio_id, downloaded_at);
CREATE INDEX IF NOT EXISTS positions_imports_account_idx ON positions_imports(user_id, account_number, downloaded_at);
`;

/** One import as stored. */
export type PositionsImportRecord = {
  id: number;
  portfolioId: number;
  broker: string;
  accountNumber: string;
  accountName: string;
  fileDate: string;
  downloadedAt: string;
  rows: PositionsRow[];
  plan: AccountPlan;
  /** The Cash Balance it replaced and when that was set, or null when it set none. */
  cashBefore: { cash: number; at: string | null } | null;
  undoneAt: string | null;
};

type Row = {
  id: number;
  portfolio_id: number;
  broker: string;
  account_number: string;
  account_name: string;
  file_date: string;
  downloaded_at: string;
  rows: string;
  plan: string;
  cash_before: number | null;
  cash_before_at: string | null;
  undone_at: string | null;
};

const record = (r: Row): PositionsImportRecord => ({
  id: r.id,
  portfolioId: r.portfolio_id,
  broker: r.broker,
  accountNumber: r.account_number,
  accountName: r.account_name,
  fileDate: r.file_date,
  downloadedAt: r.downloaded_at,
  rows: JSON.parse(r.rows) as PositionsRow[],
  plan: JSON.parse(r.plan) as AccountPlan,
  cashBefore: r.cash_before === null ? null : { cash: r.cash_before, at: r.cash_before_at },
  undoneAt: r.undone_at,
});

export function openPositionsImportStore(db: Database.Database) {
  return {
    /** Records an import under `portfolioId` (its User the Portfolio's) and returns its id. */
    insert(entry: Omit<PositionsImportRecord, "id" | "undoneAt">): number {
      const info = db
        .prepare(
          `INSERT INTO positions_imports (portfolio_id, user_id, broker, account_number, account_name, file_date, downloaded_at, rows, plan, cash_before, cash_before_at)
           VALUES (?, (SELECT user_id FROM portfolios WHERE id = ?), ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          entry.portfolioId,
          entry.portfolioId,
          entry.broker,
          entry.accountNumber,
          entry.accountName,
          entry.fileDate,
          entry.downloadedAt,
          JSON.stringify(entry.rows),
          JSON.stringify(entry.plan),
          entry.cashBefore?.cash ?? null,
          entry.cashBefore?.at ?? null
        );
      return Number(info.lastInsertRowid);
    },
    get(id: number): PositionsImportRecord | null {
      const row = db.prepare("SELECT * FROM positions_imports WHERE id = ?").get(id) as Row | undefined;
      return row ? record(row) : null;
    },
    /** The User an import is under (its Portfolio's), or null for no such import. */
    userOf(id: number): number | null {
      const row = db.prepare("SELECT user_id FROM positions_imports WHERE id = ?").get(id) as { user_id: number } | undefined;
      return row?.user_id ?? null;
    },
    /** A Portfolio's latest import not undone, or null. */
    latestFor(portfolioId: number): PositionsImportRecord | null {
      const row = db
        .prepare("SELECT * FROM positions_imports WHERE portfolio_id = ? AND undone_at IS NULL ORDER BY downloaded_at DESC, id DESC LIMIT 1")
        .get(portfolioId) as Row | undefined;
      return row ? record(row) : null;
    },
    /** A User's latest import, not undone, of a broker's account number, or null. */
    latestForAccount(userId: number, accountNumber: string): PositionsImportRecord | null {
      const row = db
        .prepare(
          "SELECT * FROM positions_imports WHERE user_id = ? AND account_number = ? AND undone_at IS NULL ORDER BY downloaded_at DESC, id DESC LIMIT 1"
        )
        .get(userId, accountNumber) as Row | undefined;
      return row ? record(row) : null;
    },
    /** Marks an import undone, at `at`. */
    markUndone(id: number, at: string): void {
      db.prepare("UPDATE positions_imports SET undone_at = ? WHERE id = ?").run(at, id);
    },
    /**
     * A stock's or fund's last price in the Portfolio's latest import, not undone, dated on or
     * before `onOrBefore` that lists it with a price; null when none does.
     */
    lastImportedPrice(portfolioId: number, symbol: string, onOrBefore: string): number | null {
      const rows = db
        .prepare("SELECT rows FROM positions_imports WHERE portfolio_id = ? AND undone_at IS NULL AND file_date <= ? ORDER BY downloaded_at DESC, id DESC")
        .iterate(portfolioId, onOrBefore) as IterableIterator<{ rows: string }>;
      const wanted = symbol.toUpperCase();
      for (const { rows: json } of rows) {
        const row = (JSON.parse(json) as PositionsRow[]).find((r) => r.kind === "security" && r.symbol.toUpperCase() === wanted && r.lastPrice !== null);
        if (row) return row.lastPrice;
      }
      return null;
    },
    /** Each of a User's Portfolios' first import not undone: the day it landed, for the Accounts chart. */
    firstImports(userId: number): Array<{ portfolioId: number; date: string; name: string }> {
      return db
        .prepare(
          `SELECT i.portfolio_id AS portfolioId, MIN(i.file_date) AS date, p.name AS name
           FROM positions_imports i JOIN portfolios p ON p.id = i.portfolio_id
           WHERE i.user_id = ? AND i.undone_at IS NULL GROUP BY i.portfolio_id ORDER BY date, i.portfolio_id`
        )
        .all(userId) as Array<{ portfolioId: number; date: string; name: string }>;
    },
  };
}

export type PositionsImportStore = ReturnType<typeof openPositionsImportStore>;
