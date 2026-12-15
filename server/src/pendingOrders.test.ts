import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Broker, BrokerOrderRequest } from "@crimsoncowlabs/el-dorado-plugin-api";
import { createPaperBroker } from "@crimsoncowlabs/el-dorado-plugin-paper-broker/paperBroker";
import { createBrokerRegistry } from "./plugins/brokers.js";

// Pending Orders (ADR-0011, eodgooch/OpenTerminal#202): an order the AI assistant proposes, held for the user to
// edit, preview, confirm or reject. Tested against plugins/paper-broker through the same kind of
// forwarding registry as orders.test.ts, so a test can count what reached the Broker and make
// a send lose its answer. Same tmp-DB-and-dynamic-import pattern.

let tmpDir: string;
let db: (typeof import("./db.js"))["db"];
let pending: typeof import("./pendingOrders.js");
let config: typeof import("./config.js");
let linked: typeof import("./linkedPortfolios.js");
let registry: import("./plugins/brokers.js").BrokerRegistry;

let paper: Broker;
let paperOn = true;
let previewCalls = 0;
let placeCalls = 0;
/** Sends whose answer never arrives, though the paper broker took the order. */
let lostAnswers = 0;
let portfolioId: number;
let manualId: number;
let now = new Date("2026-12-01T15:00:00.000Z");
let auditFrom = 0;

const buyAapl = (over: Record<string, unknown> = {}) => ({
  legs: [{ instrumentType: "EQUITY", symbol: "aapl", side: "BUY", quantity: 10 }],
  type: "limit",
  timeInForce: "day",
  limitPrice: 150,
  ...over,
});

const opts = () => ({ now: () => now, sendTimeoutMs: 50 });

function auditRows(where: string) {
  return (db.prepare(`SELECT event_type, summary, detail FROM audit_log WHERE ${where} AND id > ? ORDER BY id`).all(auditFrom) as Array<{
    event_type: string;
    summary: string;
    detail: string;
  }>).map((r) => ({ eventType: r.event_type, summary: r.summary, detail: JSON.parse(r.detail) }));
}

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-pending-orders-test-"));
  process.env.DATA_DIR = tmpDir;
  ({ db } = await import("./db.js"));
  config = await import("./config.js");
  config.setSettingsStore(config.openSettingsStore(db));
  pending = await import("./pendingOrders.js");
  linked = await import("./linkedPortfolios.js");
  registry = createBrokerRegistry();
  const forward: Broker = new Proxy({} as Broker, {
    get: (_t, key) => {
      if (key === "previewOrder") {
        return (accountId: string, order: BrokerOrderRequest) => {
          previewCalls++;
          return paper.previewOrder(accountId, order);
        };
      }
      if (key === "placeOrder") {
        return async (accountId: string, order: BrokerOrderRequest) => {
          placeCalls++;
          const placed = await paper.placeOrder(accountId, order);
          if (lostAnswers > 0) {
            lostAnswers--;
            return new Promise(() => {});
          }
          return placed;
        };
      }
      const value = (paper as unknown as Record<PropertyKey, unknown>)[key];
      return typeof value === "function" ? value.bind(paper) : value;
    },
    has: (_t, key) => key in paper,
  });
  registry.register({ pluginId: "paper-broker", enabled: () => paperOn, broker: forward });
  manualId = (db.prepare("SELECT id FROM portfolios LIMIT 1").get() as { id: number }).id;
});

afterAll(() => {
  config.setSettingsStore(null);
  db.close();
  rmSync(tmpDir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
});

beforeEach(async () => {
  paper = createPaperBroker({ now: () => now });
  paperOn = true;
  previewCalls = 0;
  placeCalls = 0;
  lostAnswers = 0;
  now = new Date("2026-12-01T15:00:00.000Z");
  config.clearStoredSetting("TRADING_ENABLED", 1);
  auditFrom = (db.prepare("SELECT IFNULL(MAX(id), 0) AS id FROM audit_log").get() as { id: number }).id;
  db.prepare("DELETE FROM portfolios WHERE name LIKE 'Paper%'").run();
  const result = await linked.linkAccount(registry, { userId: 1, brokerId: "paper-broker", accountId: "PAPER-MARGIN", name: "Paper margin" });
  if (!result.ok) throw new Error(result.error);
  portfolioId = result.portfolio.id;
});

async function propose(order: unknown = buyAapl(), portfolio: number | string = portfolioId) {
  const result = pending.proposePendingOrder(registry, { userId: 1, portfolio, order, rationale: "AAPL looks cheap" });
  if (!result.ok) throw new Error(result.error);
  return result.pendingOrder;
}

describe("proposePendingOrder", () => {
  it("holds the order for review against the Linked Portfolio, in its Order Environment, without reaching the Broker", async () => {
    const po = await propose();
    expect(po).toMatchObject({
      portfolioId,
      portfolioName: "Paper margin",
      status: "pending",
      environment: "sandbox",
      brokerAvailable: true,
      rationale: "AAPL looks cheap",
      order: { legs: [{ symbol: "AAPL", side: "BUY", quantity: 10 }], type: "limit", limitPrice: 150 },
    });
    expect(previewCalls + placeCalls).toBe(0);
    expect(pending.listPendingOrders(registry, 1).map((p) => p.id)).toContain(po.id);
  });

  it("finds the Linked Portfolio by name, too", async () => {
    expect((await propose(buyAapl(), "paper MARGIN")).portfolioId).toBe(portfolioId);
  });

  it("refuses a manual Portfolio, naming the Linked Portfolios it could target", () => {
    const result = pending.proposePendingOrder(registry, { userId: 1, portfolio: manualId, order: buyAapl() });
    expect(result).toMatchObject({ ok: false, status: 409, error: expect.stringMatching(/manual Portfolio.*Paper margin/s) });
  });

  it("refuses a Portfolio that doesn't exist", () => {
    expect(pending.proposePendingOrder(registry, { userId: 1, portfolio: "Nope", order: buyAapl() })).toMatchObject({ ok: false });
  });

  it("refuses an order the Broker can't carry", () => {
    const result = pending.proposePendingOrder(registry, { userId: 1, portfolio: portfolioId, order: buyAapl({ legs: [] }) });
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/Leg/) });
  });

  it("refuses while the Linked Portfolio's Broker is unavailable", () => {
    paperOn = false;
    expect(pending.proposePendingOrder(registry, { userId: 1, portfolio: portfolioId, order: buyAapl() })).toMatchObject({
      ok: false,
      error: expect.stringMatching(/unavailable/),
    });
  });

  it("is a pending_order Audit Log Entry, and never a Pending Action or a Transaction", async () => {
    const before = db.prepare("SELECT (SELECT COUNT(*) FROM pending_actions) + (SELECT COUNT(*) FROM transactions) AS n").get();
    const po = await propose();
    expect(auditRows("event_type = 'pending_order'")).toMatchObject([
      { detail: { action: "proposed", pendingOrderId: po.id, portfolioId, environment: "sandbox", order: { type: "limit" } } },
    ]);
    expect(db.prepare("SELECT (SELECT COUNT(*) FROM pending_actions) + (SELECT COUNT(*) FROM transactions) AS n").get()).toEqual(before);
  });
});

describe("editPendingOrder", () => {
  it("replaces the proposed order, audited with the before and after", async () => {
    const po = await propose();
    const result = pending.editPendingOrder(registry, po.id, buyAapl({ limitPrice: 140 }));
    expect(result).toMatchObject({ ok: true, pendingOrder: { order: { limitPrice: 140 } } });
    expect(auditRows("event_type = 'pending_order' AND detail LIKE '%edited%'")).toMatchObject([
      { detail: { action: "edited", pendingOrderId: po.id, before: { limitPrice: 150 }, after: { limitPrice: 140 } } },
    ]);
  });

  it("refuses an invalid order and keeps the one proposed", async () => {
    const po = await propose();
    expect(pending.editPendingOrder(registry, po.id, buyAapl({ type: "nope" }))).toMatchObject({ ok: false, status: 400 });
    expect(pending.getPendingOrder(registry, po.id)?.order.type).toBe("limit");
  });

  it("refuses a Pending Order already rejected", async () => {
    const po = await propose();
    pending.rejectPendingOrder(registry, po.id);
    expect(pending.editPendingOrder(registry, po.id, buyAapl())).toMatchObject({ ok: false, status: 409 });
  });
});

describe("previewPendingOrder", () => {
  it("gets the Broker's Order Preview with the Pending Order as its cause, saving an edit first", async () => {
    const po = await propose();
    const result = await pending.previewPendingOrder(registry, po.id, { order: buyAapl({ limitPrice: 140 }) }, opts());
    expect(result).toMatchObject({ ok: true, environment: "sandbox", preview: { buyingPowerEffect: -1400 } });
    expect(pending.getPendingOrder(registry, po.id)?.order.limitPrice).toBe(140);
    expect(auditRows("event_type = 'order_preview'")).toMatchObject([{ detail: { cause: { kind: "pending_order", pendingOrderId: po.id }, outcome: "ok" } }]);
    expect(placeCalls).toBe(0);
  });
});

describe("confirmPendingOrder", () => {
  it("re-previews and places the order through the core order path, caused by the Pending Order", async () => {
    const po = await propose();
    const result = await pending.confirmPendingOrder(registry, po.id, {}, opts());
    expect(result).toMatchObject({ ok: true, environment: "sandbox", order: { status: "filled" }, pendingOrder: { status: "confirmed" } });
    expect(previewCalls).toBe(1);
    expect(placeCalls).toBe(1);
    const cause = { kind: "pending_order", pendingOrderId: po.id };
    const events = auditRows("event_type IN ('order_preview', 'order_place', 'pending_order')").map((e) => [e.eventType, e.detail.cause ?? e.detail.action]);
    expect(events).toEqual([
      ["pending_order", "proposed"],
      ["order_preview", cause],
      ["order_place", cause],
      ["pending_order", "confirmed"],
    ]);
    if (!result.ok) throw new Error("unreachable");
    expect(result.pendingOrder.clientOrderId).toBe(result.order.clientOrderId);
    expect(result.pendingOrder.brokerOrderId).toBe(result.order.id);
  });

  it("places the order as the user last edited it", async () => {
    const po = await propose();
    const result = await pending.confirmPendingOrder(registry, po.id, { order: buyAapl({ quantity: undefined, legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "BUY", quantity: 3 }] }) }, opts());
    expect(result).toMatchObject({ ok: true, order: { legs: [{ quantity: 3 }] } });
  });

  it("is blocked by the Trading Switch, staying pending", async () => {
    const po = await propose();
    config.setStoredSetting("TRADING_ENABLED", "false", 1);
    expect(await pending.confirmPendingOrder(registry, po.id, {}, opts())).toMatchObject({ ok: false, reason: "trading_off" });
    expect(placeCalls).toBe(0);
    expect(pending.getPendingOrder(registry, po.id)).toMatchObject({ status: "pending", clientOrderId: null });
  });

  it("resends a send the Broker didn't confirm under the same Client Order ID, never as a second order", async () => {
    const po = await propose();
    lostAnswers = 3;
    const failed = await pending.confirmPendingOrder(registry, po.id, {}, opts());
    expect(failed).toMatchObject({ ok: false, reason: "broker_failed" });
    const kept = pending.getPendingOrder(registry, po.id);
    expect(kept).toMatchObject({ status: "pending", clientOrderId: expect.any(String) });
    // While a send may have reached the Broker, the order can't be edited into a different one.
    expect(pending.editPendingOrder(registry, po.id, buyAapl({ limitPrice: 1 }))).toMatchObject({ ok: false, status: 409 });

    const again = await pending.confirmPendingOrder(registry, po.id, {}, opts());
    expect(again).toMatchObject({ ok: true, pendingOrder: { status: "confirmed", clientOrderId: kept?.clientOrderId } });
    expect(previewCalls).toBe(1);
    const madeNow = await paper.fills("PAPER-MARGIN", { since: now.toISOString() });
    expect(new Set(madeNow.map((f) => f.orderId)).size).toBe(1);
  });

  it("after the resend window, lets the next confirm preview it afresh once the user has checked the open orders", async () => {
    const po = await propose();
    lostAnswers = 3;
    await pending.confirmPendingOrder(registry, po.id, {}, opts());
    now = new Date(now.getTime() + 2 * 60 * 60_000);
    const expired = await pending.confirmPendingOrder(registry, po.id, {}, opts());
    expect(expired).toMatchObject({ ok: false, reason: "resend_expired", error: expect.stringMatching(/open orders/i) });
    expect(pending.getPendingOrder(registry, po.id)).toMatchObject({ status: "pending", clientOrderId: null });
    expect(pending.editPendingOrder(registry, po.id, buyAapl({ limitPrice: 149 }))).toMatchObject({ ok: true });
  });

  it("is confirmed, not left pending, when the Broker's answer to a lost send was recorded since", async () => {
    const po = await propose();
    lostAnswers = 3;
    await pending.confirmPendingOrder(registry, po.id, {}, opts());
    const { clientOrderId } = pending.getPendingOrder(registry, po.id) ?? {};
    // As if the server had stopped between recording the Broker's answer and confirming the Pending Order.
    db.prepare("UPDATE orders SET broker_order_id = 'PAPER-LATE', status = 'filled' WHERE client_order_id = ?").run(clientOrderId);
    expect(await pending.confirmPendingOrder(registry, po.id, {}, opts())).toMatchObject({ ok: false, reason: "already_placed" });
    expect(pending.getPendingOrder(registry, po.id)).toMatchObject({ status: "confirmed", brokerOrderId: "PAPER-LATE", clientOrderId });
  });

  it("can't be edited, previewed or rejected while a confirm is under way", async () => {
    const po = await propose();
    const confirming = pending.confirmPendingOrder(registry, po.id, {}, opts());
    expect(pending.editPendingOrder(registry, po.id, buyAapl({ limitPrice: 1 }))).toMatchObject({ ok: false, status: 409 });
    expect(await pending.previewPendingOrder(registry, po.id, { order: buyAapl({ limitPrice: 1 }) }, opts())).toMatchObject({ ok: false, status: 409 });
    expect(pending.rejectPendingOrder(registry, po.id)).toMatchObject({ ok: false, status: 409 });
    expect(await confirming).toMatchObject({ ok: true, pendingOrder: { order: { limitPrice: 150 } } });
  });

  it("can't be confirmed twice at once", async () => {
    const po = await propose();
    const [a, b] = await Promise.all([pending.confirmPendingOrder(registry, po.id, {}, opts()), pending.confirmPendingOrder(registry, po.id, {}, opts())]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    expect(placeCalls).toBe(1);
  });

  describe("when its Order Preview has warnings (#26)", () => {
    // 1,000 AAPL at $150 is more than the margin account's $50,000 of buying power.
    const bigBuy = () => buyAapl({ legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "BUY", quantity: 1_000 }] });
    const WARNING = "this order needs $150000.00 of buying power, more than the account's $50000.00";

    it("isn't placed when the AI proposed it and no person acknowledged the warnings, and stays pending", async () => {
      const po = await propose(bigBuy());
      const result = await pending.confirmPendingOrder(registry, po.id, {}, opts());
      expect(result).toMatchObject({ ok: false, status: 409, reason: "preview_warnings", warnings: [WARNING] });
      expect(placeCalls).toBe(0);
      // Never sent, so the next confirm previews it afresh.
      expect(pending.getPendingOrder(registry, po.id)).toMatchObject({ status: "pending", clientOrderId: null });
    });

    it("is placed when the person confirming acknowledges exactly the fresh preview's warnings", async () => {
      const po = await propose(bigBuy());
      const result = await pending.confirmPendingOrder(registry, po.id, { acknowledgedWarnings: [WARNING] }, opts());
      expect(result).toMatchObject({ ok: true, pendingOrder: { status: "confirmed" }, preview: { warnings: [WARNING] } });
      const [placed] = auditRows("event_type = 'order_place'");
      expect(placed.detail).toMatchObject({ cause: { kind: "pending_order", pendingOrderId: po.id }, acknowledgedWarnings: [WARNING] });
    });

    it("sends the refused confirm's own preview once its warnings are acknowledged, so warnings that change with every preview can still be (#26)", async () => {
      const po = await propose(bigBuy());
      let previews = 0;
      const warnEachTime = paper.previewOrder.bind(paper);
      paper.previewOrder = async (accountId, order) => ({ ...(await warnEachTime(accountId, order)), warnings: [`warning #${++previews}`] });
      const refused = await pending.confirmPendingOrder(registry, po.id, { acknowledgedWarnings: ["warning #0"] }, opts());
      expect(refused).toMatchObject({ ok: false, reason: "preview_warnings", warnings: ["warning #1"] });
      const placed = await pending.confirmPendingOrder(registry, po.id, { acknowledgedWarnings: ["warning #1"] }, opts());
      expect(placed).toMatchObject({ ok: true, pendingOrder: { status: "confirmed" }, preview: { warnings: ["warning #1"] } });
      expect(previews).toBe(1);
    });

    it("previews afresh after the refused confirm's preview went stale, or the order was edited", async () => {
      const po = await propose(bigBuy());
      await pending.confirmPendingOrder(registry, po.id, {}, opts());
      now = new Date(now.getTime() + 3 * 60_000);
      expect(await pending.confirmPendingOrder(registry, po.id, { acknowledgedWarnings: [WARNING] }, opts())).toMatchObject({ ok: true });
      expect(previewCalls).toBe(2);

      const other = await propose(bigBuy());
      await pending.confirmPendingOrder(registry, other.id, {}, opts());
      const edited = buyAapl({ legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "BUY", quantity: 999 }] });
      const result = await pending.confirmPendingOrder(registry, other.id, { order: edited, acknowledgedWarnings: [WARNING] }, opts());
      expect(result).toMatchObject({ ok: false, reason: "preview_warnings", warnings: [expect.stringContaining("$149850.00")] });
    });

    it("isn't placed when the warnings changed since the person read them", async () => {
      const po = await propose(bigBuy());
      expect(await pending.confirmPendingOrder(registry, po.id, { acknowledgedWarnings: ["an older warning"] }, opts())).toMatchObject({
        ok: false,
        reason: "preview_warnings",
        warnings: [WARNING],
      });
      expect(placeCalls).toBe(0);
    });
  });

  it("refuses a Pending Order already confirmed", async () => {
    const po = await propose();
    await pending.confirmPendingOrder(registry, po.id, {}, opts());
    expect(await pending.confirmPendingOrder(registry, po.id, {}, opts())).toMatchObject({ ok: false, status: 409 });
    expect(placeCalls).toBe(1);
  });
});

describe("rejectPendingOrder", () => {
  it("resolves it without reaching the Broker, audited", async () => {
    const po = await propose();
    expect(pending.rejectPendingOrder(registry, po.id)).toMatchObject({ ok: true, pendingOrder: { status: "rejected" } });
    expect(previewCalls + placeCalls).toBe(0);
    expect(auditRows("event_type = 'pending_order' AND detail LIKE '%rejected%'")).toMatchObject([{ detail: { action: "rejected", pendingOrderId: po.id } }]);
    expect(pending.listPendingOrders(registry, 1).map((p) => p.id)).not.toContain(po.id);
    expect(pending.listPendingOrders(registry, 1, "all").map((p) => p.id)).toContain(po.id);
  });

  it("can be rejected while its Broker is unavailable", async () => {
    const po = await propose();
    paperOn = false;
    expect(pending.rejectPendingOrder(registry, po.id)).toMatchObject({ ok: true });
  });
});
