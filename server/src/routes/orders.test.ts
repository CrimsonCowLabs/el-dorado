import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPaperBroker } from "@openterminal/plugin-paper-broker/paperBroker";

// The order ticket's routes (#199) over HTTP, the way the web app calls them, against the paper
// broker. The checks themselves are tested in orders.test.ts; this proves the wiring and that
// the ticket's orders are caused by the user.

let tmpDir: string;
let db: (typeof import("../db.js"))["db"];
let baseUrl: string;
let close: () => void;
let portfolioId: number;

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "openterminal-order-routes-test-"));
  process.env.DATA_DIR = tmpDir;
  ({ db } = await import("../db.js"));
  const { brokerRegistry } = await import("../plugins/brokers.js");
  const { linkAccount } = await import("../linkedPortfolios.js");
  const { ordersRouter } = await import("./orders.js");
  brokerRegistry.register({ pluginId: "paper-broker", enabled: () => true, broker: createPaperBroker() });
  const linked = await linkAccount(brokerRegistry, { brokerId: "paper-broker", accountId: "PAPER-MARGIN" });
  if (!linked.ok) throw new Error(linked.error);
  portfolioId = linked.portfolio.id;

  const app = express();
  app.use(express.json());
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

  it("needs the preview's Client Order ID to place", async () => {
    expect((await post(`/api/portfolios/${portfolioId}/orders`, { order })).status).toBe(400);
  });
});
