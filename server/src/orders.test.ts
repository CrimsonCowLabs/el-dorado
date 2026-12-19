import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Broker, BrokerOrderRequest, BrokerSession } from "@crimsoncowlabs/el-dorado-plugin-api";
import { createPaperBroker } from "@crimsoncowlabs/el-dorado-plugin-paper-broker/paperBroker";
import { createBrokerRegistry } from "./plugins/brokers.js";

// The core's order safety pipeline (ADR-0011, eodgooch/OpenTerminal#199), tested against plugins/paper-broker, the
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
/** When set, the Broker refuses every Order Preview with this message, as a read-only Broker does (eodgooch/OpenTerminal#206). */
let previewRefusal: string | null = null;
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
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-orders-test-"));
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
      if (key === "previewOrder" && previewRefusal !== null) {
        const refusal = previewRefusal;
        return async () => {
          throw new Error(refusal);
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
  previewRefusal = null;
  now = new Date("2026-12-01T15:00:00.000Z");
  config.clearStoredSetting("TRADING_ENABLED", 1);
  auditFrom = (db.prepare("SELECT IFNULL(MAX(id), 0) AS id FROM audit_log").get() as { id: number }).id;
  db.prepare("DELETE FROM portfolios WHERE name LIKE 'Paper%'").run();
  const result = await linked.linkAccount(registry, { userId: 1, brokerId: "paper-broker", accountId: "PAPER-MARGIN", name: `Paper ${Math.random()}` });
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

  it("passes on the refusal of a Broker that doesn't take orders yet, and nothing can be placed from it (eodgooch/OpenTerminal#206)", async () => {
    previewRefusal = "tastytrade orders come in a later release of the tastytrade plugin.";
    const result = await orders.previewOrder(registry, { portfolioId, order: buyAapl(), cause: user }, opts());
    expect(result).toMatchObject({ ok: false, status: 502, reason: "broker_failed" });
    expect(!result.ok && result.error).toContain("tastytrade orders come in a later release");
    expect(db.prepare("SELECT COUNT(*) AS n FROM orders WHERE portfolio_id = ?").get(portfolioId)).toEqual({ n: 0 });
    expect(auditRows("order_preview")).toMatchObject([{ detail: { outcome: "failed", reason: "broker_failed" } }]);
    const placed = await orders.placeOrder(registry, { portfolioId, clientOrderId: "any", order: buyAapl(), cause: user }, opts());
    expect(placed).toMatchObject({ ok: false, reason: "no_preview" });
    expect(placeCalls).toBe(0);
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

describe("an Order Preview's warnings (#26)", () => {
  // 1,000 AAPL at $150 needs $150,000, more than the margin account's $50,000 of buying power,
  // so the paper broker's Order Preview warns of it.
  const bigBuy = () => buyAapl({ legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "BUY", quantity: 1_000 }] });
  const WARNING = "this order needs $150000.00 of buying power, more than the account's $50000.00";

  async function previewBig() {
    const preview = await orders.previewOrder(registry, { portfolioId, order: bigBuy(), cause: user }, opts());
    if (!preview.ok) throw new Error(preview.error);
    expect(preview.preview.warnings).toEqual([WARNING]);
    return preview;
  }

  const place = (clientOrderId: string, acknowledgedWarnings?: unknown, order: unknown = bigBuy()) =>
    orders.placeOrder(registry, { portfolioId, clientOrderId, order, cause: user, acknowledgedWarnings }, opts());

  it("refuses to send an order whose preview has warnings without an acknowledgement of them, naming them", async () => {
    const { clientOrderId } = await previewBig();
    const result = await place(clientOrderId);
    expect(result).toMatchObject({ ok: false, status: 409, reason: "preview_warnings", warnings: [WARNING] });
    expect(!result.ok && result.error).toContain("warnings");
    expect(placeCalls).toBe(0);
    expect(auditRows("order_place")).toMatchObject([{ detail: { outcome: "refused", reason: "preview_warnings", warnings: [WARNING] } }]);
  });

  it("sends it with an acknowledgement of exactly those warnings, and the Audit Log records both", async () => {
    const { clientOrderId } = await previewBig();
    const result = await place(clientOrderId, [WARNING]);
    expect(result).toMatchObject({ ok: true, order: { clientOrderId } });
    expect(placeCalls).toBe(1);
    expect(auditRows("order_preview")).toMatchObject([{ detail: { outcome: "ok", preview: { warnings: [WARNING] } } }]);
    const [placed] = auditRows("order_place");
    expect(placed.detail).toMatchObject({ outcome: "ok", warnings: [WARNING], acknowledgedWarnings: [WARNING] });
    expect(placed.summary).toContain("acknowledging 1 warning");
  });

  it("refuses an acknowledgement of other warnings than the latest preview's", async () => {
    const { clientOrderId } = await previewBig();
    for (const ack of [[], ["an older warning"], [WARNING, "another"], "not a list"]) {
      expect(await place(clientOrderId, ack)).toMatchObject({ ok: false, reason: "preview_warnings", warnings: [WARNING] });
    }
    expect(placeCalls).toBe(0);
  });

  it("refuses an acknowledgement made on an earlier preview when the warnings changed since", async () => {
    await previewBig();
    // The account's buying power grows, so the next preview of the same order warns differently.
    await paper.placeOrder("PAPER-MARGIN", { ...buyAapl({ legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "SELL", quantity: 100 }], limitPrice: 100 }), clientOrderId: "sell" });
    const again = await orders.previewOrder(registry, { portfolioId, order: bigBuy(), cause: user }, opts());
    if (!again.ok) throw new Error(again.error);
    expect(again.preview.warnings).toEqual(["this order needs $150000.00 of buying power, more than the account's $70000.00"]);
    expect(await place(again.clientOrderId, [WARNING])).toMatchObject({ ok: false, reason: "preview_warnings" });
    expect(placeCalls).toBe(0);
  });

  it("still refuses an order changed since its preview as changed_since_preview, acknowledged or not", async () => {
    const { clientOrderId } = await previewBig();
    const changed = buyAapl({ legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "BUY", quantity: 999 }] });
    expect(await place(clientOrderId, [WARNING], changed)).toMatchObject({ ok: false, reason: "changed_since_preview" });
  });

  it("leaves an order whose preview has no warnings as it was: no acknowledgement needed, and one is harmless", async () => {
    const first = await orders.previewOrder(registry, { portfolioId, order: buyAapl(), cause: user }, opts());
    if (!first.ok) throw new Error(first.error);
    expect(await orders.placeOrder(registry, { portfolioId, clientOrderId: first.clientOrderId, order: buyAapl(), cause: user }, opts())).toMatchObject({ ok: true });
    const second = await orders.previewOrder(registry, { portfolioId, order: buyAapl(), cause: user }, opts());
    if (!second.ok) throw new Error(second.error);
    expect(
      await orders.placeOrder(registry, { portfolioId, clientOrderId: second.clientOrderId, order: buyAapl(), cause: user, acknowledgedWarnings: [] }, opts())
    ).toMatchObject({ ok: true });
  });

  it("needs no second acknowledgement to resend an acknowledged order whose every attempt failed", async () => {
    lostAnswers = orders.ORDER_SEND_ATTEMPTS;
    const { clientOrderId } = await previewBig();
    expect(await place(clientOrderId, [WARNING])).toMatchObject({ ok: false, reason: "broker_failed" });
    expect(await place(clientOrderId)).toMatchObject({ ok: true, order: { clientOrderId } });
  });

  it("never sends a Plugin's order past its preview's warnings, even one that says it acknowledges them", async () => {
    const plugin = { kind: "plugin", pluginId: "auto-trader" } as const;
    const admit = () => null;
    const preview = await orders.previewOrder(registry, { portfolioId, order: bigBuy(), cause: plugin }, { ...opts(), admit });
    if (!preview.ok) throw new Error(preview.error);
    const result = await orders.placeOrder(
      registry,
      { portfolioId, clientOrderId: preview.clientOrderId, order: bigBuy(), cause: plugin, acknowledgedWarnings: [WARNING] },
      { ...opts(), admit }
    );
    expect(result).toMatchObject({ ok: false, status: 409, reason: "preview_warnings", warnings: [WARNING] });
    expect(!result.ok && result.error).toContain("a Plugin");
    expect(placeCalls).toBe(0);
    expect(auditRows("order_place")).toMatchObject([{ detail: { cause: plugin, outcome: "refused", reason: "preview_warnings" } }]);
  });

  it("applies to a replacement too", async () => {
    const working = await previewThenPlace(buyAapl({ type: "stop", stopPrice: 300, limitPrice: undefined }));
    if (!working.placed.ok) throw new Error("not placed");
    const bigStop = buyAapl({ legs: bigBuy().legs, type: "stop", stopPrice: 300 });
    const preview = await orders.previewOrder(registry, { portfolioId, order: bigStop, cause: user, replaces: working.placed.order.id }, opts());
    if (!preview.ok) throw new Error(preview.error);
    expect(preview.preview.warnings).toHaveLength(1);
    const base = { portfolioId, brokerOrderId: working.placed.order.id, clientOrderId: preview.clientOrderId, order: bigStop, cause: user };
    expect(await orders.replaceOrder(registry, base, opts())).toMatchObject({ ok: false, reason: "preview_warnings" });
    expect(await orders.replaceOrder(registry, { ...base, acknowledgedWarnings: preview.preview.warnings }, opts())).toMatchObject({ ok: true });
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
    config.setStoredSetting("TRADING_ENABLED", "false", 1);
    expect(await placing).toMatchObject({ ok: false, reason: "trading_off" });
    expect(placeCalls).toBe(1);
  });

  it("stops retrying a Plugin's order once its Trade Grant is revoked (eodgooch/OpenTerminal#203)", async () => {
    lostAnswers = orders.ORDER_SEND_ATTEMPTS;
    let granted = true;
    const plugin = { kind: "plugin", pluginId: "bot" } as const;
    const admit = () => (granted ? null : { reason: "no_trade_grant" as const, error: "revoked" });
    const preview = await orders.previewOrder(registry, { portfolioId, order: buyAapl(), cause: plugin }, { ...opts(), admit });
    if (!preview.ok) throw new Error(preview.error);
    const placing = orders.placeOrder(registry, { portfolioId, clientOrderId: preview.clientOrderId, order: buyAapl(), cause: plugin }, { ...opts(), admit });
    granted = false;
    expect(await placing).toMatchObject({ ok: false, reason: "no_trade_grant" });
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
  it("refuses a Plugin's order that comes without a Trade Grant check (eodgooch/OpenTerminal#203), and audits it as the Plugin's", async () => {
    const plugin = { kind: "plugin", pluginId: "bot" } as const;
    const preview = await orders.previewOrder(registry, { portfolioId, order: buyAapl(), cause: plugin }, opts());
    expect(preview).toMatchObject({ ok: false, status: 403, reason: "no_trade_grant" });
    const cancel = await orders.cancelOrder(registry, { portfolioId, brokerOrderId: "x", cause: plugin }, opts());
    expect(cancel).toMatchObject({ ok: false, reason: "no_trade_grant" });
    expect(auditRows("order_preview")).toMatchObject([{ detail: { cause: plugin, outcome: "refused", reason: "no_trade_grant" } }]);
  });

  it("checks a Plugin's Trade Grant before the Trading Switch", async () => {
    config.setStoredSetting("TRADING_ENABLED", "false", 1);
    const admit = () => ({ reason: "plugin_off" as const, error: "off" });
    const preview = await orders.previewOrder(registry, { portfolioId, order: buyAapl(), cause: { kind: "plugin", pluginId: "bot" } }, { ...opts(), admit });
    expect(preview).toMatchObject({ ok: false, reason: "plugin_off" });
  });

  it("records what was asked for when an order is refused before it could be checked", async () => {
    config.setStoredSetting("TRADING_ENABLED", "false", 1);
    await orders.previewOrder(registry, { portfolioId, order: buyAapl(), cause: user }, opts());
    expect(auditRows("order_preview")).toMatchObject([{ detail: { outcome: "refused", requested: { legs: [{ symbol: "AAPL" }] } } }]);
  });

  it("blocks every order while the Trading Switch is off, with a clear message", async () => {
    const preview = await orders.previewOrder(registry, { portfolioId, order: buyAapl(), cause: user }, opts());
    if (!preview.ok) throw new Error(preview.error);
    config.setStoredSetting("TRADING_ENABLED", "false", 1);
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
    const manual = Number(db.prepare("INSERT INTO portfolios (user_id, name) VALUES (1, ?)").run(`Paper manual ${Math.random()}`).lastInsertRowid);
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

// Order sessions (Plugin API 1.4.0, ADR-0013, eodgooch/OpenTerminal#219): an order may name the Market Sessions it
// works in. The paper broker declares all three sets ADR-0013 names.
describe("order sessions", () => {
  const ext = ["early", "core", "late"] as const;
  const allDay = ["overnight", "early", "core", "late"] as const;
  const withSessions = (sessions: readonly string[] | undefined, over: Partial<Omit<BrokerOrderRequest, "clientOrderId">> = {}) =>
    ({ ...buyAapl(over), sessions: sessions as BrokerSession[] | undefined });

  /** A registry whose paper broker declares no limits.sessions, as every Broker built before 1.4.0. */
  function coreOnlyRegistry() {
    const coreOnly = createBrokerRegistry();
    const { sessions: _declared, ...limits } = paper.limits;
    coreOnly.register({ pluginId: "paper-broker", enabled: () => true, broker: { ...paper, limits, placeOrder: (...args) => (placeCalls++, paper.placeOrder(...args)) } });
    return coreOnly;
  }

  it("refuses any order beyond core to a Broker that declared no sessions, and never places it", async () => {
    const coreOnly = coreOnlyRegistry();
    for (const sessions of [ext, allDay]) {
      const order = withSessions(sessions);
      const preview = await orders.previewOrder(coreOnly, { portfolioId, order, cause: user }, opts());
      expect(preview).toMatchObject({ ok: false, status: 400, reason: "outside_limits", error: expect.stringContaining("only in core") });
      // Even with a Client Order ID from a preview of a core order, the order outside core isn't sent.
      const corePreview = await orders.previewOrder(coreOnly, { portfolioId, order: buyAapl(), cause: user }, opts());
      if (!corePreview.ok) throw new Error(corePreview.error);
      const placed = await orders.placeOrder(coreOnly, { portfolioId, clientOrderId: corePreview.clientOrderId, order, cause: user }, opts());
      expect(placed).toMatchObject({ ok: false, reason: "outside_limits" });
    }
    expect(placeCalls).toBe(0);
    expect(await paper.orders("PAPER-MARGIN")).toEqual([]);
  });

  it("takes a core order with no sessions, or with [\"core\"], from a Broker that declared none, and sends no sessions", async () => {
    const coreOnly = coreOnlyRegistry();
    for (const order of [buyAapl(), withSessions(["core"])]) {
      const preview = await orders.previewOrder(coreOnly, { portfolioId, order, cause: user }, opts());
      expect(preview).toMatchObject({ ok: true });
    }
    const { limits } = coreOnly.list()[0];
    const checked = orders.checkOrder(withSessions(["core"]), limits);
    expect(checked).toEqual(orders.checkOrder(buyAapl(), limits));
    expect(checked.ok && "sessions" in checked.order).toBe(false);
  });

  it("previews and places a limit equity order in a declared set, in trading-day order whatever order it was named in", async () => {
    const { placed } = await previewThenPlace(withSessions(["late", "early", "core"]));
    if (!placed.ok) throw new Error(placed.error);
    expect(placed.order.sessions).toEqual(["early", "core", "late"]);
    expect(auditRows("order_place")[0].summary).toContain("BUY 10 AAPL limit 150 day early+core+late");
  });

  it("passes on the Order Preview's refusal of a symbol the Broker trades only in core, and places nothing", async () => {
    const order = withSessions(allDay, { legs: [{ instrumentType: "EQUITY", symbol: "VTI", side: "BUY", quantity: 1 }] });
    const preview = await orders.previewOrder(registry, { portfolioId, order, cause: user }, opts());
    expect(preview).toMatchObject({ ok: false, status: 502, reason: "broker_failed", error: expect.stringContaining("trades VTI only in core") });
    const placed = await orders.placeOrder(registry, { portfolioId, clientOrderId: "any", order, cause: user }, opts());
    expect(placed).toMatchObject({ ok: false, reason: "no_preview" });
    expect(placeCalls).toBe(0);
  });

  it("refuses a set the Broker didn't declare, as outside its limits", async () => {
    const result = await orders.previewOrder(registry, { portfolioId, order: withSessions(["core", "late"]), cause: user }, opts());
    expect(result).toMatchObject({ ok: false, status: 400, reason: "outside_limits", error: expect.stringContaining("core+late") });
  });

  it("refuses sessions beyond core on anything but a single-leg EQUITY limit order, whatever the Broker declares", async () => {
    const option = { instrumentType: "OPTION" as const, symbol: "AAPL", optionType: "CALL" as const, strike: 200, expiration: "2027-01-15", side: "BUY" as const, quantity: 1 };
    const cases: unknown[] = [
      withSessions(ext, { type: "market", limitPrice: null }),
      withSessions(ext, { type: "stop_limit", stopPrice: 149 }),
      withSessions(ext, { type: "stop", limitPrice: null, stopPrice: 149 }),
      withSessions(ext, { legs: [option] }),
      { ...putSpread(), sessions: [...allDay] },
    ];
    for (const order of cases) {
      const result = await orders.previewOrder(registry, { portfolioId, order, cause: user }, opts());
      expect(result).toMatchObject({ ok: false, status: 400, reason: "invalid", error: expect.stringContaining("single-leg EQUITY limit") });
    }
  });

  it("refuses sessions that aren't a set of Market Session names", async () => {
    for (const sessions of [[], ["core", "core"], ["afterhours"], "core", [1]]) {
      const result = await orders.previewOrder(registry, { portfolioId, order: { ...buyAapl(), sessions }, cause: user }, opts());
      expect(result).toMatchObject({ ok: false, status: 400, reason: "invalid", error: expect.stringContaining("sessions") });
    }
  });

  it("refuses an order whose sessions changed since its preview, and treats no sessions and [\"core\"] as the same order", async () => {
    const preview = await orders.previewOrder(registry, { portfolioId, order: withSessions(ext), cause: user }, opts());
    if (!preview.ok) throw new Error(preview.error);
    const changed = await orders.placeOrder(registry, { portfolioId, clientOrderId: preview.clientOrderId, order: withSessions(allDay), cause: user }, opts());
    expect(changed).toMatchObject({ ok: false, status: 409, reason: "changed_since_preview" });
    const narrowed = await orders.placeOrder(registry, { portfolioId, clientOrderId: preview.clientOrderId, order: buyAapl(), cause: user }, opts());
    expect(narrowed).toMatchObject({ ok: false, status: 409, reason: "changed_since_preview" });

    const core = await orders.previewOrder(registry, { portfolioId, order: buyAapl(), cause: user }, opts());
    if (!core.ok) throw new Error(core.error);
    const same = await orders.placeOrder(registry, { portfolioId, clientOrderId: core.clientOrderId, order: withSessions(["core"]), cause: user }, opts());
    expect(same).toMatchObject({ ok: true });
    expect(placeCalls).toBe(1);
  });

  it("is in the Audit Log's description only when it goes beyond core", () => {
    expect(orders.describeOrder(buyAapl())).toBe("BUY 10 AAPL limit 150 day");
    expect(orders.describeOrder({ ...buyAapl(), sessions: [...allDay] })).toBe("BUY 10 AAPL limit 150 day overnight+early+core+late");
  });
});

// Multi-leg orders (eodgooch/OpenTerminal#201): 2 to maxLegs option Legs at one net debit or credit limit price,
// previewed and placed as one order at the Broker.
const putLeg = (side: "BUY" | "SELL", strike: number) => ({
  instrumentType: "OPTION" as const,
  symbol: "QQQ",
  optionType: "PUT" as const,
  strike,
  expiration: "2027-01-15",
  side,
  quantity: 1,
});
const putSpread = (over: Partial<Omit<BrokerOrderRequest, "clientOrderId">> = {}) => ({
  legs: [putLeg("SELL", 400), putLeg("BUY", 390)],
  type: "limit" as const,
  timeInForce: "day" as const,
  limitPrice: 1.5,
  priceEffect: "credit" as const,
  ...over,
});
const ironCondor = () =>
  putSpread({
    legs: [putLeg("SELL", 400), putLeg("BUY", 390), { ...putLeg("SELL", 450), optionType: "CALL" as const }, { ...putLeg("BUY", 460), optionType: "CALL" as const }],
    limitPrice: 2.1,
  });

describe("multi-leg orders", () => {
  it("previews and places 2 to 4 option Legs as one order at the Broker, at a net price", async () => {
    for (const order of [putSpread(), ironCondor()]) {
      const { preview, placed } = await previewThenPlace(order);
      expect(preview.preview.warnings).toEqual([]);
      if (!placed.ok) throw new Error(placed.error);
      expect(placed.order).toMatchObject({ status: "filled", legs: order.legs, limitPrice: order.limitPrice, priceEffect: "credit" });
    }
    expect(placeCalls).toBe(2);
    expect(auditRows("order_place")).toHaveLength(2);
    expect(orders.describeOrder(putSpread())).toBe("SELL 1 QQQ 2027-01-15 400 PUT / BUY 1 QQQ 2027-01-15 390 PUT limit 1.5 credit day");
  });

  it("imports the order's fills as Transactions sharing one spread_id", async () => {
    const { placed } = await previewThenPlace(ironCondor());
    if (!placed.ok) throw new Error(placed.error);
    await fills.catchUpFills(registry, portfolioId, { now });
    const txs = db.prepare("SELECT strike, side, spread_id FROM transactions WHERE portfolio_id = ? ORDER BY id").all(portfolioId) as Array<{
      strike: number | null;
      side: string;
      spread_id: string | null;
    }>;
    const legs = txs.filter((t) => t.spread_id === `broker-order:${placed.order.id}`);
    expect(legs.map((t) => [t.strike, t.side])).toEqual([
      [400, "SELL"],
      [390, "BUY"],
      [450, "SELL"],
      [460, "BUY"],
    ]);
    expect(auditRows("order_fill")).toHaveLength(4);
  });

  it("refuses more Legs than the Broker declares it supports", async () => {
    const twoLegBroker = createBrokerRegistry();
    twoLegBroker.register({ pluginId: "paper-broker", enabled: () => true, broker: { ...createPaperBroker(), limits: { ...createPaperBroker().limits, maxLegs: 2 } } });
    expect(await orders.previewOrder(twoLegBroker, { portfolioId, order: putSpread(), cause: user }, opts())).toMatchObject({ ok: true });
    const result = await orders.previewOrder(twoLegBroker, { portfolioId, order: ironCondor(), cause: user }, opts());
    expect(result).toMatchObject({ ok: false, status: 400, reason: "outside_limits", error: expect.stringContaining("at most 2 Legs") });
  });

  it("refuses a multi-leg order that isn't all options, has no net limit price or no debit or credit, or trades one option twice", async () => {
    const cases: Array<[unknown, RegExp]> = [
      [putSpread({ legs: [putLeg("SELL", 400), { instrumentType: "EQUITY", symbol: "QQQ", side: "BUY", quantity: 100 }] }), /every Leg of a multi-leg order is an option/],
      [putSpread({ type: "market", limitPrice: null }), /multi-leg order needs a net limit price/],
      [putSpread({ type: "stop", limitPrice: null, stopPrice: 1 }), /multi-leg order needs a net limit price/],
      [putSpread({ limitPrice: null }), /limit price/],
      [putSpread({ priceEffect: null }), /multi-leg order's net price is a debit or a credit/],
      [putSpread({ legs: [putLeg("SELL", 400), putLeg("BUY", 400)] }), /two Legs trade the same option/],
    ];
    for (const [order, error] of cases) {
      const result = await orders.previewOrder(registry, { portfolioId, order, cause: user }, opts());
      expect(result).toMatchObject({ ok: false, status: 400, reason: "invalid" });
      expect(!result.ok && result.error).toMatch(error);
    }
    expect(placeCalls).toBe(0);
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

// Open orders (eodgooch/OpenTerminal#200): a Linked Portfolio's working orders, replaced (after an Order Preview) or
// cancelled through the same core path. The paper broker leaves a stop order working.
const stopSellAapl = (over: Partial<Omit<BrokerOrderRequest, "clientOrderId">> = {}) => ({
  legs: [{ instrumentType: "EQUITY" as const, symbol: "AAPL", side: "SELL" as const, quantity: 10 }],
  type: "stop" as const,
  timeInForce: "gtc" as const,
  limitPrice: null,
  stopPrice: 120,
  ...over,
});

async function workingStop() {
  const { placed } = await previewThenPlace(stopSellAapl());
  if (!placed.ok) throw new Error(placed.error);
  expect(placed.order.status).toBe("open");
  return placed.order;
}

describe("listOpenOrders", () => {
  it("lists the Broker's working orders, naming who placed each, including ones placed outside El Dorado", async () => {
    const ours = await workingStop();
    const outside = await paper.placeOrder("PAPER-MARGIN", { ...stopSellAapl({ stopPrice: 110 }), clientOrderId: "placed-at-the-broker" });
    const result = await orders.listOpenOrders(registry, portfolioId, opts());
    expect(result).toMatchObject({ ok: true, environment: "sandbox" });
    if (!result.ok) return;
    expect(result.orders.map((o) => [o.id, o.placedBy])).toEqual([
      [ours.id, user],
      [outside.id, null],
    ]);
  });

  it("names the cause of an order whose send was never answered, and none for a Broker order without a Client Order ID", async () => {
    lostAnswers = orders.ORDER_SEND_ATTEMPTS;
    const { placed } = await previewThenPlace(stopSellAapl());
    expect(placed).toMatchObject({ ok: false, reason: "broker_failed" });
    const noId = createBrokerRegistry();
    noId.register({
      pluginId: "paper-broker",
      enabled: () => true,
      broker: {
        ...paper,
        orders: async (accountId) => [
          ...(await paper.orders(accountId)),
          { ...(await paper.orders(accountId))[0], id: "OUTSIDE-1", clientOrderId: undefined as unknown as string },
        ],
      },
    });
    const result = await orders.listOpenOrders(noId, portfolioId, opts());
    expect(result.ok && result.orders.map((o) => [o.id, o.placedBy])).toEqual([
      [expect.any(String), user],
      ["OUTSIDE-1", null],
    ]);
  });

  // A Broker can read back an order in sessions it doesn't declare it takes: tastytrade's `Ext`
  // order placed in its own platform (#36), while it declares `core` orders only.
  it("lists an order in sessions its Broker doesn't take as it is, and refuses a replacement in them before the Broker sees it", async () => {
    const working = await workingStop();
    const { sessions: _declared, ...coreOnlyLimits } = paper.limits;
    const previews: unknown[] = [];
    const coreOnly = createBrokerRegistry();
    coreOnly.register({
      pluginId: "paper-broker",
      enabled: () => true,
      broker: {
        ...paper,
        limits: coreOnlyLimits,
        orders: async (accountId) => (await paper.orders(accountId)).map((o) => ({ ...o, sessions: ["early", "core", "late"] as const })),
        previewOrder: async (accountId, order) => {
          previews.push(order);
          return paper.previewOrder(accountId, order);
        },
      },
    });
    const result = await orders.listOpenOrders(coreOnly, portfolioId, opts());
    expect(result.ok && result.orders).toEqual([expect.objectContaining({ id: working.id, sessions: ["early", "core", "late"], placedBy: user })]);
    const replacement = stopSellAapl({ type: "limit", limitPrice: 125, stopPrice: null, sessions: ["early", "core", "late"] });
    const preview = await orders.previewOrder(coreOnly, { portfolioId, order: replacement, cause: user, replaces: working.id }, opts());
    expect(preview).toMatchObject({ ok: false, status: 400, reason: "outside_limits" });
    expect(previews).toEqual([]);
  });

  it("is a read, so it works with the Trading Switch off", async () => {
    await workingStop();
    config.setStoredSetting("TRADING_ENABLED", "false", 1);
    const result = await orders.listOpenOrders(registry, portfolioId, opts());
    expect(result.ok && result.orders).toHaveLength(1);
  });

  it("can't reach a Broker that is unavailable", async () => {
    paperOn = false;
    expect(await orders.listOpenOrders(registry, portfolioId, opts())).toMatchObject({ ok: false, status: 409, reason: "broker_unavailable" });
  });

  it("takes no order list for a manual Portfolio", async () => {
    const manual = Number(db.prepare("INSERT INTO portfolios (user_id, name) VALUES (1, ?)").run(`Paper manual ${Math.random()}`).lastInsertRowid);
    expect(await orders.listOpenOrders(registry, manual, opts())).toMatchObject({ ok: false, status: 404, reason: "not_linked" });
  });
});

// Plugin API 2.11.0 (#130): a Broker may hold an order until the user approves it there.
describe("an order that waits for the user's approval", () => {
  const order = () => stopSellAapl();
  /** The paper broker holding every order for approval, as a Broker that names the approval by an id of its own. */
  function holding(over: Partial<Broker> = {}) {
    const reg = createBrokerRegistry();
    const held = (o: BrokerOrderRequest) => ({ ...o, id: "APPROVAL-1", status: "awaiting_approval" as const, submittedAt: now.toISOString(), approval: { where: "the app", url: null, expiresAt: null } });
    const broker = { ...paper, placeOrder: async (_id: string, o: BrokerOrderRequest) => held(o), ...over } as Broker;
    reg.register({ pluginId: "paper-broker", enabled: () => true, broker });
    return reg;
  }
  async function send(reg: ReturnType<typeof holding>) {
    const preview = await orders.previewOrder(reg, { portfolioId, order: order(), cause: user }, opts());
    if (!preview.ok) throw new Error(preview.error);
    return { preview, again: () => orders.placeOrder(reg, { portfolioId, clientOrderId: preview.clientOrderId, order: order(), cause: user }, opts()) };
  }

  it("is audited as waiting, not placed, and isn't sent again", async () => {
    const { again } = await send(holding());
    expect(await again()).toMatchObject({ ok: true, order: { id: "APPROVAL-1", status: "awaiting_approval", approval: { where: "the app" } } });
    expect(auditRows("order_place")[0].summary).toMatch(/, waiting for approval at the Broker$/);
    expect(await again()).toMatchObject({ ok: false, reason: "already_placed", error: expect.stringMatching(/waiting for your approval/) });
  });

  it("keeps its cause under the id it gets once approved", async () => {
    const approved = { ...stopSellAapl(), id: "ORDER-1", clientOrderId: "", approvalId: "APPROVAL-1", status: "open" as const, submittedAt: now.toISOString() };
    const reg = holding({ orders: async () => [approved] as never });
    await (await send(reg)).again();
    expect(await orders.listOpenOrders(reg, portfolioId, opts())).toMatchObject({ ok: true, orders: [{ id: "ORDER-1", placedBy: user }] });
    expect(db.prepare("SELECT status FROM orders WHERE portfolio_id = ? AND broker_order_id = 'ORDER-1'").get(portfolioId)).toEqual({ status: "open" });
  });

  it("has its fill audited even when the fill is the first seen of it", async () => {
    await (await send(holding())).again();
    const fill = { id: "F1", orderId: "ORDER-1", approvalId: "APPROVAL-1", instrumentType: "EQUITY" as const, symbol: "AAPL", side: "SELL" as const, quantity: 10, price: 120, executedAt: now.toISOString() };
    fills.importFills(portfolioId, [fill]);
    expect(auditRows("order_fill")).toMatchObject([{ detail: { cause: user, brokerOrderId: "ORDER-1" } }]);
  });

  it("takes its new id from a cancel that came just after the approval", async () => {
    const reg = holding({ cancelOrder: async () => ({ ...stopSellAapl(), id: "ORDER-1", clientOrderId: "", approvalId: "APPROVAL-1", status: "cancelled", submittedAt: "" }) as never });
    await (await send(reg)).again();
    expect(await orders.cancelOrder(reg, { portfolioId, brokerOrderId: "APPROVAL-1", cause: user }, opts())).toMatchObject({ ok: true, order: { id: "ORDER-1", status: "cancelled" } });
    expect(db.prepare("SELECT status FROM orders WHERE portfolio_id = ? AND broker_order_id = 'ORDER-1'").get(portfolioId)).toEqual({ status: "cancelled" });
  });

  it("passes on a preview's notes, with nothing to acknowledge", async () => {
    const { preview } = await send(holding({ previewOrder: async () => ({ buyingPowerEffect: null, fees: null, warnings: [], notes: ["You'll have to approve it.", 7] }) as never }));
    expect(preview.preview).toEqual({ buyingPowerEffect: null, fees: null, warnings: [], notes: ["You'll have to approve it."] });
  });
});

describe("a Broker that can't replace an order (#130)", () => {
  it("has a replacement refused before it sees it, in the preview and the send", async () => {
    const working = await workingStop();
    const reg = createBrokerRegistry();
    const never = async () => {
      throw new Error("asked the Broker");
    };
    reg.register({ pluginId: "paper-broker", enabled: () => true, broker: { ...paper, limits: { ...paper.limits, replace: false }, previewOrder: never, replaceOrder: never } });
    const refusal = { ok: false, status: 400, reason: "outside_limits", error: "this Broker can't replace an order: cancel it, then place a new one" };
    expect(await orders.previewOrder(reg, { portfolioId, order: stopSellAapl(), cause: user, replaces: working.id }, opts())).toMatchObject(refusal);
    expect(await orders.replaceOrder(reg, { portfolioId, brokerOrderId: working.id, clientOrderId: "c", order: stopSellAapl(), cause: user }, opts())).toMatchObject(refusal);
  });
});

describe("replaceOrder", () => {
  async function previewReplacement(brokerOrderId: string, order = stopSellAapl({ stopPrice: 125 })) {
    const preview = await orders.previewOrder(registry, { portfolioId, order, cause: user, replaces: brokerOrderId }, opts());
    if (!preview.ok) throw new Error(preview.error);
    return preview;
  }

  const replace = (brokerOrderId: string, clientOrderId: string, order: unknown = stopSellAapl({ stopPrice: 125 }), reg = registry) =>
    orders.replaceOrder(reg, { portfolioId, brokerOrderId, clientOrderId, order, cause: user }, opts());

  it("replaces a working order with the order previewed, under the preview's new Client Order ID, and audits it", async () => {
    const working = await workingStop();
    const preview = await previewReplacement(working.id);
    expect(preview.clientOrderId).not.toBe(working.clientOrderId);
    expect(auditRows("order_preview").at(-1)).toMatchObject({
      summary: expect.stringContaining(`replacing ${working.id}`),
      detail: { replaces: working.id, outcome: "ok" },
    });
    const replaced = await replace(working.id, preview.clientOrderId);
    expect(replaced).toMatchObject({ ok: true, environment: "sandbox", order: { clientOrderId: preview.clientOrderId, stopPrice: 125, status: "open" } });
    const open = await paper.orders("PAPER-MARGIN");
    expect(open.map((o) => o.stopPrice)).toEqual([125]);
    expect(auditRows("order_replace")).toMatchObject([
      { summary: expect.stringContaining("Replace"), detail: { cause: user, outcome: "ok", replaces: working.id, clientOrderId: preview.clientOrderId } },
    ]);
    // The replacement is one of the core's orders, so the list names its cause.
    const listed = await orders.listOpenOrders(registry, portfolioId, opts());
    expect(listed.ok && listed.orders.map((o) => o.placedBy)).toEqual([user]);
  });

  it("refuses a replacement that differs from its preview, or whose preview is stale", async () => {
    const working = await workingStop();
    const preview = await previewReplacement(working.id);
    expect(await replace(working.id, preview.clientOrderId, stopSellAapl({ stopPrice: 126 }))).toMatchObject({
      ok: false,
      status: 409,
      reason: "changed_since_preview",
    });
    now = new Date(now.getTime() + orders.ORDER_PREVIEW_TTL_MS + 1);
    expect(await replace(working.id, preview.clientOrderId)).toMatchObject({ ok: false, status: 409, reason: "stale_preview" });
    expect((await paper.orders("PAPER-MARGIN")).map((o) => o.id)).toEqual([working.id]);
  });

  it("won't use a new order's preview to replace one, nor a replacement's preview to place a new order or replace another", async () => {
    const working = await workingStop();
    const plain = await orders.previewOrder(registry, { portfolioId, order: stopSellAapl({ stopPrice: 125 }), cause: user }, opts());
    if (!plain.ok) throw new Error(plain.error);
    expect(await replace(working.id, plain.clientOrderId)).toMatchObject({ ok: false, reason: "no_preview" });
    const replacement = await previewReplacement(working.id);
    const asPlace = await orders.placeOrder(
      registry,
      { portfolioId, clientOrderId: replacement.clientOrderId, order: stopSellAapl({ stopPrice: 125 }), cause: user },
      opts()
    );
    expect(asPlace).toMatchObject({ ok: false, reason: "no_preview" });
    expect(await replace("PAPER-999", replacement.clientOrderId)).toMatchObject({ ok: false, reason: "no_preview" });
  });

  it("retries a lost answer with the same Client Order ID, replacing the order once", async () => {
    const working = await workingStop();
    const preview = await previewReplacement(working.id);
    let lose = 1;
    const lossy = createBrokerRegistry();
    lossy.register({
      pluginId: "paper-broker",
      enabled: () => true,
      broker: {
        ...paper,
        replaceOrder: async (accountId, orderId, order) => {
          const replaced = await paper.replaceOrder(accountId, orderId, order);
          if (lose-- > 0) throw new Error("connection reset");
          return replaced;
        },
      },
    });
    const replaced = await replace(working.id, preview.clientOrderId, undefined, lossy);
    expect(replaced).toMatchObject({ ok: true, order: { clientOrderId: preview.clientOrderId } });
    expect((await paper.orders("PAPER-MARGIN")).map((o) => o.stopPrice)).toEqual([125]);
  });

  it("is blocked by the Trading Switch, and the refusal is audited", async () => {
    const working = await workingStop();
    const preview = await previewReplacement(working.id);
    config.setStoredSetting("TRADING_ENABLED", "false", 1);
    expect(await replace(working.id, preview.clientOrderId)).toMatchObject({ ok: false, status: 403, reason: "trading_off" });
    expect(auditRows("order_replace")).toMatchObject([{ detail: { outcome: "refused", reason: "trading_off", replaces: working.id } }]);
    expect((await paper.orders("PAPER-MARGIN")).map((o) => o.id)).toEqual([working.id]);
  });
});

describe("cancelOrder", () => {
  it("cancels a working order and audits it, naming the cause", async () => {
    const working = await workingStop();
    const result = await orders.cancelOrder(registry, { portfolioId, brokerOrderId: working.id, cause: user }, opts());
    expect(result).toMatchObject({ ok: true, environment: "sandbox", order: { id: working.id, status: "cancelled" } });
    expect(await paper.orders("PAPER-MARGIN")).toEqual([]);
    expect(auditRows("order_cancel")).toMatchObject([
      { summary: expect.stringContaining(`Cancel ${working.id}`), detail: { cause: user, outcome: "ok", brokerOrderId: working.id, portfolioId } },
    ]);
  });

  it("is blocked by the Trading Switch, and the refusal is audited", async () => {
    const working = await workingStop();
    config.setStoredSetting("TRADING_ENABLED", "false", 1);
    const blocked = await orders.cancelOrder(registry, { portfolioId, brokerOrderId: working.id, cause: user }, opts());
    expect(blocked).toMatchObject({ ok: false, status: 403, reason: "trading_off" });
    expect(await paper.orders("PAPER-MARGIN")).toHaveLength(1);
    expect(auditRows("order_cancel")).toMatchObject([{ detail: { outcome: "refused", reason: "trading_off" } }]);
  });

  it("takes no cancel while the portfolio's Broker is unavailable", async () => {
    const working = await workingStop();
    paperOn = false;
    expect(await orders.cancelOrder(registry, { portfolioId, brokerOrderId: working.id, cause: user }, opts())).toMatchObject({
      ok: false,
      reason: "broker_unavailable",
    });
  });

  it("reports and audits a Broker that couldn't cancel", async () => {
    const result = await orders.cancelOrder(registry, { portfolioId, brokerOrderId: "PAPER-404", cause: user }, opts());
    expect(result).toMatchObject({ ok: false, status: 502, reason: "broker_failed" });
    expect(auditRows("order_cancel")).toMatchObject([{ detail: { outcome: "failed" } }]);
  });
});
