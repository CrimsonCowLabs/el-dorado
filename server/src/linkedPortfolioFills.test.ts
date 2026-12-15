import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Broker, BrokerFill, BrokerOrderRequest } from "@crimsoncowlabs/el-dorado-plugin-api";
import { createPaperBroker } from "@crimsoncowlabs/el-dorado-plugin-paper-broker/paperBroker";

// Importing a Linked Portfolio's Transactions from its Broker's fills (ADR-0011, eodgooch/OpenTerminal#197), tested
// against plugins/paper-broker, the reference Broker. Its seeded margin account has four fills:
// AAPL (2026-01-15), MSFT (2026-02-10) and the two Legs of a SPY put spread (2026-04-01, one
// order). Linking, "import older history" and the Transactions list are called over HTTP, the
// way the web app calls them; the start-up catch-up and live updates through the fill importer
// the server starts. Same tmp-DB-and-dynamic-import pattern as linkedPortfolio.test.ts.

let tmpDir: string;
let db: (typeof import("./db.js"))["db"];
let brokerRegistry: (typeof import("./plugins/brokers.js"))["brokerRegistry"];
let fills: typeof import("./linkedPortfolioFills.js");
let baseUrl: string;
let close: () => void;

/** The paper broker each test links to, fresh from its seed. */
let paper: Broker;
let paperOn = true;
/** A Broker with no stream of live fills, so the core polls it. */
let pollOnly: Broker;
let pollOnlyFills: BrokerFill[] = [];
let pollOnlyFailing = false;

/**
 * "Today", for the 365-day window: one year after 2026-02-01, so AAPL is older than that. At
 * 10:00 ET, in core, so the paper broker fills a limit order at once (ADR-0013).
 */
const TODAY = new Date("2027-02-01T15:00:00.000Z");

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-linked-fills-test-"));
  process.env.DATA_DIR = tmpDir;
  ({ db } = await import("./db.js"));
  ({ brokerRegistry } = await import("./plugins/brokers.js"));
  fills = await import("./linkedPortfolioFills.js");
  const { portfolioRouter } = await import("./routes/portfolio.js");
  // Forwarded, so each test gets a fresh paper broker under the one registered id.
  const forward = (get: () => Broker): Broker =>
    new Proxy({} as Broker, {
      get: (_t, key) => {
        const value = (get() as unknown as Record<PropertyKey, unknown>)[key];
        return typeof value === "function" ? value.bind(get()) : value;
      },
      has: (_t, key) => key in get(),
    });
  brokerRegistry.register({ pluginId: "paper-broker", enabled: () => paperOn, broker: forward(() => paper) });
  pollOnly = {
    ...createPaperBroker(),
    name: "Poll-only broker",
    accounts: async () => [{ id: "P-1", name: "Polled" }],
    positions: async () => [],
    balances: async () => ({ cash: 0 }),
    fills: async (_account, { since, until } = {}) => {
      if (pollOnlyFailing) throw new Error("broker down");
      return pollOnlyFills.filter((f) => (!since || f.executedAt >= since) && (!until || f.executedAt < until));
    },
  };
  delete (pollOnly as Partial<Broker>).subscribeFills;
  brokerRegistry.register({ pluginId: "poll-only", enabled: () => true, broker: pollOnly });

  const app = express();
  app.use(express.json());
  app.use((await import("./auth.js")).actAs());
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
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(TODAY);
  paper = createPaperBroker({ now: () => new Date() });
  paperOn = true;
  pollOnlyFills = [];
  pollOnlyFailing = false;
  db.prepare("DELETE FROM transactions").run();
  db.prepare("DELETE FROM portfolios WHERE name != 'Main'").run();
});

afterEach(() => {
  vi.useRealTimers();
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

async function link(brokerId = "paper-broker", accountId = "PAPER-MARGIN"): Promise<number> {
  const res = await call("POST", "/api/portfolios/linked", { brokerId, accountId });
  expect(res.status).toBe(201);
  return res.body.id;
}

type Tx = { symbol: string; side: string; strike: number | null; source: string; spread_id: string | null; executed_at: string };
async function transactions(id: number): Promise<Tx[]> {
  const res = await call("GET", `/api/portfolios/${id}/transactions`);
  expect(res.status).toBe(200);
  return res.body;
}
const symbols = (txs: Tx[]) => txs.map((t) => t.symbol).sort();

const buyAapl = (clientOrderId: string): BrokerOrderRequest => ({
  clientOrderId,
  legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "BUY", quantity: 5 }],
  type: "limit",
  timeInForce: "day",
  limitPrice: 190,
});

const ironCondor: BrokerOrderRequest = {
  clientOrderId: "ic-1",
  legs: [
    { instrumentType: "OPTION", symbol: "QQQ", optionType: "PUT", strike: 380, expiration: "2027-03-19", side: "BUY", quantity: 1 },
    { instrumentType: "OPTION", symbol: "QQQ", optionType: "PUT", strike: 390, expiration: "2027-03-19", side: "SELL", quantity: 1 },
    { instrumentType: "OPTION", symbol: "QQQ", optionType: "CALL", strike: 450, expiration: "2027-03-19", side: "SELL", quantity: 1 },
    { instrumentType: "OPTION", symbol: "QQQ", optionType: "CALL", strike: 460, expiration: "2027-03-19", side: "BUY", quantity: 1 },
  ],
  type: "limit",
  timeInForce: "day",
  limitPrice: 2.1,
  priceEffect: "credit",
};

describe("linking an account", () => {
  it("imports the last 365 days of its Broker's fills, marked as from the Broker", async () => {
    const id = await link();
    const txs = await transactions(id);
    // AAPL was bought more than 365 days ago.
    expect(symbols(txs)).toEqual(["MSFT", "SPY", "SPY"]);
    expect(txs.every((t) => t.source === "broker")).toBe(true);
    expect(txs.find((t) => t.symbol === "MSFT")).toMatchObject({ side: "BUY", quantity: 20, price: 410, executed_at: "2026-02-10T14:30:00.000Z" });
  });

  it("gives a multi-leg fill's Legs one spread_id, and a single-leg fill none", async () => {
    const id = await link();
    const txs = await transactions(id);
    const [short, long] = [txs.find((t) => t.strike === 520)!, txs.find((t) => t.strike === 510)!];
    expect(short).toMatchObject({ symbol: "SPY", side: "SELL", option_type: "PUT", expiration: "2027-01-15" });
    expect(short.spread_id).toBeTruthy();
    expect(long.spread_id).toBe(short.spread_id);
    expect(txs.find((t) => t.symbol === "MSFT")!.spread_id).toBeNull();
  });

  it("says how far back its history goes", async () => {
    await link();
    const list = await call("GET", "/api/portfolios");
    const linked = list.body.find((p: { link: unknown }) => p.link);
    expect(linked.link.fillsFrom).toBe("2026-02-01T15:00:00.000Z");
  });
});

describe("importing older history", () => {
  it("goes 365 days further back each time, never duplicating what's there", async () => {
    const id = await link();
    const res = await call("POST", `/api/portfolios/${id}/fills/import-older`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ imported: 1, fillsFrom: "2025-02-01T15:00:00.000Z" });
    expect(symbols(await transactions(id))).toEqual(["AAPL", "MSFT", "SPY", "SPY"]);

    const again = await call("POST", `/api/portfolios/${id}/fills/import-older`);
    expect(again.body).toEqual({ imported: 0, fillsFrom: "2024-02-02T15:00:00.000Z" });
    expect(await transactions(id)).toHaveLength(4);
  });

  it("is refused for a manual Portfolio, and while the Broker's plugin is off", async () => {
    const main = db.prepare("SELECT id FROM portfolios WHERE name = 'Main'").get() as { id: number };
    expect((await call("POST", `/api/portfolios/${main.id}/fills/import-older`)).status).toBe(404);
    const id = await link();
    paperOn = false;
    const res = await call("POST", `/api/portfolios/${id}/fills/import-older`);
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/switched off/);
    expect(await transactions(id)).toHaveLength(3);
  });

  it("imports the last 365 days first when linking couldn't", async () => {
    pollOnlyFailing = true;
    const id = await link("poll-only", "P-1");
    pollOnlyFailing = false;
    pollOnlyFills = [
      { id: "R-1", symbol: "AMD", instrumentType: "EQUITY", side: "BUY", quantity: 1, price: 1, executedAt: "2026-12-01T00:00:00.000Z" },
    ];
    const res = await call("POST", `/api/portfolios/${id}/fills/import-older`);
    expect(res.body).toEqual({ imported: 1, fillsFrom: "2026-02-01T15:00:00.000Z" });
  });

  it("answers 502 and imports nothing when the Broker fails", async () => {
    const id = await link("poll-only", "P-1");
    pollOnlyFailing = true;
    const res = await call("POST", `/api/portfolios/${id}/fills/import-older`);
    expect(res.status).toBe(502);
    expect(res.body.error).toMatch(/broker down/);
  });
});

describe("the fill importer the server starts", () => {
  let importer: ReturnType<(typeof import("./linkedPortfolioFills.js"))["startFillImports"]> | undefined;
  afterEach(() => {
    importer?.stop();
    importer = undefined;
  });

  it("catches up at start-up on the fills made while the server was down, without duplicates", async () => {
    const id = await link();
    // The server goes down; an order fills at the Broker meanwhile.
    vi.setSystemTime(new Date("2027-02-03T15:00:00.000Z"));
    await paper.placeOrder("PAPER-MARGIN", buyAapl("down-1"));
    vi.setSystemTime(new Date("2027-02-05T09:00:00.000Z"));
    importer = fills.startFillImports(brokerRegistry, { pollMs: 60_000 });
    await importer.ready;
    const txs = await transactions(id);
    expect(symbols(txs)).toEqual(["AAPL", "MSFT", "SPY", "SPY"]);
    expect(txs.find((t) => t.symbol === "AAPL")).toMatchObject({ source: "broker", executed_at: "2027-02-03T15:00:00.000Z" });
    // A second start-up asks again, overlapping what it already has, and adds nothing.
    importer.stop();
    importer = fills.startFillImports(brokerRegistry, { pollMs: 60_000 });
    await importer.ready;
    expect(await transactions(id)).toHaveLength(4);
  });

  it("imports a live fill from the Broker's update stream as it happens", async () => {
    const id = await link();
    importer = fills.startFillImports(brokerRegistry, { pollMs: 60_000 });
    await importer.ready;
    const placed = await paper.placeOrder("PAPER-MARGIN", ironCondor);
    expect(placed.status).toBe("filled");
    // No poll and no reload: the stream delivered all four Legs.
    const legs = (await transactions(id)).filter((t) => t.symbol === "QQQ");
    expect(legs).toHaveLength(4);
    expect(legs.every((t) => t.source === "broker")).toBe(true);
    expect(new Set(legs.map((t) => t.spread_id)).size).toBe(1);
    expect(legs[0].spread_id).toBeTruthy();
    // Nor is a streamed fill imported a second time by a later catch-up.
    expect(await fills.catchUpFills(brokerRegistry, id)).toMatchObject({ ok: true, imported: 0 });
    expect((await transactions(id)).filter((t) => t.symbol === "QQQ")).toHaveLength(4);
  });

  it("still catches up a streamed Portfolio now and then, for a fill the stream missed", async () => {
    const id = await link();
    importer = fills.startFillImports(brokerRegistry, { pollMs: 60_000, streamCatchUpMs: 5 * 60_000 });
    await importer.ready;
    // The stream goes quiet: the Broker's fills carry on without reaching the subscription.
    paper = createPaperBroker({ now: () => new Date() });
    await paper.placeOrder("PAPER-MARGIN", buyAapl("missed-1"));
    await importer.tick();
    expect(symbols(await transactions(id))).not.toContain("AAPL");
    vi.setSystemTime(new Date(TODAY.getTime() + 5 * 60_000));
    await importer.tick();
    expect(symbols(await transactions(id))).toContain("AAPL");
  });

  it("stops listening while the Broker's plugin is off, and catches up once it's back on", async () => {
    const id = await link();
    importer = fills.startFillImports(brokerRegistry, { pollMs: 60_000 });
    await importer.ready;
    paperOn = false;
    await importer.tick();
    await paper.placeOrder("PAPER-MARGIN", buyAapl("off-1"));
    expect(symbols(await transactions(id))).not.toContain("AAPL");
    paperOn = true;
    await importer.tick();
    expect(symbols(await transactions(id))).toContain("AAPL");
  });

  it("polls a Broker with no update stream", async () => {
    const id = await link("poll-only", "P-1");
    importer = fills.startFillImports(brokerRegistry, { pollMs: 60_000 });
    await importer.ready;
    pollOnlyFills = [
      { id: "X-1", orderId: "O-1", symbol: "NVDA", instrumentType: "EQUITY", side: "BUY", quantity: 3, price: 120, executedAt: "2027-02-01T11:00:00.000Z" },
    ];
    await importer.tick();
    expect(await transactions(id)).toMatchObject([{ symbol: "NVDA", source: "broker", spread_id: null }]);
  });

  it("skips a fill it can't use, and keeps the ones it can", async () => {
    pollOnlyFills = [
      { id: "", symbol: "NOID", instrumentType: "EQUITY", side: "BUY", quantity: 1, price: 1, executedAt: "2027-01-02T00:00:00.000Z" },
      { id: "B-1", symbol: "BAD", instrumentType: "EQUITY", side: "BUY", quantity: 0, price: 1, executedAt: "2027-01-02T00:00:00.000Z" },
      { id: "B-2", symbol: "BAD", instrumentType: "OPTION", side: "BUY", quantity: 1, price: 1, executedAt: "2027-01-02T00:00:00.000Z" },
      { id: "B-3", symbol: "BAD", instrumentType: "EQUITY", side: "BUY", quantity: 1, price: 1, executedAt: "not a date" },
      { id: "OK-1", symbol: "GOOD", instrumentType: "EQUITY", side: "SELL", quantity: 1, price: 1, executedAt: "2027-01-02T00:00:00.000Z" },
    ] as BrokerFill[];
    const id = await link("poll-only", "P-1");
    expect(symbols(await transactions(id))).toEqual(["GOOD"]);
    // Linking took the usable one; a later round adds nothing.
    importer = fills.startFillImports(brokerRegistry, { pollMs: 60_000 });
    await importer.ready;
    expect(symbols(await transactions(id))).toEqual(["GOOD"]);
  });
});

describe("importing fills", () => {
  const leg = (id: string, strike: number, side: "BUY" | "SELL"): BrokerFill => ({
    id,
    orderId: "O-9",
    symbol: "IWM",
    instrumentType: "OPTION",
    optionType: "CALL",
    strike,
    expiration: "2027-06-18",
    side,
    quantity: 1,
    price: 1,
    executedAt: "2027-01-20T15:00:00.000Z",
  });

  it("groups a Leg that arrives after the rest of its order with them", async () => {
    const id = await link("poll-only", "P-1");
    expect(fills.importFills(id, [leg("L-1", 200, "SELL")])).toBe(1);
    expect((await transactions(id))[0].spread_id).toBeNull();
    expect(fills.importFills(id, [leg("L-2", 210, "BUY"), leg("L-1", 200, "SELL")])).toBe(1);
    const txs = await transactions(id);
    expect(txs).toHaveLength(2);
    expect(txs[0].spread_id).toBeTruthy();
    expect(txs[1].spread_id).toBe(txs[0].spread_id);
  });

  it("doesn't group the parts of a single-instrument order filled in pieces", async () => {
    const id = await link("poll-only", "P-1");
    fills.importFills(id, [leg("P-1", 200, "BUY"), leg("P-2", 200, "BUY")]);
    expect((await transactions(id)).map((t) => t.spread_id)).toEqual([null, null]);
  });
});

describe("the manual-edit lock", () => {
  it("still refuses a hand-entered Transaction on a Linked Portfolio whose fills were imported", async () => {
    const id = await link();
    const res = await call("POST", `/api/portfolios/${id}/transactions`, {
      symbol: "AAPL",
      side: "BUY",
      quantity: 1,
      price: 1,
      executed_at: "2027-01-02T15:00:00.000Z",
    });
    expect(res.status).toBe(409);
    expect(await transactions(id)).toHaveLength(3);
  });
});
