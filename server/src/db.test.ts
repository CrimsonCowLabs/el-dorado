import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// db.ts reads DATA_DIR at import time and opens a real sqlite file there, so
// point it at a throwaway directory instead of the app's real data/ folder.
let tmpDir: string;
let db: (typeof import("./db.js"))["db"];
let resolveDataDir: (typeof import("./db.js"))["resolveDataDir"];

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "bloomber-db-test-"));
  process.env.DATA_DIR = tmpDir;
  ({ db, resolveDataDir } = await import("./db.js"));
});

afterAll(() => {
  db.close();
  rmSync(tmpDir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
});

describe("db foreign keys", () => {
  it("enforces the foreign key on transactions.portfolio_id", () => {
    expect(() =>
      db
        .prepare(
          "INSERT INTO transactions (user_id, portfolio_id, symbol, side, quantity, price, executed_at) VALUES (1, ?, ?, ?, ?, ?, ?)"
        )
        .run(999999, "AAPL", "BUY", 1, 100, "2026-01-01T00:00:00Z")
    ).toThrow(/FOREIGN KEY constraint failed/i);
  });

  it("still allows inserts against a real portfolio", () => {
    const portfolio = db.prepare("SELECT id FROM portfolios LIMIT 1").get() as { id: number };
    expect(() =>
      db
        .prepare(
          "INSERT INTO transactions (user_id, portfolio_id, symbol, side, quantity, price, executed_at) VALUES (1, ?, ?, ?, ?, ?, ?)"
        )
        .run(portfolio.id, "AAPL", "BUY", 1, 100, "2026-01-01T00:00:00Z")
    ).not.toThrow();
  });
});

describe("user_id on a fresh database (ADR-0021, #66)", () => {
  it("is required, with no default, on every table of personal data, which no rebuild has touched", () => {
    for (const table of [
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
    ]) {
      const column = (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).find((c) => c.name === "user_id");
      expect(column, table).toMatchObject({ notnull: 1, dflt_value: null });
      const { sql } = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as { sql: string };
      expect(sql, table).toMatch(new RegExp(`^CREATE TABLE ${table} \\(`));
    }
  });

  it("starts with a \"Main\" Portfolio, the first Admin's", () => {
    expect(db.prepare("SELECT name, user_id FROM portfolios ORDER BY id LIMIT 1").get()).toEqual({ name: "Main", user_id: 1 });
  });
});

describe("resolveDataDir", () => {
  const repoData = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "data");

  it("defaults to the repo's data/ folder when DATA_DIR is unset or empty", () => {
    expect(resolveDataDir({})).toBe(repoData);
    expect(resolveDataDir({ DATA_DIR: "" })).toBe(repoData);
  });

  it("uses a set DATA_DIR", () => {
    expect(resolveDataDir({ DATA_DIR: "/data" })).toBe("/data");
  });
});
