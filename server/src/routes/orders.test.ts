import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPaperBroker } from "@crimsoncowlabs/el-dorado-plugin-paper-broker/paperBroker";

// The order ticket's routes (eodgooch/OpenTerminal#199) over HTTP, the way the web app calls them, against the paper
// broker. The checks themselves are tested in orders.test.ts; this proves the wiring and that
// the ticket's orders are caused by the user.

let tmpDir: string;
let db: (typeof import("../db.js"))["db"];
let baseUrl: string;
let close: () => void;
let portfolioId: number;
/** The paper broker's clock: 10:00 ET, in core, so it fills a limit order at once (ADR-0013). */
const IN_CORE = new Date("2026-12-08T15:00:00.000Z");

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-order-routes-test-"));
  process.env.DATA_DIR = tmpDir;
  ({ db } = await import("../db.js"));
  const { brokerRegistry } = await import("../plugins/brokers.js");
  const { linkAccount } = await import("../linkedPortfolios.js");
  const { ordersRouter } = await import("./orders.js");
  brokerRegistry.register({ pluginId: "paper-broker", enabled: () => true, broker: createPaperBroker({ now: () => IN_CORE }) });
  const linked = await linkAccount(brokerRegistry, { userId: 1, brokerId: "paper-broker", accountId: "PAPER-MARGIN" });
  if (!linked.ok) throw new Error(linked.error);
  portfolioId = linked.portfolio.id;

  const app = express();
  app.use(express.json());
  app.use((await import("../auth.js")).actAs());
  app.use("/api/portfolios", ordersRouter);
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

const post = async (path: string, body: unknown) => {
  const res = await fetch(`${baseUrl}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};

const order = {
  legs: [{ instrumentType: "EQUITY", symbol: "aapl", side: "SELL", quantity: 5 }],
  type: "limit",
  timeInForce: "gtc",
  limitPrice: 200,
};

describe("the order ticket's routes", () => {
  it("previews, then places, an order, each audited with the user as its cause", async () => {
    const preview = await post(`/api/portfolios/${portfolioId}/orders/preview`, { order });
    expect(preview).toMatchObject({ status: 200, body: { environment: "sandbox", preview: { buyingPowerEffect: 1000, warnings: [] } } });
    const placed = await post(`/api/portfolios/${portfolioId}/orders`, { clientOrderId: preview.body.clientOrderId, order });
    expect(placed).toMatchObject({ status: 201, body: { environment: "sandbox", order: { status: "filled", legs: [{ symbol: "AAPL" }] } } });
    const causes = (db.prepare("SELECT event_type, detail FROM audit_log WHERE event_type LIKE 'order_%' ORDER BY id").all() as Array<{ event_type: string; detail: string }>).map(
      (r) => [r.event_type, JSON.parse(r.detail).cause]
    );
    expect(causes).toEqual([
      ["order_preview", { kind: "user" }],
      ["order_place", { kind: "user" }],
    ]);
  });

  it("answers a refusal's status, message and reason", async () => {
    const res = await post(`/api/portfolios/${portfolioId}/orders`, { clientOrderId: "never-previewed", order });
    expect(res).toMatchObject({ status: 409, body: { reason: "no_preview", error: expect.stringMatching(/preview/i) } });
  });

  it("places an order whose preview has warnings only with acknowledgedWarnings, answering the warnings otherwise (#26)", async () => {
    const big = { ...order, legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "BUY", quantity: 1_000 }], limitPrice: 100 };
    const preview = await post(`/api/portfolios/${portfolioId}/orders/preview`, { order: big });
    const { warnings } = preview.body.preview;
    expect(warnings).toHaveLength(1);
    const body = { clientOrderId: preview.body.clientOrderId, order: big };
    expect(await post(`/api/portfolios/${portfolioId}/orders`, body)).toMatchObject({ status: 409, body: { reason: "preview_warnings", warnings } });
    expect(await post(`/api/portfolios/${portfolioId}/orders`, { ...body, acknowledgedWarnings: warnings })).toMatchObject({ status: 201 });
  });

  it("needs the preview's Client Order ID to place", async () => {
    expect((await post(`/api/portfolios/${portfolioId}/orders`, { order })).status).toBe(400);
  });
});

const get = async (path: string) => {
  const res = await fetch(`${baseUrl}${path}`);
  return { status: res.status, body: await res.json() };
};

const stop = (stopPrice: number) => ({
  legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "SELL", quantity: 5 }],
  type: "stop",
  timeInForce: "gtc",
  stopPrice,
});

async function placeWorkingStop(stopPrice: number) {
  const preview = await post(`/api/portfolios/${portfolioId}/orders/preview`, { order: stop(stopPrice) });
  const placed = await post(`/api/portfolios/${portfolioId}/orders`, { clientOrderId: preview.body.clientOrderId, order: stop(stopPrice) });
  expect(placed.body.order.status).toBe("open");
  return placed.body.order as { id: string };
}

describe("the open-orders routes (eodgooch/OpenTerminal#200)", () => {
  it("lists, replaces after a preview, and cancels a working order, each with the user as its cause", async () => {
    const working = await placeWorkingStop(100);
    const listed = await get(`/api/portfolios/${portfolioId}/orders`);
    expect(listed).toMatchObject({ status: 200, body: { environment: "sandbox", orders: [{ id: working.id, stopPrice: 100, placedBy: { kind: "user" } }] } });

    const path = `/api/portfolios/${portfolioId}/orders/${encodeURIComponent(working.id)}`;
    const preview = await post(`${path}/replace/preview`, { order: stop(105) });
    expect(preview).toMatchObject({ status: 200, body: { environment: "sandbox", preview: { warnings: [] } } });
    const replaced = await post(`${path}/replace`, { clientOrderId: preview.body.clientOrderId, order: stop(105) });
    expect(replaced).toMatchObject({ status: 200, body: { order: { stopPrice: 105, status: "open" } } });

    const cancelled = await post(`/api/portfolios/${portfolioId}/orders/${encodeURIComponent(replaced.body.order.id)}/cancel`, {});
    expect(cancelled).toMatchObject({ status: 200, body: { order: { status: "cancelled" } } });
    expect((await get(`/api/portfolios/${portfolioId}/orders`)).body.orders).toEqual([]);

    const audited = (db.prepare("SELECT event_type, detail FROM audit_log WHERE event_type IN ('order_replace','order_cancel') ORDER BY id").all() as Array<{ event_type: string; detail: string }>).map(
      (r) => [r.event_type, JSON.parse(r.detail).cause]
    );
    expect(audited).toEqual([
      ["order_replace", { kind: "user" }],
      ["order_cancel", { kind: "user" }],
    ]);
  });

  it("needs the replacement preview's Client Order ID to replace", async () => {
    const working = await placeWorkingStop(90);
    expect((await post(`/api/portfolios/${portfolioId}/orders/${working.id}/replace`, { order: stop(95) })).status).toBe(400);
  });

  it("answers a refusal's status, message and reason", async () => {
    const res = await post(`/api/portfolios/${portfolioId}/orders/PAPER-404/replace`, { clientOrderId: "never-previewed", order: stop(95) });
    expect(res).toMatchObject({ status: 409, body: { reason: "no_preview" } });
    expect((await get(`/api/portfolios/999999/orders`)).status).toBe(404);
  });
});
