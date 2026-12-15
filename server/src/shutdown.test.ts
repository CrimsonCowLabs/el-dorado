import { EventEmitter } from "node:events";
import { copyFileSync, existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { closeAll, closeOnShutdown } from "./shutdown.js";

describe("closeAll", () => {
  it("closes every store in order", () => {
    const closed: string[] = [];
    closeAll(
      [
        { name: "a", close: () => closed.push("a") },
        { name: "b", close: () => closed.push("b") },
      ],
      () => {}
    );
    expect(closed).toEqual(["a", "b"]);
  });

  it("keeps closing the rest when one close throws, and logs which one failed", () => {
    const closed: string[] = [];
    const log = vi.fn();
    closeAll(
      [
        { name: "cache.db", close: () => { throw new Error("disk full"); } },
        { name: "terminal.db", close: () => closed.push("terminal.db") },
      ],
      log
    );
    expect(closed).toEqual(["terminal.db"]);
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0][0])).toContain("cache.db");
  });
});

describe("closeOnShutdown", () => {
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    it(`closes every store and exits 0 on ${signal}, even when a close throws`, () => {
      const proc = new EventEmitter();
      const exit = vi.fn();
      const closed: string[] = [];
      closeOnShutdown(
        [
          { name: "cache.db", close: () => closed.push("cache.db") },
          { name: "price-bars.db", close: () => { throw new Error("boom"); } },
          { name: "terminal.db", close: () => closed.push("terminal.db") },
        ],
        { proc, exit, log: () => {} }
      );
      proc.emit(signal);
      expect(closed).toEqual(["cache.db", "terminal.db"]);
      expect(exit).toHaveBeenCalledWith(0);
    });
  }
});

const countPortfolios = (database: Database.Database) =>
  (database.prepare("SELECT COUNT(*) AS n FROM portfolios").get() as { n: number }).n;

// The main database (terminal.db) in WAL mode: a clean stop must leave every row in the
// main file, so a copy of terminal.db without its -wal and -shm files is complete.
describe("shutdown of the main database", () => {
  let tmpDir: string;
  let db: (typeof import("./db.js"))["db"];

  beforeAll(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "eldorado-shutdown-test-"));
    process.env.DATA_DIR = tmpDir;
    ({ db } = await import("./db.js"));
  });

  afterAll(() => {
    if (db.open) db.close();
    rmSync(tmpDir, { recursive: true, force: true });
    delete process.env.DATA_DIR;
  });

  it("checkpoints terminal.db on SIGTERM so the main file alone holds every row", () => {
    const insert = db.prepare("INSERT INTO portfolios (user_id, name) VALUES (1, ?)");
    for (let i = 0; i < 50; i++) insert.run(`shutdown-test-${i}`);
    const expected = countPortfolios(db);
    const walFile = join(tmpDir, "terminal.db-wal");
    expect(existsSync(walFile) && statSync(walFile).size > 0).toBe(true);

    const proc = new EventEmitter();
    const exit = vi.fn();
    closeOnShutdown([{ name: "terminal.db", close: () => db.close() }], { proc, exit, log: () => {} });
    proc.emit("SIGTERM");

    expect(exit).toHaveBeenCalledWith(0);
    expect(db.open).toBe(false);
    expect(!existsSync(walFile) || statSync(walFile).size === 0).toBe(true);

    // Open a copy of the main file with no -wal or -shm beside it.
    const copyDir = mkdtempSync(join(tmpDir, "copy-"));
    const copy = join(copyDir, "terminal.db");
    copyFileSync(join(tmpDir, "terminal.db"), copy);
    const copyDb = new Database(copy, { readonly: true });
    try {
      expect(countPortfolios(copyDb)).toBe(expected);
    } finally {
      copyDb.close();
    }
  });
});
