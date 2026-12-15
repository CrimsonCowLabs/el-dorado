import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Proves db.ts widens an audit_log table made between eodgooch/OpenTerminal#85 and eodgooch/OpenTerminal#199, whose event_type CHECK
// has "fallback" but not the order event types, keeping its rows and its append-only
// triggers. Seeded with sqlite directly before db.ts's module-load migration runs, like
// db.migration.test.ts.
let tmpDir: string;
let db: (typeof import("./db.js"))["db"];
let writeAuditLog: (typeof import("./audit.js"))["writeAuditLog"];

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-order-audit-migration-test-"));
  process.env.DATA_DIR = tmpDir;
  const seed = new Database(join(tmpDir, "terminal.db"));
  seed.exec(`
    CREATE TABLE audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      event_type TEXT NOT NULL CHECK (event_type IN ('chat','tool_call','pending_action','memory_write','error','fallback')),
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
  `);
  seed.prepare("INSERT INTO audit_log (event_type, summary, detail) VALUES (?, ?, ?)").run("fallback", "pre-existing row", "{}");
  seed.close();

  ({ db } = await import("./db.js"));
  ({ writeAuditLog } = await import("./audit.js"));
});

afterAll(() => {
  db.close();
  rmSync(tmpDir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
});

describe("audit_log CHECK-constraint migration for the order event types (eodgooch/OpenTerminal#199)", () => {
  it("keeps the rows already there", () => {
    expect(db.prepare("SELECT event_type FROM audit_log WHERE summary = ?").get("pre-existing row")).toEqual({ event_type: "fallback" });
  });

  it("takes each order event type", () => {
    for (const eventType of ["order_preview", "order_place", "order_fill", "order_replace", "order_cancel", "pending_order", "trade_grant"] as const) {
      expect(() => writeAuditLog({ userId: 1, eventType, summary: eventType, detail: {} })).not.toThrow();
    }
    expect(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE event_type LIKE 'order_%'").get()).toEqual({ n: 5 });
  });

  it("is still append-only", () => {
    expect(() => db.prepare("DELETE FROM audit_log").run()).toThrow(/append-only/);
  });
});
