import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Broker, BrokerBalances, BrokerPosition } from "@crimsoncowlabs/el-dorado-plugin-api";

// GET /api/portfolios/values (#104, #112): the Accounts page's one priced snapshot, the balance and
// each Account Type group's total, each with its Holdings (every Position across its Portfolios,
// merged, with one cash row), so a tile's value and its Holdings' total always agree. Same tmp-DB,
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

/** GET /values: the Accounts page's one priced snapshot (#112). */
async function snapshot(): Promise<any> {
  const res = await call("GET", "/api/portfolios/values");
  expect(res.status).toBe(200);
  return res.body;
}
type Tile = "total" | "taxable" | "retirement" | "other";
/** The Holdings of a tile: Balance's, or a group's. */
const holdingsOf = (body: any, tile: Tile) => (tile === "total" ? body.holdings : body.groups.find((g: { id: string }) => g.id === tile).holdings);
/** A tile's value: the balance, or a group's total. */
const tileOf = (body: any, tile: Tile) => (tile === "total" ? body.total : body.groups.find((g: { id: string }) => g.id === tile).total);

describe("GET /values: the tiles and Holdings from one snapshot (#104, #112)", () => {
  it("shows a symbol held in a taxable and an IRA Portfolio once on Balance, and only the IRA's share on Retirement", async () => {
    const taxable = await manual("Brokerage", "taxable", 500);
    const ira = await manual("Rollover IRA", "traditional_ira", 1000);
    await buy(taxable, "VTI", 10, 200);
    await buy(ira, "VTI", 30, 240);

    const body = await snapshot();
    const all = holdingsOf(body, "total");
    const vti = all.rows.find((r: { key: string }) => r.key === "stock:VTI");
    expect(vti).toMatchObject({ quantity: 40, value: 12000, cost: 9200, avgCost: 230, priced: "live" });
    expect(vti.lines.map((l: { portfolioName: string; quantity: number }) => [l.portfolioName, l.quantity])).toEqual([
      ["Rollover IRA", 30],
      ["Brokerage", 10],
    ]);
    expect(all.rows.find((r: { kind: string }) => r.kind === "cash")).toMatchObject({ value: 1500 });
    expect(body.total).toBe(3500 + 10000);

    const retirement = holdingsOf(body, "retirement");
    expect(retirement.rows.find((r: { key: string }) => r.key === "stock:VTI")).toMatchObject({ quantity: 30, value: 9000, cost: 7200 });
    const cash = retirement.rows.find((r: { kind: string }) => r.kind === "cash");
    expect(cash).toMatchObject({ value: 1000, lines: [{ portfolioId: ira, cash: 1000, linked: false }] });
    expect(tileOf(body, "retirement")).toBe(10000);
    expect(tileOf(body, "taxable")).toBe(3500);

    // A group with no Portfolios has nothing to list, and is worth nothing.
    expect(holdingsOf(body, "other")).toEqual({ total: 0, rows: [] });
    expect(tileOf(body, "other")).toBe(0);
  });

  it("totals each tile as its Holdings do, and as its Portfolios' values add up", async () => {
    const taxable = await manual("Brokerage", "taxable", 500);
    const roth = await manual("Roth", "roth_ira", -250);
    const ira = await manual("Rollover IRA", "traditional_ira", 1000);
    const hsa = await manual("HSA", "hsa", 40);
    await buy(taxable, "VTI", 10, 200);
    await buy(ira, "VTI", 3, 240);
    // MSFT has no quote: valued at cost, in the tile and in Holdings alike.
    await buy(hsa, "MSFT", 2, 300);

    const body = await snapshot();
    const valueOf = (ids: number[]) =>
      body.portfolios.filter((v: { id: number }) => ids.includes(v.id)).reduce((sum: number, v: { value: number }) => sum + v.value, 0);
    const expected: Record<Tile, number> = { total: 3500 - 250 + 1900 + 640, taxable: 3500, retirement: -250 + 1900, other: 640 };
    const members: Record<Tile, number[]> = { total: [taxable, roth, ira, hsa], taxable: [taxable], retirement: [roth, ira], other: [hsa] };
    for (const tile of ["total", "taxable", "retirement", "other"] as const) {
      expect(tileOf(body, tile)).toBe(expected[tile]);
      expect(holdingsOf(body, tile).total).toBe(tileOf(body, tile));
      expect(valueOf(members[tile])).toBe(tileOf(body, tile));
    }
  });

  it("lists each group's Portfolios in the Accounts page's order: Taxable, Retirement, Other, each by Account Type, then oldest first", async () => {
    const k401 = await manual("401(k)", "401k");
    const roth = await manual("Roth", "roth_ira");
    const trad = await manual("IRA", "traditional_ira");
    const roth2 = await manual("Roth 2", "roth_ira");
    const other = await manual("Other", "other");
    const hsa = await manual("HSA", "hsa");
    const body = await snapshot();
    expect(body.groups.map((g: { id: string; label: string; portfolioIds: number[] }) => [g.id, g.label, g.portfolioIds])).toEqual([
      ["taxable", "Taxable", []],
      ["retirement", "Retirement", [trad, roth, roth2, k401]],
      ["other", "Other", [hsa, other]],
    ]);
    expect(body.portfolios.map((v: { id: number }) => v.id)).toEqual([k401, roth, trad, roth2, other, hsa]);
  });

  it("lists a Linked Portfolio's Broker cash and prices its unquoted Position at its Broker mark", async () => {
    positions = [{ symbol: "MSFT", instrumentType: "EQUITY", quantity: 2, averagePrice: 300, markPrice: 310, multiplier: 1 }] as BrokerPosition[];
    balances = { cash: 750 };
    const res = await call("POST", "/api/portfolios/linked", { brokerId: "fake", accountId: "M-1", name: "Broker" });
    expect(res.status).toBe(201);
    const body = await snapshot();
    const holdings = holdingsOf(body, "taxable");
    expect(holdings.rows.find((r: { key: string }) => r.key === "stock:MSFT")).toMatchObject({ value: 620, priced: "mark" });
    expect(holdings.rows.find((r: { kind: string }) => r.kind === "cash")).toMatchObject({ value: 750, lines: [{ portfolioName: "Broker", linked: true, cash: 750 }] });
    expect(holdings.total).toBe(1370);
    expect(tileOf(body, "taxable")).toBe(1370);
  });

  it("syncs a Linked Portfolio before pricing, so its tiles and its Holdings both show what its Broker reports now", async () => {
    balances = { cash: 100 };
    expect((await call("POST", "/api/portfolios/linked", { brokerId: "fake", accountId: "M-1", name: "Broker" })).status).toBe(201);
    balances = { cash: 900 };
    const body = await snapshot();
    expect(body.total).toBe(900);
    expect(holdingsOf(body, "total").total).toBe(900);
    expect(tileOf(body, "taxable")).toBe(900);
    expect(holdingsOf(body, "taxable").total).toBe(900);
  });

  it("lists a long in one Portfolio and a short of the same symbol in another as two rows, never netted", async () => {
    const manualId = await manual("Brokerage", "taxable", 0);
    await buy(manualId, "VTI", 10, 200);
    positions = [{ symbol: "VTI", instrumentType: "EQUITY", quantity: -5, averagePrice: 320, markPrice: 310, multiplier: 1 }] as BrokerPosition[];
    const linked = await call("POST", "/api/portfolios/linked", { brokerId: "fake", accountId: "M-1", name: "Margin" });
    expect(linked.status).toBe(201);

    const body = await snapshot();
    const res = holdingsOf(body, "total");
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
    expect(body.total).toBe(1500);
    // Both are taxable: the Taxable tile's Holdings keep them apart too, and total its value.
    const taxable = holdingsOf(body, "taxable");
    expect(taxable.rows.map((r: { key: string }) => r.key).filter((k: string) => k.startsWith("stock:"))).toEqual(["stock:VTI", "stock:VTI:short"]);
    expect(taxable.total).toBe(tileOf(body, "taxable"));
  });
});
