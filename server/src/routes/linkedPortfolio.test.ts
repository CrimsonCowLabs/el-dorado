import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Broker, BrokerBalances, BrokerPosition } from "@openterminal/plugin-api";

// Linked Portfolios (ADR-0011, #196): linking a Broker account, Broker-sourced Positions and
// balances, and the lock on hand-entered Transactions. Same tmp-DB-and-dynamic-import pattern
// as portfolio.test.ts, since db.ts opens its sqlite file at import time. The routers are
// mounted on a real express app and called over HTTP, the way the web app calls them.

let tmpDir: string;
let db: (typeof import("../db.js"))["db"];
let brokerRegistry: (typeof import("../plugins/brokers.js"))["brokerRegistry"];
let runProposeTransactionTool: (typeof import("../llm/transactionTools.js"))["runProposeTransactionTool"];
let baseUrl: string;
let close: () => void;

/** The fake Broker's state, which each test sets. */
let brokerOn = true;
let positions: BrokerPosition[] = [];
let balances: BrokerBalances = { cash: 0 };
let failing = false;

const refuse = async (): Promise<never> => {
  throw new Error("orders aren't part of #196");
};
const fakeBroker: Broker = {
  name: "Fake broker",
  limits: { maxLegs: 4, instrumentTypes: ["EQUITY", "OPTION"], orderTypes: ["market", "limit"], timeInForce: ["day"] },
  accounts: async () => [
    { id: "M-1", name: "Margin" },
    { id: "IRA-1", name: "Roth IRA", environment: "sandbox" },
  ],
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
  tmpDir = mkdtempSync(join(tmpdir(), "openterminal-linked-portfolio-test-"));
  process.env.DATA_DIR = tmpDir;
  ({ db } = await import("../db.js"));
  ({ brokerRegistry } = await import("../plugins/brokers.js"));
  ({ runProposeTransactionTool } = await import("../llm/transactionTools.js"));
  const { portfolioRouter } = await import("./portfolio.js");
  const { pendingActionsRouter } = await import("./pendingActions.js");
  const { brokersRouter } = await import("./brokers.js");
  brokerRegistry.register({ pluginId: "fake", enabled: () => brokerOn, broker: fakeBroker });

  const app = express();
  app.use(express.json());
  app.use("/api/portfolios", portfolioRouter);
  app.use("/api/portfolios", pendingActionsRouter);
  app.use("/api/brokers", brokersRouter);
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
  brokerOn = true;
  failing = false;
  positions = [];
  balances = { cash: 0 };
  // Each test links afresh; deleting the portfolios drops their links (ON DELETE CASCADE).
  db.prepare("DELETE FROM pending_actions").run();
  db.prepare("DELETE FROM transactions").run();
  db.prepare("DELETE FROM portfolios WHERE name != 'Main'").run();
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

async function link(accountId = "M-1", name?: string): Promise<number> {
  const res = await call("POST", "/api/portfolios/linked", { brokerId: "fake", accountId, ...(name ? { name } : {}) });
  expect(res.status).toBe(201);
  return res.body.id;
}

const aTransaction = { symbol: "AAPL", side: "BUY", quantity: 1, price: 100, executed_at: "2026-01-02T15:00:00.000Z" };

describe("the Broker list", () => {
  it("lists every registered Broker with its limits, and whether its plugin is on", async () => {
    brokerOn = false;
    const res = await call("GET", "/api/brokers");
    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      {
        id: "fake",
        name: "Fake broker",
        enabled: false,
        limits: { maxLegs: 4, instrumentTypes: ["EQUITY", "OPTION"], orderTypes: ["market", "limit"], timeInForce: ["day"] },
      },
    ]);
  });

  it("lists a Broker's accounts, saying which Linked Portfolio each is linked to", async () => {
    const id = await link("IRA-1");
    const res = await call("GET", "/api/brokers/fake/accounts");
    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      { id: "M-1", name: "Margin", environment: "sandbox", linkedPortfolioId: null },
      { id: "IRA-1", name: "Roth IRA", environment: "sandbox", linkedPortfolioId: id },
    ]);
  });

  it("answers 404 for the accounts of a Broker that isn't registered or whose plugin is off", async () => {
    expect((await call("GET", "/api/brokers/nope/accounts")).status).toBe(404);
    brokerOn = false;
    expect((await call("GET", "/api/brokers/fake/accounts")).status).toBe(404);
  });
});

describe("linking an account", () => {
  it("makes a Linked Portfolio named after the Broker and account, and stores the link", async () => {
    const res = await call("POST", "/api/portfolios/linked", { brokerId: "fake", accountId: "M-1" });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      name: "Fake broker Margin",
      link: { brokerId: "fake", accountId: "M-1", accountName: "Margin", environment: "sandbox" },
    });
    const list = await call("GET", "/api/portfolios");
    expect(list.body.find((p: { id: number }) => p.id === res.body.id)).toMatchObject({
      name: "Fake broker Margin",
      link: { brokerId: "fake", accountId: "M-1", accountName: "Margin", environment: "sandbox" },
    });
    // A manual Portfolio has no link.
    expect(list.body.find((p: { name: string }) => p.name === "Main")).toMatchObject({ link: null });
  });

  it("takes a name of the user's choosing", async () => {
    const id = await link("M-1", "My margin");
    const list = await call("GET", "/api/portfolios");
    expect(list.body.find((p: { id: number }) => p.id === id).name).toBe("My margin");
  });

  it("gives one Linked Portfolio per linked account of one login", async () => {
    const margin = await link("M-1");
    const ira = await link("IRA-1");
    expect(margin).not.toBe(ira);
  });

  it("refuses to link an account that is already linked", async () => {
    await link("M-1");
    const res = await call("POST", "/api/portfolios/linked", { brokerId: "fake", accountId: "M-1", name: "Again" });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/already linked/);
  });

  it("refuses an account the Broker doesn't have, a Broker that isn't there, and a Broker whose plugin is off", async () => {
    expect((await call("POST", "/api/portfolios/linked", { brokerId: "fake", accountId: "NOPE" })).status).toBe(404);
    expect((await call("POST", "/api/portfolios/linked", { brokerId: "nope", accountId: "M-1" })).status).toBe(404);
    brokerOn = false;
    expect((await call("POST", "/api/portfolios/linked", { brokerId: "fake", accountId: "M-1" })).status).toBe(404);
  });

  it("refuses a body without a brokerId and accountId", async () => {
    expect((await call("POST", "/api/portfolios/linked", { brokerId: "fake" })).status).toBe(400);
  });
});

describe("a Linked Portfolio's Positions and balances", () => {
  it("are the ones its Broker reports, not worked out from its Transactions", async () => {
    const id = await link();
    // A Transaction that would make a 5-share AAPL Position under average cost.
    db.prepare(
      "INSERT INTO transactions (portfolio_id, symbol, side, quantity, price, executed_at) VALUES (?, 'AAPL', 'BUY', 5, 10, '2026-01-01')"
    ).run(id);
    positions = [
      { symbol: "MSFT", instrumentType: "EQUITY", quantity: 10, averagePrice: 300 },
      { symbol: "SPY", instrumentType: "OPTION", optionType: "PUT", strike: 500, expiration: "2026-03-20", quantity: -2, averagePrice: 4.5 },
    ];
    balances = { cash: 1234.5, buyingPower: 2000, netLiquidation: 5000 };

    const res = await call("GET", `/api/portfolios/${id}/positions`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      { symbol: "MSFT", instrumentType: "EQUITY", optionType: null, strike: null, expiration: null, quantity: 10, avgCost: 300, realizedPnl: 0, multiplier: 1 },
      { symbol: "SPY", instrumentType: "OPTION", optionType: "PUT", strike: 500, expiration: "2026-03-20", quantity: -2, avgCost: 4.5, realizedPnl: 0, multiplier: 100 },
    ]);

    const bal = await call("GET", `/api/portfolios/${id}/balances`);
    expect(bal.status).toBe(200);
    expect(bal.body).toMatchObject({ cash: 1234.5, buyingPower: 2000, netLiquidation: 5000, currency: "USD" });
    expect(typeof bal.body.syncedAt).toBe("string");
  });

  it("drop a Broker position that isn't usable", async () => {
    const id = await link();
    positions = [
      { symbol: "OK", instrumentType: "EQUITY", quantity: 1 },
      { symbol: "", instrumentType: "EQUITY", quantity: 1 },
      { symbol: "FUT", instrumentType: "FUTURE" as never, quantity: 1 },
      { symbol: "NAN", instrumentType: "EQUITY", quantity: Number.NaN },
    ];
    const res = await call("GET", `/api/portfolios/${id}/positions`);
    expect(res.body.map((p: { symbol: string }) => p.symbol)).toEqual(["OK"]);
  });

  it("stay at the last sync while the Broker fails or its plugin is off", async () => {
    const id = await link();
    positions = [{ symbol: "MSFT", instrumentType: "EQUITY", quantity: 10, averagePrice: 300 }];
    await call("GET", `/api/portfolios/${id}/positions`);
    positions = [{ symbol: "MSFT", instrumentType: "EQUITY", quantity: 99, averagePrice: 300 }];
    failing = true;
    expect((await call("GET", `/api/portfolios/${id}/positions`)).body).toMatchObject([{ symbol: "MSFT", quantity: 10 }]);
    failing = false;
    brokerOn = false;
    expect((await call("GET", `/api/portfolios/${id}/positions`)).body).toMatchObject([{ symbol: "MSFT", quantity: 10 }]);
  });

  it("are taken from the Broker when the account is linked", async () => {
    positions = [{ symbol: "MSFT", instrumentType: "EQUITY", quantity: 3 }];
    const id = await link();
    brokerOn = false;
    expect((await call("GET", `/api/portfolios/${id}/positions`)).body).toMatchObject([{ symbol: "MSFT", quantity: 3 }]);
  });

  it("a manual Portfolio has no Broker balances", async () => {
    const main = db.prepare("SELECT id FROM portfolios WHERE name = 'Main'").get() as { id: number };
    expect((await call("GET", `/api/portfolios/${main.id}/balances`)).status).toBe(404);
  });
});

describe("the manual-edit lock on a Linked Portfolio", () => {
  it("refuses adding a Transaction by hand, or a Credit Spread", async () => {
    const id = await link();
    const res = await call("POST", `/api/portfolios/${id}/transactions`, aTransaction);
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/Linked Portfolio/);
    const spread = await call("POST", `/api/portfolios/${id}/credit-spreads`, {
      symbol: "SPY",
      option_type: "PUT",
      expiration: "2026-03-20",
      quantity: 1,
      executed_at: "2026-01-02T15:00:00.000Z",
      short_strike: 500,
      short_price: 3,
      long_strike: 495,
      long_price: 2,
    });
    expect(spread.status).toBe(409);
    expect(db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE portfolio_id = ?").get(id)).toEqual({ n: 0 });
  });

  it("refuses deleting one of its Transactions", async () => {
    const id = await link();
    const tx = db
      .prepare("INSERT INTO transactions (portfolio_id, symbol, side, quantity, price, executed_at) VALUES (?, 'AAPL', 'BUY', 1, 1, '2026-01-01')")
      .run(id);
    const res = await call("DELETE", `/api/portfolios/${id}/transactions/${tx.lastInsertRowid}`);
    expect(res.status).toBe(409);
    expect(db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE portfolio_id = ?").get(id)).toEqual({ n: 1 });
  });

  it("leaves a manual Portfolio's Transactions editable", async () => {
    const main = db.prepare("SELECT id FROM portfolios WHERE name = 'Main'").get() as { id: number };
    await link();
    expect((await call("POST", `/api/portfolios/${main.id}/transactions`, aTransaction)).status).toBe(201);
  });

  it("refuses confirming an AI Pending Action against it", async () => {
    const id = await link();
    for (const operation of ["ADD", "EDIT", "DELETE"]) {
      const pa = db
        .prepare("INSERT INTO pending_actions (portfolio_id, operation, payload) VALUES (?, ?, ?)")
        .run(id, operation, JSON.stringify(aTransaction));
      const res = await call("POST", `/api/portfolios/${id}/pending-actions/${pa.lastInsertRowid}/confirm`, aTransaction);
      expect(res.status).toBe(409);
      expect(res.body.error).toMatch(/Linked Portfolio/);
    }
    expect(db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE portfolio_id = ?").get(id)).toEqual({ n: 0 });
  });

  it("refuses an AI proposal against it", async () => {
    // The propose tool targets the first portfolio; make that a Linked Portfolio.
    db.prepare("DELETE FROM portfolios").run();
    const id = await link();
    const result = await runProposeTransactionTool({ operation: "ADD", ...aTransaction });
    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toMatch(/Linked Portfolio/);
    expect(db.prepare("SELECT COUNT(*) AS n FROM pending_actions WHERE portfolio_id = ?").get(id)).toEqual({ n: 0 });
    db.prepare("INSERT INTO portfolios (name) VALUES ('Main')").run();
  });
});
