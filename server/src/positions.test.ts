import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Broker, BrokerBalances, BrokerPosition } from "@crimsoncowlabs/el-dorado-plugin-api";

// The Positions module (#108): what a Portfolio holds, read through its interface against a real
// terminal.db on a throwaway data directory and a fake Broker. No market is reached or mocked.
let tmpDir: string;
let db: (typeof import("./db.js"))["db"];
let positionsModule: typeof import("./positions.js");
let linkAccount: (typeof import("./linkedPortfolios.js"))["linkAccount"];
let brokerRegistry: (typeof import("./plugins/brokers.js"))["brokerRegistry"];

let brokerPositions: BrokerPosition[] = [];
let brokerBalances: BrokerBalances = { cash: 0 };
let brokerUp = true;
const refuse = async (): Promise<never> => {
  throw new Error("no orders here");
};
const fakeBroker: Broker = {
  name: "Fake broker",
  limits: { maxLegs: 1, instrumentTypes: ["EQUITY"], orderTypes: ["market"], timeInForce: ["day"] },
  accounts: async () => [{ id: "M-1", name: "Margin" }],
  balances: async () => {
    if (!brokerUp) throw new Error("down");
    return brokerBalances;
  },
  positions: async () => {
    if (!brokerUp) throw new Error("down");
    return brokerPositions;
  },
  fills: async () => [],
  orders: async () => [],
  previewOrder: async () => ({ warnings: [] }),
  placeOrder: refuse,
  replaceOrder: refuse,
  cancelOrder: refuse,
};

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-positions-test-"));
  process.env.DATA_DIR = tmpDir;
  ({ db } = await import("./db.js"));
  positionsModule = await import("./positions.js");
  ({ linkAccount } = await import("./linkedPortfolios.js"));
  ({ brokerRegistry } = await import("./plugins/brokers.js"));
  brokerRegistry.register({ pluginId: "fake", enabled: () => true, broker: fakeBroker });
});

afterAll(() => {
  db.close();
  rmSync(tmpDir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
});

beforeEach(() => {
  brokerPositions = [];
  brokerBalances = { cash: 0 };
  brokerUp = true;
  db.prepare("DELETE FROM spread_closes").run();
  db.prepare("DELETE FROM transactions").run();
  db.prepare("DELETE FROM portfolio_links").run();
  db.prepare("DELETE FROM portfolios").run();
});

let names = 0;
function manualPortfolio(cash = 0, cashAt: string | null = null): number {
  return Number(
    db
      .prepare("INSERT INTO portfolios (name, account_type, user_id, cash_balance, cash_updated_at) VALUES (?, 'taxable', 1, ?, ?)")
      .run(`P${++names}`, cash, cashAt).lastInsertRowid
  );
}

type Tx = {
  symbol: string;
  side: "BUY" | "SELL";
  quantity: number;
  price: number;
  executed_at: string;
  source?: "manual" | "broker";
  instrument_type?: "EQUITY" | "OPTION";
  option_type?: "CALL" | "PUT" | null;
  strike?: number | null;
  expiration?: string | null;
  spread_id?: string | null;
};
function record(portfolioId: number, t: Tx) {
  db.prepare(
    `INSERT INTO transactions (portfolio_id, user_id, symbol, side, quantity, price, executed_at, source, instrument_type, option_type, strike, expiration, spread_id)
     VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    portfolioId,
    t.symbol,
    t.side,
    t.quantity,
    t.price,
    t.executed_at,
    t.source ?? "manual",
    t.instrument_type ?? "EQUITY",
    t.option_type ?? null,
    t.strike ?? null,
    t.expiration ?? null,
    t.spread_id ?? null
  );
}
function closeSpread(portfolioId: number, spreadId: string, quantity: number, price: number, executedAt: string) {
  db.prepare("INSERT INTO spread_closes (portfolio_id, user_id, spread_id, quantity, price, executed_at) VALUES (?, 1, ?, ?, ?, ?)").run(
    portfolioId,
    spreadId,
    quantity,
    price,
    executedAt
  );
}
const putLeg = (strike: number, side: "BUY" | "SELL", price: number, executed_at: string): Tx => ({
  symbol: "SPY",
  side,
  quantity: 2,
  price,
  executed_at,
  instrument_type: "OPTION",
  option_type: "PUT",
  strike,
  expiration: "2027-01-15",
  spread_id: "spread-1",
});

describe("a manual Portfolio's holdings, folded from its ledger", () => {
  it("averages a long Position's cost and realizes P&L on what is sold", () => {
    const id = manualPortfolio();
    record(id, { symbol: "AAPL", side: "BUY", quantity: 10, price: 100, executed_at: "2026-12-01T15:00:00Z" });
    record(id, { symbol: "AAPL", side: "BUY", quantity: 10, price: 110, executed_at: "2026-12-02T15:00:00Z" });
    record(id, { symbol: "AAPL", side: "SELL", quantity: 5, price: 120, executed_at: "2026-12-03T15:00:00Z" });
    expect(positionsModule.portfolioHoldings(id)?.positions).toEqual([
      { symbol: "AAPL", instrumentType: "EQUITY", optionType: null, strike: null, expiration: null, quantity: 15, avgCost: 105, realizedPnl: 75, multiplier: 1 },
    ]);
  });

  it("keeps a closed Position, quantity 0, for its realized P&L", () => {
    const id = manualPortfolio();
    record(id, { symbol: "MSFT", side: "BUY", quantity: 2, price: 300, executed_at: "2026-12-01T15:00:00Z" });
    record(id, { symbol: "MSFT", side: "SELL", quantity: 2, price: 310, executed_at: "2026-12-02T15:00:00Z" });
    expect(positionsModule.portfolioHoldings(id)?.positions).toEqual([
      { symbol: "MSFT", instrumentType: "EQUITY", optionType: null, strike: null, expiration: null, quantity: 0, avgCost: 0, realizedPnl: 20, multiplier: 1 },
    ]);
  });

  it("holds a short, a negative quantity, from a Broker's fills kept after unlinking; a hand-entered sale opens none", () => {
    const id = manualPortfolio();
    record(id, { symbol: "TSLA", side: "SELL", quantity: 3, price: 200, executed_at: "2026-12-01T15:00:00Z", source: "broker" });
    record(id, { symbol: "GME", side: "SELL", quantity: 3, price: 20, executed_at: "2026-12-01T15:00:00Z" });
    expect(positionsModule.portfolioHoldings(id)?.positions).toEqual([
      { symbol: "TSLA", instrumentType: "EQUITY", optionType: null, strike: null, expiration: null, quantity: -3, avgCost: 200, realizedPnl: 0, multiplier: 1 },
    ]);
  });

  it("makes one Credit Spread of its Legs, which a Spread Close closes part of at one net debit", () => {
    const id = manualPortfolio();
    record(id, putLeg(100, "SELL", 2, "2026-12-01T15:00:00Z"));
    record(id, putLeg(95, "BUY", 0.5, "2026-12-01T15:00:00Z"));
    closeSpread(id, "spread-1", 1, 0.6, "2026-12-03T15:00:00Z");
    expect(positionsModule.portfolioHoldings(id)?.positions).toEqual([
      {
        spreadId: "spread-1",
        symbol: "SPY",
        instrumentType: "CREDIT_SPREAD",
        optionType: "PUT",
        expiration: "2027-01-15",
        shortStrike: 100,
        longStrike: 95,
        quantity: 1,
        shortQuantity: 1,
        longQuantity: 1,
        netCredit: 150,
        maxRisk: 350,
        realizedPnl: 90,
        multiplier: 100,
      },
    ]);
  });

  it("answers its Cash Balance and when it was set, and that it isn't linked", () => {
    const id = manualPortfolio(1234.5, "2026-12-10T12:00:00.000Z");
    expect(positionsModule.portfolioHoldings(id)).toEqual({ portfolioId: id, linked: false, positions: [], cash: 1234.5, cashAsOf: "2026-12-10T12:00:00.000Z" });
  });

  it("answers null for no such Portfolio", () => {
    expect(positionsModule.portfolioHoldings(999_999)).toBeNull();
  });
});

describe("a manual Portfolio's holdings as of a day", () => {
  it("folds only the Transactions and Spread Closes dated on or before that ET day", () => {
    const id = manualPortfolio(500);
    record(id, putLeg(100, "SELL", 2, "2026-12-01T15:00:00Z"));
    record(id, putLeg(95, "BUY", 0.5, "2026-12-01T15:00:00Z"));
    record(id, { symbol: "AAPL", side: "BUY", quantity: 10, price: 100, executed_at: "2026-12-01T15:00:00Z" });
    // 22:00 ET on the 2nd, though the 3rd in UTC.
    record(id, { symbol: "AAPL", side: "BUY", quantity: 10, price: 110, executed_at: "2026-12-03T03:00:00Z" });
    record(id, { symbol: "AAPL", side: "BUY", quantity: 10, price: 120, executed_at: "2026-12-03T15:00:00Z" });
    closeSpread(id, "spread-1", 2, 0.6, "2026-12-03T15:00:00Z");

    const asOf2nd = positionsModule.portfolioHoldings(id, { asOf: "2026-12-02" });
    expect(asOf2nd?.cash).toBe(500);
    expect(asOf2nd?.positions).toMatchObject([
      { symbol: "AAPL", quantity: 20, avgCost: 105 },
      { instrumentType: "CREDIT_SPREAD", quantity: 2, realizedPnl: 0 },
    ]);
    expect(positionsModule.portfolioHoldings(id, { asOf: "2026-12-03" })?.positions).toMatchObject([
      { symbol: "AAPL", quantity: 30, avgCost: 110 },
      { instrumentType: "CREDIT_SPREAD", quantity: 0, realizedPnl: 180 },
    ]);
    expect(positionsModule.portfolioHoldings(id, { asOf: "2026-11-30" })?.positions).toEqual([]);
  });

  it("folds a ledger read once on each day, without the database", () => {
    const id = manualPortfolio();
    record(id, { symbol: "AAPL", side: "BUY", quantity: 10, price: 100, executed_at: "2026-12-01" });
    record(id, { symbol: "AAPL", side: "SELL", quantity: 4, price: 100, executed_at: "2026-12-02" });
    const ledger = positionsModule.portfolioLedger(id);
    expect(positionsModule.positionsAsOf(ledger, "2026-12-01")).toMatchObject([{ symbol: "AAPL", quantity: 10 }]);
    expect(positionsModule.positionsAsOf(ledger, "2026-12-02")).toMatchObject([{ symbol: "AAPL", quantity: 6 }]);
  });
});

describe("a Linked Portfolio's holdings, its Broker's last-synced report", () => {
  async function linked(): Promise<number> {
    const result = await linkAccount(brokerRegistry, { userId: 1, brokerId: "fake", accountId: "M-1", name: "Broker" });
    if (!result.ok) throw new Error(result.error);
    return result.portfolio.id;
  }

  it("answers its Broker's Positions and cash, not its ledger's", async () => {
    brokerPositions = [{ symbol: "MSFT", instrumentType: "EQUITY", quantity: -2, averagePrice: 300, markPrice: 310, multiplier: 1 }] as BrokerPosition[];
    brokerBalances = { cash: 750 };
    const id = await linked();
    record(id, { symbol: "AAPL", side: "BUY", quantity: 10, price: 100, executed_at: "2026-12-01T15:00:00Z", source: "broker" });
    const holdings = positionsModule.portfolioHoldings(id);
    expect(holdings).toMatchObject({ portfolioId: id, linked: true, cash: 750 });
    expect(holdings?.cashAsOf).toEqual(expect.any(String));
    expect(holdings?.positions).toEqual([
      { symbol: "MSFT", instrumentType: "EQUITY", optionType: null, strike: null, expiration: null, quantity: -2, avgCost: 300, realizedPnl: 0, multiplier: 1, markPrice: 310 },
    ]);
  });

  it("is read at its last sync until the caller syncs it from its Broker", async () => {
    brokerPositions = [{ symbol: "MSFT", instrumentType: "EQUITY", quantity: 2, averagePrice: 300 }] as BrokerPosition[];
    const id = await linked();
    brokerPositions = [{ symbol: "MSFT", instrumentType: "EQUITY", quantity: 5, averagePrice: 300 }] as BrokerPosition[];
    brokerBalances = { cash: 10 };
    expect(positionsModule.portfolioHoldings(id)?.positions).toMatchObject([{ quantity: 2 }]);

    expect(await positionsModule.syncFromBroker(id)).toBe(true);
    expect(positionsModule.portfolioHoldings(id)).toMatchObject({ cash: 10, positions: [{ quantity: 5 }] });
  });

  it("keeps its last sync when its Broker can't be reached, and says so", async () => {
    brokerPositions = [{ symbol: "MSFT", instrumentType: "EQUITY", quantity: 2, averagePrice: 300 }] as BrokerPosition[];
    const id = await linked();
    brokerUp = false;
    expect(await positionsModule.syncFromBroker(id)).toBe(false);
    expect(positionsModule.portfolioHoldings(id)?.positions).toMatchObject([{ quantity: 2 }]);
  });

  it("has no Positions as of a past day here: its history is its Broker's", async () => {
    const id = await linked();
    expect(positionsModule.portfolioHoldings(id, { asOf: "2026-12-01" })).toBeNull();
  });

  it("answers its cash and that it is Linked without its Positions, as a manual one's", async () => {
    brokerBalances = { cash: 750 };
    const id = await linked();
    expect(positionsModule.portfolioCashAndLink(id)).toMatchObject({ portfolioId: id, linked: true, cash: 750 });
    const manual = manualPortfolio(20, "2026-12-10T12:00:00.000Z");
    expect(positionsModule.portfolioCashAndLink(manual)).toEqual({ portfolioId: manual, linked: false, cash: 20, cashAsOf: "2026-12-10T12:00:00.000Z" });
    expect(positionsModule.portfolioCashAndLink(999_999)).toBeNull();
  });

  it("a manual Portfolio needs no sync: syncing one is a no-op that succeeds", async () => {
    expect(await positionsModule.syncFromBroker(manualPortfolio())).toBe(true);
  });
});
