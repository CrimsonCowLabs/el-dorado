import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DAILY_VALUATION_TABLES_SQL, openDailyValuationStore, type DailyValuationStore } from "./dailyValuationStore.js";
import {
  DAILY_VALUATION_MAX_ATTEMPTS,
  MARKET_CALENDAR,
  dailyValuationDue,
  runDailyValuation,
  tickDailyValuation,
  type DailyValuationDeps,
  type ValuationCalendar,
} from "./dailyValuationJob.js";
import type { SingleLegPosition } from "./positions.js";

// The end-of-day Daily Valuation job (ADR-0020, #56), with a fake clock and calendar, a real store
// on a throwaway DB, and fake Portfolios, Broker and market.

/** A fake calendar: `tradingDays` close at 16:00 ET, or 13:00 for `earlyCloses`; the clock is UTC read as ET. */
function fakeCalendar({ tradingDays, earlyCloses = [] }: { tradingDays: string[]; earlyCloses?: string[] }): ValuationCalendar {
  const clock = (now: Date) => ({ date: now.toISOString().slice(0, 10), minutes: now.getUTCHours() * 60 + now.getUTCMinutes() });
  return {
    etClock: clock,
    coreHours: (now) => {
      const { date } = clock(now);
      if (!tradingDays.includes(date)) return null;
      return { open: 570, close: earlyCloses.includes(date) ? 780 : 960 };
    },
  };
}
const at = (iso: string) => new Date(`${iso}:00Z`);
const calendar = fakeCalendar({ tradingDays: ["2026-11-25", "2026-11-27", "2026-11-30"], earlyCloses: ["2026-11-27"] });

describe("dailyValuationDue", () => {
  const never = () => null;

  it("is due at 16:30 on a trading day, not before", () => {
    expect(dailyValuationDue(at("2026-11-25T16:29"), never, calendar)).toBeNull();
    expect(dailyValuationDue(at("2026-11-25T16:30"), never, calendar)).toBe("2026-11-25");
    expect(dailyValuationDue(at("2026-11-25T23:59"), never, calendar)).toBe("2026-11-25");
  });

  it("is due 30 minutes after an early close", () => {
    expect(dailyValuationDue(at("2026-11-27T13:29"), never, calendar)).toBeNull();
    expect(dailyValuationDue(at("2026-11-27T13:30"), never, calendar)).toBe("2026-11-27");
  });

  it("is never due on a day the market doesn't trade", () => {
    expect(dailyValuationDue(at("2026-11-26T17:00"), never, calendar)).toBeNull(); // a holiday
    expect(dailyValuationDue(at("2026-11-28T17:00"), never, calendar)).toBeNull(); // a Saturday
  });

  it("isn't due again once the day has run and finished", () => {
    const run = { date: "2026-11-25", attempts: 1, lastAttemptAt: "2026-11-25T16:30:00.000Z", finishedAt: "2026-11-25T16:31:00.000Z" };
    expect(dailyValuationDue(at("2026-11-25T18:00"), () => run, calendar)).toBeNull();
  });

  it("is due again 30 minutes after an unfinished try, while tries are left", () => {
    const run = { date: "2026-11-25", attempts: 1, lastAttemptAt: "2026-11-25T16:30:00.000Z", finishedAt: null };
    expect(dailyValuationDue(at("2026-11-25T16:59"), () => run, calendar)).toBeNull();
    expect(dailyValuationDue(at("2026-11-25T17:00"), () => run, calendar)).toBe("2026-11-25");
    const spent = { ...run, attempts: DAILY_VALUATION_MAX_ATTEMPTS };
    expect(dailyValuationDue(at("2026-11-25T20:00"), () => spent, calendar)).toBeNull();
  });

  it("follows the real market calendar's hours, early closes included", () => {
    // 2026-11-27, the day after Thanksgiving, closes at 13:00 ET (18:00 UTC); 2026-11-26 is a holiday.
    expect(dailyValuationDue(new Date("2026-11-27T18:29:00Z"), never, MARKET_CALENDAR)).toBeNull();
    expect(dailyValuationDue(new Date("2026-11-27T18:30:00Z"), never, MARKET_CALENDAR)).toBe("2026-11-27");
    expect(dailyValuationDue(new Date("2026-11-26T22:00:00Z"), never, MARKET_CALENDAR)).toBeNull();
    // A full day closes at 16:00 ET, 21:00 UTC in winter.
    expect(dailyValuationDue(new Date("2026-12-14T21:29:00Z"), never, MARKET_CALENDAR)).toBeNull();
    expect(dailyValuationDue(new Date("2026-12-14T21:30:00Z"), never, MARKET_CALENDAR)).toBe("2026-12-14");
  });
});

const stock = (symbol: string, quantity: number): SingleLegPosition => ({
  symbol,
  instrumentType: "EQUITY",
  optionType: null,
  strike: null,
  expiration: null,
  quantity,
  avgCost: 1,
  realizedPnl: 0,
  multiplier: 1,
});

let db: Database.Database;
let store: DailyValuationStore;
let brokerUp: boolean;
let closes: Record<string, number>;
let refreshed: string[][];
let imported: Record<string, number>;
let funds: Set<string>;
let settled: Array<{ date: string; closes: ReadonlyMap<string, number> }>;
let deps: DailyValuationDeps;

afterEach(() => vi.restoreAllMocks());
beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  db.exec("CREATE TABLE portfolios (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, user_id INTEGER NOT NULL DEFAULT 1)");
  db.exec(DAILY_VALUATION_TABLES_SQL);
  db.prepare("INSERT INTO portfolios (name) VALUES ('Main'), ('Linked')").run();
  store = openDailyValuationStore(db);
  brokerUp = true;
  closes = { AAPL: 200, MSFT: 400 };
  refreshed = [];
  imported = {};
  funds = new Set(["FXAIX", "QZFUX"]);
  settled = [];
  const holdings: Record<number, { positions: SingleLegPosition[]; cash: number }> = {
    1: { positions: [stock("AAPL", 2)], cash: 100 },
    2: { positions: [stock("MSFT", 1)], cash: 50 },
  };
  deps = {
    store,
    portfolioIds: () => [1, 2],
    // Portfolio 2 is Linked: its sync reaches its Broker only while that is up.
    syncFromBroker: async (id) => id !== 2 || brokerUp,
    holdings: (id) => holdings[id] ?? null,
    watchlist: () => ["nvda", "AAPL"],
    refreshDailyCloses: async (symbols) => {
      refreshed.push(symbols);
      return new Map(symbols.filter((s) => s in closes).map((s) => [s, closes[s]]));
    },
    optionQuotes: async () => () => null,
    importedPrice: (id, symbol, onOrBefore) => (id === 1 && onOrBefore === "2026-11-27" ? (imported[symbol] ?? null) : null),
    isMutualFund: async (symbol) => funds.has(symbol),
    settleExpirations: async (date, dayCloses) => void settled.push({ date, closes: dayCloses }),
  };
});

describe("runDailyValuation", () => {
  it("settles expired options (ADR-0025) from the day's fresh closes before valuing, so the day's row already reflects them", async () => {
    const expiring: SingleLegPosition = {
      symbol: "AAPL", instrumentType: "OPTION", optionType: "CALL", strike: 300, expiration: "2026-11-25", quantity: 1, avgCost: 2, realizedPnl: 0, multiplier: 100,
    };
    let positions: SingleLegPosition[] = [stock("AAPL", 2), expiring];
    deps.holdings = (id) => (id === 1 ? { positions, cash: 100 } : null);
    // The ledger write takes the worthless call out of what Portfolio 1 holds.
    deps.settleExpirations = async (date, dayCloses) => {
      settled.push({ date, closes: dayCloses });
      positions = [stock("AAPL", 2), { ...expiring, quantity: 0, realizedPnl: -200 }];
    };
    const result = await runDailyValuation("2026-11-25", deps);
    expect(settled).toEqual([{ date: "2026-11-25", closes: new Map([["AAPL", 200]]) }]);
    expect(result).toEqual({ valued: [1], failed: [] });
    expect(store.get(1, "2026-11-25")).toMatchObject({ value: 500 });
    expect(store.get(1, "2026-11-25")?.positions.map((p) => p.instrumentType)).toEqual(["EQUITY"]);
  });

  it("values every Portfolio even when settling expired options fails", async () => {
    deps.settleExpirations = async () => {
      throw new Error("db locked");
    };
    expect(await runDailyValuation("2026-11-25", deps)).toEqual({ valued: [1, 2], failed: [] });
  });

  it("refreshes daily Price Bars for every held and watched symbol, then stores a live Daily Valuation of every Portfolio", async () => {
    const result = await runDailyValuation("2026-11-25", deps);
    expect(refreshed).toEqual([["AAPL", "MSFT", "NVDA"]]);
    expect(result).toEqual({ valued: [1, 2], failed: [] });
    expect(store.list().map((v) => [v.portfolioId, v.value, v.cash, v.kind])).toEqual([
      [1, 500, 100, "live"],
      [2, 450, 50, "live"],
    ]);
    expect(store.get(1, "2026-11-25")?.positions).toEqual([
      { symbol: "AAPL", instrumentType: "EQUITY", optionType: null, strike: null, expiration: null, quantity: 2, price: 200, value: 400, stale: false, spread: null },
    ]);
  });

  it("leaves a Portfolio whose Broker can't be reached, or with a holding that has no price, without a row", async () => {
    brokerUp = false;
    delete closes.AAPL;
    const result = await runDailyValuation("2026-11-25", deps);
    expect(result).toEqual({
      valued: [],
      failed: [
        { portfolioId: 2, problem: "its Broker couldn't be reached" },
        { portfolioId: 1, problem: "no close for AAPL" },
      ],
    });
    expect(store.list()).toEqual([]);
  });

  it("values a Portfolio holding closed Positions with no price, leaving them out of its Daily Valuation (#105)", async () => {
    const closedOption: SingleLegPosition = {
      symbol: "TSLA",
      instrumentType: "OPTION",
      optionType: "CALL",
      strike: 300,
      expiration: "2026-11-20",
      quantity: 0,
      avgCost: 5,
      realizedPnl: 250,
      multiplier: 100,
    };
    deps.holdings = (id) => (id === 1 ? { positions: [stock("AAPL", 2), closedOption, { ...stock("GME", 0), realizedPnl: -40 }], cash: 100 } : null);
    const result = await runDailyValuation("2026-11-25", deps);
    expect(result).toEqual({ valued: [1], failed: [] });
    expect(store.get(1, "2026-11-25")).toMatchObject({ value: 500, cash: 100 });
    expect(store.get(1, "2026-11-25")?.positions.map((p) => p.symbol)).toEqual(["AAPL"]);
  });

  it("values an option held past its expiration at its intrinsic value from the underlying's close (#107)", async () => {
    const expiredCall: SingleLegPosition = {
      symbol: "TSLA",
      instrumentType: "OPTION",
      optionType: "CALL",
      strike: 300,
      expiration: "2026-11-20",
      quantity: 1,
      avgCost: 5,
      realizedPnl: 0,
      multiplier: 100,
    };
    closes.TSLA = 312;
    deps.holdings = (id) => (id === 1 ? { positions: [expiredCall], cash: 100 } : null);
    const result = await runDailyValuation("2026-11-25", deps);
    expect(result).toEqual({ valued: [1], failed: [] });
    expect(refreshed[0]).toContain("TSLA");
    expect(store.get(1, "2026-11-25")).toMatchObject({ value: 1300, positions: [{ symbol: "TSLA", price: 12, value: 1200, stale: false }] });
  });

  it("values only the Portfolios not yet valued that day, refreshing the watchlist again", async () => {
    brokerUp = false;
    await runDailyValuation("2026-11-25", deps);
    brokerUp = true;
    const result = await runDailyValuation("2026-11-25", deps);
    expect(result).toEqual({ valued: [2], failed: [] });
    expect(refreshed[1]).toEqual(["MSFT", "NVDA", "AAPL"]);
  });
});

describe("tickDailyValuation", () => {
  const tick = (iso: string) => tickDailyValuation(deps, { now: at(iso), calendar });

  it("runs once per trading day, across restarts", async () => {
    expect(await tick("2026-11-25T16:00")).toBeNull();
    expect(await tick("2026-11-25T16:30")).toMatchObject({ date: "2026-11-25", result: { valued: [1, 2] } });
    expect(await tick("2026-11-25T16:31")).toBeNull();
    // A restart is a new store on the same terminal.db: it knows the day ran.
    deps.store = openDailyValuationStore(db);
    expect(await tick("2026-11-25T21:00")).toBeNull();
    expect(await tick("2026-11-26T17:00")).toBeNull();
    expect(await tick("2026-11-27T13:30")).toMatchObject({ date: "2026-11-27" });
    expect(store.list().map((v) => v.date)).toEqual(["2026-11-25", "2026-11-25", "2026-11-27", "2026-11-27"]);
  });

  it("retries a Portfolio it couldn't value that evening, then leaves the day without it", async () => {
    brokerUp = false;
    await tick("2026-11-25T16:30");
    expect(await tick("2026-11-25T16:45")).toBeNull();
    for (const time of ["17:00", "17:30", "18:00"]) {
      expect(await tick(`2026-11-25T${time}`)).toMatchObject({ result: { valued: [], failed: [{ portfolioId: 2 }] } });
    }
    expect(store.run("2026-11-25")).toMatchObject({ attempts: DAILY_VALUATION_MAX_ATTEMPTS, finishedAt: expect.any(String) });
    brokerUp = true;
    expect(await tick("2026-11-25T19:00")).toBeNull();
    expect(store.valuedOn("2026-11-25")).toEqual(new Set([1]));
  });

  it("stops retrying once every Portfolio is valued", async () => {
    brokerUp = false;
    await tick("2026-11-25T16:30");
    brokerUp = true;
    expect(await tick("2026-11-25T17:00")).toMatchObject({ result: { valued: [2], failed: [] } });
    expect(store.run("2026-11-25")).toMatchObject({ attempts: 2, finishedAt: expect.any(String) });
    expect(await tick("2026-11-25T17:30")).toBeNull();
  });

  // #102: a mutual fund's NAV posts after the close, maybe after every try. With none by the last
  // one, the fund is valued at its price in the Portfolio's last Daily Valuation, stale.
  it("values a mutual fund with no close by the last try at its last Daily Valuation's price, stale", async () => {
    deps.holdings = (id) => (id === 1 ? { positions: [stock("AAPL", 2), stock("FXAIX", 10)], cash: 100 } : null);
    closes.FXAIX = 230;
    await tick("2026-11-25T16:30");
    delete closes.FXAIX;
    // 2026-11-27 closes early: tries at 13:30, 14:00 and 14:30, then the last at 15:00.
    for (const time of ["13:30", "14:00", "14:30"]) {
      expect(await tick(`2026-11-27T${time}`)).toMatchObject({ result: { valued: [], failed: [{ problem: "no close for FXAIX" }] } });
    }
    expect(await tick("2026-11-27T15:00")).toMatchObject({ result: { valued: [1], failed: [] } });
    expect(store.get(1, "2026-11-27")).toMatchObject({
      value: 100 + 400 + 2300,
      positions: [
        { symbol: "AAPL", price: 200, stale: false },
        { symbol: "FXAIX", price: 230, value: 2300, stale: true },
      ],
    });
  });

  // #103: a Positions Import's latest price for the fund goes ahead of the last Daily Valuation's.
  it("prefers a mutual fund's latest imported price, stale, to its last Daily Valuation's on the last try", async () => {
    deps.holdings = (id) => (id === 1 ? { positions: [stock("FXAIX", 10), stock("QZFUX", 2)], cash: 0 } : null);
    closes.FXAIX = 230;
    await tick("2026-11-25T16:30");
    delete closes.FXAIX;
    imported = { QZFUX: 45.1, FXAIX: 231.5 };
    for (const time of ["13:30", "14:00", "14:30", "15:00"]) await tick(`2026-11-27T${time}`);
    expect(store.get(1, "2026-11-27")?.positions).toMatchObject([
      { symbol: "FXAIX", price: 231.5, stale: true },
      { symbol: "QZFUX", price: 45.1, value: 90.2, stale: true },
    ]);
  });

  // Only a mutual fund's NAV is expected late: a stock or ETF with no close by the last try leaves
  // its Portfolio out that day, whatever earlier or imported price it has.
  it("leaves a Portfolio out on the last try when a stock has no close, even with an earlier or imported price", async () => {
    await tick("2026-11-25T16:30");
    delete closes.AAPL;
    imported = { AAPL: 201 };
    for (const time of ["13:30", "14:00", "14:30"]) await tick(`2026-11-27T${time}`);
    expect(await tick("2026-11-27T15:00")).toMatchObject({ result: { valued: [], failed: [{ portfolioId: 1, problem: "no close for AAPL" }] } });
    expect(store.valuedOn("2026-11-27")).toEqual(new Set([2]));
  });

  it("doesn't fall back for a holding whose asset class can't be found", async () => {
    deps.holdings = (id) => (id === 1 ? { positions: [stock("FXAIX", 10)], cash: 0 } : id === 2 ? { positions: [stock("MSFT", 1)], cash: 50 } : null);
    closes.FXAIX = 230;
    await tick("2026-11-25T16:30");
    delete closes.FXAIX;
    imported = { FXAIX: 231.5 };
    deps.isMutualFund = async () => {
      throw new Error("lookup down");
    };
    for (const time of ["13:30", "14:00", "14:30"]) await tick(`2026-11-27T${time}`);
    expect(await tick("2026-11-27T15:00")).toMatchObject({ result: { valued: [], failed: [{ portfolioId: 1, problem: "no close for FXAIX" }] } });
    expect(store.valuedOn("2026-11-27")).toEqual(new Set([2]));
  });

  it("still leaves a mutual fund with no close and no earlier Daily Valuation out on the last try", async () => {
    deps.holdings = (id) => (id === 1 ? { positions: [stock("FXAIX", 10)], cash: 100 } : null);
    for (const time of ["16:30", "17:00", "17:30", "18:00"]) await tick(`2026-11-25T${time}`);
    expect(store.run("2026-11-25")).toMatchObject({ attempts: DAILY_VALUATION_MAX_ATTEMPTS, finishedAt: expect.any(String) });
    expect(store.valuedOn("2026-11-25")).toEqual(new Set());
  });

  it("never throws, and tries again later when a run fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    deps.refreshDailyCloses = async () => {
      throw new Error("market down");
    };
    expect(await tick("2026-11-25T16:30")).toEqual({ date: "2026-11-25", result: null });
    expect(store.run("2026-11-25")).toMatchObject({ attempts: 1, finishedAt: null });
    expect(error).toHaveBeenCalled();
  });
});
