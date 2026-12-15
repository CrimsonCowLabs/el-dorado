import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Proves db.ts brings a DB made by eodgooch/OpenTerminal#199 up to eodgooch/OpenTerminal#200: its audit_log, whose event_type CHECK has
// the first three order event types, is widened for order_replace and order_cancel (keeping its
// rows and append-only triggers), and its orders table gains `replaces`. Seeded with sqlite
// directly before db.ts's module-load migrations run, like db.orderAudit.migration.test.ts.
let tmpDir: string;
let db: (typeof import("./db.js"))["db"];
let writeAuditLog: (typeof import("./audit.js"))["writeAuditLog"];

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-open-orders-migration-test-"));
  process.env.DATA_DIR = tmpDir;
  const seed = new Database(join(tmpDir, "terminal.db"));
  seed.exec(`
    CREATE TABLE audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      event_type TEXT NOT NULL CHECK (event_type IN ('chat','tool_call','pending_action','memory_write','error','fallback','order_preview','order_place','order_fill')),
      summary TEXT NOT NULL,
      detail TEXT NOT NULL,
      model TEXT,
      input_tokens INTEGER,
      output_tokens INTEGER
    );
    CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log
    BEGIN
      SELECT RAISE(ABORT, 'audit_log is append-only');
    END;
    CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log
    BEGIN
      SELECT RAISE(ABORT, 'audit_log is append-only');
    END;
    CREATE TABLE portfolios (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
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
      status TEXT
    );
  `);
  seed.prepare("INSERT INTO audit_log (event_type, summary, detail) VALUES (?, ?, ?)").run("order_fill", "pre-existing fill", "{}");
  seed.close();

  ({ db } = await import("./db.js"));
  ({ writeAuditLog } = await import("./audit.js"));
});

afterAll(() => {
  db.close();
  rmSync(tmpDir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
});

describe("the eodgooch/OpenTerminal#200 migrations of an eodgooch/OpenTerminal#199 DB", () => {
  it("keeps the audit rows already there", () => {
    expect(db.prepare("SELECT event_type FROM audit_log WHERE summary = ?").get("pre-existing fill")).toEqual({ event_type: "order_fill" });
  });

  it("takes the replace and cancel event types", () => {
    for (const eventType of ["order_replace", "order_cancel"] as const) {
      expect(() => writeAuditLog({ userId: 1, eventType, summary: eventType, detail: {} })).not.toThrow();
    }
  });

  it("takes the Pending Order lifecycle event type (eodgooch/OpenTerminal#202), which the same rebuild widens it for", () => {
    expect(() => writeAuditLog({ userId: 1, eventType: "pending_order", summary: "pending_order", detail: {} })).not.toThrow();
  });

  it("takes the Trade Grant event type (eodgooch/OpenTerminal#203), which the same rebuild widens it for", () => {
    expect(() => writeAuditLog({ userId: 1, eventType: "trade_grant", summary: "trade_grant", detail: {} })).not.toThrow();
  });

  it("gives an eodgooch/OpenTerminal#199 DB the pending_orders table (eodgooch/OpenTerminal#202)", () => {
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'pending_orders'").get()).toEqual({ name: "pending_orders" });
  });

  it("keeps audit_log append-only", () => {
    expect(() => db.prepare("DELETE FROM audit_log").run()).toThrow(/append-only/);
  });

  it("gives the orders table its replaces column", () => {
    const columns = (db.prepare("PRAGMA table_info(orders)").all() as Array<{ name: string }>).map((c) => c.name);
    expect(columns).toContain("replaces");
  });
});
