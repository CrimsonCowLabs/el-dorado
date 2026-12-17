import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { DAILY_VALUATION_TABLES_SQL, openDailyValuationStore } from "./dailyValuationStore.js";
import type { TxRow } from "./positionsFold.js";
import { valuationHistoryReader } from "./valuationHistoryRead.js";

// Reading valuation history (#109) through its one module, on a throwaway DB with a faked ledger
// and daily closes: queued ledger changes are settled into the stored days before they are read.
const buy = (symbol: string, quantity: number, executedAt: string): TxRow => ({
  symbol,
  side: "BUY",
  source: "manual",
  quantity,
  price: 100,
  executed_at: executedAt,
  instrument_type: "EQUITY",
  option_type: null,
  strike: null,
  expiration: null,
  spread_id: null,
});

describe("valuationHistoryReader", () => {
  it("settles a back-dated ledger change into a stored day before reading it", async () => {
    const db = new Database(":memory:");
    db.exec("CREATE TABLE portfolios (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, user_id INTEGER NOT NULL DEFAULT 1)");
    db.exec(DAILY_VALUATION_TABLES_SQL);
    db.prepare("INSERT INTO portfolios (name) VALUES ('Main')").run();
    const store = openDailyValuationStore(db);
    store.save({
      portfolioId: 1,
      date: "2026-12-11",
      value: 1000 + 200,
      cash: 1000,
      kind: "live",
      cashApproximate: false,
      incomplete: false,
      positions: [{ symbol: "AAPL", instrumentType: "EQUITY", optionType: null, strike: null, expiration: null, quantity: 1, price: 200, value: 200, stale: false, spread: null }],
    });
    // MSFT bought back-dated after the day was stored: the day now holds it too, at its daily close.
    const transactions = [buy("AAPL", 1, "2026-12-01T15:00:00Z"), buy("MSFT", 2, "2026-12-05T15:00:00Z")];
    db.prepare("INSERT INTO daily_valuation_ledger_changes (portfolio_id, executed_at, user_id) VALUES (1, '2026-12-05T15:00:00Z', 1)").run();
    const reader = valuationHistoryReader({
      store,
      isLinked: () => false,
      ledger: () => ({ transactions, spreadCloses: [] }),
      dailyCloses: async () => new Map([["MSFT", new Map([["2026-12-11", 400]])]]),
    });

    const history = await reader.read({ portfolios: [{ id: 1, accountType: "taxable" }], range: "1M", today: "2026-12-14" });

    expect(history.total).toEqual([{ date: "2026-12-11", value: 1000 + 200 + 800, backfilled: false }]);
    // A second read, with nothing queued, reads the same.
    expect((await reader.read({ portfolios: [{ id: 1, accountType: "taxable" }], range: "1M", today: "2026-12-14" })).total).toEqual(history.total);
  });
});
