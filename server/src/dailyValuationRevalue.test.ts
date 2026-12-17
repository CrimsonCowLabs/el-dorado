import Database from "better-sqlite3";
import { beforeEach, describe, expect, it } from "vitest";
import { DAILY_VALUATION_TABLES_SQL, openDailyValuationStore, type DailyValuation, type DailyValuationStore, type ValuedPosition } from "./dailyValuationStore.js";
import { settleLedgerChanges, type RevalueDeps } from "./dailyValuationRevalue.js";
import type { TxRow } from "./positionsFold.js";

// Re-valuing stored Daily Valuations after a back-dated ledger change (ADR-0020, amended; #106):
// a real store on a throwaway DB, faked Transactions and closes, through settleLedgerChanges.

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

const row = (over: Partial<ValuedPosition> & Pick<ValuedPosition, "symbol" | "quantity" | "price">): ValuedPosition => ({
  instrumentType: "EQUITY",
  optionType: null,
  strike: null,
  expiration: null,
  value: over.price * over.quantity * (over.instrumentType === "OPTION" ? 100 : 1),
  stale: false,
  spread: null,
  ...over,
});
const day = (date: string, positions: ValuedPosition[], over: Partial<DailyValuation> = {}): DailyValuation => ({
  portfolioId: 1,
  date,
  value: positions.reduce((s, p) => s + p.value, 0) + 1000,
  cash: 1000,
  kind: "live",
  cashApproximate: false,
  incomplete: false,
  positions,
  ...over,
});

const aaplBuy = tx({ symbol: "AAPL", side: "BUY", quantity: 10, price: 100, executed_at: "2026-12-01T15:00:00Z" });

let db: Database.Database;
let store: DailyValuationStore;
let deps: RevalueDeps;
let transactions: TxRow[];
let closes: Record<string, Record<string, number>>;

/** Queues a ledger change on `executedAt`, as the triggers on `transactions` do. */
const changed = (executedAt: string) =>
  db.prepare("INSERT INTO daily_valuation_ledger_changes (portfolio_id, executed_at, user_id) VALUES (1, ?, 1)").run(executedAt);

beforeEach(() => {
  db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  db.exec("CREATE TABLE portfolios (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, user_id INTEGER NOT NULL DEFAULT 1)");
  db.exec(DAILY_VALUATION_TABLES_SQL);
  db.prepare("INSERT INTO portfolios (name) VALUES ('Main')").run();
  store = openDailyValuationStore(db);
  transactions = [aaplBuy];
  closes = { AAPL: { "2026-12-02": 105, "2026-12-03": 110 }, MSFT: { "2026-12-02": 300, "2026-12-03": 310 } };
  deps = {
    store,
    isLinked: () => false,
    ledger: () => ({ transactions, spreadCloses: [] }),
    dailyCloses: async (symbols) => new Map(symbols.filter((s) => closes[s]).map((s) => [s, new Map(Object.entries(closes[s]))])),
  };
});

describe("settleLedgerChanges", () => {
  it("deletes a stored day left holding a stock it has no price for", async () => {
    store.save(day("2026-12-02", [row({ symbol: "AAPL", quantity: 10, price: 105 })]));
    store.save(day("2026-12-03", [row({ symbol: "AAPL", quantity: 10, price: 110 })]));
    delete closes.MSFT["2026-12-03"];
    transactions = [aaplBuy, tx({ symbol: "MSFT", side: "BUY", quantity: 5, price: 290, executed_at: "2026-12-02T15:00:00Z" })];
    changed("2026-12-02T15:00:00Z");

    await settleLedgerChanges(deps);

    expect(store.list().map((v) => [v.date, v.value])).toEqual([["2026-12-02", 10 * 105 + 5 * 300 + 1000]]);
    expect(store.get(1, "2026-12-03")).toBeNull();
  });

  it("keeps a stock's stored price and stale flag, and prices one bought back-dated at the day's close", async () => {
    store.save(day("2026-12-03", [row({ symbol: "AAPL", quantity: 10, price: 99, stale: true })]));
    transactions = [aaplBuy, tx({ symbol: "MSFT", side: "BUY", quantity: 5, price: 290, executed_at: "2026-12-02T15:00:00Z" })];
    changed("2026-12-02T15:00:00Z");

    await settleLedgerChanges(deps);

    const revised = store.get(1, "2026-12-03");
    expect(revised).toMatchObject({ value: 990 + 1550 + 1000, kind: "live", incomplete: false });
    expect(revised?.positions.map((p) => [p.symbol, p.price, p.stale])).toEqual([
      ["AAPL", 99, true],
      ["MSFT", 310, false],
    ]);
  });

  it("keeps an option's stored price as fresh or stale as it was stored", async () => {
    const option = (price: number, stale: boolean) => row({ symbol: "AAPL", instrumentType: "OPTION", optionType: "CALL", strike: 200, expiration: "2027-01-15", quantity: 1, price, stale });
    store.save(day("2026-12-02", [option(6, false)]));
    store.save(day("2026-12-03", [option(7, true)]));
    transactions = [tx({ symbol: "AAPL", side: "BUY", quantity: 1, price: 5, executed_at: "2026-12-01T15:00:00Z", ...call })];
    changed("2026-12-01T15:00:00Z");

    await settleLedgerChanges(deps);

    expect(store.get(1, "2026-12-02")?.positions.map((p) => [p.price, p.stale])).toEqual([[6, false]]);
    expect(store.get(1, "2026-12-03")?.positions.map((p) => [p.price, p.stale])).toEqual([[7, true]]);
  });

  it("leaves out an option bought back-dated with no stored price on or before the day, flagging the day incomplete", async () => {
    store.save(day("2026-12-02", [row({ symbol: "AAPL", quantity: 10, price: 105 })]));
    store.save(day("2026-12-03", [row({ symbol: "AAPL", quantity: 10, price: 110 })]));
    transactions = [aaplBuy, tx({ symbol: "AAPL", side: "BUY", quantity: 1, price: 5, executed_at: "2026-12-02T15:00:00Z", ...call })];
    changed("2026-12-02T15:00:00Z");

    await settleLedgerChanges(deps);

    expect(store.list().map((v) => [v.date, v.value, v.incomplete])).toEqual([
      ["2026-12-02", 1050 + 1000, true],
      ["2026-12-03", 1100 + 1000, true],
    ]);
    expect(store.get(1, "2026-12-03")?.positions.map((p) => p.instrumentType)).toEqual(["EQUITY"]);
  });

  it("prices an option bought back-dated at its last earlier stored price, stale", async () => {
    const earlier = row({ symbol: "AAPL", instrumentType: "OPTION", optionType: "CALL", strike: 200, expiration: "2027-01-15", quantity: 1, price: 4 });
    store.save(day("2026-12-01", [row({ symbol: "AAPL", quantity: 10, price: 100 }), earlier]));
    store.save(day("2026-12-02", [row({ symbol: "AAPL", quantity: 10, price: 105 })]));
    transactions = [aaplBuy, tx({ symbol: "AAPL", side: "BUY", quantity: 1, price: 5, executed_at: "2026-12-02T15:00:00Z", ...call })];
    changed("2026-12-02T15:00:00Z");

    await settleLedgerChanges(deps);

    const revised = store.get(1, "2026-12-02");
    expect(revised).toMatchObject({ value: 1050 + 400 + 1000, incomplete: false });
    expect(revised?.positions.map((p) => [p.instrumentType, p.price, p.stale])).toEqual([
      ["EQUITY", 105, false],
      ["OPTION", 4, true],
    ]);
  });

  it("values an option held past its expiration at its intrinsic value from the underlying's close (#107)", async () => {
    store.save(day("2026-12-02", [row({ symbol: "AAPL", quantity: 10, price: 105 })]));
    store.save(day("2026-12-03", [row({ symbol: "AAPL", quantity: 10, price: 110 })]));
    closes.TSLA = { "2026-12-03": 310 };
    const tsla = { instrument_type: "OPTION", option_type: "CALL", strike: 300, expiration: "2026-12-02" } as const;
    transactions = [aaplBuy, tx({ symbol: "TSLA", side: "BUY", quantity: 1, price: 4, executed_at: "2026-12-01T15:00:00Z", ...tsla })];
    changed("2026-12-01T15:00:00Z");

    await settleLedgerChanges(deps);

    // Unexpired on Dec 2 with no stored price, it is left out; expired on Dec 3, worth (310 − 300) × 100.
    expect(store.list().map((v) => [v.date, v.value, v.incomplete])).toEqual([
      ["2026-12-02", 1050 + 1000, true],
      ["2026-12-03", 1100 + 1000 + 1000, false],
    ]);
    expect(store.get(1, "2026-12-03")?.positions.map((p) => [p.symbol, p.price, p.stale])).toEqual([
      ["AAPL", 110, false],
      ["TSLA", 10, false],
    ]);
  });

  it("settles again after a call that found nothing queued (#109)", async () => {
    // The bug: a call with nothing queued left its finished run marked as still running, so the
    // next call waited on it forever and froze the server on its second history read.
    await settleLedgerChanges(deps);
    store.save(day("2026-12-02", [row({ symbol: "AAPL", quantity: 10, price: 105 })]));
    transactions = [aaplBuy, tx({ symbol: "AAPL", side: "BUY", quantity: 5, price: 100, executed_at: "2026-12-01T16:00:00Z" })];
    changed("2026-12-01T16:00:00Z");

    await settleLedgerChanges(deps);

    expect(store.get(1, "2026-12-02")?.value).toBe(15 * 105 + 1000);
  });
});
