import Database from "better-sqlite3";
import { beforeEach, describe, expect, it } from "vitest";
import { DAILY_VALUATION_TABLES_SQL, openDailyValuationStore, type DailyValuation, type DailyValuationStore } from "./dailyValuationStore.js";

// The Daily Valuation store (ADR-0020, #56), on a throwaway terminal.db with just the portfolios table.
let db: Database.Database;
let store: DailyValuationStore;

beforeEach(() => {
  db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  db.exec("CREATE TABLE portfolios (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, user_id INTEGER NOT NULL DEFAULT 1)");
  db.exec(DAILY_VALUATION_TABLES_SQL);
  db.prepare("INSERT INTO portfolios (name) VALUES ('Main'), ('Roth')").run();
  store = openDailyValuationStore(db, { now: () => new Date("2026-12-14T21:30:00Z") });
});

const valuation = (over: Partial<DailyValuation> = {}): DailyValuation => ({
  portfolioId: 1,
  date: "2026-12-14",
  value: 1500,
  cash: 500,
  kind: "live",
  cashApproximate: false,
  incomplete: false,
  positions: [
    { symbol: "AAPL", instrumentType: "EQUITY", optionType: null, strike: null, expiration: null, quantity: 5, price: 200, value: 1000, stale: false, spread: null },
  ],
  ...over,
});

describe("dailyValuationStore", () => {
  it("stores a Daily Valuation with its Position rows and reads it back", () => {
    expect(store.save(valuation())).toBe(true);
    expect(store.get(1, "2026-12-14")).toEqual(valuation());
    expect(store.get(2, "2026-12-14")).toBeNull();
    expect(store.valuedOn("2026-12-14")).toEqual(new Set([1]));
  });

  it("stores a Daily Valuation and its Position rows as the User's whose Portfolio it is (#61)", () => {
    db.prepare("INSERT INTO portfolios (name, user_id) VALUES ('Bea''s', 2)").run();
    store.save(valuation({ portfolioId: 3 }));
    expect(db.prepare("SELECT user_id FROM daily_valuations WHERE portfolio_id = 3").all()).toEqual([{ user_id: 2 }]);
    expect(
      db.prepare("SELECT p.user_id FROM daily_valuation_positions p JOIN daily_valuations v ON v.id = p.valuation_id WHERE v.portfolio_id = 3").all()
    ).toEqual([{ user_id: 2 }]);
  });

  it("never rewrites a live Daily Valuation", () => {
    store.save(valuation());
    expect(store.save(valuation({ value: 9999 }))).toBe(false);
    expect(store.save(valuation({ value: 9999, kind: "backfilled" }))).toBe(false);
    expect(store.get(1, "2026-12-14")?.value).toBe(1500);
  });

  it("replaces a backfilled Daily Valuation, Positions and all", () => {
    store.save(valuation({ kind: "backfilled", cashApproximate: true, value: 1 }));
    expect(store.save(valuation())).toBe(true);
    expect(store.get(1, "2026-12-14")).toEqual(valuation());
    expect(db.prepare("SELECT COUNT(*) AS n FROM daily_valuation_positions").get()).toEqual({ n: 1 });
  });

  it("deletes a Portfolio's Daily Valuations and their Positions with it", () => {
    store.save(valuation());
    store.save(valuation({ portfolioId: 2 }));
    db.prepare("DELETE FROM portfolios WHERE id = 1").run();
    expect(store.list().map((p) => p.portfolioId)).toEqual([2]);
    expect(db.prepare("SELECT COUNT(*) AS n FROM daily_valuation_positions").get()).toEqual({ n: 1 });
  });

  it("lists history in a date range, by date then Portfolio", () => {
    store.save(valuation({ date: "2026-12-10" }));
    store.save(valuation({ date: "2026-12-11", portfolioId: 2 }));
    store.save(valuation({ date: "2026-12-11" }));
    store.save(valuation({ date: "2026-12-14" }));
    const keys = (r: Parameters<DailyValuationStore["list"]>[0]) => store.list(r).map((p) => `${p.date}#${p.portfolioId}`);
    expect(keys({})).toEqual(["2026-12-10#1", "2026-12-11#1", "2026-12-11#2", "2026-12-14#1"]);
    expect(keys({ from: "2026-12-11", to: "2026-12-11" })).toEqual(["2026-12-11#1", "2026-12-11#2"]);
    expect(keys({ portfolioIds: [2] })).toEqual(["2026-12-11#2"]);
    expect(keys({ portfolioIds: [] })).toEqual([]);
  });

  it("finds an option contract's last stored price before a day", () => {
    const leg = { symbol: "SPY", instrumentType: "OPTION" as const, optionType: "PUT", strike: 500, expiration: "2027-01-15", quantity: -1, value: -120, stale: false, spread: "s1" };
    store.save(valuation({ date: "2026-12-10", positions: [{ ...leg, price: 1.1 }] }));
    store.save(valuation({ date: "2026-12-11", positions: [{ ...leg, price: 1.2 }] }));
    store.save(valuation({ date: "2026-12-14", positions: [{ ...leg, price: 1.4 }] }));
    const contract = { symbol: "SPY", optionType: "PUT", strike: 500, expiration: "2027-01-15" };
    expect(store.lastOptionPrice(1, contract, "2026-12-14")).toBe(1.2);
    expect(store.lastOptionPrice(1, { ...contract, strike: 490 }, "2026-12-14")).toBeNull();
    expect(store.lastOptionPrice(2, contract, "2026-12-14")).toBeNull();
  });

  it("records the job's attempts at a day and when it finished", () => {
    expect(store.run("2026-12-14")).toBeNull();
    expect(store.recordAttempt("2026-12-14", "2026-12-14T21:30:00.000Z")).toEqual({
      date: "2026-12-14",
      attempts: 1,
      lastAttemptAt: "2026-12-14T21:30:00.000Z",
      finishedAt: null,
    });
    store.recordAttempt("2026-12-14", "2026-12-14T22:00:00.000Z");
    store.finishRun("2026-12-14", "2026-12-14T22:00:05.000Z");
    store.finishRun("2026-12-14", "2026-12-14T23:00:00.000Z");
    expect(store.run("2026-12-14")).toEqual({
      date: "2026-12-14",
      attempts: 2,
      lastAttemptAt: "2026-12-14T22:00:00.000Z",
      finishedAt: "2026-12-14T22:00:05.000Z",
    });
  });
});
