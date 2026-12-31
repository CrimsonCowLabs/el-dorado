import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Proves db.ts's migration (#222) for a terminal.db from before SET_SETTING: pending_actions, whose
// operation CHECK lacks it and whose portfolio_id is NOT NULL, is rebuilt with every row and the
// Transactions that point at it kept. A SET_SETTING then has no Portfolio, and every other
// operation still has to have one. Seeds the old schema with sqlite directly, before db.ts runs
// against this DATA_DIR, like the other migration tests.
let tmpDir: string;
let db: (typeof import("./db.js"))["db"];

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-set-setting-migration-test-"));
  process.env.DATA_DIR = tmpDir;
  const seed = new Database(join(tmpDir, "terminal.db"));
  seed.pragma("foreign_keys = ON");
  seed.exec(`
    CREATE TABLE portfolios (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      user_id INTEGER NOT NULL,
      UNIQUE (user_id, name)
    );
    CREATE TABLE pending_actions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      portfolio_id INTEGER NOT NULL REFERENCES portfolios(id) ON DELETE CASCADE,
      operation TEXT NOT NULL CHECK (operation IN ('ADD','EDIT','DELETE','SET_CASH','CLOSE_SPREAD')),
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','rejected','applied','undone')),
      transaction_id INTEGER REFERENCES transactions(id) ON DELETE SET NULL,
      payload TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      resolved_at TEXT,
      user_id INTEGER NOT NULL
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
      spread_id TEXT,
      user_id INTEGER NOT NULL
    );
    INSERT INTO portfolios (id, name, user_id) VALUES (1, 'Main', 1);
    INSERT INTO pending_actions (id, portfolio_id, operation, status, payload, resolved_at, user_id)
      VALUES (1, 1, 'ADD', 'confirmed', '{"symbol":"AAPL"}', '2026-01-02 00:00:00', 1), (2, 1, 'SET_CASH', 'pending', '{"cash":5}', NULL, 1);
    INSERT INTO transactions (id, portfolio_id, symbol, side, quantity, price, executed_at, source, pending_action_id, user_id)
      VALUES (1, 1, 'AAPL', 'BUY', 1, 100, '2026-01-01T00:00:00Z', 'ai', 1, 1);
  `);
  seed.close();
  ({ db } = await import("./db.js"));
});

afterAll(() => {
  db.close();
  rmSync(tmpDir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
});

describe("the SET_SETTING migration (#222)", () => {
  it("keeps every Pending Action and the Transaction that came from one", () => {
    expect(db.prepare("SELECT id, portfolio_id, operation, status, payload FROM pending_actions ORDER BY id").all()).toEqual([
      { id: 1, portfolio_id: 1, operation: "ADD", status: "confirmed", payload: '{"symbol":"AAPL"}' },
      { id: 2, portfolio_id: 1, operation: "SET_CASH", status: "pending", payload: '{"cash":5}' },
    ]);
    expect(db.prepare("SELECT pending_action_id FROM transactions WHERE id = 1").get()).toEqual({ pending_action_id: 1 });
    expect(db.pragma("foreign_key_check")).toEqual([]);
  });

  it("takes a SET_SETTING with no Portfolio, after the last id", () => {
    const info = db.prepare("INSERT INTO pending_actions (user_id, portfolio_id, operation, payload) VALUES (1, NULL, 'SET_SETTING', '{}')").run();
    expect(Number(info.lastInsertRowid)).toBe(3);
  });

  it("refuses a SET_SETTING with a Portfolio, any other operation without one, and an unknown operation", () => {
    const insert = (portfolioId: number | null, operation: string) =>
      db.prepare("INSERT INTO pending_actions (user_id, portfolio_id, operation, payload) VALUES (1, ?, ?, '{}')").run(portfolioId, operation);
    expect(() => insert(1, "SET_SETTING")).toThrow(/CHECK/);
    expect(() => insert(null, "SET_CASH")).toThrow(/CHECK/);
    expect(() => insert(null, "ADD")).toThrow(/CHECK/);
    expect(() => insert(1, "MOVE")).toThrow(/CHECK/);
  });
});
