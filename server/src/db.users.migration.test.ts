import Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashPassword, openUserStore } from "./userStore.js";
import { openPasskeys, relyingPartyFor } from "./passkeys.js";
import { createSoftAuthenticator } from "./passkeys.testSupport.js";
import { openWorkspaceStore } from "./workspace.js";

// Proves the Users upgrade (ADR-0021, #60) on a copy of a terminal.db from before it: the Owner
// Account becomes the first User and an Admin with its password, passkeys and Web Sessions
// still working, and every table of personal data gains a user_id, the first Admin's on every
// existing row. The old schema is seeded with sqlite directly (owner_account, owner_passkeys,
// owner_passkey_user and a web_sessions without user_id, as ownerAccount.ts and passkeys.ts made
// them, and the owned tables as db.ts made them), then copied, and db.ts runs on the copy.

const RP = { id: "eldorado.tail1234.ts.net", origin: "https://eldorado.tail1234.ts.net" };
const SESSION_ID = "a-live-session-id-from-before-the-upgrade";
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

let tmpDir: string;
let original: string;
let db: (typeof import("./db.js"))["db"];
const authenticator = createSoftAuthenticator();
let userHandle: string;

/** A passkey's stored row, made by registering the soft authenticator in a scratch database. */
async function passkeyRow() {
  const scratch = new Database(":memory:");
  const passkeys = openPasskeys(scratch, { relyingParty: relyingPartyFor(RP.origin) });
  scratch.exec("INSERT INTO users (id, username, password_hash, created_at, password_changed_at) VALUES (1, 'aaron', 'x', 'now', 'now')");
  const options = await passkeys.registrationOptions({ id: 1, username: "aaron" });
  await passkeys.register(1, authenticator.register({ challenge: options.challenge, origin: RP.origin, rpId: RP.id }));
  userHandle = options.user.id;
  const row = scratch.prepare("SELECT credential_id, public_key, counter, transports FROM passkeys").get();
  scratch.close();
  return row as { credential_id: string; public_key: Buffer; counter: number; transports: string };
}

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-users-migration-test-"));
  original = join(tmpDir, "before-upgrade.db");
  const seed = new Database(original);
  seed.pragma("foreign_keys = ON");
  seed.exec(`
    CREATE TABLE owner_account (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      username TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      password_changed_at TEXT NOT NULL
    );
    CREATE TABLE web_sessions (id_hash TEXT PRIMARY KEY, created_at TEXT NOT NULL, expires_at TEXT NOT NULL);
    CREATE TABLE owner_passkeys (
      credential_id TEXT PRIMARY KEY,
      public_key BLOB NOT NULL,
      counter INTEGER NOT NULL,
      transports TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_used_at TEXT,
      name TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE owner_passkey_user (id INTEGER PRIMARY KEY CHECK (id = 1), user_handle TEXT NOT NULL);
    CREATE TABLE portfolios (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      account_type TEXT NOT NULL DEFAULT 'taxable',
      cash_balance REAL NOT NULL DEFAULT 0,
      cash_updated_at TEXT
    );
    CREATE TABLE pending_actions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      portfolio_id INTEGER NOT NULL REFERENCES portfolios(id) ON DELETE CASCADE,
      operation TEXT NOT NULL CHECK (operation IN ('ADD','EDIT','DELETE','SET_CASH')),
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
      spread_id TEXT,
      broker_fill_id TEXT,
      broker_order_id TEXT
    );
    CREATE TABLE memory_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      content TEXT NOT NULL,
      symbol TEXT,
      category TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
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
    CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
    CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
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
      UNIQUE (portfolio_id, date)
    );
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
      spread TEXT
    );
    CREATE TABLE daily_valuation_runs (date TEXT PRIMARY KEY, attempts INTEGER NOT NULL, last_attempt_at TEXT NOT NULL, finished_at TEXT);
    CREATE TABLE workspace (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      data TEXT NOT NULL,
      version INTEGER NOT NULL,
      updated_at TEXT NOT NULL,
      identity TEXT
    );
    CREATE TABLE settings (name TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT (datetime('now')));
  `);
  seed
    .prepare("INSERT INTO owner_account VALUES (1, 'aaron', ?, '2026-11-01T00:00:00.000Z', '2026-11-02T00:00:00.000Z')")
    .run(await hashPassword("correct horse battery", 1024));
  seed.prepare("INSERT INTO web_sessions VALUES (?, '2026-12-01T00:00:00.000Z', '2999-01-01T00:00:00.000Z')").run(sha256(SESSION_ID));
  const passkey = await passkeyRow();
  seed
    .prepare("INSERT INTO owner_passkeys VALUES (?, ?, ?, ?, '2026-11-03T00:00:00.000Z', NULL, 'Work laptop')")
    .run(passkey.credential_id, passkey.public_key, passkey.counter, passkey.transports);
  seed.prepare("INSERT INTO owner_passkey_user VALUES (1, ?)").run(userHandle);
  seed.exec(`
    INSERT INTO portfolios (id, name) VALUES (1, 'Main'), (2, 'My Roth');
    INSERT INTO pending_actions (id, portfolio_id, operation, payload) VALUES (1, 1, 'ADD', '{}');
    INSERT INTO transactions (id, portfolio_id, symbol, side, quantity, price, executed_at, source, pending_action_id)
      VALUES (1, 1, 'AAPL', 'BUY', 1, 100, '2026-01-01T00:00:00Z', 'ai', 1);
    INSERT INTO memory_entries (content) VALUES ('Prefers index funds');
    INSERT INTO audit_log (event_type, summary, detail) VALUES ('chat', 'hello', '{}');
    INSERT INTO daily_valuations (id, portfolio_id, date, value, cash, kind, created_at) VALUES (1, 1, '2026-12-01', 100, 0, 'live', 'now');
    INSERT INTO daily_valuation_positions (valuation_id, symbol, instrument_type, quantity, price, value) VALUES (1, 'AAPL', 'EQUITY', 1, 100, 100);
    INSERT INTO daily_valuation_runs VALUES ('2026-12-01', 1, 'now', 'now');
    INSERT INTO workspace VALUES (1, '{"activeSymbol":"AAPL","widgets":[],"layout":[],"watchlist":[]}', 3, 'now', 'an-identity');
    INSERT INTO settings (name, value, updated_at) VALUES
      ('setup.completedAt', '2026-11-01T00:00:00.000Z', 'then'),
      ('tour.completedAt', '2026-11-02T00:00:00.000Z', 'then'),
      ('TRADING_ENABLED', 'false', 'then'),
      ('plugin.trade-bot.tradeGrant', 'true', 'then'),
      ('plugin.trade-bot.enabled', 'true', 'then'),
      ('FINNHUB_API_KEY', 'a-key', 'then');
  `);
  seed.close();

  copyFileSync(original, join(tmpDir, "terminal.db"));
  process.env.DATA_DIR = tmpDir;
  ({ db } = await import("./db.js"));
});

afterAll(() => {
  db.close();
  rmSync(tmpDir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
});

describe("the Users migration (#60)", () => {
  it("makes the Owner Account the first User, an Admin, and drops the Owner Account's tables", () => {
    expect(db.prepare("SELECT id, username, role, disabled, created_at, password_changed_at FROM users").all()).toEqual([
      {
        id: 1,
        username: "aaron",
        role: "admin",
        disabled: 0,
        created_at: "2026-11-01T00:00:00.000Z",
        password_changed_at: "2026-11-02T00:00:00.000Z",
      },
    ]);
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name);
    expect(tables).not.toContain("owner_account");
    expect(tables).not.toContain("owner_passkeys");
    expect(tables).not.toContain("owner_passkey_user");
    expect(db.pragma("foreign_key_check")).toEqual([]);
  });

  it("keeps the password, which still signs in", async () => {
    const store = openUserStore(db, { scryptCost: 1024 });
    expect(await store.verify("aaron", "correct horse battery")).toEqual({ id: 1, username: "aaron", role: "admin" });
    expect(store.firstAdmin()).toEqual({ id: 1, username: "aaron", role: "admin" });
  });

  it("keeps the Web Session, now the first Admin's", () => {
    const store = openUserStore(db);
    expect(store.checkSession(SESSION_ID)).toEqual({
      expiresAt: "2999-01-01T00:00:00.000Z",
      user: { id: 1, username: "aaron", role: "admin" },
      mustChangePassword: false,
    });
  });

  it("keeps the passkey, now the first Admin's, which still signs in as them", async () => {
    const passkeys = openPasskeys(db, { relyingParty: relyingPartyFor(RP.origin) });
    expect(passkeys.list(1)).toEqual([
      { id: authenticator.credentialId, name: "Work laptop", addedAt: "2026-11-03T00:00:00.000Z", lastUsedAt: null },
    ]);
    const { challenge } = await passkeys.signInOptions();
    expect(await passkeys.verifySignIn(authenticator.signIn({ challenge, origin: RP.origin, rpId: RP.id }))).toBe(1);
    // A new passkey goes under the same WebAuthn user handle.
    expect((await passkeys.registrationOptions({ id: 1, username: "aaron" })).user.id).toBe(userHandle);
  });

  it("gives every table of personal data a user_id, the first Admin's on every existing row", () => {
    for (const table of [
      "portfolios",
      "transactions",
      "pending_actions",
      "memory_entries",
      "audit_log",
      "daily_valuations",
      "daily_valuation_positions",
      "portfolio_links",
      "orders",
      "pending_orders",
    ]) {
      const rows = db.prepare(`SELECT user_id FROM ${table}`).all() as { user_id: number }[];
      expect(rows.every((r) => r.user_id === 1), table).toBe(true);
      // Required, with no default (#66).
      const column = (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).find((c) => c.name === "user_id");
      expect(column, table).toMatchObject({ notnull: 1, dflt_value: null });
    }
    expect(db.prepare("SELECT COUNT(*) AS n FROM portfolios WHERE user_id = 1").get()).toEqual({ n: 2 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE user_id = 1").get()).toEqual({ n: 1 });
  });

  it("makes a Portfolio's name unique per User, not across every User (#61), keeping every row under it", () => {
    expect(db.prepare("SELECT id, name, account_type, user_id FROM portfolios ORDER BY id").all()).toEqual([
      { id: 1, name: "Main", account_type: "taxable", user_id: 1 },
      { id: 2, name: "My Roth", account_type: "taxable", user_id: 1 },
    ]);
    expect(() => db.prepare("INSERT INTO portfolios (name, user_id) VALUES ('Main', 1)").run()).toThrow(/UNIQUE/);
    const second = db.prepare("INSERT INTO portfolios (name, user_id) VALUES ('Main', 2)").run();
    db.prepare("DELETE FROM portfolios WHERE id = ?").run(second.lastInsertRowid);
    expect(db.prepare("SELECT portfolio_id FROM transactions").all()).toEqual([{ portfolio_id: 1 }]);
    expect(db.pragma("foreign_key_check")).toEqual([]);
  });

  it("leaves the server's own tables without one", () => {
    const columns = (db.prepare("PRAGMA table_info(daily_valuation_runs)").all() as { name: string }[]).map((c) => c.name);
    expect(columns).not.toContain("user_id");
  });

  it("refuses a row written without naming its User (#66)", () => {
    expect(() => db.prepare("INSERT INTO memory_entries (content) VALUES ('Written by code that names no User')").run()).toThrow(
      /NOT NULL constraint failed: memory_entries.user_id/
    );
  });

  it("gives the Workspace the first Admin's user_id and keeps it as it was", () => {
    const workspace = openWorkspaceStore(db);
    expect(workspace.get(1)).toMatchObject({ version: 3, identity: "an-identity", workspace: { activeSymbol: "AAPL" } });
    expect(db.prepare("SELECT user_id FROM workspace").all()).toEqual([{ user_id: 1 }]);
  });

  it("gives the first Admin the Markers, the Trading Switch and the Trade Grants, and leaves the server's Settings shared (#63)", () => {
    expect(db.prepare("SELECT user_id, name, value, updated_at FROM user_settings ORDER BY name").all()).toEqual([
      { user_id: 1, name: "TRADING_ENABLED", value: "false", updated_at: "then" },
      { user_id: 1, name: "plugin.trade-bot.tradeGrant", value: "true", updated_at: "then" },
      { user_id: 1, name: "setup.completedAt", value: "2026-11-01T00:00:00.000Z", updated_at: "then" },
      { user_id: 1, name: "tour.completedAt", value: "2026-11-02T00:00:00.000Z", updated_at: "then" },
    ]);
    // The server-wide rows stay, unread, for a server rolled back to before #63.
    expect(db.prepare("SELECT value FROM settings WHERE name = 'TRADING_ENABLED'").get()).toEqual({ value: "false" });
    expect(db.prepare("SELECT value FROM settings WHERE name = 'FINNHUB_API_KEY'").get()).toEqual({ value: "a-key" });
  });

  it("is a no-op the second time", () => {
    openUserStore(db);
    openPasskeys(db, { relyingParty: relyingPartyFor(RP.origin) });
    expect(db.prepare("SELECT COUNT(*) AS n FROM users").get()).toEqual({ n: 1 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM web_sessions").get()).toEqual({ n: 1 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM passkeys").get()).toEqual({ n: 1 });
  });

  it("leaves the pre-upgrade database it was copied from alone", () => {
    const before = new Database(original, { readonly: true });
    expect(before.prepare("SELECT username FROM owner_account").get()).toEqual({ username: "aaron" });
    before.close();
  });
});
