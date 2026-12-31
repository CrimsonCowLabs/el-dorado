import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Broker, BrokerBalances, BrokerPosition } from "@crimsoncowlabs/el-dorado-plugin-api";

// Linked Portfolios (ADR-0011, eodgooch/OpenTerminal#196): linking a Broker account, Broker-sourced Positions and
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
  throw new Error("orders aren't part of eodgooch/OpenTerminal#196");
};
const fakeBroker: Broker = {
  name: "Fake broker",
  limits: { maxLegs: 4, instrumentTypes: ["EQUITY", "OPTION"], orderTypes: ["market", "limit"], timeInForce: ["day"], sessions: [["core"], ["early", "core", "late"]] },
  accounts: async () => [
    { id: "M-1", name: "Margin" },
    { id: "IRA-1", name: "Roth IRA", environment: "sandbox" },
    // A Broker that knows an account's type says so (Plugin API 2.5.0, #54), whatever its label.
    { id: "H-1", name: "Health savings IRA", accountType: "hsa" },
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
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-linked-portfolio-test-"));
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
  app.use((await import("../auth.js")).actAs());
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
  // A confirmed Pending Action and its Transaction point at each other.
  db.prepare("UPDATE transactions SET pending_action_id = NULL").run();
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
  it("lists every registered Broker with its limits (session sets included, for the order ticket), and whether its plugin is on", async () => {
    brokerOn = false;
    const res = await call("GET", "/api/brokers");
    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      {
        id: "fake",
        name: "Fake broker",
        enabled: false,
        limits: { maxLegs: 4, instrumentTypes: ["EQUITY", "OPTION"], orderTypes: ["market", "limit"], timeInForce: ["day"], sessions: [["core"], ["early", "core", "late"]] },
      },
    ]);
  });

  it("lists a Broker's accounts, saying which Linked Portfolio each is linked to, and each one's Account Type (#54)", async () => {
    const id = await link("IRA-1");
    const res = await call("GET", "/api/brokers/fake/accounts");
    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      { id: "M-1", name: "Margin", environment: "sandbox", accountType: "taxable", accountTypeSource: "guess", linkedPortfolioId: null },
      { id: "IRA-1", name: "Roth IRA", environment: "sandbox", accountType: "roth_ira", accountTypeSource: "guess", linkedPortfolioId: id },
      { id: "H-1", name: "Health savings IRA", environment: "sandbox", accountType: "hsa", accountTypeSource: "broker", linkedPortfolioId: null },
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

describe("linking an account into a manual Portfolio (#228)", () => {
  /** A manual Portfolio of the User's, holding 200 BE shares entered by hand, with its Cash Balance. */
  async function handKept(accountType = "roth_ira"): Promise<number> {
    const made = await call("POST", "/api/portfolios", { name: "Hand kept", accountType });
    expect(made.status).toBe(201);
    const id = made.body.id;
    expect((await call("POST", `/api/portfolios/${id}/transactions`, { ...aTransaction, symbol: "BE", quantity: 200, price: 20 })).status).toBe(201);
    expect((await call("PATCH", `/api/portfolios/${id}`, { cashBalance: 1000 })).status).toBe(200);
    return id;
  }
  const linkInto = (portfolioId: number, accountId = "M-1") => call("POST", "/api/portfolios/linked", { brokerId: "fake", accountId, portfolioId });

  it("keeps its id, name, Account Type, Daily Valuations and Transactions, and sets its link", async () => {
    const id = await handKept();
    const { openDailyValuationStore } = await import("../dailyValuationStore.js");
    const store = openDailyValuationStore(db);
    store.save({ portfolioId: id, date: "2026-12-14", value: 5000, cash: 1000, kind: "live", cashApproximate: false, incomplete: false, positions: [] });
    positions = [{ symbol: "BE", instrumentType: "EQUITY", quantity: 200, averagePrice: 21 }];
    balances = { cash: 250 };

    // The Broker guesses the margin account taxable; the Portfolio stays a Roth IRA.
    const res = await linkInto(id);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ id, name: "Hand kept", accountType: "roth_ira", link: { brokerId: "fake", accountId: "M-1", accountName: "Margin" } });
    expect((await call("GET", "/api/portfolios")).body.find((p: { id: number }) => p.id === id)).toMatchObject({
      name: "Hand kept",
      accountType: "roth_ira",
      cashBalance: null,
      link: { accountId: "M-1" },
    });
    expect(store.list({ portfolioIds: [id] })).toMatchObject([{ portfolioId: id, date: "2026-12-14", value: 5000 }]);
    expect((await call("GET", `/api/portfolios/${id}/transactions`)).body).toMatchObject([{ symbol: "BE", quantity: 200, source: "manual" }]);
    // Its Positions and cash are its Broker's now, not its Transactions' or its Cash Balance.
    expect((await call("GET", `/api/portfolios/${id}/positions`)).body).toMatchObject([{ symbol: "BE", quantity: 200, avgCost: 21 }]);
    expect((await call("GET", `/api/portfolios/${id}/balances`)).body).toMatchObject({ cash: 250 });
    expect((await call("GET", "/api/brokers/fake/accounts")).body.find((a: { id: string }) => a.id === "M-1").linkedPortfolioId).toBe(id);
    // The fill import ran as for a new link, and IMPORT OLDER HISTORY goes on from it.
    expect(res.body.link.fillsFrom).not.toBeNull();
    expect((await call("POST", `/api/portfolios/${id}/fills/import-older`)).status).toBe(200);
  });

  it("locks its earlier Transactions while it is linked, and folds them with the imported fills after UNLINK", async () => {
    const id = await handKept();
    expect((await linkInto(id)).status).toBe(201);
    const [{ id: handTx }] = (await call("GET", `/api/portfolios/${id}/transactions`)).body;
    expect((await call("POST", `/api/portfolios/${id}/transactions`, aTransaction)).status).toBe(409);
    // Editing one goes through a Pending Action, whose confirm is refused.
    const edit = { ...aTransaction, symbol: "BE", quantity: 2, transaction_id: handTx };
    const pa = db
      .prepare("INSERT INTO pending_actions (user_id, portfolio_id, operation, transaction_id, payload) VALUES (1, ?, 'EDIT', ?, ?)")
      .run(id, handTx, JSON.stringify(edit)).lastInsertRowid;
    expect((await call("POST", `/api/portfolios/${id}/pending-actions/${pa}/confirm`, edit)).status).toBe(409);
    expect((await call("DELETE", `/api/portfolios/${id}/transactions/${handTx}`)).status).toBe(409);
    brokerFill(id, { id: "F-1", order: "O-1", symbol: "BE", side: "BUY", quantity: 100, price: 26, at: "2026-02-01T15:00:00.000Z" });

    expect((await call("DELETE", `/api/portfolios/${id}/link`)).status).toBe(204);
    expect((await call("GET", `/api/portfolios/${id}/positions`)).body).toMatchObject([{ symbol: "BE", quantity: 300, avgCost: 22 }]);
    expect((await call("DELETE", `/api/portfolios/${id}/transactions/${handTx}`)).status).toBe(204);
  });

  it("is refused while the Portfolio has a Pending Action still waiting, but not for a SET_SETTING or a resolved one", async () => {
    const id = await handKept();
    db.prepare("INSERT INTO pending_actions (user_id, portfolio_id, operation, payload, status) VALUES (1, ?, 'SET_CASH', '{\"cash\":5}', 'rejected')").run(id);
    db.prepare("INSERT INTO pending_actions (user_id, portfolio_id, operation, payload) VALUES (1, NULL, 'SET_SETTING', '{}')").run();
    const waiting = db
      .prepare("INSERT INTO pending_actions (user_id, portfolio_id, operation, payload) VALUES (1, ?, 'SET_CASH', '{\"cash\":5}')")
      .run(id).lastInsertRowid;

    const refused = await linkInto(id);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatch(/Hand kept has a Pending Action still waiting.*confirm or reject it first/);
    expect((await call("GET", "/api/portfolios")).body.find((p: { id: number }) => p.id === id).link).toBeNull();

    db.prepare("UPDATE pending_actions SET status = 'rejected' WHERE id = ?").run(waiting);
    expect((await linkInto(id)).status).toBe(201);
  });

  it("is refused for a Portfolio already linked, another User's, or one that isn't there", async () => {
    const linked = await link("M-1");
    const already = await linkInto(linked, "IRA-1");
    expect(already.status).toBe(409);
    expect(already.body.error).toMatch(/already a Linked Portfolio/);

    const now = new Date().toISOString();
    db.prepare(
      "INSERT OR IGNORE INTO users (id, username, password_hash, role, created_at, password_changed_at) VALUES (228, 'other-228', 'x', 'user', ?, ?)"
    ).run(now, now);
    // Not the User the test acts as (the first admin, id 1).
    const theirs = Number(db.prepare("INSERT INTO portfolios (name, user_id) VALUES ('Theirs', 228)").run().lastInsertRowid);
    expect((await linkInto(theirs, "IRA-1")).status).toBe(404);
    expect(db.prepare("SELECT 1 FROM portfolio_links WHERE portfolio_id = ?").get(theirs)).toBeUndefined();
    expect((await linkInto(99999, "IRA-1")).status).toBe(404);
  });

  it("refuses an account already linked elsewhere, and a name or Account Type sent with it", async () => {
    await link("M-1");
    const id = await handKept();
    expect((await linkInto(id, "M-1")).status).toBe(409);
    expect((await call("POST", "/api/portfolios/linked", { brokerId: "fake", accountId: "IRA-1", portfolioId: id, name: "X" })).status).toBe(400);
    expect((await call("POST", "/api/portfolios/linked", { brokerId: "fake", accountId: "IRA-1", portfolioId: id, accountType: "taxable" })).status).toBe(400);
  });

  it("is valued from its Broker's Positions the night after, on the same Portfolio's series", async () => {
    const id = await handKept();
    const { openDailyValuationStore } = await import("../dailyValuationStore.js");
    const { liveDailyValuationDeps } = await import("../dailyValuationLive.js");
    const { runDailyValuation } = await import("../dailyValuationJob.js");
    const store = openDailyValuationStore(db);
    store.save({ portfolioId: id, date: "2026-12-14", value: 5000, cash: 1000, kind: "live", cashApproximate: false, incomplete: false, positions: [] });
    positions = [{ symbol: "BE", instrumentType: "EQUITY", quantity: 150, averagePrice: 21 }];
    balances = { cash: 250 };
    expect((await linkInto(id)).status).toBe(201);

    const deps = {
      ...liveDailyValuationDeps({ everySymbol: () => [] } as never),
      portfolioIds: () => [id],
      refreshDailyCloses: async () => new Map([["BE", 30]]),
      optionQuotes: async () => () => null,
      isMutualFund: async () => false,
      settleExpirations: async () => {},
    };
    expect((await runDailyValuation("2026-12-15", deps)).valued).toEqual([id]);
    expect(store.list({ portfolioIds: [id] })).toMatchObject([
      { portfolioId: id, date: "2026-12-14", value: 5000 },
      { portfolioId: id, date: "2026-12-15", value: 150 * 30 + 250, cash: 250 },
    ]);
  });
});

describe("Account Types (ADR-0019, #54)", () => {
  const typeOf = async (id: number) => (await call("GET", "/api/portfolios")).body.find((p: { id: number }) => p.id === id).accountType;

  it("lists every Portfolio with its Account Type, taxable unless chosen", async () => {
    const list = await call("GET", "/api/portfolios");
    expect(list.body.find((p: { name: string }) => p.name === "Main")).toMatchObject({ accountType: "taxable", link: null });
  });

  it("makes a new Portfolio of the type chosen, or taxable", async () => {
    const roth = await call("POST", "/api/portfolios", { name: "My Roth", accountType: "roth_ira" });
    expect(roth.status).toBe(201);
    expect(roth.body).toMatchObject({ name: "My Roth", accountType: "roth_ira" });
    expect(await typeOf(roth.body.id)).toBe("roth_ira");
    const plain = await call("POST", "/api/portfolios", { name: "Plain" });
    expect(plain.body.accountType).toBe("taxable");
    expect(await typeOf(plain.body.id)).toBe("taxable");
  });

  it("refuses a new Portfolio of a type that isn't one", async () => {
    expect((await call("POST", "/api/portfolios", { name: "Bad", accountType: "ira" })).status).toBe(400);
  });

  it("changes a Portfolio's type", async () => {
    const { body } = await call("POST", "/api/portfolios", { name: "Kids" });
    const res = await call("PATCH", `/api/portfolios/${body.id}`, { accountType: "529" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: body.id, name: "Kids", accountType: "529", link: null });
    expect(await typeOf(body.id)).toBe("529");
  });

  it("changes a Linked Portfolio's type too, even while its Broker's Plugin is off", async () => {
    const id = await link("M-1");
    brokerOn = false;
    const res = await call("PATCH", `/api/portfolios/${id}`, { accountType: "traditional_ira" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ accountType: "traditional_ira", link: { brokerId: "fake", accountId: "M-1" } });
    expect(await typeOf(id)).toBe("traditional_ira");
  });

  it("refuses a change to a type that isn't one, a body with anything else, and a Portfolio that isn't there", async () => {
    const { body } = await call("POST", "/api/portfolios", { name: "Kept" });
    expect((await call("PATCH", `/api/portfolios/${body.id}`, { accountType: "roth" })).status).toBe(400);
    expect((await call("PATCH", `/api/portfolios/${body.id}`, {})).status).toBe(400);
    expect((await call("PATCH", `/api/portfolios/${body.id}`, { accountType: "hsa", name: "Renamed" })).status).toBe(400);
    expect(await typeOf(body.id)).toBe("taxable");
    expect((await call("PATCH", "/api/portfolios/999999", { accountType: "hsa" })).status).toBe(404);
  });

  it("links an account as the type the user confirmed", async () => {
    const res = await call("POST", "/api/portfolios/linked", { brokerId: "fake", accountId: "IRA-1", accountType: "traditional_ira" });
    expect(res.status).toBe(201);
    expect(res.body.accountType).toBe("traditional_ira");
    expect(await typeOf(res.body.id)).toBe("traditional_ira");
  });

  it("links an account as its Broker's type, else as the guess from its label, when none is sent", async () => {
    expect(await typeOf(await link("H-1"))).toBe("hsa");
    expect(await typeOf(await link("IRA-1"))).toBe("roth_ira");
    expect(await typeOf(await link("M-1"))).toBe("taxable");
  });

  it("refuses a link of a type that isn't one", async () => {
    expect((await call("POST", "/api/portfolios/linked", { brokerId: "fake", accountId: "M-1", accountType: "brokerage" })).status).toBe(400);
  });
});

describe("a Linked Portfolio's Positions and balances", () => {
  it("are the ones its Broker reports, not worked out from its Transactions", async () => {
    const id = await link();
    // A Transaction that would make a 5-share AAPL Position under average cost.
    db.prepare(
      "INSERT INTO transactions (user_id, portfolio_id, symbol, side, quantity, price, executed_at) VALUES (1, ?, 'AAPL', 'BUY', 5, 10, '2026-01-01')"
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

  it("carry the Broker's mark price when it reports one (eodgooch/OpenTerminal#206)", async () => {
    const id = await link();
    positions = [
      { symbol: "MSFT", instrumentType: "EQUITY", quantity: 10, averagePrice: 300, markPrice: 312.25 },
      { symbol: "AAPL", instrumentType: "EQUITY", quantity: 1, averagePrice: 200, markPrice: Number.NaN },
    ];
    const res = await call("GET", `/api/portfolios/${id}/positions`);
    expect(res.body[0]).toMatchObject({ symbol: "MSFT", avgCost: 300, markPrice: 312.25 });
    expect(res.body[1]).not.toHaveProperty("markPrice");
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
      .prepare("INSERT INTO transactions (user_id, portfolio_id, symbol, side, quantity, price, executed_at) VALUES (1, ?, 'AAPL', 'BUY', 1, 1, '2026-01-01')")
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
        .prepare("INSERT INTO pending_actions (user_id, portfolio_id, operation, payload) VALUES (1, ?, ?, ?)")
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
    const result = await runProposeTransactionTool({ operation: "ADD", ...aTransaction }, { userId: 1 });
    expect(result).toMatchObject({ ok: false });
    expect((result as { error: string }).error).toMatch(/Linked Portfolio/);
    expect(db.prepare("SELECT COUNT(*) AS n FROM pending_actions WHERE portfolio_id = ?").get(id)).toEqual({ n: 0 });
    db.prepare("INSERT INTO portfolios (user_id, name) VALUES (1, 'Main')").run();
  });
});

describe("a Linked Portfolio whose Broker's Plugin is off (eodgooch/OpenTerminal#198)", () => {
  it("is listed with whether its Broker is available", async () => {
    const id = await link();
    const find = async () => (await call("GET", "/api/portfolios")).body.find((p: { id: number }) => p.id === id);
    expect((await find()).link.brokerAvailable).toBe(true);
    brokerOn = false;
    expect((await find()).link.brokerAvailable).toBe(false);
    const main = (await call("GET", "/api/portfolios")).body.find((p: { name: string }) => p.name === "Main");
    expect(main.link).toBeNull();
  });

  it("answers whether its Broker is available, for the order path to check", async () => {
    const { isBrokerAvailable } = await import("../linkedPortfolios.js");
    const id = await link();
    const main = db.prepare("SELECT id FROM portfolios WHERE name = 'Main'").get() as { id: number };
    expect(isBrokerAvailable(brokerRegistry, id)).toBe(true);
    expect(isBrokerAvailable(brokerRegistry, main.id)).toBe(false);
    brokerOn = false;
    expect(isBrokerAvailable(brokerRegistry, id)).toBe(false);
  });

  it("is frozen at its last synced Positions and balances, and says its Broker wasn't reached", async () => {
    positions = [{ symbol: "MSFT", instrumentType: "EQUITY", quantity: 10, averagePrice: 300 }];
    balances = { cash: 100, buyingPower: 200, netLiquidation: 3100 };
    const id = await link();
    const synced = await call("GET", `/api/portfolios/${id}/balances`);
    expect(synced.body).toMatchObject({ cash: 100, reachable: true });

    brokerOn = false;
    positions = [{ symbol: "MSFT", instrumentType: "EQUITY", quantity: 99, averagePrice: 300 }];
    balances = { cash: 999 };
    expect((await call("GET", `/api/portfolios/${id}/positions`)).body).toMatchObject([{ symbol: "MSFT", quantity: 10 }]);
    const frozen = await call("GET", `/api/portfolios/${id}/balances`);
    expect(frozen.body).toMatchObject({ cash: 100, buyingPower: 200, netLiquidation: 3100, reachable: false, syncedAt: synced.body.syncedAt });
  });

  it("resumes syncing when its Plugin is switched back on, with no data lost", async () => {
    positions = [{ symbol: "MSFT", instrumentType: "EQUITY", quantity: 10, averagePrice: 300 }];
    const id = await link();
    db.prepare(
      "INSERT INTO transactions (user_id, portfolio_id, symbol, side, quantity, price, executed_at, source, broker_fill_id) VALUES (1, ?, 'MSFT', 'BUY', 10, 300, '2026-01-01', 'broker', 'F-1')"
    ).run(id);
    brokerOn = false;
    await call("GET", `/api/portfolios/${id}/positions`);
    brokerOn = true;
    positions = [{ symbol: "MSFT", instrumentType: "EQUITY", quantity: 12, averagePrice: 301 }];
    balances = { cash: 50 };
    expect((await call("GET", `/api/portfolios/${id}/positions`)).body).toMatchObject([{ symbol: "MSFT", quantity: 12 }]);
    expect((await call("GET", `/api/portfolios/${id}/balances`)).body).toMatchObject({ cash: 50, reachable: true });
    expect((await call("GET", `/api/portfolios/${id}/transactions`)).body).toMatchObject([{ broker_fill_id: "F-1" }]);
    expect((await call("GET", "/api/portfolios")).body.find((p: { id: number }) => p.id === id).link).toMatchObject({
      brokerId: "fake",
      accountId: "M-1",
      brokerAvailable: true,
    });
  });
});

/** Inserts a Transaction as the fill import (eodgooch/OpenTerminal#197) writes one. */
function brokerFill(
  portfolioId: number,
  fill: { id: string; order: string; symbol: string; side: "BUY" | "SELL"; quantity: number; price: number; at: string; option?: [string, number, string]; spread?: boolean }
) {
  const [optionType, strike, expiration] = fill.option ?? [null, null, null];
  return Number(
    db
      .prepare(
        `INSERT INTO transactions (user_id, portfolio_id, symbol, side, quantity, price, executed_at, instrument_type, option_type, strike, expiration, source, broker_fill_id, broker_order_id, spread_id)
         VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'broker', ?, ?, ?)`
      )
      .run(
        portfolioId,
        fill.symbol,
        fill.side,
        fill.quantity,
        fill.price,
        fill.at,
        fill.option ? "OPTION" : "EQUITY",
        optionType,
        strike,
        expiration,
        fill.id,
        fill.order,
        fill.spread ? `broker-order:${fill.order}` : null
      ).lastInsertRowid
  );
}

describe("unlinking a Linked Portfolio (eodgooch/OpenTerminal#198)", () => {
  it("turns it into a manual Portfolio that keeps every Transaction, even while its Plugin is off", async () => {
    positions = [{ symbol: "MSFT", instrumentType: "EQUITY", quantity: 99, averagePrice: 1 }];
    const id = await link();
    brokerFill(id, { id: "F-1", order: "O-1", symbol: "MSFT", side: "BUY", quantity: 10, price: 300, at: "2026-01-01T15:00:00.000Z" });
    brokerFill(id, { id: "F-2", order: "O-2", symbol: "MSFT", side: "SELL", quantity: 4, price: 310, at: "2026-01-02T15:00:00.000Z" });
    brokerOn = false;

    const res = await call("DELETE", `/api/portfolios/${id}/link`);
    expect(res.status).toBe(204);

    const listed = (await call("GET", "/api/portfolios")).body.find((p: { id: number }) => p.id === id);
    expect(listed).toMatchObject({ name: "Fake broker Margin", link: null });
    // Still marked as imported from the Broker, which stays true.
    expect((await call("GET", `/api/portfolios/${id}/transactions`)).body).toMatchObject([
      { broker_fill_id: "F-2", source: "broker" },
      { broker_fill_id: "F-1", source: "broker" },
    ]);
    // Its Positions are worked out from its Transactions again, by average cost.
    expect((await call("GET", `/api/portfolios/${id}/positions`)).body).toEqual([
      { symbol: "MSFT", instrumentType: "EQUITY", optionType: null, strike: null, expiration: null, quantity: 6, avgCost: 300, realizedPnl: 40, multiplier: 1 },
    ]);
    expect((await call("GET", `/api/portfolios/${id}/balances`)).status).toBe(404);
  });

  it("answers 404 for a Portfolio that isn't linked", async () => {
    const main = db.prepare("SELECT id FROM portfolios WHERE name = 'Main'").get() as { id: number };
    expect((await call("DELETE", `/api/portfolios/${main.id}/link`)).status).toBe(404);
    expect((await call("DELETE", "/api/portfolios/99999/link")).status).toBe(404);
  });

  it("makes its Transactions editable by hand and by a confirmed Pending Action", async () => {
    const id = await link();
    const fill = brokerFill(id, { id: "F-1", order: "O-1", symbol: "AAPL", side: "BUY", quantity: 5, price: 100, at: "2026-01-01T15:00:00.000Z" });
    const other = brokerFill(id, { id: "F-2", order: "O-2", symbol: "MSFT", side: "BUY", quantity: 1, price: 1, at: "2026-01-01T16:00:00.000Z" });
    expect((await call("DELETE", `/api/portfolios/${id}/link`)).status).toBe(204);

    expect((await call("POST", `/api/portfolios/${id}/transactions`, aTransaction)).status).toBe(201);
    expect((await call("DELETE", `/api/portfolios/${id}/transactions/${other}`)).status).toBe(204);
    const edit = { ...aTransaction, quantity: 2, transaction_id: fill };
    const pa = db
      .prepare("INSERT INTO pending_actions (user_id, portfolio_id, operation, transaction_id, payload) VALUES (1, ?, 'EDIT', ?, ?)")
      .run(id, fill, JSON.stringify(edit));
    const confirmed = await call("POST", `/api/portfolios/${id}/pending-actions/${pa.lastInsertRowid}/confirm`, edit);
    expect(confirmed.status).toBe(200);
    const positionsNow = (await call("GET", `/api/portfolios/${id}/positions`)).body;
    expect(positionsNow).toEqual([
      { symbol: "AAPL", instrumentType: "EQUITY", optionType: null, strike: null, expiration: null, quantity: 3, avgCost: 100, realizedPnl: 0, multiplier: 1 },
    ]);
  });

  /** Links an account, imports `fills` as the fill import would, unlinks, and answers the Positions. */
  async function positionsAfterUnlink(fills: Array<Parameters<typeof brokerFill>[1]>) {
    const id = await link();
    for (const fill of fills) brokerFill(id, fill);
    expect((await call("DELETE", `/api/portfolios/${id}/link`)).status).toBe(204);
    return (await call("GET", `/api/portfolios/${id}/positions`)).body;
  }
  const exp = "2026-03-20";
  const put = (strike: number): [string, number, string] => ["PUT", strike, exp];
  const call_ = (strike: number): [string, number, string] => ["CALL", strike, exp];
  const at = (day: number) => `2026-01-0${day}T15:00:00.000Z`;
  const option = (strike: number, optionType: "PUT" | "CALL", quantity: number, avgCost: number, realizedPnl = 0) => ({
    symbol: "SPY",
    instrumentType: "OPTION",
    optionType,
    strike,
    expiration: exp,
    quantity,
    avgCost,
    realizedPnl,
    multiplier: 100,
  });

  it("makes a Credit Spread order's two Legs one Credit Spread Position", async () => {
    const body = await positionsAfterUnlink([
      { id: "F-1", order: "O-1", symbol: "SPY", side: "SELL", quantity: 2, price: 3, at: at(1), option: put(500), spread: true },
      { id: "F-2", order: "O-1", symbol: "SPY", side: "BUY", quantity: 2, price: 1, at: at(1), option: put(495), spread: true },
    ]);
    expect(body).toEqual([
      {
        spreadId: "broker-order:O-1",
        symbol: "SPY",
        instrumentType: "CREDIT_SPREAD",
        optionType: "PUT",
        expiration: exp,
        shortStrike: 500,
        longStrike: 495,
        quantity: 2,
        shortQuantity: 2,
        longQuantity: 2,
        netCredit: 400,
        maxRisk: 600,
        realizedPnl: 0,
        multiplier: 100,
      },
    ]);
  });

  it("nets a Credit Spread out against the later order that closed it", async () => {
    const body = await positionsAfterUnlink([
      { id: "F-1", order: "O-1", symbol: "SPY", side: "SELL", quantity: 2, price: 3, at: at(1), option: put(500), spread: true },
      { id: "F-2", order: "O-1", symbol: "SPY", side: "BUY", quantity: 2, price: 1, at: at(1), option: put(495), spread: true },
      { id: "F-3", order: "O-2", symbol: "SPY", side: "BUY", quantity: 2, price: 1, at: at(2), option: put(500), spread: true },
      { id: "F-4", order: "O-2", symbol: "SPY", side: "SELL", quantity: 2, price: 0.5, at: at(2), option: put(495), spread: true },
    ]);
    // Closed: no contracts left, and (3 − 1) × 200 on the short Leg less (1 − 0.5) × 200 on the long one.
    expect(body).toEqual([
      expect.objectContaining({ instrumentType: "CREDIT_SPREAD", shortStrike: 500, longStrike: 495, quantity: 0, realizedPnl: 300 }),
    ]);
  });

  it("keeps a short Leg left over from a partly closed Credit Spread as its own Position", async () => {
    const body = await positionsAfterUnlink([
      { id: "F-1", order: "O-1", symbol: "SPY", side: "SELL", quantity: 2, price: 3, at: at(1), option: put(500), spread: true },
      { id: "F-2", order: "O-1", symbol: "SPY", side: "BUY", quantity: 2, price: 1, at: at(1), option: put(495), spread: true },
      // The long Leg alone, sold in a single-instrument order.
      { id: "F-3", order: "O-2", symbol: "SPY", side: "SELL", quantity: 1, price: 2, at: at(2), option: put(495) },
    ]);
    expect(body).toEqual([
      option(500, "PUT", -1, 3),
      expect.objectContaining({ instrumentType: "CREDIT_SPREAD", quantity: 1, shortQuantity: 1, longQuantity: 1, netCredit: 200, realizedPnl: 100 }),
    ]);
  });

  it("doesn't make an iron condor, a 3-Leg order or a debit spread a Credit Spread, and keeps their short Legs", async () => {
    const body = await positionsAfterUnlink([
      // An iron condor: four Legs of one order.
      { id: "F-1", order: "O-1", symbol: "SPY", side: "SELL", quantity: 1, price: 3, at: at(1), option: put(500), spread: true },
      { id: "F-2", order: "O-1", symbol: "SPY", side: "BUY", quantity: 1, price: 1, at: at(1), option: put(495), spread: true },
      { id: "F-3", order: "O-1", symbol: "SPY", side: "SELL", quantity: 1, price: 3, at: at(1), option: call_(520), spread: true },
      { id: "F-4", order: "O-1", symbol: "SPY", side: "BUY", quantity: 1, price: 1, at: at(1), option: call_(525), spread: true },
      // A put ratio: three Legs of one order, two of them at one strike.
      { id: "F-5", order: "O-2", symbol: "SPY", side: "BUY", quantity: 1, price: 4, at: at(2), option: put(480), spread: true },
      { id: "F-6", order: "O-2", symbol: "SPY", side: "SELL", quantity: 1, price: 2, at: at(2), option: put(470), spread: true },
      { id: "F-7", order: "O-2", symbol: "SPY", side: "SELL", quantity: 1, price: 2, at: at(2), option: put(470), spread: true },
      // A debit spread: bought for more than the sold Leg.
      { id: "F-8", order: "O-3", symbol: "SPY", side: "BUY", quantity: 1, price: 5, at: at(3), option: call_(540), spread: true },
      { id: "F-9", order: "O-3", symbol: "SPY", side: "SELL", quantity: 1, price: 2, at: at(3), option: call_(545), spread: true },
    ]);
    expect(body).toEqual([
      option(500, "PUT", -1, 3),
      option(495, "PUT", 1, 1),
      option(520, "CALL", -1, 3),
      option(525, "CALL", 1, 1),
      option(480, "PUT", 1, 4),
      option(470, "PUT", -2, 2),
      option(540, "CALL", 1, 5),
      option(545, "CALL", -1, 2),
    ]);
  });

  it("doesn't make an order of shares and an option a Credit Spread", async () => {
    // A covered call bought as one order.
    const body = await positionsAfterUnlink([
      { id: "F-1", order: "O-1", symbol: "SPY", side: "BUY", quantity: 100, price: 510, at: at(1), spread: true },
      { id: "F-2", order: "O-1", symbol: "SPY", side: "SELL", quantity: 1, price: 4, at: at(1), option: call_(520), spread: true },
    ]);
    expect(body).toEqual([
      { symbol: "SPY", instrumentType: "EQUITY", optionType: null, strike: null, expiration: null, quantity: 100, avgCost: 510, realizedPnl: 0, multiplier: 1 },
      option(520, "CALL", -1, 4),
    ]);
  });

  it("closes an imported short option with a Transaction entered by hand", async () => {
    const id = await link();
    brokerFill(id, { id: "F-1", order: "O-1", symbol: "SPY", side: "SELL", quantity: 1, price: 4, at: at(1), option: call_(520) });
    expect((await call("DELETE", `/api/portfolios/${id}/link`)).status).toBe(204);
    const buyBack = { symbol: "SPY", side: "BUY", quantity: 1, price: 1, executed_at: at(2), instrument_type: "OPTION", option_type: "CALL", strike: 520, expiration: exp };
    expect((await call("POST", `/api/portfolios/${id}/transactions`, buyBack)).status).toBe(201);
    expect((await call("GET", `/api/portfolios/${id}/positions`)).body).toEqual([option(520, "CALL", 0, 0, 300)]);
  });

  it("keeps a Credit Spread whole when a Transaction entered by hand joins its order's group", async () => {
    const id = await link();
    brokerFill(id, { id: "F-1", order: "O-1", symbol: "SPY", side: "SELL", quantity: 2, price: 3, at: at(1), option: put(500), spread: true });
    brokerFill(id, { id: "F-2", order: "O-1", symbol: "SPY", side: "BUY", quantity: 2, price: 1, at: at(1), option: put(495), spread: true });
    expect((await call("DELETE", `/api/portfolios/${id}/link`)).status).toBe(204);
    const buyBack = { symbol: "SPY", side: "BUY", quantity: 1, price: 1, executed_at: at(2), instrument_type: "OPTION", option_type: "PUT", strike: 500, expiration: exp, spread_id: "broker-order:O-1" };
    expect((await call("POST", `/api/portfolios/${id}/transactions`, buyBack)).status).toBe(201);
    expect((await call("GET", `/api/portfolios/${id}/positions`)).body).toEqual([
      option(495, "PUT", 1, 1),
      expect.objectContaining({ instrumentType: "CREDIT_SPREAD", quantity: 1, netCredit: 200, realizedPnl: 200 }),
    ]);
  });

  it("closes a fractional-share Position out to nothing", async () => {
    const body = await positionsAfterUnlink([
      { id: "F-1", order: "O-1", symbol: "SPY", side: "BUY", quantity: 0.1, price: 500, at: at(1) },
      { id: "F-2", order: "O-2", symbol: "SPY", side: "BUY", quantity: 0.2, price: 500, at: at(2) },
      { id: "F-3", order: "O-3", symbol: "SPY", side: "SELL", quantity: 0.3, price: 510, at: at(3) },
    ]);
    expect(body).toEqual([expect.objectContaining({ symbol: "SPY", quantity: 0, avgCost: 0 })]);
    expect(body[0].realizedPnl).toBeCloseTo(3);
  });

  it("stops importing its Broker's fills", async () => {
    const { importFills } = await import("../linkedPortfolioFills.js");
    const id = await link();
    expect((await call("DELETE", `/api/portfolios/${id}/link`)).status).toBe(204);
    const imported = importFills(id, [
      { id: "F-9", orderId: "O-9", symbol: "AAPL", instrumentType: "EQUITY", side: "BUY", quantity: 1, price: 1, executedAt: "2026-01-01T00:00:00Z" },
    ]);
    expect(imported).toBe(0);
    expect((await call("POST", `/api/portfolios/${id}/fills/import-older`)).status).toBe(404);
  });
});
