import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Proves db.ts's migration (eodgooch/OpenTerminal#197) for a terminal.db made before a Transaction could be
// imported from a Broker: its transactions.source CHECK allows only 'manual' and 'ai', and
// portfolio_links has no record of which fills were imported. Seeds that old schema with
// sqlite directly, before db.ts runs against this DATA_DIR, like db.migration.test.ts.
let tmpDir: string;
let db: (typeof import("./db.js"))["db"];

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-broker-fills-migration-test-"));
  process.env.DATA_DIR = tmpDir;
  const seed = new Database(join(tmpDir, "terminal.db"));
  seed.pragma("foreign_keys = ON");
  seed.exec(`
    CREATE TABLE portfolios (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL DEFAULT (datetime('now')));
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
      source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','ai')),
      pending_action_id INTEGER REFERENCES pending_actions(id),
      spread_id TEXT
    );
    CREATE TABLE portfolio_links (
      portfolio_id INTEGER PRIMARY KEY REFERENCES portfolios(id) ON DELETE CASCADE,
      broker_id TEXT NOT NULL,
      account_id TEXT NOT NULL,
      account_name TEXT NOT NULL,
      environment TEXT NOT NULL DEFAULT 'sandbox' CHECK (environment IN ('sandbox','production')),
      linked_at TEXT NOT NULL DEFAULT (datetime('now')),
      positions TEXT,
      balances TEXT,
      synced_at TEXT,
      UNIQUE (broker_id, account_id)
    );
    INSERT INTO portfolios (id, name) VALUES (1, 'Main'), (2, 'Linked');
    INSERT INTO portfolio_links (portfolio_id, broker_id, account_id, account_name) VALUES (2, 'paper-broker', 'PAPER-MARGIN', 'Paper margin');
    INSERT INTO transactions (id, portfolio_id, symbol, side, quantity, price, executed_at) VALUES (7, 1, 'AAPL', 'BUY', 1, 100, '2026-01-02');
    INSERT INTO pending_actions (portfolio_id, operation, transaction_id, payload) VALUES (1, 'EDIT', 7, '{}');
  `);
  seed.close();
  ({ db } = await import("./db.js"));
});

afterAll(() => {
  db.close();
  rmSync(tmpDir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
});

describe("transactions on a terminal.db from before Broker imports (eodgooch/OpenTerminal#197)", () => {
  it("keeps its existing Transactions, and the Pending Actions that point at them", () => {
    expect(db.prepare("SELECT id, symbol, source FROM transactions").all()).toEqual([{ id: 7, symbol: "AAPL", source: "manual" }]);
    expect(db.prepare("SELECT transaction_id FROM pending_actions").get()).toEqual({ transaction_id: 7 });
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    // Deleting the Transaction still clears the Pending Action's pointer to it.
    db.prepare("DELETE FROM transactions WHERE id = 7").run();
    expect(db.prepare("SELECT transaction_id FROM pending_actions").get()).toEqual({ transaction_id: null });
  });

  it("takes a Transaction from a Broker, once per Broker fill per Portfolio, and still refuses an unknown source", () => {
    const insert = db.prepare(
      "INSERT INTO transactions (user_id, portfolio_id, symbol, side, quantity, price, executed_at, source, broker_fill_id) VALUES (1, 2, 'MSFT', 'BUY', 1, 1, '2026-01-02', ?, ?)"
    );
    insert.run("broker", "F-1");
    expect(() => insert.run("broker", "F-1")).toThrow(/UNIQUE/);
    expect(() => insert.run("bogus", "F-2")).toThrow(/CHECK/);
  });

  it("gives an existing link a record of which fills were imported", () => {
    expect(db.prepare("SELECT fills_from, fills_through FROM portfolio_links WHERE portfolio_id = 2").get()).toEqual({
      fills_from: null,
      fills_through: null,
    });
  });
});
