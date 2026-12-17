import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DAILY_VALUATION_TABLES_SQL, openDailyValuationStore, type DailyValuationStore } from "./dailyValuationStore.js";
import type { TxRow } from "./routes/portfolio.js";

// Backfilled Daily Valuations (ADR-0020, #57) against a known Transaction history: the real
// calendar and fold, a real store on a throwaway DB, and faked Transactions, Cash Balances and
// closes. routes/portfolio.ts opens terminal.db on import, so it gets a throwaway data directory.
vi.mock("./routes/market.js", () => ({ getQuotesBySymbol: vi.fn(), getOptionChain: vi.fn() }));
const dataDir = mkdtempSync(join(tmpdir(), "eldorado-backfill-test-"));
process.env.DATA_DIR = dataDir;
const { backfillValuation, fillMissedValuations, missedDays, rebuildHistory, tradingDays, transactionDay } = await import("./dailyValuationBackfill.js");
type BackfillDeps = import("./dailyValuationBackfill.js").BackfillDeps;

afterAll(() => {
  rmSync(dataDir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
});

const tx = (over: Partial<TxRow> & Pick<TxRow, "symbol" | "side" | "quantity" | "price" | "executed_at">): TxRow => ({
  source: "manual",
  instrument_type: "EQUITY",
  option_type: null,
  strike: null,
  expiration: null,
  spread_id: null,
  ...over,
});
const call = { instrument_type: "OPTION", option_type: "CALL", strike: 200, expiration: "2027-01-15" } as const;

// Portfolio 1's history: 10 AAPL on Dec 1, 5 MSFT on Dec 2, 4 AAPL sold and an AAPL call bought on
// Dec 3 (late evening ET, after midnight UTC). Its Cash Balance is $1,000 today.
const history: TxRow[] = [
  tx({ symbol: "AAPL", side: "BUY", quantity: 10, price: 100, executed_at: "2026-12-01T15:00:00Z" }),
  tx({ symbol: "MSFT", side: "BUY", quantity: 5, price: 300, executed_at: "2026-12-02T15:00:00Z" }),
  tx({ symbol: "AAPL", side: "SELL", quantity: 4, price: 110, executed_at: "2026-12-03T15:00:00Z" }),
  tx({ symbol: "AAPL", side: "BUY", quantity: 1, price: 5, executed_at: "2026-12-04T03:00:00Z", ...call }),
];
const closes: Record<string, Record<string, number>> = {
  AAPL: { "2026-12-01": 100, "2026-12-02": 105, "2026-12-03": 110, "2026-12-04": 120 },
  MSFT: { "2026-12-02": 300, "2026-12-03": 310, "2026-12-04": 290 },
};

let db: Database.Database;
let store: DailyValuationStore;
let deps: BackfillDeps;
let transactions: Record<number, TxRow[]>;
let closesAskedFrom: string[];

beforeEach(() => {
  db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  db.exec("CREATE TABLE portfolios (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, user_id INTEGER NOT NULL DEFAULT 1)");
  db.exec(DAILY_VALUATION_TABLES_SQL);
  db.prepare("INSERT INTO portfolios (name) VALUES ('Main'), ('Linked'), ('Empty')").run();
  store = openDailyValuationStore(db);
  transactions = { 1: history, 2: [tx({ symbol: "AAPL", side: "BUY", quantity: 1, price: 100, executed_at: "2026-12-01T15:00:00Z", source: "broker" })], 3: [] };
  closesAskedFrom = [];
  deps = {
    store,
    portfolioIds: () => [1, 2, 3],
    isLinked: (id) => id === 2,
    transactions: (id) => transactions[id] ?? [],
    cashBalance: (id) => (id in transactions ? 1000 : null),
    dailyCloses: async (symbols, from) => {
      closesAskedFrom.push(from);
      return new Map(symbols.filter((s) => closes[s]).map((s) => [s, new Map(Object.entries(closes[s]))]));
    },
  };
});

describe("transactionDay", () => {
  it("dates an instant on the ET wall clock and anything else by its own date", () => {
    expect(transactionDay("2026-12-01T15:00:00Z")).toBe("2026-12-01");
    expect(transactionDay("2026-12-02T03:00:00.000Z")).toBe("2026-12-01");
    expect(transactionDay("2026-12-02T01:00:00-05:00")).toBe("2026-12-02");
    expect(transactionDay("2026-12-01")).toBe("2026-12-01");
    expect(transactionDay("2026-12-01T21:30")).toBe("2026-12-01");
  });
});

describe("tradingDays", () => {
  it("lists the trading days between two dates, both inclusive, skipping weekends and holidays", () => {
    expect(tradingDays("2026-11-25", "2026-12-01")).toEqual(["2026-11-25", "2026-11-27", "2026-11-30", "2026-12-01"]);
    expect(tradingDays("2026-12-05", "2026-12-06")).toEqual([]);
  });
});

describe("backfillValuation", () => {
  const prices = (over: Partial<import("./dailyValuationBackfill.js").BackfillPrices> = {}) => ({
    close: (s: string) => ({ AAPL: 120, MSFT: 290 })[s] ?? null,
    storedOptionPrice: () => null,
    ...over,
  });
  const aapl = { symbol: "AAPL", instrumentType: "EQUITY", optionType: null, strike: null, expiration: null, quantity: 6, avgCost: 100, realizedPnl: 40, multiplier: 1 };
  const option = { ...aapl, instrumentType: "OPTION", optionType: "CALL", strike: 200, expiration: "2027-01-15", quantity: 1, avgCost: 5, realizedPnl: 0, multiplier: 100 };
  const spread = {
    spreadId: "spread-1",
    symbol: "SPY",
    instrumentType: "CREDIT_SPREAD" as const,
    optionType: "PUT",
    expiration: "2027-01-15",
    shortStrike: 500,
    longStrike: 495,
    quantity: 2,
    shortQuantity: 2,
    longQuantity: 2,
    netCredit: 200,
    maxRisk: 800,
    realizedPnl: 0,
    multiplier: 100,
  };

  it("values stocks at the day's close and leaves out an option with no stored price, flagging the row incomplete", () => {
    const result = backfillValuation("2026-12-04", { positions: [aapl, option], cash: 1000 }, prices());
    expect(result).toMatchObject({ ok: true, value: 6 * 120 + 1000, cash: 1000, incomplete: true });
    expect(result.ok && result.positions.map((p) => p.symbol + p.instrumentType)).toEqual(["AAPLEQUITY"]);
  });

  it("values an option at its stored price, stale, and a Credit Spread only when both Legs have one", () => {
    const stored = (_s: string, _e: string | null, _t: string | null, strike: number) => ({ 200: 6, 500: 3 })[strike] ?? null;
    const result = backfillValuation("2026-12-04", { positions: [aapl, option, spread], cash: 1000 }, prices({ storedOptionPrice: stored }));
    expect(result).toMatchObject({ ok: true, value: 720 + 600 + 1000, incomplete: true });
    expect(result.ok && result.positions.find((p) => p.instrumentType === "OPTION")).toMatchObject({ price: 6, stale: true, value: 600 });

    const both = (_s: string, _e: string | null, _t: string | null, strike: number) => ({ 200: 6, 500: 3, 495: 1 })[strike] ?? null;
    const whole = backfillValuation("2026-12-04", { positions: [aapl, option, spread], cash: 1000 }, prices({ storedOptionPrice: both }));
    // The spread costs (3 - 1) × 100 × 2 = $400 to close.
    expect(whole).toMatchObject({ ok: true, value: 720 + 600 - 400 + 1000, incomplete: false });
  });

  it("needs no price for a Position already closed out, and can't value a day with no close for a stock held", () => {
    const closed = { ...aapl, symbol: "GONE", quantity: 0 };
    expect(backfillValuation("2026-12-04", { positions: [closed], cash: 50 }, prices())).toMatchObject({ ok: true, value: 50, positions: [] });
    expect(backfillValuation("2026-12-04", { positions: [{ ...aapl, symbol: "NOPE" }], cash: 50 }, prices())).toEqual({ ok: false, problem: "no close for NOPE" });
  });
});

describe("rebuildHistory", () => {
  it("backfills every trading day from the first Transaction to yesterday, from the Positions held at each day's end", async () => {
    const result = await rebuildHistory(1, "2026-12-07", deps);
    expect(result).toEqual({ stored: ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"], skipped: [] });
    expect(closesAskedFrom).toEqual(["2026-12-01"]);
    expect(store.list().map(({ date, value, cash, kind, cashApproximate, incomplete }) => ({ date, value, cash, kind, cashApproximate, incomplete }))).toEqual([
      { date: "2026-12-01", value: 10 * 100 + 1000, cash: 1000, kind: "backfilled", cashApproximate: true, incomplete: false },
      { date: "2026-12-02", value: 10 * 105 + 5 * 300 + 1000, cash: 1000, kind: "backfilled", cashApproximate: true, incomplete: false },
      // The call bought late on Dec 3 (ET) has no stored price, so it is left out.
      { date: "2026-12-03", value: 6 * 110 + 5 * 310 + 1000, cash: 1000, kind: "backfilled", cashApproximate: true, incomplete: true },
      { date: "2026-12-04", value: 6 * 120 + 5 * 290 + 1000, cash: 1000, kind: "backfilled", cashApproximate: true, incomplete: true },
    ]);
    expect(store.get(1, "2026-12-02")?.positions.map((p) => [p.symbol, p.quantity, p.price, p.value])).toEqual([
      ["AAPL", 10, 105, 1050],
      ["MSFT", 5, 300, 1500],
    ]);
  });

  it("replaces backfilled rows, never a live one, and prices an option from the live row before", async () => {
    const live = {
      portfolioId: 1,
      date: "2026-12-03",
      value: 9999,
      cash: 1000,
      kind: "live" as const,
      cashApproximate: false,
      incomplete: false,
      positions: [{ symbol: "AAPL", instrumentType: "OPTION" as const, optionType: "CALL", strike: 200, expiration: "2027-01-15", quantity: 1, price: 6, value: 600, stale: false, spread: null }],
    };
    store.save(live);
    store.save({ ...live, date: "2026-12-02", kind: "backfilled", value: 1, positions: [] });

    const result = await rebuildHistory(1, "2026-12-07", deps);
    expect(result).toEqual({ stored: ["2026-12-01", "2026-12-02", "2026-12-04"], skipped: [] });
    expect(store.get(1, "2026-12-03")).toEqual(live);
    expect(store.get(1, "2026-12-02")?.value).toBe(3550);
    expect(store.get(1, "2026-12-04")).toMatchObject({ value: 6 * 120 + 5 * 290 + 600 + 1000, incomplete: false });
    expect(store.get(1, "2026-12-04")?.positions.find((p) => p.instrumentType === "OPTION")).toMatchObject({ price: 6, stale: true });
  });

  it("leaves a day with no close for a stock held without a row, and refuses a Linked or missing Portfolio", async () => {
    delete closes.MSFT["2026-12-03"];
    try {
      const result = await rebuildHistory(1, "2026-12-07", deps);
      expect(result).toMatchObject({ skipped: [{ date: "2026-12-03", problem: "no close for MSFT" }] });
      expect(store.get(1, "2026-12-03")).toBeNull();
    } finally {
      closes.MSFT["2026-12-03"] = 310;
    }
    expect(await rebuildHistory(2, "2026-12-07", deps)).toBe("linked");
    expect(await rebuildHistory(9, "2026-12-07", deps)).toBe("not found");
    expect(await rebuildHistory(3, "2026-12-07", deps)).toEqual({ stored: [], skipped: [] });
  });

  it("values an option held past its expiration at its intrinsic value from the underlying's close (#107)", async () => {
    transactions[3] = [tx({ symbol: "TSLA", side: "BUY", quantity: 1, price: 4, executed_at: "2026-12-01T15:00:00Z", instrument_type: "OPTION", option_type: "CALL", strike: 300, expiration: "2026-12-02" })];
    closes.TSLA = { "2026-12-03": 310, "2026-12-04": 290 };
    try {
      await rebuildHistory(3, "2026-12-07", deps);
    } finally {
      delete closes.TSLA;
    }
    // Unexpired, with no stored price, it is left out; once expired it is worth max(0, close − 300) × 100.
    expect(store.list({ portfolioIds: [3] }).map(({ date, value, incomplete }) => [date, value, incomplete])).toEqual([
      ["2026-12-01", 1000, true],
      ["2026-12-02", 1000, true],
      ["2026-12-03", 2000, false],
      ["2026-12-04", 1000, false],
    ]);
    expect(store.get(3, "2026-12-03")?.positions).toMatchObject([{ symbol: "TSLA", price: 10, value: 1000, stale: false }]);
  });

  it("holds a Credit Spread until the day of its Spread Close (ADR-0022), and not after", async () => {
    const put = { instrument_type: "OPTION", option_type: "PUT", expiration: "2027-01-15", spread_id: "spread-1", quantity: 2, executed_at: "2026-12-01T15:00:00Z" } as const;
    transactions[3] = [tx({ ...put, symbol: "NVDA", side: "SELL", strike: 170, price: 4 }), tx({ ...put, symbol: "NVDA", side: "BUY", strike: 160, price: 1.5 })];
    deps.spreadCloses = (id) => (id === 3 ? [{ spread_id: "spread-1", quantity: 2, price: 0.9, executed_at: "2026-12-03T15:00:00Z" }] : []);

    await rebuildHistory(3, "2026-12-07", deps);

    // No stored price for either Leg: the open spread leaves a day incomplete; once closed it needs none.
    expect(store.list({ portfolioIds: [3] }).map(({ date, incomplete }) => [date, incomplete])).toEqual([
      ["2026-12-01", true],
      ["2026-12-02", true],
      ["2026-12-03", false],
      ["2026-12-04", false],
    ]);
  });
});

describe("missed days at start-up", () => {
  it("are the trading days since the job first ran, before today, that it never finished", () => {
    expect(missedDays(store, "2026-12-07")).toEqual([]);
    store.recordAttempt("2026-11-30", "2026-11-30T21:30:00Z");
    store.recordAttempt("2026-12-02", "2026-12-02T21:30:00Z");
    store.finishRun("2026-12-02", "2026-12-02T21:31:00Z");
    // Dec 3 was tried, but the server went down before the job finished it.
    store.recordAttempt("2026-12-03", "2026-12-03T21:30:00Z");
    expect(missedDays(store, "2026-12-07")).toEqual(["2026-12-01", "2026-12-03", "2026-12-04"]);
  });

  it("are backfilled for manual Portfolios only, from when each existed, keeping what is already stored", async () => {
    store.recordAttempt("2026-11-30", "2026-11-30T21:30:00Z");
    store.recordAttempt("2026-12-02", "2026-12-02T21:30:00Z");
    store.finishRun("2026-12-02", "2026-12-02T21:31:00Z");
    const live = { portfolioId: 1, date: "2026-12-02", value: 3550, cash: 1000, kind: "live" as const, cashApproximate: false, incomplete: false, positions: [] };
    store.save(live);
    store.save({ ...live, date: "2026-12-04", kind: "backfilled", value: 1 });
    // Portfolio 3 has no Transactions, but a Daily Valuation of its cash since Dec 2.
    store.save({ ...live, portfolioId: 3, value: 1000 });

    const results = await fillMissedValuations(deps, { now: new Date("2026-12-07T15:00:00Z") });
    expect(results.get(1)).toEqual({ stored: ["2026-12-01", "2026-12-03"], skipped: [] });
    expect(results.get(3)).toEqual({ stored: ["2026-12-03", "2026-12-04"], skipped: [] });
    expect(results.has(2)).toBe(false);
    expect(store.list({ portfolioIds: [2] })).toEqual([]);
    expect(store.get(1, "2026-12-04")?.value).toBe(1);
    expect(store.get(3, "2026-12-03")).toMatchObject({ value: 1000, kind: "backfilled", cashApproximate: true });
  });
});
