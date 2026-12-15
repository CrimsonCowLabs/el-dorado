import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Proves db.ts's migration for a portfolios table from before Account Types (ADR-0019, #54):
// every existing Portfolio becomes `taxable`. Seeds the old table with sqlite directly, before
// db.ts's module-load-time migration runs against this DATA_DIR, as the other migration tests do.
let tmpDir: string;
let db: (typeof import("./db.js"))["db"];

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-account-type-migration-test-"));
  process.env.DATA_DIR = tmpDir;
  const seed = new Database(join(tmpDir, "terminal.db"));
  seed.exec(`
    CREATE TABLE portfolios (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    INSERT INTO portfolios (id, name) VALUES (1, 'Main'), (2, 'My Roth');
  `);
  seed.close();
  ({ db } = await import("./db.js"));
});

afterAll(() => {
  db.close();
  rmSync(tmpDir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
});

describe("the portfolios account_type migration (#54)", () => {
  it("gives every existing Portfolio the taxable Account Type, keeping its name", () => {
    expect(db.prepare("SELECT id, name, account_type FROM portfolios ORDER BY id").all()).toEqual([
      { id: 1, name: "Main", account_type: "taxable" },
      { id: 2, name: "My Roth", account_type: "taxable" },
    ]);
  });

  it("makes a new Portfolio taxable unless it is given a type, and takes any Account Type", () => {
    db.prepare("INSERT INTO portfolios (user_id, name) VALUES (1, 'New')").run();
    db.prepare("INSERT INTO portfolios (user_id, name, account_type) VALUES (1, 'HSA', 'hsa')").run();
    expect(db.prepare("SELECT account_type FROM portfolios WHERE name = 'New'").get()).toEqual({ account_type: "taxable" });
    expect(db.prepare("SELECT account_type FROM portfolios WHERE name = 'HSA'").get()).toEqual({ account_type: "hsa" });
  });

  it("refuses a value that isn't an Account Type", () => {
    expect(() => db.prepare("UPDATE portfolios SET account_type = 'ira' WHERE id = 1").run()).toThrow(/CHECK/);
  });
});
