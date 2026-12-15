import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPaperBroker } from "@crimsoncowlabs/el-dorado-plugin-paper-broker/paperBroker";

// The Pending Orders routes (eodgooch/OpenTerminal#202) over HTTP, the way the Pending Orders widget calls them,
// against the paper broker. The lifecycle itself is tested in pendingOrders.test.ts; this proves
// the wiring, and that a confirmed Pending Order's order events name it as their cause.

let tmpDir: string;
let db: (typeof import("../db.js"))["db"];
let proposePendingOrder: (typeof import("../pendingOrders.js"))["proposePendingOrder"];
let registry: (typeof import("../plugins/brokers.js"))["brokerRegistry"];
let baseUrl: string;
let close: () => void;
let portfolioId: number;
/** The paper broker's clock: 10:00 ET, in core, so it fills a limit order at once (ADR-0013). */
const IN_CORE = new Date("2026-12-08T15:00:00.000Z");

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-pending-order-routes-test-"));
  process.env.DATA_DIR = tmpDir;
  ({ db } = await import("../db.js"));
  ({ brokerRegistry: registry } = await import("../plugins/brokers.js"));
  ({ proposePendingOrder } = await import("../pendingOrders.js"));
  const { linkAccount } = await import("../linkedPortfolios.js");
  const { pendingOrdersRouter } = await import("./pendingOrders.js");
  registry.register({ pluginId: "paper-broker", enabled: () => true, broker: createPaperBroker({ now: () => IN_CORE }) });
  const linked = await linkAccount(registry, { userId: 1, brokerId: "paper-broker", accountId: "PAPER-MARGIN" });
  if (!linked.ok) throw new Error(linked.error);
  portfolioId = linked.portfolio.id;

  const app = express();
  app.use(express.json());
  app.use((await import("../auth.js")).actAs());
  app.use("/api/pending-orders", pendingOrdersRouter);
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

const call = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`${baseUrl}/api/pending-orders${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};

const order = (limitPrice = 150) => ({
  legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "BUY", quantity: 2 }],
  type: "limit",
  timeInForce: "day",
  limitPrice,
});

function propose() {
  const result = proposePendingOrder(registry, { userId: 1, portfolio: portfolioId, order: order() });
  if (!result.ok) throw new Error(result.error);
  return result.pendingOrder.id;
}

describe("the Pending Orders routes", () => {
  it("lists the pending ones with their Order Environment", async () => {
    const id = propose();
    const res = await call("GET", "");
    expect(res.status).toBe(200);
    expect(res.body).toEqual(expect.arrayContaining([expect.objectContaining({ id, status: "pending", environment: "sandbox", brokerAvailable: true })]));
  });

  it("edits, previews, then confirms one, its order events caused by the Pending Order", async () => {
    const id = propose();
    expect(await call("PUT", `/${id}`, { order: order(140) })).toMatchObject({ status: 200, body: { order: { limitPrice: 140 } } });
    expect(await call("POST", `/${id}/preview`, {})).toMatchObject({ status: 200, body: { environment: "sandbox", preview: { buyingPowerEffect: -280 } } });
    const confirmed = await call("POST", `/${id}/confirm`, { order: order(140) });
    expect(confirmed).toMatchObject({ status: 201, body: { environment: "sandbox", order: { status: "filled" }, pendingOrder: { status: "confirmed" } } });
    const causes = (db.prepare("SELECT DISTINCT detail FROM audit_log WHERE event_type IN ('order_preview', 'order_place') AND detail LIKE ?").all(`%"pendingOrderId":${id}}%`) as Array<{ detail: string }>).map(
      (r) => JSON.parse(r.detail).cause
    );
    expect(causes.length).toBeGreaterThanOrEqual(3);
    for (const cause of causes) expect(cause).toEqual({ kind: "pending_order", pendingOrderId: id });
  });

  it("confirms one whose preview has warnings only with acknowledgedWarnings, answering the warnings otherwise (#26)", async () => {
    const big = { ...order(100), legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "BUY", quantity: 1_000 }] };
    const result = proposePendingOrder(registry, { userId: 1, portfolio: portfolioId, order: big });
    if (!result.ok) throw new Error(result.error);
    const id = result.pendingOrder.id;
    const { warnings } = (await call("POST", `/${id}/preview`, {})).body.preview;
    expect(warnings).toHaveLength(1);
    expect(await call("POST", `/${id}/confirm`, {})).toMatchObject({ status: 409, body: { reason: "preview_warnings", warnings } });
    expect(await call("POST", `/${id}/confirm`, { acknowledgedWarnings: warnings })).toMatchObject({ status: 201, body: { pendingOrder: { status: "confirmed" } } });
  });

  it("rejects one", async () => {
    const id = propose();
    expect(await call("POST", `/${id}/reject`)).toMatchObject({ status: 200, body: { status: "rejected" } });
    expect(await call("POST", `/${id}/confirm`, {})).toMatchObject({ status: 409 });
  });

  it("answers a refusal's status and message", async () => {
    expect(await call("POST", "/99999/confirm", {})).toMatchObject({ status: 404, body: { error: expect.any(String) } });
    expect(await call("PUT", `/${propose()}`, { order: { legs: [] } })).toMatchObject({ status: 400 });
    expect((await call("GET", "?status=bogus")).status).toBe(400);
  });

  it("has no route to create a Pending Order: only the AI's propose_order tool does", async () => {
    expect((await fetch(`${baseUrl}/api/pending-orders`, { method: "POST" })).status).toBe(404);
  });
});
