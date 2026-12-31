import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Broker, BrokerBalances, BrokerPosition } from "@crimsoncowlabs/el-dorado-plugin-api";

// Daily Valuations end to end (ADR-0020, #56): the job's real reads of terminal.db's Portfolios,
// Transactions, Cash Balances and Linked Portfolios, the stored rows living on after later
// Transaction edits and going with their Portfolio, and GET /api/portfolios/valuations. The market
// is faked: the job is handed its closes and option quotes, and a live quote is today's close.
vi.mock("./market.js", () => ({
  getQuotesBySymbol: vi.fn(async (symbols: string[]) => new Map(symbols.filter((s) => closes.has(s)).map((s) => [s, { price: closes.get(s) }]))),
  getOptionChain: vi.fn(async () => {
    throw new Error("no chains in this test");
  }),
}));

let tmpDir: string;
let db: (typeof import("../db.js"))["db"];
let deps: import("../dailyValuationJob.js").DailyValuationDeps;
let runDailyValuation: (typeof import("../dailyValuationJob.js"))["runDailyValuation"];
let baseUrl: string;
let close: () => void;
let today = "2026-12-14";

let brokerPositions: BrokerPosition[] = [];
let brokerBalances: BrokerBalances = { cash: 0 };
let brokerDown = false;
const refuse = async (): Promise<never> => {
  throw new Error("no orders here");
};
const fakeBroker: Broker = {
  name: "Fake broker",
  limits: { maxLegs: 1, instrumentTypes: ["EQUITY"], orderTypes: ["market"], timeInForce: ["day"] },
  accounts: async () => [{ id: "M-1", name: "Margin" }],
  balances: async () => {
    if (brokerDown) throw new Error("broker down");
    return brokerBalances;
  },
  positions: async () => {
    if (brokerDown) throw new Error("broker down");
    return brokerPositions;
  },
  fills: async () => [],
  orders: async () => [],
  previewOrder: async () => ({ warnings: [] }),
  placeOrder: refuse,
  replaceOrder: refuse,
  cancelOrder: refuse,
};
// Hoisted with the market mock above, which quotes from it.
const { closes } = vi.hoisted(() => ({
  closes: new Map([
    ["AAPL", 200],
    ["MSFT", 400],
  ]),
}));

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-valuations-test-"));
  process.env.DATA_DIR = tmpDir;
  ({ db } = await import("../db.js"));
  const { brokerRegistry } = await import("../plugins/brokers.js");
  brokerRegistry.register({ pluginId: "fake", enabled: () => true, broker: fakeBroker });
  const { openWatchlistStore } = await import("../watchlists.js");
  const { liveDailyValuationDeps } = await import("../dailyValuationLive.js");
  ({ runDailyValuation } = await import("../dailyValuationJob.js"));
  const { portfolioRouter } = await import("./portfolio.js");
  const { valuationsRouter } = await import("./valuations.js");
  const { liveBackfillDeps } = await import("../dailyValuationLive.js");
  const { rebuildHistory } = await import("../dailyValuationBackfill.js");
  // Every day in December closes at today's close: Rebuild history's Price Bars, faked.
  const december = Array.from({ length: 31 }, (_, i) => `2026-12-${String(i + 1).padStart(2, "0")}`);
  // The same daily Price Bars where the server's own reads find them, for re-valuing a stored day
  // reached by a back-dated ledger change as the route reads history.
  const { priceHistory } = await import("../priceHistory.js");
  const { dailyBarTime } = await import("../dailyValuationLive.js");
  vi.spyOn(priceHistory, "getDailyHistory").mockImplementation(async (symbol, from) => {
    const close = closes.get(symbol);
    if (close === undefined) return [];
    return december
      .map((d) => ({ time: dailyBarTime(d), open: close, high: close, low: close, close, volume: 0 }))
      .filter((c) => c.time >= from);
  });
  const backfillDeps = {
    ...liveBackfillDeps(),
    dailyCloses: async (symbols: string[]) =>
      new Map(symbols.filter((s) => closes.has(s)).map((s) => [s, new Map(december.map((d) => [d, closes.get(s) as number]))])),
  };
  deps = {
    ...liveDailyValuationDeps(openWatchlistStore(db)),
    refreshDailyCloses: async (symbols) => new Map(symbols.filter((s) => closes.has(s)).map((s) => [s, closes.get(s) as number])),
    optionQuotes: async () => () => null,
  };

  const app = express();
  app.use(express.json());
  app.use((await import("../auth.js")).actAs());
  app.use(
    "/api/portfolios/valuations",
    valuationsRouter({
      portfolios: () => db.prepare("SELECT id, account_type AS accountType FROM portfolios ORDER BY id").all() as Array<{ id: number; accountType: string }>,
      rebuild: (id, day) => rebuildHistory(id, day, backfillDeps),
      now: () => new Date(`${today}T22:00:00Z`),
    })
  );
  app.use("/api/portfolios", portfolioRouter);
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});

afterAll(() => {
  close();
  db.close();
  rmSync(tmpDir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
});

beforeEach(() => {
  brokerDown = false;
  brokerPositions = [];
  brokerBalances = { cash: 0 };
  today = "2026-12-14";
  db.prepare("DELETE FROM transactions").run();
  db.prepare("DELETE FROM portfolios").run();
  db.prepare("DELETE FROM daily_valuation_runs").run();
});

async function call(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function manual(name: string, accountType = "taxable"): Promise<number> {
  const res = await call("POST", "/api/portfolios", { name, accountType });
  expect(res.status).toBe(201);
  return Number(res.body.id);
}

async function buy(id: number, symbol: string, quantity: number): Promise<number> {
  const res = await call("POST", `/api/portfolios/${id}/transactions`, { symbol, side: "BUY", quantity, price: 100, executed_at: "2026-12-01T15:00:00Z" });
  expect(res.status).toBe(201);
  return Number(res.body.id);
}

const countRows = (table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

describe("Daily Valuations", () => {
  it("values a manual Portfolio from its Transactions and Cash Balance, and serves it as history", async () => {
    const main = await manual("Main");
    const roth = await manual("Roth", "roth_ira");
    await buy(main, "AAPL", 3);
    await buy(roth, "MSFT", 1);
    await call("PATCH", `/api/portfolios/${main}`, { cashBalance: 250 });

    expect(await runDailyValuation("2026-12-11", deps)).toEqual({ valued: [main, roth], failed: [] });
    closes.set("AAPL", 210);
    await runDailyValuation("2026-12-14", deps);
    closes.set("AAPL", 200);

    // Read the next day: the stored closes, then today's live value.
    today = "2026-12-15";
    const res = await call("GET", "/api/portfolios/valuations?range=1M");
    expect(res.status).toBe(200);
    const live = (value: number) => ({ date: "2026-12-15", value, backfilled: false, live: true });
    expect(res.body).toEqual({
      range: "1M",
      from: "2026-11-15",
      total: [{ date: "2026-12-11", value: 1250, backfilled: false }, { date: "2026-12-14", value: 1280, backfilled: false }, live(1250)],
      totalChange: { change: 0, percent: 0 },
      groups: [
        {
          id: "taxable",
          points: [{ date: "2026-12-11", value: 850, backfilled: false }, { date: "2026-12-14", value: 880, backfilled: false }, live(850)],
          change: { change: 0, percent: 0 },
        },
        {
          id: "retirement",
          points: [{ date: "2026-12-11", value: 400, backfilled: false }, { date: "2026-12-14", value: 400, backfilled: false }, live(400)],
          change: { change: 0, percent: 0 },
        },
        { id: "other", points: [], change: null },
      ],
      portfolios: [
        { id: main, points: [{ date: "2026-12-11", value: 850, backfilled: false }, { date: "2026-12-14", value: 880, backfilled: false }, live(850)], change: { change: 0, percent: 0 } },
        { id: roth, points: [{ date: "2026-12-11", value: 400, backfilled: false }, { date: "2026-12-14", value: 400, backfilled: false }, live(400)], change: { change: 0, percent: 0 } },
      ],
      marks: [],
    });
  });

  it("ends history at today's live value, the one GET /values gives, in place of a Daily Valuation already stored today (#110)", async () => {
    const main = await manual("Main");
    await buy(main, "AAPL", 3);
    await call("PATCH", `/api/portfolios/${main}`, { cashBalance: 250 });
    await runDailyValuation("2026-12-11", deps);
    await runDailyValuation("2026-12-14", deps);
    // AAPL trades up after today's close was stored.
    closes.set("AAPL", 220);
    try {
      const values = (await call("GET", "/api/portfolios/values")).body.portfolios;
      const history = (await call("GET", "/api/portfolios/valuations?range=1M")).body;
      expect(values).toMatchObject([{ id: main, value: 910 }]);
      expect(history.total).toEqual([
        { date: "2026-12-11", value: 850, backfilled: false },
        { date: "2026-12-14", value: 910, backfilled: false, live: true },
      ]);
      expect(history.totalChange).toEqual({ change: 60, percent: (60 / 850) * 100 });
    } finally {
      closes.set("AAPL", 200);
    }
  });

  it("re-values a stored day, still live, when a Transaction dated on or before it is changed later", async () => {
    const main = await manual("Main");
    const tx = await buy(main, "AAPL", 3);
    await runDailyValuation("2026-12-14", deps);
    expect(deps.store.get(main, "2026-12-14")?.value).toBe(600);

    await call("DELETE", `/api/portfolios/${main}/transactions/${tx}`);
    await buy(main, "MSFT", 10);
    // The job doesn't value a day twice; reading history settles the change.
    await runDailyValuation("2026-12-14", deps);
    today = "2026-12-15";
    const history = (await call("GET", "/api/portfolios/valuations?range=1M")).body;
    expect(history.portfolios[0].points).toEqual([
      { date: "2026-12-14", value: 4000, backfilled: false },
      { date: "2026-12-15", value: 4000, backfilled: false, live: true },
    ]);
    expect(deps.store.get(main, "2026-12-14")).toMatchObject({
      kind: "live",
      value: 4000,
      positions: [{ symbol: "MSFT", quantity: 10, price: 400, value: 4000 }],
    });
  });

  it("leaves a stored day as it was when a Transaction dated after it is added", async () => {
    const main = await manual("Main");
    await buy(main, "AAPL", 3);
    await runDailyValuation("2026-12-11", deps);
    const before = deps.store.get(main, "2026-12-11");

    await call("POST", `/api/portfolios/${main}/transactions`, { symbol: "MSFT", side: "BUY", quantity: 1, price: 100, executed_at: "2026-12-14T15:00:00Z" });
    await call("GET", "/api/portfolios/valuations?range=1M");
    expect(deps.store.get(main, "2026-12-11")).toEqual(before);
  });

  it("takes a Credit Spread out of the stored days after a Spread Close dated before them is recorded", async () => {
    // The bug: the job valued a spread still open in the ledger, and a Spread Close dated days
    // earlier was confirmed after it ran, so the chart kept counting the closed spread.
    const main = await manual("Main");
    await buy(main, "AAPL", 3);
    const spread = await call("POST", `/api/portfolios/${main}/credit-spreads`, {
      symbol: "NVDA",
      option_type: "PUT",
      expiration: "2026-12-18",
      quantity: 10,
      executed_at: "2026-12-01T15:00:00Z",
      short_strike: 170,
      short_price: 3,
      long_strike: 165,
      long_price: 1,
    });
    expect(spread.status).toBe(201);
    const quotes = new Map([
      [170, { bid: 46.6, ask: 46.7, last: null }],
      [165, { bid: 42.1, ask: 42.15, last: null }],
    ]);
    await runDailyValuation("2026-12-14", { ...deps, optionQuotes: async () => (_s, _e, _t, strike) => quotes.get(strike) ?? null });
    expect(deps.store.get(main, "2026-12-14")?.value).toBeCloseTo(600 - 4525, 6);

    const { spread_id } = db.prepare("SELECT spread_id FROM transactions WHERE spread_id IS NOT NULL LIMIT 1").get() as { spread_id: string };
    const { insertAiSpreadClose } = await import("../ledgerWrites.js");
    const pa = db
      .prepare("INSERT INTO pending_actions (operation, payload, portfolio_id, user_id, status) VALUES ('CLOSE_SPREAD', '{}', ?, (SELECT user_id FROM portfolios WHERE id = ?), 'confirmed')")
      .run(main, main).lastInsertRowid;
    insertAiSpreadClose(main, { spread_id, quantity: 10, price: 5.03, executed_at: "2026-12-11T13:17:08" }, Number(pa));

    today = "2026-12-15";
    const history = (await call("GET", "/api/portfolios/valuations?range=1M")).body;
    expect(history.total[0]).toEqual({ date: "2026-12-14", value: 600, backfilled: false });
    expect(deps.store.get(main, "2026-12-14")?.positions.map((p) => p.symbol)).toEqual(["AAPL"]);
  });

  it("deletes a Portfolio's Daily Valuations with it", async () => {
    const main = await manual("Main");
    const other = await manual("Other");
    await buy(main, "AAPL", 1);
    await runDailyValuation("2026-12-14", deps);
    expect(countRows("daily_valuation_positions")).toBe(1);

    expect((await call("DELETE", `/api/portfolios/${main}`)).status).toBe(204);
    expect(deps.store.list().map((v) => v.portfolioId)).toEqual([other]);
    expect(countRows("daily_valuation_positions")).toBe(0);
  });

  it("values a Linked Portfolio from what its Broker reports, and leaves it out while the Broker is down", async () => {
    brokerPositions = [{ symbol: "MSFT", instrumentType: "EQUITY", quantity: 2, avgCost: 300 } as BrokerPosition];
    brokerBalances = { cash: 75 };
    const res = await call("POST", "/api/portfolios/linked", { brokerId: "fake", accountId: "M-1", name: "Broker" });
    expect(res.status).toBe(201);
    const id = Number(res.body.id);

    brokerDown = true;
    expect(await runDailyValuation("2026-12-11", deps)).toEqual({ valued: [], failed: [{ portfolioId: id, problem: "its Broker couldn't be reached" }] });
    brokerDown = false;
    await runDailyValuation("2026-12-14", deps);
    expect(deps.store.list().map((v) => [v.date, v.value, v.cash])).toEqual([["2026-12-14", 875, 75]]);
  });

  it("rebuilds a manual Portfolio's history from its first Transaction, keeping its live Daily Valuations", async () => {
    const main = await manual("Main");
    await buy(main, "AAPL", 3);
    await call("PATCH", `/api/portfolios/${main}`, { cashBalance: 250 });
    await runDailyValuation("2026-12-03", deps);
    await call("PATCH", `/api/portfolios/${main}`, { cashBalance: 400 });

    const res = await call("POST", `/api/portfolios/valuations/${main}/rebuild`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ stored: ["2026-12-01", "2026-12-02", "2026-12-04", "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11"], skipped: [] });
    const history = (await call("GET", "/api/portfolios/valuations?range=1M")).body;
    expect(history.portfolios[0].points.slice(0, 4)).toEqual([
      { date: "2026-12-01", value: 1000, backfilled: true },
      { date: "2026-12-02", value: 1000, backfilled: true },
      { date: "2026-12-03", value: 850, backfilled: false },
      { date: "2026-12-04", value: 1000, backfilled: true },
    ]);
  });

  it("refuses to rebuild a Linked Portfolio's history, or a Portfolio that doesn't exist", async () => {
    const res = await call("POST", "/api/portfolios/linked", { brokerId: "fake", accountId: "M-1", name: "Broker" });
    expect((await call("POST", `/api/portfolios/valuations/${res.body.id}/rebuild`)).status).toBe(409);
    expect((await call("POST", "/api/portfolios/valuations/99999/rebuild")).status).toBe(404);
  });

  it("refuses a range it doesn't know", async () => {
    expect((await call("GET", "/api/portfolios/valuations?range=5Y")).status).toBe(400);
    expect((await call("GET", "/api/portfolios/valuations")).body.range).toBe("1Y");
  });
});
