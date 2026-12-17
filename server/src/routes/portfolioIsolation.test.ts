import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPaperBroker } from "@crimsoncowlabs/el-dorado-plugin-paper-broker/paperBroker";

// Each User's Portfolios are their own (ADR-0021, #61). Ann, the first Admin, has a manual
// Portfolio with a Transaction, a Cash Balance, a Pending Action and a Daily Valuation, and a
// Linked Portfolio with a Pending Order. Bea, a second User made here, signs in to the same
// server: every route the web app calls answers her as if Ann's Portfolios didn't exist, and what
// she writes is hers. The routers are mounted behind requireApiKey as index.ts mounts them, and
// each User is told apart by the Web Session the web proxy forwards.

const API_KEY = "portfolio-isolation-test-key";
/** The paper broker's clock: 10:00 ET, in core, so it fills a limit order at once (ADR-0013). */
const IN_CORE = new Date("2026-12-08T15:00:00.000Z");

let tmpDir: string;
let db: (typeof import("../db.js"))["db"];
let baseUrl: string;
let close: () => void;
const ANN = 1;
let bea: number;
let annManual: number;
let annLinked: number;
let annPendingAction: number;
let annPendingOrder: number;

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-portfolio-isolation-test-"));
  process.env.DATA_DIR = tmpDir;
  process.env.API_KEY = API_KEY;
  ({ db } = await import("../db.js"));
  const auth = await import("../auth.js");
  const { brokerRegistry } = await import("../plugins/brokers.js");
  const { linkAccount } = await import("../linkedPortfolios.js");
  const { proposePendingOrder } = await import("../pendingOrders.js");
  const { openDailyValuationStore } = await import("../dailyValuationStore.js");
  const { portfolioRouter } = await import("./portfolio.js");
  const { pendingActionsRouter } = await import("./pendingActions.js");
  const { ordersRouter } = await import("./orders.js");
  const { pendingOrdersRouter } = await import("./pendingOrders.js");
  const { brokersRouter } = await import("./brokers.js");
  const { valuationsRouter } = await import("./valuations.js");
  const { usersPortfolios } = await import("../portfolioOwnership.js");

  const now = new Date().toISOString();
  const addUser = db.prepare("INSERT INTO users (username, password_hash, role, created_at, password_changed_at) VALUES (?, 'x', ?, ?, ?)");
  addUser.run("ann", "admin", now, now);
  bea = Number(addUser.run("bea", "user", now, now).lastInsertRowid);
  const sessions: Record<string, { id: number; role: "admin" | "user" }> = {
    "ann-session": { id: ANN, role: "admin" },
    "bea-session": { id: bea, role: "user" },
  };
  auth.setSessionUserLookup((id) => sessions[id] ?? null);

  brokerRegistry.register({ pluginId: "paper-broker", enabled: () => true, broker: createPaperBroker({ now: () => IN_CORE }) });
  const store = openDailyValuationStore(db);

  const app = express();
  app.use(express.json());
  app.use(
    "/api/portfolios/valuations",
    auth.requireApiKey,
    valuationsRouter({ portfolios: usersPortfolios, rebuild: async () => ({ stored: [], skipped: [] }) })
  );
  app.use("/api/portfolios", auth.requireApiKey, portfolioRouter);
  app.use("/api/portfolios", auth.requireApiKey, pendingActionsRouter);
  app.use("/api/portfolios", auth.requireApiKey, ordersRouter);
  app.use("/api/pending-orders", auth.requireApiKey, pendingOrdersRouter);
  app.use("/api/brokers", auth.requireApiKey, brokersRouter);
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();

  // Ann's Portfolios, made the way the web app and the AI make them.
  annManual = (db.prepare("SELECT id FROM portfolios WHERE name = 'Main'").get() as { id: number }).id;
  expect(
    (await as("ann-session", "POST", `/api/portfolios/${annManual}/transactions`, {
      symbol: "AAPL",
      side: "BUY",
      quantity: 3,
      price: 100,
      executed_at: "2026-12-01T15:00:00Z",
    })).status
  ).toBe(201);
  expect((await as("ann-session", "PATCH", `/api/portfolios/${annManual}`, { cashBalance: 1000 })).status).toBe(200);
  annPendingAction = Number(
    db
      .prepare("INSERT INTO pending_actions (portfolio_id, operation, payload, user_id) VALUES (?, 'SET_CASH', '{\"cash\":5}', ?)")
      .run(annManual, ANN).lastInsertRowid
  );
  store.save({ portfolioId: annManual, date: "2026-12-07", value: 1300, cash: 1000, kind: "live", cashApproximate: false, incomplete: false, positions: [] });
  const linked = await linkAccount(brokerRegistry, { userId: ANN, brokerId: "paper-broker", accountId: "PAPER-MARGIN", name: "Ann's margin" });
  if (!linked.ok) throw new Error(linked.error);
  annLinked = linked.portfolio.id;
  const proposed = proposePendingOrder(brokerRegistry, {
    userId: ANN,
    portfolio: annLinked,
    order: { legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "BUY", quantity: 1 }], type: "limit", timeInForce: "day", limitPrice: 150 },
  });
  if (!proposed.ok) throw new Error(proposed.error);
  annPendingOrder = proposed.pendingOrder.id;
});

afterAll(() => {
  close();
  db.close();
  rmSync(tmpDir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
  delete process.env.API_KEY;
});

async function as(session: string, method: string, path: string, body?: unknown) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { "Content-Type": "application/json", "X-Api-Key": API_KEY, "X-Session-Id": session },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
const asBea = (method: string, path: string, body?: unknown) => as("bea-session", method, path, body);

describe("another User's Portfolios (#61)", () => {
  it("aren't listed or valued for Bea", async () => {
    expect(await asBea("GET", "/api/portfolios")).toEqual({ status: 200, body: [] });
    const none = { total: 0, rows: [] };
    expect(await asBea("GET", "/api/portfolios/values")).toEqual({
      status: 200,
      body: {
        total: 0,
        holdings: none,
        groups: ["taxable", "retirement", "other"].map((id) => expect.objectContaining({ id, total: 0, portfolioIds: [], holdings: none })),
        portfolios: [],
      },
    });
    const history = await asBea("GET", "/api/portfolios/valuations?range=ALL");
    expect(history.status).toBe(200);
    expect(history.body.portfolios).toEqual([]);
    expect(history.body.total).toEqual([]);
    expect((await asBea("GET", "/api/pending-orders?status=all")).body).toEqual([]);
    const accounts = (await asBea("GET", "/api/brokers/paper-broker/accounts")).body as Array<{ id: string; linkedPortfolioId: number | null }>;
    expect(accounts.find((a) => a.id === "PAPER-MARGIN")?.linkedPortfolioId).toBeNull();
  });

  it("are still Ann's own", async () => {
    const ann = await as("ann-session", "GET", "/api/portfolios");
    expect((ann.body as Array<{ id: number }>).map((p) => p.id)).toEqual([annManual, annLinked]);
    expect((await as("ann-session", "GET", "/api/pending-orders")).body).toEqual([expect.objectContaining({ id: annPendingOrder })]);
  });

  it("can't be read by Bea: every route under one answers 404", async () => {
    for (const path of [
      `/api/portfolios/${annManual}/transactions`,
      `/api/portfolios/${annManual}/positions`,
      `/api/portfolios/${annManual}/balances`,
      `/api/portfolios/${annManual}/pending-actions?status=all`,
      `/api/portfolios/${annLinked}/orders`,
    ]) {
      expect((await asBea("GET", path)).status, path).toBe(404);
    }
  });

  it("can't be changed by Bea", async () => {
    const tx = { symbol: "MSFT", side: "BUY", quantity: 1, price: 1, executed_at: "2026-12-02T15:00:00Z" };
    const txId = (db.prepare("SELECT id FROM transactions WHERE portfolio_id = ?").get(annManual) as { id: number }).id;
    for (const [method, path, body] of [
      ["PATCH", `/api/portfolios/${annManual}`, { cashBalance: 1 }],
      ["PATCH", `/api/portfolios/${annManual}`, { accountType: "roth_ira" }],
      ["POST", `/api/portfolios/${annManual}/transactions`, tx],
      ["DELETE", `/api/portfolios/${annManual}/transactions/${txId}`, undefined],
      ["POST", `/api/portfolios/${annManual}/pending-actions/${annPendingAction}/confirm`, { cash: 1 }],
      ["POST", `/api/portfolios/${annManual}/pending-actions/${annPendingAction}/reject`, undefined],
      ["DELETE", `/api/portfolios/${annLinked}/link`, undefined],
      ["POST", `/api/portfolios/${annLinked}/fills/import-older`, undefined],
      ["POST", `/api/portfolios/valuations/${annManual}/rebuild`, undefined],
      ["DELETE", `/api/portfolios/${annManual}`, undefined],
    ] as const) {
      expect((await asBea(method, path, body)).status, `${method} ${path}`).toBe(404);
    }
    expect(db.prepare("SELECT cash_balance, account_type FROM portfolios WHERE id = ?").get(annManual)).toEqual({ cash_balance: 1000, account_type: "taxable" });
    expect(db.prepare("SELECT COUNT(*) AS n FROM transactions WHERE portfolio_id = ?").get(annManual)).toEqual({ n: 1 });
    expect(db.prepare("SELECT status FROM pending_actions WHERE id = ?").get(annPendingAction)).toEqual({ status: "pending" });
    expect(db.prepare("SELECT COUNT(*) AS n FROM portfolio_links WHERE portfolio_id = ?").get(annLinked)).toEqual({ n: 1 });
  });

  it("can't be ordered against by Bea, nor their Pending Orders handled", async () => {
    const order = { legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "BUY", quantity: 1 }], type: "limit", timeInForce: "day", limitPrice: 150 };
    expect((await asBea("POST", `/api/portfolios/${annLinked}/orders/preview`, { order })).status).toBe(404);
    expect((await asBea("POST", `/api/portfolios/${annLinked}/orders`, { clientOrderId: "x", order })).status).toBe(404);
    expect((await asBea("POST", `/api/portfolios/${annLinked}/orders/1/cancel`)).status).toBe(404);
    for (const [method, path, body] of [
      ["PUT", `/api/pending-orders/${annPendingOrder}`, { order }],
      ["POST", `/api/pending-orders/${annPendingOrder}/preview`, {}],
      ["POST", `/api/pending-orders/${annPendingOrder}/confirm`, {}],
      ["POST", `/api/pending-orders/${annPendingOrder}/reject`, undefined],
    ] as const) {
      expect((await asBea(method, path, body)).status, `${method} ${path}`).toBe(404);
    }
    expect(db.prepare("SELECT status FROM pending_orders WHERE id = ?").get(annPendingOrder)).toEqual({ status: "pending" });
    expect(db.prepare("SELECT COUNT(*) AS n FROM orders").get()).toEqual({ n: 0 });
  });
});

describe("a second User's own Portfolios (#61)", () => {
  it("are Bea's, named as she likes, with everything under them hers", async () => {
    const made = await asBea("POST", "/api/portfolios", { name: "Main", accountType: "roth_ira" });
    expect(made.status).toBe(201);
    const id = made.body.id as number;
    expect(
      (await asBea("POST", `/api/portfolios/${id}/transactions`, { symbol: "MSFT", side: "BUY", quantity: 2, price: 50, executed_at: "2026-12-02T15:00:00Z" }))
        .status
    ).toBe(201);
    expect((await asBea("GET", "/api/portfolios")).body).toEqual([expect.objectContaining({ id, name: "Main", accountType: "roth_ira" })]);
    expect((await asBea("GET", `/api/portfolios/${id}/transactions`)).body).toEqual([expect.objectContaining({ symbol: "MSFT", user_id: bea })]);
    expect(db.prepare("SELECT user_id FROM portfolios WHERE id = ?").get(id)).toEqual({ user_id: bea });

    // ...and Ann's own, in turn, don't include it.
    expect((await as("ann-session", "GET", `/api/portfolios/${id}/transactions`)).status).toBe(404);
    expect(((await as("ann-session", "GET", "/api/portfolios")).body as Array<{ id: number }>).map((p) => p.id)).not.toContain(id);
  });

  it("can't reuse one of her own names", async () => {
    expect((await asBea("POST", "/api/portfolios", { name: "Main" })).status).toBe(409);
  });
});
