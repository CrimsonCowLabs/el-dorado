import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { DailyValuation } from "../dailyValuationStore.js";

// The read-only get_valuation_history tool (ADR-0020, #58) against a throwaway terminal.db, the
// same tmp-DB pattern as transactionTools.test.ts: db.ts opens DATA_DIR on import.
let tmpDir: string;
let db: (typeof import("../db.js"))["db"];
let tools: typeof import("./valuationTools.js");
let main: number;
let roth: number;

const valuation = (portfolioId: number, date: string, value: number, over: Partial<DailyValuation> = {}): DailyValuation => ({
  portfolioId,
  date,
  value,
  cash: 0,
  kind: "live",
  cashApproximate: false,
  incomplete: false,
  positions: [],
  ...over,
});

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "el-dorado-valuation-tools-test-"));
  process.env.DATA_DIR = tmpDir;
  ({ db } = await import("../db.js"));
  tools = await import("./valuationTools.js");
  const { openDailyValuationStore } = await import("../dailyValuationStore.js");
  db.prepare("DELETE FROM portfolios").run();
  main = Number(db.prepare("INSERT INTO portfolios (user_id, name, account_type) VALUES (1, 'Main', 'taxable')").run().lastInsertRowid);
  roth = Number(db.prepare("INSERT INTO portfolios (user_id, name, account_type) VALUES (1, 'My Roth', 'roth_ira')").run().lastInsertRowid);
  const store = openDailyValuationStore(db);
  // Main runs all of 2026; the Roth starts in December, its first two days backfilled.
  store.save(valuation(main, "2025-12-31", 900));
  store.save(valuation(main, "2026-01-02", 1000));
  store.save(valuation(main, "2026-12-01", 1100));
  store.save(valuation(main, "2026-12-11", 1200));
  store.save(valuation(roth, "2026-12-01", 2000, { kind: "backfilled", cashApproximate: true }));
  store.save(valuation(roth, "2026-12-02", 2100, { kind: "backfilled", incomplete: true, cashApproximate: true }));
  store.save(valuation(roth, "2026-12-11", 2500));
});

afterAll(() => {
  db.close();
  rmSync(tmpDir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-14T18:00:00Z"));
});
afterEach(() => vi.useRealTimers());

const changes = () => (db.prepare("SELECT total_changes() AS n").get() as { n: number }).n;

describe("runGetValuationHistoryTool", () => {
  it("returns the balance's and each Portfolio's series over the range, with their change", async () => {
    const result = await tools.runGetValuationHistoryTool({ range: "YTD" }, { userId: 1 });
    if (!result.ok) throw new Error(result.error);
    expect(result).toMatchObject({ range: "YTD", from: "2026-01-01", to: "2026-12-14" });
    // Main alone until the Roth's first day: 1000, then 1100 + 2000, 2100 is Main-less (Main has none
    // on Dec 2, inside its span) so it is left out, then 1200 + 2500. The balance's change counts the
    // Roth's whole value, so the Roth is marked as having started in the range.
    expect(result.total).toEqual({
      start: 1000,
      end: 3700,
      change: 2700,
      changePct: 270,
      days: 3,
      approximateDays: 1,
      points: [
        { date: "2026-01-02", value: 1000 },
        { date: "2026-12-01", value: 3100, approximate: true },
        { date: "2026-12-11", value: 3700 },
      ],
    });
    expect(result.portfolios).toEqual([
      {
        id: main,
        name: "Main",
        accountType: "taxable",
        linked: false,
        startedInRange: false,
        start: 1000,
        end: 1200,
        change: 200,
        changePct: 20,
        days: 3,
        approximateDays: 0,
        points: [
          { date: "2026-01-02", value: 1000 },
          { date: "2026-12-01", value: 1100 },
          { date: "2026-12-11", value: 1200 },
        ],
      },
      {
        id: roth,
        name: "My Roth",
        accountType: "roth_ira",
        linked: false,
        startedInRange: true,
        start: 2000,
        end: 2500,
        change: 500,
        changePct: 25,
        days: 3,
        approximateDays: 2,
        points: [
          { date: "2026-12-01", value: 2000, approximate: true },
          { date: "2026-12-02", value: 2100, approximate: true },
          { date: "2026-12-11", value: 2500 },
        ],
      },
    ]);
  });

  it("lists each Account Type group's change too", async () => {
    const result = await tools.runGetValuationHistoryTool({ range: "1M" }, { userId: 1 });
    if (!result.ok) throw new Error(result.error);
    expect(result.from).toBe("2026-11-14");
    expect(result.groups.map((g) => [g.id, g.start, g.end])).toEqual([
      ["taxable", 1100, 1200],
      ["retirement", 2000, 2500],
      ["other", null, null],
    ]);
  });

  it("defaults to the year to date and refuses a range it doesn't know", async () => {
    const result = await tools.runGetValuationHistoryTool({}, { userId: 1 });
    expect(result).toMatchObject({ ok: true, range: "YTD" });
    expect(await tools.runGetValuationHistoryTool({ range: "5Y" }, { userId: 1 })).toEqual({
      ok: false,
      error: 'range must be one of 1M, 3M, YTD, 1Y, ALL (got "5Y")',
    });
  });

  it("gives a series with no change for a Portfolio with no Daily Valuation in the range", async () => {
    vi.setSystemTime(new Date("2027-03-01T18:00:00Z"));
    const result = await tools.runGetValuationHistoryTool({ range: "1M" }, { userId: 1 });
    if (!result.ok) throw new Error(result.error);
    expect(result.total).toEqual({ start: null, end: null, change: null, changePct: null, days: 0, approximateDays: 0, points: [] });
  });

  it("sees a back-dated Transaction in a stored day it is dated on or before (#109)", async () => {
    // Another User's Portfolio, so the first User's series above stay as they are.
    db.prepare("INSERT INTO users (id, username, password_hash, role, created_at, password_changed_at) VALUES (2, 'second', 'x', 'user', 'now', 'now')").run();
    const id = Number(db.prepare("INSERT INTO portfolios (user_id, name, account_type) VALUES (2, 'Brokerage', 'taxable')").run().lastInsertRowid);
    const addBuy = db.prepare("INSERT INTO transactions (user_id, portfolio_id, symbol, side, quantity, price, executed_at) VALUES (2, ?, 'AAPL', 'BUY', ?, 100, ?)");
    addBuy.run(id, 3, "2026-12-01T15:00:00Z");
    const { openDailyValuationStore } = await import("../dailyValuationStore.js");
    const aapl = { symbol: "AAPL", instrumentType: "EQUITY" as const, optionType: null, strike: null, expiration: null, price: 200, stale: false, spread: null };
    openDailyValuationStore(db).save(valuation(id, "2026-12-11", 600, { positions: [{ ...aapl, quantity: 3, value: 600 }] }));

    // Entered after the day was stored, dated before it: the day now holds 5 shares at its own close.
    addBuy.run(id, 2, "2026-12-05T15:00:00Z");
    const result = await tools.runGetValuationHistoryTool({ range: "1M" }, { userId: 2 });
    if (!result.ok) throw new Error(result.error);
    expect(result.total.points).toEqual([{ date: "2026-12-11", value: 1000 }]);
  });

  it("thins a long series to evenly spaced days, always keeping the first and last", () => {
    const series = Array.from({ length: 1000 }, (_, i) => ({ date: `d${i}`, value: i, backfilled: false }));
    const thinned = tools.summarizeSeries(series).points;
    expect(thinned).toHaveLength(tools.MAX_POINTS_PER_SERIES);
    expect(thinned[0]).toEqual({ date: "d0", value: 0 });
    expect(thinned.at(-1)).toEqual({ date: "d999", value: 999 });
  });

  it("writes nothing", async () => {
    const tables = () =>
      Object.fromEntries(
        ["portfolios", "daily_valuations", "daily_valuation_positions", "daily_valuation_runs", "pending_actions", "transactions"].map((t) => [
          t,
          db.prepare(`SELECT * FROM ${t}`).all(),
        ])
      );
    const before = tables();
    const changesBefore = changes();
    for (const range of ["1M", "3M", "YTD", "1Y", "ALL", "bogus"]) await tools.runGetValuationHistoryTool({ range }, { userId: 1 });
    expect(changes()).toBe(changesBefore);
    expect(tables()).toEqual(before);
  });
});
