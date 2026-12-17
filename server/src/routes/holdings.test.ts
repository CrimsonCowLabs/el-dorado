import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Broker, BrokerBalances, BrokerPosition } from "@crimsoncowlabs/el-dorado-plugin-api";

// GET /api/portfolios/holdings (#104): the Accounts page's Holdings, every Position across the
// User's Portfolios or one Account Type group's, merged, with one cash row. Same tmp-DB,
// real-express pattern as cashBalance.test.ts, with the market mocked so prices are fixed.
const { getQuotesBySymbolMock } = vi.hoisted(() => ({ getQuotesBySymbolMock: vi.fn() }));
vi.mock("./market.js", () => ({
  getQuotesBySymbol: getQuotesBySymbolMock,
  getOptionChain: vi.fn(async () => {
    throw new Error("no chains in this test");
  }),
}));

let tmpDir: string;
let db: (typeof import("../db.js"))["db"];
let baseUrl: string;
let close: () => void;

let positions: BrokerPosition[] = [];
let balances: BrokerBalances = { cash: 0 };

const refuse = async (): Promise<never> => {
  throw new Error("no orders here");
};
const fakeBroker: Broker = {
  name: "Fake broker",
  limits: { maxLegs: 1, instrumentTypes: ["EQUITY"], orderTypes: ["market"], timeInForce: ["day"] },
  accounts: async () => [{ id: "M-1", name: "Margin" }],
  balances: async () => balances,
  positions: async () => positions,
  fills: async () => [],
  orders: async () => [],
  previewOrder: async () => ({ warnings: [] }),
  placeOrder: refuse,
  replaceOrder: refuse,
  cancelOrder: refuse,
};

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-holdings-test-"));
  process.env.DATA_DIR = tmpDir;
  ({ db } = await import("../db.js"));
  const { brokerRegistry } = await import("../plugins/brokers.js");
  const { portfolioRouter } = await import("./portfolio.js");
  const { actAs } = await import("../auth.js");
  brokerRegistry.register({ pluginId: "fake", enabled: () => true, broker: fakeBroker });

  const app = express();
  app.use(express.json());
  app.use(actAs());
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
  positions = [];
  balances = { cash: 0 };
  getQuotesBySymbolMock.mockReset();
  getQuotesBySymbolMock.mockImplementation(async (symbols: string[]) => new Map(symbols.map((s) => [s, { symbol: s, price: s === "VTI" ? 300 : null }])));
  db.prepare("DELETE FROM transactions").run();
  db.prepare("DELETE FROM portfolio_links").run();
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

async function manual(name: string, accountType = "taxable", cash = 0): Promise<number> {
  const res = await call("POST", "/api/portfolios", { name, accountType });
  expect(res.status).toBe(201);
  const id = Number(res.body.id);
  if (cash !== 0) expect((await call("PATCH", `/api/portfolios/${id}`, { cashBalance: cash })).status).toBe(200);
  return id;
}

async function buy(id: number, symbol: string, quantity: number, price: number) {
  const res = await call("POST", `/api/portfolios/${id}/transactions`, { symbol, side: "BUY", quantity, price, executed_at: "2026-01-02T15:00:00.000Z" });
  expect(res.status).toBe(201);
}

/** The sum of GET /values for the Portfolios `ids`: what their tile shows. */
async function tileValue(ids: number[]): Promise<number> {
  const values = (await call("GET", "/api/portfolios/values")).body as Array<{ id: number; value: number }>;
  return values.filter((v) => ids.includes(v.id)).reduce((sum, v) => sum + v.value, 0);
}

describe("GET /holdings", () => {
  it("shows a symbol held in a taxable and an IRA Portfolio once on Balance, and only the IRA's share on Retirement", async () => {
    const taxable = await manual("Brokerage", "taxable", 500);
    const ira = await manual("Rollover IRA", "traditional_ira", 1000);
    await buy(taxable, "VTI", 10, 200);
    await buy(ira, "VTI", 30, 240);

    const all = await call("GET", "/api/portfolios/holdings");
    expect(all.status).toBe(200);
    const vti = all.body.rows.find((r: { key: string }) => r.key === "stock:VTI");
    expect(vti).toMatchObject({ quantity: 40, value: 12000, cost: 9200, avgCost: 230, priced: "live" });
    expect(vti.lines.map((l: { portfolioName: string; quantity: number }) => [l.portfolioName, l.quantity])).toEqual([
      ["Rollover IRA", 30],
      ["Brokerage", 10],
    ]);
    expect(all.body.rows.find((r: { kind: string }) => r.kind === "cash")).toMatchObject({ value: 1500 });
    expect(all.body.total).toBe(await tileValue([taxable, ira]));

    const retirement = await call("GET", "/api/portfolios/holdings?group=retirement");
    expect(retirement.body.rows.find((r: { key: string }) => r.key === "stock:VTI")).toMatchObject({ quantity: 30, value: 9000, cost: 7200 });
    const cash = retirement.body.rows.find((r: { kind: string }) => r.kind === "cash");
    expect(cash).toMatchObject({ value: 1000, lines: [{ portfolioId: ira, cash: 1000, linked: false }] });
    expect(retirement.body.total).toBe(10000);
    expect(retirement.body.total).toBe(await tileValue([ira]));

    // A group with no Portfolios has nothing to list.
    expect((await call("GET", "/api/portfolios/holdings?group=other")).body).toEqual({ total: 0, rows: [] });
  });

  it("lists a Linked Portfolio's Broker cash and prices its unquoted Position at its Broker mark", async () => {
    positions = [{ symbol: "MSFT", instrumentType: "EQUITY", quantity: 2, averagePrice: 300, markPrice: 310, multiplier: 1 }] as BrokerPosition[];
    balances = { cash: 750 };
    const res = await call("POST", "/api/portfolios/linked", { brokerId: "fake", accountId: "M-1", name: "Broker" });
    expect(res.status).toBe(201);
    const holdings = (await call("GET", "/api/portfolios/holdings?group=taxable")).body;
    expect(holdings.rows.find((r: { key: string }) => r.key === "stock:MSFT")).toMatchObject({ value: 620, priced: "mark" });
    expect(holdings.rows.find((r: { kind: string }) => r.kind === "cash")).toMatchObject({ value: 750, lines: [{ portfolioName: "Broker", linked: true, cash: 750 }] });
    expect(holdings.total).toBe(await tileValue([res.body.id]));
  });

  it("reads a Linked Portfolio at its last sync, leaving syncing to GET /values", async () => {
    balances = { cash: 100 };
    expect((await call("POST", "/api/portfolios/linked", { brokerId: "fake", accountId: "M-1", name: "Broker" })).status).toBe(201);
    balances = { cash: 900 };
    expect((await call("GET", "/api/portfolios/holdings")).body.total).toBe(100);
    await call("GET", "/api/portfolios/values");
    expect((await call("GET", "/api/portfolios/holdings")).body.total).toBe(900);
  });

  it("lists a long in one Portfolio and a short of the same symbol in another as two rows, never netted", async () => {
    const manualId = await manual("Brokerage", "taxable", 0);
    await buy(manualId, "VTI", 10, 200);
    positions = [{ symbol: "VTI", instrumentType: "EQUITY", quantity: -5, averagePrice: 320, markPrice: 310, multiplier: 1 }] as BrokerPosition[];
    const linked = await call("POST", "/api/portfolios/linked", { brokerId: "fake", accountId: "M-1", name: "Margin" });
    expect(linked.status).toBe(201);

    const res = (await call("GET", "/api/portfolios/holdings")).body;
    const vti = res.rows.filter((r: { kind: string; symbol?: string }) => r.kind === "stock" && r.symbol === "VTI");
    expect(vti).toHaveLength(2);
    expect(res.rows.find((r: { key: string }) => r.key === "stock:VTI")).toMatchObject({ direction: "long", quantity: 10, value: 3000, cost: 2000 });
    expect(res.rows.find((r: { key: string }) => r.key === "stock:VTI:short")).toMatchObject({
      direction: "short",
      quantity: -5,
      value: -1500,
      cost: -1600,
      avgCost: 320,
      gain: 100,
      lines: [{ portfolioName: "Margin", quantity: -5 }],
    });
    expect(res.total).toBe(1500);
    expect(res.total).toBe(await tileValue([manualId, linked.body.id]));
    // Both are taxable: the Taxable tile's Holdings keep them apart too, and total its value.
    const taxable = (await call("GET", "/api/portfolios/holdings?group=taxable")).body;
    expect(taxable.rows.map((r: { key: string }) => r.key).filter((k: string) => k.startsWith("stock:"))).toEqual(["stock:VTI", "stock:VTI:short"]);
    expect(taxable.total).toBe(await tileValue([manualId, linked.body.id]));
  });

  it("refuses a group that isn't one", async () => {
    await manual("Mine", "taxable", 100);
    expect((await call("GET", "/api/portfolios/holdings?group=crypto")).status).toBe(400);
  });
});
