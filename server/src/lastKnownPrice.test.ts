import Database from "better-sqlite3";
import { beforeEach, describe, expect, it } from "vitest";
import { DAILY_VALUATION_TABLES_SQL, openDailyValuationStore, type DailyValuationStore } from "./dailyValuationStore.js";
import { lastKnownPrice } from "./lastKnownPrice.js";

// The last known price of a stock or fund in a Portfolio on a day (#111): its latest imported
// price on or before the day, else its price in the Portfolio's latest Daily Valuation on or
// before the day. On a throwaway database with just the portfolios and Daily Valuation tables.
let store: DailyValuationStore;

beforeEach(() => {
  const db = new Database(":memory:");
  db.exec("CREATE TABLE portfolios (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, user_id INTEGER NOT NULL DEFAULT 1)");
  db.exec(DAILY_VALUATION_TABLES_SQL);
  db.prepare("INSERT INTO portfolios (name) VALUES ('IRA'), ('Main')").run();
  store = openDailyValuationStore(db);
});

const valued = (portfolioId: number, date: string, price: number) =>
  store.save({
    portfolioId,
    date,
    value: price * 10,
    cash: 0,
    kind: "live",
    cashApproximate: false,
    incomplete: false,
    positions: [{ symbol: "QZFUX", instrumentType: "EQUITY", optionType: null, strike: null, expiration: null, quantity: 10, price, value: price * 10, stale: false, spread: null }],
  });

/** Imported prices of QZFUX in Portfolio 1, by file date: the latest on or before the day asked. */
const imports = (byDate: Record<string, number>) => ({
  importedPrice: (portfolioId: number, symbol: string, onOrBefore: string) => {
    if (portfolioId !== 1 || symbol !== "QZFUX") return null;
    const dates = Object.keys(byDate).filter((d) => d <= onOrBefore).sort();
    return dates.length === 0 ? null : byDate[dates[dates.length - 1]];
  },
});

describe("lastKnownPrice", () => {
  it("is the latest imported price on or before the day, the day itself included, before any Daily Valuation", () => {
    valued(1, "2026-12-15", 44);
    const sources = { ...imports({ "2026-12-14": 45, "2026-12-15": 46, "2026-12-16": 47 }), store };
    expect(lastKnownPrice(sources, 1, "QZFUX", "2026-12-15")).toBe(46);
    expect(lastKnownPrice(sources, 1, "QZFUX", "2026-12-14")).toBe(45);
  });

  it("is else the price in the Portfolio's latest Daily Valuation on or before the day, the day itself included", () => {
    valued(1, "2026-12-14", 43);
    valued(1, "2026-12-15", 44);
    valued(1, "2026-12-16", 48);
    valued(2, "2026-12-15", 99);
    const sources = { ...imports({}), store };
    expect(lastKnownPrice(sources, 1, "QZFUX", "2026-12-15")).toBe(44);
    expect(lastKnownPrice(sources, 1, "QZFUX", "2026-12-17")).toBe(48);
  });

  it("is null with no import or Daily Valuation on or before the day", () => {
    valued(1, "2026-12-16", 48);
    const sources = { ...imports({ "2026-12-16": 47 }), store };
    expect(lastKnownPrice(sources, 1, "QZFUX", "2026-12-15")).toBeNull();
    expect(lastKnownPrice(sources, 1, "QZXA", "2026-12-17")).toBeNull();
  });
});
