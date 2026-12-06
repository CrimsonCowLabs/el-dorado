import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Broker, BrokerOrderRequest } from "@openterminal/plugin-api";
import { createPaperBroker } from "@openterminal/plugin-paper-broker/paperBroker";
import { createBrokerRegistry } from "./plugins/brokers.js";

// The core's order safety pipeline (ADR-0011, #199), tested against plugins/paper-broker, the
// reference Broker: Trading Switch, Broker available, the Broker's limits, a fresh Order
// Preview of exactly the order, the Client Order ID with a retried send, and the Audit Log.
// Its seeded margin account holds 100 AAPL. Same tmp-DB-and-dynamic-import pattern as
// linkedPortfolioFills.test.ts.

let tmpDir: string;
let db: (typeof import("./db.js"))["db"];
let orders: typeof import("./orders.js");
let config: typeof import("./config.js");
let linked: typeof import("./linkedPortfolios.js");
let fills: typeof import("./linkedPortfolioFills.js");
let registry: import("./plugins/brokers.js").BrokerRegistry;

let paper: Broker;
let paperOn = true;
/** Calls to placeOrder that the next ones should swallow: the order reaches the Broker, the answer never arrives. */
let lostAnswers = 0;
let placeCalls = 0;
let portfolioId: number;
/** The clock the pipeline reads. */
let now = new Date("2026-12-01T15:00:00.000Z");
/** The Audit Log is append-only, so each test reads only the entries written after it began. */
let auditFrom = 0;

const user = { kind: "user" } as const;

const buyAapl = (over: Partial<Omit<BrokerOrderRequest, "clientOrderId">> = {}) => ({
  legs: [{ instrumentType: "EQUITY" as const, symbol: "AAPL", side: "BUY" as const, quantity: 10 }],
  type: "limit" as const,
  timeInForce: "day" as const,
  limitPrice: 150,
  ...over,
});

const opts = () => ({ now: () => now, sendTimeoutMs: 50 });

function auditRows(eventType: string) {
  return (db.prepare("SELECT summary, detail FROM audit_log WHERE event_type = ? AND id > ? ORDER BY id").all(eventType, auditFrom) as Array<{
    summary: string;
    detail: string;
  }>).map((r) => ({ summary: r.summary, detail: JSON.parse(r.detail) }));
}

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "openterminal-orders-test-"));
  process.env.DATA_DIR = tmpDir;
  ({ db } = await import("./db.js"));
  config = await import("./config.js");
  config.setSettingsStore(config.openSettingsStore(db));
  orders = await import("./orders.js");
  linked = await import("./linkedPortfolios.js");
  fills = await import("./linkedPortfolioFills.js");
  registry = createBrokerRegistry();
  // Forwarded, so each test gets a fresh paper broker under the one registered id, and a send
  // can be made to lose its answer after the paper broker has taken the order.
  const forward: Broker = new Proxy({} as Broker, {
    get: (_t, key) => {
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
  lostAnswers = 0;
  placeCalls = 0;
  now = new Date("2026-12-01T15:00:00.000Z");
  config.clearStoredSetting("TRADING_ENABLED");
  auditFrom = (db.prepare("SELECT IFNULL(MAX(id), 0) AS id FROM audit_log").get() as { id: number }).id;
  db.prepare("DELETE FROM portfolios WHERE name LIKE 'Paper%'").run();
  const result = await linked.linkAccount(registry, { brokerId: "paper-broker", accountId: "PAPER-MARGIN", name: `Paper ${Math.random()}` });
  if (!result.ok) throw new Error(result.error);
  portfolioId = result.portfolio.id;
});

async function previewThenPlace(order = buyAapl()) {
  const preview = await orders.previewOrder(registry, { portfolioId, order, cause: user }, opts());
  if (!preview.ok) throw new Error(preview.error);
  return { preview, placed: await orders.placeOrder(registry, { portfolioId, clientOrderId: preview.clientOrderId, order, cause: user }, opts()) };
}

describe("previewOrder", () => {
  it("answers the Broker's Order Preview, the portfolio's Order Environment and a new Client Order ID", async () => {
    const result = await orders.previewOrder(registry, { portfolioId, order: buyAapl(), cause: user }, opts());
    expect(result).toMatchObject({ ok: true, environment: "sandbox", preview: { buyingPowerEffect: -1500, fees: 0, warnings: [] } });
    const again = await orders.previewOrder(registry, { portfolioId, order: buyAapl(), cause: user }, opts());
    expect(result.ok && again.ok && result.clientOrderId !== again.clientOrderId).toBe(true);
  });

  it("is an Audit Log Entry naming the user as its cause", async () => {
    await orders.previewOrder(registry, { portfolioId, order: buyAapl(), cause: user }, opts());
    const [entry] = auditRows("order_preview");
    expect(entry.summary).toContain("BUY 10 AAPL");
    expect(entry.detail).toMatchObject({ cause: user, portfolioId, environment: "sandbox", outcome: "ok", preview: { buyingPowerEffect: -1500 } });
  });
});

describe("placeOrder", () => {
  it("sends an order once it has a fresh preview of exactly that order, and records it in the Audit Log", async () => {
    const { preview, placed } = await previewThenPlace();
    expect(placed).toMatchObject({ ok: true, environment: "sandbox", order: { status: "filled", clientOrderId: preview.clientOrderId } });
    expect(auditRows("order_place")).toMatchObject([{ detail: { cause: user, outcome: "ok", clientOrderId: preview.clientOrderId } }]);
  });

  it("refuses an order with no preview", async () => {
    const result = await orders.placeOrder(registry, { portfolioId, clientOrderId: "made-up", order: buyAapl(), cause: user }, opts());
    expect(result).toMatchObject({ ok: false, status: 409, reason: "no_preview" });
    expect(placeCalls).toBe(0);
  });

  it("refuses an order that differs from its preview", async () => {
    const preview = await orders.previewOrder(registry, { portfolioId, order: buyAapl(), cause: user }, opts());
    if (!preview.ok) throw new Error(preview.error);
    const changed = buyAapl({ limitPrice: 151 });
    const result = await orders.placeOrder(registry, { portfolioId, clientOrderId: preview.clientOrderId, order: changed, cause: user }, opts());
    expect(result).toMatchObject({ ok: false, status: 409, reason: "changed_since_preview" });
    expect(placeCalls).toBe(0);
  });

  it("refuses an order whose preview is no longer fresh", async () => {
    const preview = await orders.previewOrder(registry, { portfolioId, order: buyAapl(), cause: user }, opts());
    if (!preview.ok) throw new Error(preview.error);
    now = new Date(now.getTime() + orders.ORDER_PREVIEW_TTL_MS + 1);
    const result = await orders.placeOrder(registry, { portfolioId, clientOrderId: preview.clientOrderId, order: buyAapl(), cause: user }, opts());
    expect(result).toMatchObject({ ok: false, status: 409, reason: "stale_preview" });
    expect(placeCalls).toBe(0);
  });

  it("retries a timed-out send with the same Client Order ID, and the Broker makes one order", async () => {
    lostAnswers = 1;
    const { preview, placed } = await previewThenPlace();
    expect(placed).toMatchObject({ ok: true, order: { clientOrderId: preview.clientOrderId } });
    expect(placeCalls).toBe(2);
    // One fill of 10 AAPL, not two: the seeded 100 became 110.
    const aapl = (await paper.positions("PAPER-MARGIN")).find((p) => p.symbol === "AAPL");
    expect(aapl?.quantity).toBe(110);
  });

  it("can be sent again after every attempt failed, with the same Client Order ID and no second order", async () => {
    lostAnswers = orders.ORDER_SEND_ATTEMPTS;
    const { preview, placed } = await previewThenPlace();
    expect(placed).toMatchObject({ ok: false, status: 502, reason: "broker_failed" });
    expect(auditRows("order_place")).toMatchObject([{ detail: { outcome: "failed" } }]);
    // Long after the preview: a resend of an order already sent needs no fresh preview.
    now = new Date(now.getTime() + orders.ORDER_PREVIEW_TTL_MS * 10);
    const again = await orders.placeOrder(registry, { portfolioId, clientOrderId: preview.clientOrderId, order: buyAapl(), cause: user }, opts());
    expect(again).toMatchObject({ ok: true, order: { clientOrderId: preview.clientOrderId } });
    const aapl = (await paper.positions("PAPER-MARGIN")).find((p) => p.symbol === "AAPL");
    expect(aapl?.quantity).toBe(110);
  });
});

describe("sending an order again", () => {
  it("retries a send that throws, with the same Client Order ID", async () => {
    let throwsLeft = 1;
    const throwing = createBrokerRegistry();
    const broker = createPaperBroker({ now: () => now });
    throwing.register({
      pluginId: "paper-broker",
      enabled: () => true,
      broker: {
        ...broker,
        placeOrder: async (accountId, order) => {
          const placed = await broker.placeOrder(accountId, order);
          if (throwsLeft-- > 0) throw new Error("connection reset");
          return placed;
        },
      },
    });
    const preview = await orders.previewOrder(throwing, { portfolioId, order: buyAapl(), cause: user }, opts());
    if (!preview.ok) throw new Error(preview.error);
    const placed = await orders.placeOrder(throwing, { portfolioId, clientOrderId: preview.clientOrderId, order: buyAapl(), cause: user }, opts());
    expect(placed).toMatchObject({ ok: true, order: { clientOrderId: preview.clientOrderId } });
    expect((await broker.positions("PAPER-MARGIN")).find((p) => p.symbol === "AAPL")?.quantity).toBe(110);
  });

  it("stops retrying once the Trading Switch is turned off", async () => {
    lostAnswers = orders.ORDER_SEND_ATTEMPTS;
    const preview = await orders.previewOrder(registry, { portfolioId, order: buyAapl(), cause: user }, opts());
    if (!preview.ok) throw new Error(preview.error);
    const placing = orders.placeOrder(registry, { portfolioId, clientOrderId: preview.clientOrderId, order: buyAapl(), cause: user }, opts());
    config.setStoredSetting("TRADING_ENABLED", "false");
    expect(await placing).toMatchObject({ ok: false, reason: "trading_off" });
    expect(placeCalls).toBe(1);
  });

  it("doesn't send an order the Broker already confirmed", async () => {
    const { preview, placed } = await previewThenPlace();
    if (!placed.ok) throw new Error(placed.error);
    const again = await orders.placeOrder(registry, { portfolioId, clientOrderId: preview.clientOrderId, order: buyAapl(), cause: user }, opts());
    expect(again).toMatchObject({ ok: false, status: 409, reason: "already_placed" });
    expect(placeCalls).toBe(1);
  });

  it("doesn't send a failed order again long after its first send", async () => {
    lostAnswers = orders.ORDER_SEND_ATTEMPTS;
    const { preview } = await previewThenPlace();
    now = new Date(now.getTime() + orders.ORDER_RESEND_WINDOW_MS + 1);
    const again = await orders.placeOrder(registry, { portfolioId, clientOrderId: preview.clientOrderId, order: buyAapl(), cause: user }, opts());
    expect(again).toMatchObject({ ok: false, status: 409, reason: "resend_expired" });
  });
});

describe("the safety checks, before anything reaches the Broker", () => {
  it("records what was asked for when an order is refused before it could be checked", async () => {
    config.setStoredSetting("TRADING_ENABLED", "false");
    await orders.previewOrder(registry, { portfolioId, order: buyAapl(), cause: user }, opts());
    expect(auditRows("order_preview")).toMatchObject([{ detail: { outcome: "refused", requested: { legs: [{ symbol: "AAPL" }] } } }]);
  });

  it("blocks every order while the Trading Switch is off, with a clear message", async () => {
    const preview = await orders.previewOrder(registry, { portfolioId, order: buyAapl(), cause: user }, opts());
    if (!preview.ok) throw new Error(preview.error);
    config.setStoredSetting("TRADING_ENABLED", "false");
    const blockedPlace = await orders.placeOrder(registry, { portfolioId, clientOrderId: preview.clientOrderId, order: buyAapl(), cause: user }, opts());
    const blockedPreview = await orders.previewOrder(registry, { portfolioId, order: buyAapl(), cause: user }, opts());
    for (const blocked of [blockedPlace, blockedPreview]) {
      expect(blocked).toMatchObject({ ok: false, status: 403, reason: "trading_off" });
      expect(!blocked.ok && blocked.error).toMatch(/Trading Switch is off/);
    }
    expect(placeCalls).toBe(0);
    expect(auditRows("order_place")).toMatchObject([{ detail: { cause: user, outcome: "refused", reason: "trading_off" } }]);
  });

  it("takes no order while the portfolio's Broker is unavailable", async () => {
    paperOn = false;
    const result = await orders.previewOrder(registry, { portfolioId, order: buyAapl(), cause: user }, opts());
    expect(result).toMatchObject({ ok: false, status: 409, reason: "broker_unavailable" });
  });

  it("takes no order for a manual Portfolio", async () => {
    const manual = Number(db.prepare("INSERT INTO portfolios (name) VALUES (?)").run(`Paper manual ${Math.random()}`).lastInsertRowid);
    const result = await orders.previewOrder(registry, { portfolioId: manual, order: buyAapl(), cause: user }, opts());
    expect(result).toMatchObject({ ok: false, status: 404, reason: "not_linked" });
  });

  it("refuses an order outside the Broker's declared limits", async () => {
    const limited = createPaperBroker();
    const narrow = createBrokerRegistry();
    narrow.register({
      pluginId: "paper-broker",
      enabled: () => true,
      broker: { ...limited, limits: { maxLegs: 1, instrumentTypes: ["EQUITY"], orderTypes: ["limit"], timeInForce: ["day"] } },
    });
    for (const order of [buyAapl({ type: "market", limitPrice: null }), buyAapl({ timeInForce: "gtc" })]) {
      const result = await orders.previewOrder(narrow, { portfolioId, order, cause: user }, opts());
      expect(result).toMatchObject({ ok: false, status: 400, reason: "outside_limits" });
    }
  });

  it("refuses an order that isn't well formed", async () => {
    for (const order of [buyAapl({ limitPrice: null }), buyAapl({ legs: [] }), { ...buyAapl(), legs: [{ ...buyAapl().legs[0], quantity: -1 }] }, "nonsense"]) {
      const result = await orders.previewOrder(registry, { portfolioId, order, cause: user }, opts());
      expect(result).toMatchObject({ ok: false, status: 400, reason: "invalid" });
    }
  });
});

describe("fills of an order the core placed", () => {
  it("are Audit Log Entries naming the order's cause, however the fill arrives", async () => {
    const { placed } = await previewThenPlace();
    if (!placed.ok) throw new Error(placed.error);
    await fills.catchUpFills(registry, portfolioId, { now });
    const [entry, ...rest] = auditRows("order_fill");
    expect(rest).toEqual([]);
    expect(entry.detail).toMatchObject({ cause: user, portfolioId, brokerOrderId: placed.order.id, fill: { symbol: "AAPL", quantity: 10, price: 150 } });
    // Fetched again, the fill isn't imported twice, so it isn't audited twice.
    await fills.catchUpFills(registry, portfolioId, { now });
    expect(auditRows("order_fill")).toHaveLength(1);
  });

  it("are audited even when the fill was imported before the Broker's answer came back", async () => {
    const preview = await orders.previewOrder(registry, { portfolioId, order: buyAapl(), cause: user }, opts());
    if (!preview.ok) throw new Error(preview.error);
    const stop = paper.subscribeFills!("PAPER-MARGIN", (fill) => fills.importFills(portfolioId, [fill]));
    try {
      await orders.placeOrder(registry, { portfolioId, clientOrderId: preview.clientOrderId, order: buyAapl(), cause: user }, opts());
    } finally {
      stop();
    }
    expect(auditRows("order_fill")).toMatchObject([{ detail: { cause: user, fill: { symbol: "AAPL" } } }]);
  });
});
