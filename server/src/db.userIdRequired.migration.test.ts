import Database from "better-sqlite3";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { requireUserId } from "./users.js";
import { openWorkspaceStore } from "./workspace.js";

// Proves stage 3 of Users (ADR-0021, #66) on a copy of a terminal.db from #61 to #65, when
// user_id had the first Admin's id as its default: every owned table is rebuilt without the
// default, keeping each row's User, its indexes, its triggers and the foreign keys between them.
// The old schema is seeded with sqlite directly, as those releases made it: the tables #60 gave a
// user_id by ADD COLUMN, the ones a release made with it in their CREATE TABLE, and the ones a
// rebuild renamed into place (whose stored CREATE TABLE names them in quotes). Two Users, so a
// row that fell back to the default would show.

const OWNED_TABLES = [
  "portfolios",
  "transactions",
  "pending_actions",
  "portfolio_links",
  "orders",
  "pending_orders",
  "daily_valuations",
  "daily_valuation_positions",
  "memory_entries",
  "audit_log",
  "workspace",
];

const ADDED = "ALTER TABLE {} ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1";

let tmpDir: string;
let db: (typeof import("./db.js"))["db"];

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-user-id-required-test-"));
  const original = join(tmpDir, "before-upgrade.db");
  const seed = new Database(original);
  seed.pragma("foreign_keys = ON");
  seed.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL COLLATE NOCASE UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin','user')),
      disabled INTEGER NOT NULL DEFAULT 0 CHECK (disabled IN (0,1)),
      created_at TEXT NOT NULL,
      password_changed_at TEXT NOT NULL,
      passkey_user_handle TEXT UNIQUE
    );
    CREATE TABLE "portfolios" (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      account_type TEXT NOT NULL DEFAULT 'taxable' CHECK (account_type IN ('taxable','traditional_ira','roth_ira','401k','roth_401k','hsa','529','other')),
      cash_balance REAL NOT NULL DEFAULT 0,
      cash_updated_at TEXT,
      user_id INTEGER NOT NULL DEFAULT 1,
      UNIQUE (user_id, name)
    );
    CREATE TABLE pending_actions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      portfolio_id INTEGER NOT NULL REFERENCES portfolios(id) ON DELETE CASCADE,
      operation TEXT NOT NULL CHECK (operation IN ('ADD','EDIT','DELETE','SET_CASH')),
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','rejected')),
      transaction_id INTEGER REFERENCES transactions(id) ON DELETE SET NULL,
      payload TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      resolved_at TEXT,
      user_id INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE "transactions" (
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
      broker_fill_id TEXT,
      broker_order_id TEXT,
      user_id INTEGER NOT NULL DEFAULT 1
    );
    CREATE UNIQUE INDEX transactions_broker_fill_idx ON transactions(portfolio_id, broker_fill_id) WHERE broker_fill_id IS NOT NULL;
    CREATE TABLE memory_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      content TEXT NOT NULL,
      symbol TEXT,
      category TEXT CHECK (category IS NULL OR category IN ('preference','watchlist','research-note')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    ${ADDED.replace("{}", "memory_entries")};
    CREATE TABLE audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      event_type TEXT NOT NULL CHECK (event_type IN ('chat','tool_call','pending_action','memory_write','error','fallback','order_preview','order_place','order_fill','order_replace','order_cancel','pending_order','trade_grant')),
      summary TEXT NOT NULL,
      detail TEXT NOT NULL,
      model TEXT,
      input_tokens INTEGER,
      output_tokens INTEGER
    );
    ${ADDED.replace("{}", "audit_log")};
    CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
    CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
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
      fills_from TEXT,
      fills_through TEXT,
      UNIQUE (broker_id, account_id)
    );
    ${ADDED.replace("{}", "portfolio_links")};
    CREATE TABLE orders (
      client_order_id TEXT PRIMARY KEY,
      portfolio_id INTEGER NOT NULL REFERENCES portfolios(id) ON DELETE CASCADE,
      broker_id TEXT NOT NULL,
      account_id TEXT NOT NULL,
      environment TEXT NOT NULL CHECK (environment IN ('sandbox','production')),
      request TEXT NOT NULL,
      cause TEXT NOT NULL,
      preview TEXT NOT NULL,
      previewed_at TEXT NOT NULL,
      sent_at TEXT,
      broker_order_id TEXT,
      status TEXT,
      replaces TEXT
    );
    ${ADDED.replace("{}", "orders")};
    CREATE INDEX orders_broker_order_idx ON orders(portfolio_id, broker_order_id);
    CREATE TABLE pending_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      portfolio_id INTEGER NOT NULL REFERENCES portfolios(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','rejected')),
      request TEXT NOT NULL,
      rationale TEXT,
      client_order_id TEXT,
      broker_order_id TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT,
      resolved_at TEXT
    );
    ${ADDED.replace("{}", "pending_orders")};
    CREATE TABLE daily_valuations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      portfolio_id INTEGER NOT NULL REFERENCES portfolios(id) ON DELETE CASCADE,
      date TEXT NOT NULL,
      value REAL NOT NULL,
      cash REAL NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('live','backfilled')),
      cash_approximate INTEGER NOT NULL DEFAULT 0,
      incomplete INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      user_id INTEGER NOT NULL DEFAULT 1,
      UNIQUE (portfolio_id, date)
    );
    CREATE INDEX daily_valuations_date_idx ON daily_valuations(date);
    CREATE TABLE daily_valuation_positions (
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
      user_id INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX daily_valuation_positions_valuation_idx ON daily_valuation_positions(valuation_id);
    CREATE TABLE daily_valuation_runs (date TEXT PRIMARY KEY, attempts INTEGER NOT NULL, last_attempt_at TEXT NOT NULL, finished_at TEXT);
    CREATE TABLE workspace (
      id INTEGER PRIMARY KEY,
      data TEXT NOT NULL,
      version INTEGER NOT NULL,
      updated_at TEXT NOT NULL,
      identity TEXT,
      user_id INTEGER NOT NULL DEFAULT 1 CHECK (user_id = id)
    );
    CREATE TABLE settings (name TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE user_settings (
      user_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (user_id, name)
    );
    INSERT INTO settings (name, value) VALUES ('migration.usersOwnSettings', 'done');

    INSERT INTO users (id, username, password_hash, role, created_at, password_changed_at) VALUES
      (1, 'ann', 'x', 'admin', 'then', 'then'),
      (2, 'bea', 'x', 'user', 'then', 'then');
    INSERT INTO portfolios (id, name, user_id) VALUES (1, 'Main', 1), (2, 'Main', 2), (3, 'Linked', 2);
    INSERT INTO pending_actions (id, portfolio_id, operation, payload, user_id) VALUES (1, 2, 'ADD', '{}', 2);
    INSERT INTO transactions (id, portfolio_id, symbol, side, quantity, price, executed_at, source, pending_action_id, user_id)
      VALUES (1, 1, 'AAPL', 'BUY', 1, 100, '2026-01-01', 'manual', NULL, 1), (2, 2, 'MSFT', 'BUY', 2, 300, '2026-01-02', 'ai', 1, 2);
    INSERT INTO transactions (id, portfolio_id, symbol, side, quantity, price, executed_at, source, broker_fill_id, user_id)
      VALUES (3, 3, 'NVDA', 'BUY', 1, 120, '2026-01-03', 'broker', 'F-1', 2);
    INSERT INTO memory_entries (content, user_id) VALUES ('Ann likes index funds', 1), ('Bea likes options', 2), ('Deleted', 2);
    DELETE FROM memory_entries WHERE id = 3;
    INSERT INTO audit_log (event_type, summary, detail, user_id) VALUES ('chat', 'ann', '{}', 1), ('chat', 'bea', '{}', 2);
    INSERT INTO portfolio_links (portfolio_id, broker_id, account_id, account_name, user_id) VALUES (3, 'paper-broker', 'P-1', 'Paper', 2);
    INSERT INTO orders (client_order_id, portfolio_id, broker_id, account_id, environment, request, cause, preview, previewed_at, user_id)
      VALUES ('C-1', 3, 'paper-broker', 'P-1', 'sandbox', '{}', '{}', '{}', 'then', 2);
    INSERT INTO pending_orders (portfolio_id, request, user_id) VALUES (3, '{}', 2);
    INSERT INTO daily_valuations (id, portfolio_id, date, value, cash, kind, created_at, user_id)
      VALUES (1, 1, '2026-12-01', 100, 0, 'live', 'then', 1), (2, 2, '2026-12-01', 600, 0, 'live', 'then', 2);
    INSERT INTO daily_valuation_positions (valuation_id, symbol, instrument_type, quantity, price, value, user_id)
      VALUES (1, 'AAPL', 'EQUITY', 1, 100, 100, 1), (2, 'MSFT', 'EQUITY', 2, 300, 600, 2);
    INSERT INTO workspace VALUES
      (1, '{"activeSymbol":"AAPL","widgets":[],"layout":[],"watchlist":[]}', 3, 'then', 'ann-identity', 1),
      (2, '{"activeSymbol":"MSFT","widgets":[],"layout":[],"watchlist":[]}', 5, 'then', 'bea-identity', 2);
  `);
  seed.close();

  copyFileSync(original, join(tmpDir, "terminal.db"));
  process.env.DATA_DIR = tmpDir;
  ({ db } = await import("./db.js"));
  openWorkspaceStore(db);
});

afterAll(() => {
  db.close();
  rmSync(tmpDir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
});

const userIdColumn = (table: string) =>
  (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string; notnull: number; dflt_value: unknown }>).find(
    (c) => c.name === "user_id"
  );

describe("requiring user_id (#66), on a terminal.db from before it", () => {
  it("drops the default from every owned table's user_id, which stays NOT NULL", () => {
    for (const table of OWNED_TABLES) {
      expect(userIdColumn(table), table).toMatchObject({ notnull: 1, dflt_value: null });
    }
  });

  it("keeps every row with the User it belonged to", () => {
    const byUser = (table: string) =>
      db.prepare(`SELECT user_id, COUNT(*) AS n FROM ${table} GROUP BY user_id ORDER BY user_id`).all();
    expect(byUser("portfolios")).toEqual([
      { user_id: 1, n: 1 },
      { user_id: 2, n: 2 },
    ]);
    expect(byUser("transactions")).toEqual([
      { user_id: 1, n: 1 },
      { user_id: 2, n: 2 },
    ]);
    for (const table of ["memory_entries", "audit_log", "daily_valuations", "daily_valuation_positions", "workspace"]) {
      expect(byUser(table), table).toEqual([
        { user_id: 1, n: 1 },
        { user_id: 2, n: 1 },
      ]);
    }
    for (const table of ["pending_actions", "portfolio_links", "orders", "pending_orders"]) {
      expect(byUser(table), table).toEqual([{ user_id: 2, n: 1 }]);
    }
    expect(db.prepare("SELECT id, name, user_id FROM portfolios ORDER BY id").all()).toEqual([
      { id: 1, name: "Main", user_id: 1 },
      { id: 2, name: "Main", user_id: 2 },
      { id: 3, name: "Linked", user_id: 2 },
    ]);
    expect(openWorkspaceStore(db).get(2)).toMatchObject({ version: 5, identity: "bea-identity", workspace: { activeSymbol: "MSFT" } });
  });

  it("refuses a row written without naming its User", () => {
    expect(() => db.prepare("INSERT INTO portfolios (name) VALUES ('No one''s')").run()).toThrow(/NOT NULL constraint failed: portfolios.user_id/);
    expect(() => db.prepare("INSERT INTO memory_entries (content) VALUES ('no one')").run()).toThrow(/NOT NULL constraint failed: memory_entries.user_id/);
    expect(() => db.prepare("INSERT INTO audit_log (event_type, summary, detail) VALUES ('chat', 'x', '{}')").run()).toThrow(
      /NOT NULL constraint failed: audit_log.user_id/
    );
    expect(() =>
      db.prepare("INSERT INTO transactions (portfolio_id, symbol, side, quantity, price, executed_at) VALUES (1, 'X', 'BUY', 1, 1, 'now')").run()
    ).toThrow(/NOT NULL constraint failed: transactions.user_id/);
  });

  it("keeps each table's indexes and triggers, and the foreign keys between them", () => {
    const names = (type: string) =>
      (db.prepare("SELECT name FROM sqlite_master WHERE type = ? ORDER BY name").all(type) as { name: string }[]).map((r) => r.name);
    expect(names("index")).toEqual(
      expect.arrayContaining([
        "transactions_broker_fill_idx",
        "orders_broker_order_idx",
        "daily_valuations_date_idx",
        "daily_valuation_positions_valuation_idx",
      ])
    );
    // The Daily Valuation ledger-change triggers are made after the rebuild of transactions, which drops a table's triggers.
    expect(names("trigger")).toEqual([
      "audit_log_no_delete",
      "audit_log_no_update",
      "spread_closes_queue_delete_for_valuations",
      "spread_closes_queue_insert_for_valuations",
      "spread_closes_queue_update_for_valuations",
      "transactions_queue_delete_for_valuations",
      "transactions_queue_insert_for_valuations",
      "transactions_queue_update_for_valuations",
    ]);
    expect(names("table").filter((n) => n.endsWith("_user_id_required"))).toEqual([]);
    expect(db.pragma("foreign_key_check")).toEqual([]);

    expect(() => db.prepare("UPDATE audit_log SET summary = 'changed'").run()).toThrow(/append-only/);
    expect(() =>
      db
        .prepare(
          "INSERT INTO transactions (portfolio_id, user_id, symbol, side, quantity, price, executed_at, source, broker_fill_id) VALUES (3, 2, 'NVDA', 'BUY', 1, 1, 'now', 'broker', 'F-1')"
        )
        .run()
    ).toThrow(/UNIQUE/);
    expect(() =>
      db.prepare("INSERT INTO transactions (portfolio_id, user_id, symbol, side, quantity, price, executed_at) VALUES (99, 1, 'X', 'BUY', 1, 1, 'now')").run()
    ).toThrow(/FOREIGN KEY/);

    // Deleting a Portfolio still deletes everything under it.
    db.prepare("DELETE FROM portfolios WHERE id = 3").run();
    for (const table of ["portfolio_links", "orders", "pending_orders"]) {
      expect(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get(), table).toEqual({ n: 0 });
    }
    expect(db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE portfolio_id = 3").get()).toEqual({ n: 0 });
    db.prepare("DELETE FROM portfolios WHERE id = 2").run();
    expect(db.prepare("SELECT valuation_id FROM daily_valuation_positions").all()).toEqual([{ valuation_id: 1 }]);
  });

  it("never hands out the id of a row deleted before the rebuild again", () => {
    const { lastInsertRowid } = db.prepare("INSERT INTO memory_entries (user_id, content) VALUES (1, 'new')").run();
    expect(Number(lastInsertRowid)).toBe(4);
  });

  it("doesn't make a \"Main\" Portfolio for a database that already has Portfolios", () => {
    expect(db.prepare("SELECT COUNT(*) AS n FROM portfolios WHERE user_id = 1").get()).toEqual({ n: 1 });
  });

  it("is a no-op the second time", () => {
    const before = db.prepare("SELECT name, sql FROM sqlite_master ORDER BY name").all();
    for (const table of OWNED_TABLES) requireUserId(db, table);
    expect(db.prepare("SELECT name, sql FROM sqlite_master ORDER BY name").all()).toEqual(before);
  });
});
