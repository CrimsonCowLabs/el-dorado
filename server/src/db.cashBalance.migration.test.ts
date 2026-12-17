import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Proves db.ts's migration (#55) for a terminal.db from before Cash Balances: every Portfolio gains
// a Cash Balance of 0, never set, and pending_actions, whose operation CHECK lacks SET_CASH, is
// rebuilt with every row and the Transactions that point at it kept. Seeds the old schema with
// sqlite directly, before db.ts runs against this DATA_DIR, like the other migration tests.
let tmpDir: string;
let db: (typeof import("./db.js"))["db"];

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-cash-balance-migration-test-"));
  process.env.DATA_DIR = tmpDir;
  const seed = new Database(join(tmpDir, "terminal.db"));
  seed.pragma("foreign_keys = ON");
  seed.exec(`
    CREATE TABLE portfolios (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      account_type TEXT NOT NULL DEFAULT 'taxable'
    );
    CREATE TABLE pending_actions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      portfolio_id INTEGER NOT NULL REFERENCES portfolios(id) ON DELETE CASCADE,
      operation TEXT NOT NULL CHECK (operation IN ('ADD','EDIT','DELETE')),
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','rejected')),
      transaction_id INTEGER REFERENCES transactions(id) ON DELETE SET NULL,
      payload TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      resolved_at TEXT
    );
    CREATE TABLE transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      portfolio_id INTEGER NOT NULL REFERENCES portfolios(id) ON DELETE CASCADE,
      symbol TEXT NOT NULL,
      side TEXT NOT NULL CHECK (side IN ('BUY','SELL')),
      quantity REAL NOT NULL CHECK (quantity > 0),
      price REAL NOT NULL CHECK (price >= 0),
      executed_at TEXT NOT NULL,
      instrument_type TEXT NOT NULL DEFAULT 'EQUITY' CHECK (instrument_type IN ('EQUITY','OPTION')),
      option_type TEXT CHECK (option_type IS NULL OR option_type IN ('CALL','PUT')),
      strike REAL CHECK (strike IS NULL OR strike > 0),
      expiration TEXT,
      source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','ai','broker')),
      pending_action_id INTEGER REFERENCES pending_actions(id),
      spread_id TEXT
    );
    INSERT INTO portfolios (id, name, account_type) VALUES (1, 'Main', 'taxable'), (2, 'My Roth', 'roth_ira');
    INSERT INTO pending_actions (id, portfolio_id, operation, status, payload, resolved_at)
      VALUES (1, 1, 'ADD', 'confirmed', '{"symbol":"AAPL"}', '2026-01-02 00:00:00'), (2, 2, 'DELETE', 'pending', '{}', NULL);
    INSERT INTO transactions (id, portfolio_id, symbol, side, quantity, price, executed_at, source, pending_action_id)
      VALUES (1, 1, 'AAPL', 'BUY', 1, 100, '2026-01-01T00:00:00Z', 'ai', 1);
  `);
  seed.close();
  ({ db } = await import("./db.js"));
});

afterAll(() => {
  db.close();
  rmSync(tmpDir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
});

describe("the Cash Balance migration (#55)", () => {
  it("gives every existing Portfolio a Cash Balance of 0 that was never set", () => {
    expect(db.prepare("SELECT id, cash_balance, cash_updated_at FROM portfolios ORDER BY id").all()).toEqual([
      { id: 1, cash_balance: 0, cash_updated_at: null },
      { id: 2, cash_balance: 0, cash_updated_at: null },
    ]);
  });

  it("keeps every Pending Action and the Transaction that came from one", () => {
    expect(db.prepare("SELECT id, portfolio_id, operation, status, payload, resolved_at FROM pending_actions ORDER BY id").all()).toEqual([
      { id: 1, portfolio_id: 1, operation: "ADD", status: "confirmed", payload: '{"symbol":"AAPL"}', resolved_at: "2026-01-02 00:00:00" },
      { id: 2, portfolio_id: 2, operation: "DELETE", status: "pending", payload: "{}", resolved_at: null },
    ]);
    expect(db.prepare("SELECT pending_action_id FROM transactions WHERE id = 1").get()).toEqual({ pending_action_id: 1 });
    expect(db.pragma("foreign_key_check")).toEqual([]);
  });

  it("takes a SET_CASH Pending Action, after the last id, and still refuses an unknown operation", () => {
    const info = db.prepare("INSERT INTO pending_actions (user_id, portfolio_id, operation, payload) VALUES (1, 1, 'SET_CASH', '{\"cash\":5}')").run();
    expect(Number(info.lastInsertRowid)).toBe(3);
    expect(() => db.prepare("INSERT INTO pending_actions (user_id, portfolio_id, operation, payload) VALUES (1, 1, 'MOVE', '{}')").run()).toThrow(/CHECK/);
  });

  it("still points transactions.pending_action_id at pending_actions", () => {
    expect(() =>
      db
        .prepare("INSERT INTO transactions (user_id, portfolio_id, symbol, side, quantity, price, executed_at, pending_action_id) VALUES (1, 1, 'X', 'BUY', 1, 1, 'now', 999)")
        .run()
    ).toThrow(/FOREIGN KEY/);
  });
});

// The same old terminal.db gains what a Positions Import needs (ADR-0024, #103).
describe("the Positions Import migration (#103)", () => {
  it("gives every Portfolio no broker account number, every Transaction no import, and adds positions_imports", () => {
    expect(db.prepare("SELECT id, broker_account_number FROM portfolios ORDER BY id").all()).toEqual([
      { id: 1, broker_account_number: null },
      { id: 2, broker_account_number: null },
    ]);
    expect(db.prepare("SELECT positions_import_id FROM transactions WHERE id = 1").get()).toEqual({ positions_import_id: null });
    expect(db.prepare("SELECT COUNT(*) AS n FROM positions_imports").get()).toEqual({ n: 0 });
  });

  it("lets a broker account number match one of a User's Portfolios at most", () => {
    db.prepare("UPDATE portfolios SET broker_account_number = 'Z90000017' WHERE id = 1").run();
    expect(() => db.prepare("UPDATE portfolios SET broker_account_number = 'Z90000017' WHERE id = 2").run()).toThrow(/UNIQUE/);
    db.prepare("UPDATE portfolios SET broker_account_number = NULL").run();
  });
});
