import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Broker, BrokerBalances, BrokerPosition } from "@crimsoncowlabs/el-dorado-plugin-api";

// Cash Balances and Portfolio values (ADR-0019, #55): setting a manual Portfolio's Cash Balance by
// hand or by a confirmed SET_CASH Pending Action, refusing both for a Linked Portfolio, keeping the
// Broker's last cash on unlinking, and GET /values. Same tmp-DB, real-express pattern as
// linkedPortfolio.test.ts, with the market mocked so prices are fixed.
const { getQuotesBySymbolMock } = vi.hoisted(() => ({ getQuotesBySymbolMock: vi.fn() }));
vi.mock("./market.js", () => ({
  getQuotesBySymbol: getQuotesBySymbolMock,
  getOptionChain: vi.fn(async () => {
    throw new Error("no chains in this test");
  }),
}));

let tmpDir: string;
let db: (typeof import("../db.js"))["db"];
let runProposeCashBalanceTool: (typeof import("../llm/transactionTools.js"))["runProposeCashBalanceTool"];
let baseUrl: string;
let close: () => void;

let positions: BrokerPosition[] = [];
let balances: BrokerBalances = { cash: 0 };
let failing = false;

const refuse = async (): Promise<never> => {
  throw new Error("no orders here");
};
const fakeBroker: Broker = {
  name: "Fake broker",
  limits: { maxLegs: 1, instrumentTypes: ["EQUITY"], orderTypes: ["market"], timeInForce: ["day"] },
  accounts: async () => [{ id: "M-1", name: "Margin" }],
  balances: async () => {
    if (failing) throw new Error("broker down");
    return balances;
  },
  positions: async () => {
    if (failing) throw new Error("broker down");
    return positions;
  },
  fills: async () => [],
  orders: async () => [],
  previewOrder: async () => ({ warnings: [] }),
  placeOrder: refuse,
  replaceOrder: refuse,
  cancelOrder: refuse,
};

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-cash-balance-test-"));
  process.env.DATA_DIR = tmpDir;
  ({ db } = await import("../db.js"));
  const { brokerRegistry } = await import("../plugins/brokers.js");
  ({ runProposeCashBalanceTool } = await import("../llm/transactionTools.js"));
  const { portfolioRouter } = await import("./portfolio.js");
  const { pendingActionsRouter } = await import("./pendingActions.js");
  brokerRegistry.register({ pluginId: "fake", enabled: () => true, broker: fakeBroker });

  const app = express();
  app.use(express.json());
  app.use((await import("../auth.js")).actAs());
  app.use("/api/portfolios", portfolioRouter);
  app.use("/api/portfolios", pendingActionsRouter);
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
  failing = false;
  positions = [];
  balances = { cash: 0 };
  getQuotesBySymbolMock.mockReset();
  getQuotesBySymbolMock.mockImplementation(async (symbols: string[]) => new Map(symbols.map((s) => [s, { symbol: s, price: s === "AAPL" ? 200 : null }])));
  db.prepare("DELETE FROM pending_actions").run();
  db.prepare("DELETE FROM transactions").run();
  db.prepare("DELETE FROM portfolios").run();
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

async function linked(): Promise<number> {
  const res = await call("POST", "/api/portfolios/linked", { brokerId: "fake", accountId: "M-1", name: "Broker" });
  expect(res.status).toBe(201);
  return res.body.id;
}

const listed = async (id: number) => (await call("GET", "/api/portfolios")).body.find((p: { id: number }) => p.id === id);

describe("setting a Cash Balance by hand", () => {
  it("starts a new manual Portfolio at 0, never set", async () => {
    const id = await manual("IRA");
    expect(await listed(id)).toMatchObject({ cashBalance: 0, cashUpdatedAt: null, link: null });
  });

  it("sets it, a negative one included, with when it was set", async () => {
    const id = await manual("Margin");
    const before = Date.now();
    const res = await call("PATCH", `/api/portfolios/${id}`, { cashBalance: -1234.5 });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id, cashBalance: -1234.5, accountType: "taxable" });
    expect(Date.parse(res.body.cashUpdatedAt)).toBeGreaterThanOrEqual(before - 1000);
    expect(await listed(id)).toMatchObject({ cashBalance: -1234.5 });
  });

  it("changes the Account Type and the Cash Balance together, or refuses a body with neither", async () => {
    const id = await manual("Both");
    expect((await call("PATCH", `/api/portfolios/${id}`, { accountType: "roth_ira", cashBalance: 5 })).body).toMatchObject({
      accountType: "roth_ira",
      cashBalance: 5,
    });
    expect((await call("PATCH", `/api/portfolios/${id}`, {})).status).toBe(400);
    expect((await call("PATCH", `/api/portfolios/${id}`, { cashBalance: "5" })).status).toBe(400);
    expect((await call("PATCH", "/api/portfolios/99999", { cashBalance: 5 })).status).toBe(404);
  });

  it("refuses a Linked Portfolio's, whose cash is its Broker's, and lists none for it", async () => {
    const id = await linked();
    const res = await call("PATCH", `/api/portfolios/${id}`, { cashBalance: 10 });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/Linked Portfolio/);
    expect(await listed(id)).toMatchObject({ cashBalance: null, cashUpdatedAt: null });
    // Its Account Type is still the user's to change.
    expect((await call("PATCH", `/api/portfolios/${id}`, { accountType: "hsa" })).status).toBe(200);
  });
});

describe("a SET_CASH Pending Action", () => {
  it("changes nothing until it is confirmed, then sets the Cash Balance to the amount confirmed", async () => {
    const id = await manual("Roth", "roth_ira");
    const proposed = await runProposeCashBalanceTool({ portfolio: "roth", cash: 12000 }, { userId: 1 });
    expect(proposed).toMatchObject({ ok: true, portfolio: "Roth", cash: 12000 });
    if (!proposed.ok) return;
    expect(await listed(id)).toMatchObject({ cashBalance: 0, cashUpdatedAt: null });
    const pending = (await call("GET", `/api/portfolios/${id}/pending-actions`)).body;
    expect(pending).toMatchObject([{ id: proposed.pendingActionId, operation: "SET_CASH", transaction_id: null, payload: '{"cash":12000}' }]);

    const confirmed = await call("POST", `/api/portfolios/${id}/pending-actions/${proposed.pendingActionId}/confirm`, { cash: 11500 });
    expect(confirmed).toEqual({ status: 200, body: { cash: 11500 } });
    expect(await listed(id)).toMatchObject({ cashBalance: 11500 });
    expect((await listed(id)).cashUpdatedAt).not.toBeNull();
    expect((await call("GET", `/api/portfolios/${id}/pending-actions`)).body).toEqual([]);
  });

  it("refuses a confirm without a number, and leaves the Cash Balance on reject", async () => {
    const id = await manual("Cash");
    const proposed = await runProposeCashBalanceTool({ portfolio: id, cash: 50 }, { userId: 1 });
    if (!proposed.ok) throw new Error(proposed.error);
    expect((await call("POST", `/api/portfolios/${id}/pending-actions/${proposed.pendingActionId}/confirm`, {})).status).toBe(400);
    expect((await call("POST", `/api/portfolios/${id}/pending-actions/${proposed.pendingActionId}/reject`, {})).status).toBe(200);
    expect(await listed(id)).toMatchObject({ cashBalance: 0 });
  });

  it("is refused against a Linked Portfolio, when proposed and when confirmed", async () => {
    const id = await linked();
    expect(await runProposeCashBalanceTool({ portfolio: "Broker", cash: 5 }, { userId: 1 })).toMatchObject({ ok: false, error: expect.stringMatching(/Linked Portfolio/) });
    // One proposed before the Portfolio was linked can't be confirmed either.
    const pa = db.prepare("INSERT INTO pending_actions (user_id, portfolio_id, operation, payload) VALUES (1, ?, 'SET_CASH', '{\"cash\":5}')").run(id);
    const res = await call("POST", `/api/portfolios/${id}/pending-actions/${pa.lastInsertRowid}/confirm`, { cash: 5 });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/its cash is what its Broker reports/);
    expect((db.prepare("SELECT status FROM pending_actions WHERE id = ?").get(pa.lastInsertRowid) as { status: string }).status).toBe("pending");
  });

  it("is refused for a Portfolio that doesn't exist or a cash that isn't a number", async () => {
    await manual("Only");
    expect(await runProposeCashBalanceTool({ portfolio: "Nope", cash: 5 }, { userId: 1 })).toMatchObject({ ok: false, error: expect.stringMatching(/"Only"/) });
    expect(await runProposeCashBalanceTool({ portfolio: "Only", cash: "lots" }, { userId: 1 })).toMatchObject({ ok: false });
  });

  it("refuses a name that, case ignored, names two Portfolios, but takes either's exact name", async () => {
    await manual("Roth");
    await manual("ROTH");
    expect(await runProposeCashBalanceTool({ portfolio: "roth", cash: 5 }, { userId: 1 })).toMatchObject({ ok: false, error: expect.stringMatching(/more than one/) });
    expect(await runProposeCashBalanceTool({ portfolio: "ROTH", cash: 5 }, { userId: 1 })).toMatchObject({ ok: true, portfolio: "ROTH" });
  });
});

describe("unlinking", () => {
  it("keeps the Broker's last reported cash as the Cash Balance, as of its last sync", async () => {
    balances = { cash: 4321.5 };
    const id = await linked();
    const syncedAt = (db.prepare("SELECT synced_at FROM portfolio_links WHERE portfolio_id = ?").get(id) as { synced_at: string }).synced_at;
    failing = true;
    expect((await call("DELETE", `/api/portfolios/${id}/link`)).status).toBe(204);
    expect(await listed(id)).toMatchObject({ link: null, cashBalance: 4321.5, cashUpdatedAt: syncedAt });
  });
});

describe("GET /values", () => {
  it("values each Portfolio as its Positions' market value plus its cash: a manual one, an empty one and a Linked one", async () => {
    const withStock = await manual("Stocks");
    await call("POST", `/api/portfolios/${withStock}/transactions`, { symbol: "AAPL", side: "BUY", quantity: 10, price: 150, executed_at: "2026-01-02T15:00:00.000Z" });
    await call("PATCH", `/api/portfolios/${withStock}`, { cashBalance: 500 });
    const empty = await manual("Empty", "hsa");
    positions = [
      { symbol: "AAPL", instrumentType: "EQUITY", quantity: 2, averagePrice: 100, multiplier: 1 },
      { symbol: "MSFT", instrumentType: "EQUITY", quantity: 1, averagePrice: 300, markPrice: 310, multiplier: 1 },
    ] as BrokerPosition[];
    balances = { cash: 1000 };
    const broker = await linked();
    const syncedAt = (db.prepare("SELECT synced_at FROM portfolio_links WHERE portfolio_id = ?").get(broker) as { synced_at: string }).synced_at;

    const res = await call("GET", "/api/portfolios/values");
    expect(res.status).toBe(200);
    const byId = new Map(res.body.portfolios.map((v: { id: number }) => [v.id, v]));
    expect(byId.get(withStock)).toMatchObject({ positionsValue: 2000, cash: 500, value: 2500 });
    expect(byId.get(empty)).toEqual({ id: empty, positionsValue: 0, cash: 0, cashAsOf: null, value: 0 });
    // AAPL at its quote, MSFT (unquoted) at its Broker mark, plus the Broker's cash.
    expect(byId.get(broker)).toMatchObject({ positionsValue: 2 * 200 + 310, cash: 1000, value: 1710 });
    expect(Date.parse((byId.get(broker) as { cashAsOf: string }).cashAsOf)).toBeGreaterThanOrEqual(Date.parse(syncedAt));
    expect(getQuotesBySymbolMock).toHaveBeenCalledTimes(1);
  });

  it("serves a Linked Portfolio's last sync while its Broker can't be reached", async () => {
    balances = { cash: 250 };
    const broker = await linked();
    failing = true;
    const res = await call("GET", "/api/portfolios/values");
    expect(res.body.portfolios).toEqual([{ id: broker, positionsValue: 0, cash: 250, cashAsOf: expect.any(String), value: 250 }]);
  });
});
