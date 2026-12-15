import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openSettingsStore } from "./config.js";

// Proves db.ts's migration (eodgooch/OpenTerminal#85) for a pre-existing audit_log table whose event_type CHECK
// constraint predates the "fallback" event type -- see the migration block in db.ts, right
// after its CREATE TABLE IF NOT EXISTS statements. A dedicated file (rather than a describe
// block in db.test.ts) because it needs to seed the OLD schema with sqlite directly, before
// db.ts's own module-load-time migration logic ever runs against this DATA_DIR.
let tmpDir: string;
let db: (typeof import("./db.js"))["db"];
let writeAuditLog: (typeof import("./audit.js"))["writeAuditLog"];

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-audit-migration-test-"));
  process.env.DATA_DIR = tmpDir;

  // Seed a pre-eodgooch/OpenTerminal#85 audit_log table (the exact shape db.ts used before this ticket) plus one
  // pre-existing row, exactly as a real deployment's terminal.db would already have it.
  const seed = new Database(join(tmpDir, "terminal.db"));
  seed.exec(`
    CREATE TABLE audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      event_type TEXT NOT NULL CHECK (event_type IN ('chat','tool_call','pending_action','memory_write','error')),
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
  seed.prepare("INSERT INTO audit_log (event_type, summary, detail) VALUES (?, ?, ?)").run("chat", "pre-existing row", "{}");
  seed.close();

  ({ db } = await import("./db.js"));
  ({ writeAuditLog } = await import("./audit.js"));
});

afterAll(() => {
  db.close();
  rmSync(tmpDir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
});

describe("audit_log CHECK-constraint migration for the new 'fallback' event type (eodgooch/OpenTerminal#85)", () => {
  it("preserves pre-existing rows across the migration", () => {
    const row = db
      .prepare("SELECT event_type, summary FROM audit_log WHERE summary = ?")
      .get("pre-existing row") as { event_type: string; summary: string } | undefined;
    expect(row).toEqual({ event_type: "chat", summary: "pre-existing row" });
  });

  it("allows writing the new 'fallback' event type on a DB created before it existed", () => {
    expect(() => writeAuditLog({ userId: 1, eventType: "fallback", summary: "fell back", detail: {} })).not.toThrow();
    const row = db.prepare("SELECT event_type FROM audit_log WHERE summary = ?").get("fell back") as
      | { event_type: string }
      | undefined;
    expect(row?.event_type).toBe("fallback");
  });

  it("still rejects an unrecognized event_type after migration", () => {
    expect(() =>
      db.prepare("INSERT INTO audit_log (event_type, summary, detail) VALUES (?, ?, ?)").run("bogus", "x", "{}")
    ).toThrow();
  });

  it("still enforces the append-only triggers after migration", () => {
    const row = db.prepare("SELECT id FROM audit_log LIMIT 1").get() as { id: number };
    expect(() => db.prepare("UPDATE audit_log SET summary = ? WHERE id = ?").run("changed", row.id)).toThrow(
      /append-only/
    );
    expect(() => db.prepare("DELETE FROM audit_log WHERE id = ?").run(row.id)).toThrow(/append-only/);
  });
});

// The same pre-existing terminal.db predates the settings table (ADR-0010, eodgooch/OpenTerminal#170) too, so
// it also proves that an existing database gains that table on upgrade.
describe("settings table on an existing terminal.db (eodgooch/OpenTerminal#170)", () => {
  it("is created by the normal migration path, and stores Settings", () => {
    const store = openSettingsStore(db);
    store.set("LLM_MODEL", "m1");
    expect(store.get("LLM_MODEL")).toBe("m1");
    store.delete("LLM_MODEL");
    expect(store.get("LLM_MODEL")).toBeUndefined();
  });
});
