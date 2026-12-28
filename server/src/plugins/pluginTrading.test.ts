import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PluginOrderDraft, PluginTradingApi, ServerPluginApi } from "@crimsoncowlabs/el-dorado-plugin-api";
import { readInstalledPackageJson } from "@crimsoncowlabs/el-dorado-plugin-api/loader";
import { tempDataDir } from "./dataDir.testSupport.js";

// Trade Grants (ADR-0011, eodgooch/OpenTerminal#203): a Plugin that declares it trades reaches Brokers only through
// the core's order path, and only while it is switched on and holds a Trade Grant. Tested with
// a small test Plugin ("trade-bot") that trades against the real paper-broker plugin, both
// loaded through the real loader, over a tmp terminal.db (the orders.test.ts pattern).

const here = dirname(fileURLToPath(import.meta.url));
const PAPER = "@crimsoncowlabs/el-dorado-plugin-paper-broker";
const BOT = "eldorado-plugin-trade-bot";

let tmpDir: string;
let db: (typeof import("../db.js"))["db"];
let config: typeof import("../config.js");
let linked: typeof import("../linkedPortfolios.js");
let loader: typeof import("./loader.js");
let brokers: import("./brokers.js").BrokerRegistry;

/** What the test Plugin's entry got from the core. */
let trading: PluginTradingApi;
let loaded: import("./loader.js").LoadedPlugin[];
let portfolioId: number;
let auditFrom = 0;

/** The test Plugin: its server entry declares that it trades and keeps the trading API. */
const tradeBot = {
  packageJson: { name: BOT, eldorado: { id: "trade-bot", pluginApi: 2 }, exports: { "./server": "./server.js" } },
  entry: (api: ServerPluginApi) => {
    trading = api.declareTrading();
  },
};

/** A stop order, which the paper broker keeps working until it is replaced or cancelled. */
const buyAapl = (over: Partial<PluginOrderDraft> = {}): PluginOrderDraft => ({
  legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "BUY", quantity: 5 }],
  type: "stop",
  timeInForce: "day",
  stopPrice: 500,
  ...over,
});

function auditRows(eventType: string) {
  return (
    db.prepare("SELECT summary, detail FROM audit_log WHERE event_type = ? AND id > ? ORDER BY id").all(eventType, auditFrom) as Array<{
      summary: string;
      detail: string;
    }>
  ).map((r) => ({ summary: r.summary, detail: JSON.parse(r.detail) }));
}

async function load(extra: Array<{ packageJson: unknown; entry: (api: ServerPluginApi) => void }> = [], log: (l: string) => void = (l) => {
  throw new Error(l);
}) {
  const { createAiToolRegistry } = await import("../llm/toolRegistry.js");
  const { createMarketDataSourceRegistry } = await import("./marketDataSources.js");
  const { createBrokerRegistry } = await import("./brokers.js");
  const registry = createBrokerRegistry();
  const fakes = new Map(extra.map((p) => [(p.packageJson as { name: string }).name, p]));
  const result = await loader.loadServerPlugins({
    plugins: [{ name: PAPER, enabled: true }, ...extra.map((p) => ({ name: (p.packageJson as { name: string }).name, enabled: true }))],
    readPackageJson: (name) => fakes.get(name)?.packageJson ?? readInstalledPackageJson(name, here),
    importServerEntry: async (name) => (fakes.has(name) ? { default: fakes.get(name)!.entry } : import(`${name}/server`)),
    toolRegistry: createAiToolRegistry(),
    marketDataSources: createMarketDataSourceRegistry(),
    brokers: registry,
    dataDir: tempDataDir(),
    log,
  });
  return { registry, loaded: result.loaded };
}

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-plugin-trading-test-"));
  process.env.DATA_DIR = tmpDir;
  ({ db } = await import("../db.js"));
  config = await import("../config.js");
  config.setSettingsStore(config.openSettingsStore(db));
  linked = await import("../linkedPortfolios.js");
  loader = await import("./loader.js");
});

afterAll(() => {
  config.setSettingsStore(null);
  db.close();
  rmSync(tmpDir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
});

beforeEach(async () => {
  for (const name of ["plugin.trade-bot.enabled", "plugin.trade-bot.tradeGrant", "plugin.paper-broker.enabled", "TRADING_ENABLED"]) {
    db.prepare("DELETE FROM settings WHERE name = ?").run(name);
    db.prepare("DELETE FROM user_settings WHERE name = ?").run(name);
  }
  ({ registry: brokers, loaded } = await load([tradeBot]));
  db.prepare("DELETE FROM portfolios").run();
  const result = await linked.linkAccount(brokers, { userId: 1, brokerId: "paper-broker", accountId: "PAPER-MARGIN", name: "Paper margin" });
  if (!result.ok) throw new Error(result.error);
  portfolioId = result.portfolio.id;
  auditFrom = (db.prepare("SELECT IFNULL(MAX(id), 0) AS id FROM audit_log").get() as { id: number }).id;
});

describe("a Plugin that declares it trades", () => {
  it("is loaded as a trading Plugin, its grant off by default; one that doesn't declare isn't", () => {
    expect(loaded.map((p) => [p.id, p.trades])).toEqual([
      ["paper-broker", false],
      ["trade-bot", true],
    ]);
    expect(config.getTradeGrant(1, "trade-bot")).toBe(false);
  });

  it("is refused every call without a Trade Grant, and a refused preview is audited with its id as the cause", async () => {
    const order = buyAapl();
    const refusal = { ok: false, reason: "no_trade_grant" };
    expect(await trading.linkedPortfolios()).toMatchObject(refusal);
    expect(await trading.openOrders(portfolioId)).toMatchObject(refusal);
    expect(await trading.previewOrder({ portfolioId, order })).toMatchObject(refusal);
    expect(await trading.placeOrder({ portfolioId, clientOrderId: "x", order })).toMatchObject(refusal);
    expect(await trading.replaceOrder({ portfolioId, orderId: "o", clientOrderId: "x", order })).toMatchObject(refusal);
    expect(await trading.cancelOrder({ portfolioId, orderId: "o" })).toMatchObject(refusal);
    expect(auditRows("order_preview")).toMatchObject([
      { detail: { cause: { kind: "plugin", pluginId: "trade-bot" }, outcome: "refused", reason: "no_trade_grant" } },
    ]);
    expect(auditRows("order_place")).toHaveLength(1);
    expect(auditRows("order_replace")).toHaveLength(1);
    expect(auditRows("order_cancel")).toHaveLength(1);
  });

  it("with a Trade Grant, previews, places, lists, replaces and cancels against paper-broker, each audited as the Plugin's", async () => {
    config.setTradeGrant(1, "trade-bot", true);
    const portfolios = await trading.linkedPortfolios();
    expect(portfolios).toEqual({
      ok: true,
      portfolios: [
        {
          id: portfolioId,
          name: "Paper margin",
          brokerId: "paper-broker",
          accountId: "PAPER-MARGIN",
          accountName: expect.any(String),
          environment: "sandbox",
          brokerAvailable: true,
        },
      ],
    });

    const order = buyAapl();
    const preview = await trading.previewOrder({ portfolioId, order });
    if (!preview.ok) throw new Error(preview.error);
    expect(preview.environment).toBe("sandbox");
    expect(preview).not.toHaveProperty("status");
    const placed = await trading.placeOrder({ portfolioId, clientOrderId: preview.clientOrderId, order });
    if (!placed.ok) throw new Error(placed.error);
    expect(placed.order).toMatchObject({ clientOrderId: preview.clientOrderId, status: "open" });

    const open = await trading.openOrders(portfolioId);
    if (!open.ok) throw new Error(open.error);
    expect(open.orders.find((o) => o.id === placed.order.id)?.placedBy).toEqual({ kind: "plugin", pluginId: "trade-bot" });

    const higher = buyAapl({ stopPrice: 600 });
    const replacement = await trading.previewOrder({ portfolioId, order: higher, replaces: placed.order.id });
    if (!replacement.ok) throw new Error(replacement.error);
    const replaced = await trading.replaceOrder({ portfolioId, orderId: placed.order.id, clientOrderId: replacement.clientOrderId, order: higher });
    if (!replaced.ok) throw new Error(replaced.error);
    const cancelled = await trading.cancelOrder({ portfolioId, orderId: replaced.order.id });
    expect(cancelled).toMatchObject({ ok: true, order: { status: "cancelled" } });

    const cause = { kind: "plugin", pluginId: "trade-bot" };
    for (const type of ["order_preview", "order_place", "order_replace", "order_cancel"]) {
      const rows = auditRows(type);
      expect(rows.length, type).toBeGreaterThan(0);
      for (const row of rows) expect(row.detail).toMatchObject({ cause, outcome: "ok" });
    }
  });

  it("is refused on the very next call once its grant is revoked", async () => {
    config.setTradeGrant(1, "trade-bot", true);
    const order = buyAapl();
    const preview = await trading.previewOrder({ portfolioId, order });
    if (!preview.ok) throw new Error(preview.error);
    config.setTradeGrant(1, "trade-bot", false);
    expect(await trading.placeOrder({ portfolioId, clientOrderId: preview.clientOrderId, order })).toMatchObject({
      ok: false,
      reason: "no_trade_grant",
    });
    expect(auditRows("order_place")).toMatchObject([{ detail: { cause: { pluginId: "trade-bot" }, outcome: "refused", reason: "no_trade_grant" } }]);
  });

  it("can't send an order someone else previewed, even with a grant", async () => {
    config.setTradeGrant(1, "trade-bot", true);
    const orders = await import("../orders.js");
    const order = buyAapl();
    const users = await orders.previewOrder(brokers, { portfolioId, order, cause: { kind: "user" } });
    if (!users.ok) throw new Error(users.error);
    expect(await trading.placeOrder({ portfolioId, clientOrderId: users.clientOrderId, order })).toMatchObject({ ok: false, reason: "no_preview" });
  });

  it("never sends an order whose Order Preview has warnings, nor replaces one with it (#26)", async () => {
    config.setTradeGrant(1, "trade-bot", true);
    // 1,000 AAPL at a $500 stop needs $500,000, more than the account's $50,000 of buying power.
    const order = buyAapl({ legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "BUY", quantity: 1_000 }] });
    const preview = await trading.previewOrder({ portfolioId, order });
    if (!preview.ok) throw new Error(preview.error);
    expect(preview.preview.warnings).toHaveLength(1);
    const refused = await trading.placeOrder({ portfolioId, clientOrderId: preview.clientOrderId, order });
    expect(refused).toMatchObject({ ok: false, reason: "preview_warnings", error: expect.stringContaining("a Plugin can never send") });
    // The trading API takes no acknowledgement; one smuggled in changes nothing.
    const smuggled = { portfolioId, clientOrderId: preview.clientOrderId, order, acknowledgedWarnings: preview.preview.warnings };
    expect(await trading.placeOrder(smuggled as Parameters<PluginTradingApi["placeOrder"]>[0])).toMatchObject({ ok: false, reason: "preview_warnings" });
    expect(await trading.openOrders(portfolioId)).toMatchObject({ ok: true, orders: [] });

    const small = buyAapl();
    const first = await trading.previewOrder({ portfolioId, order: small });
    if (!first.ok) throw new Error(first.error);
    const working = await trading.placeOrder({ portfolioId, clientOrderId: first.clientOrderId, order: small });
    if (!working.ok) throw new Error(working.error);
    const replacement = await trading.previewOrder({ portfolioId, order, replaces: working.order.id });
    if (!replacement.ok) throw new Error(replacement.error);
    expect(await trading.replaceOrder({ portfolioId, orderId: working.order.id, clientOrderId: replacement.clientOrderId, order })).toMatchObject({
      ok: false,
      reason: "preview_warnings",
    });
    expect(auditRows("order_place").at(-1)).toMatchObject({ detail: { outcome: "ok" } });
    expect(auditRows("order_replace")).toMatchObject([{ detail: { cause: { pluginId: "trade-bot" }, outcome: "refused", reason: "preview_warnings" } }]);
  });

  it("is refused while switched off, even with a grant", async () => {
    config.setTradeGrant(1, "trade-bot", true);
    config.setPluginEnabled("trade-bot", false);
    expect(await trading.previewOrder({ portfolioId, order: buyAapl() })).toMatchObject({ ok: false, reason: "plugin_off" });
    expect(await trading.linkedPortfolios()).toMatchObject({ ok: false, reason: "plugin_off" });
  });

  it("is still stopped by the Trading Switch", async () => {
    config.setTradeGrant(1, "trade-bot", true);
    config.setStoredSetting("TRADING_ENABLED", "false", 1);
    expect(await trading.previewOrder({ portfolioId, order: buyAapl() })).toMatchObject({ ok: false, reason: "trading_off" });
  });

  it("gets a trading API that stays refused when the Plugin failed to load", async () => {
    let api: PluginTradingApi | undefined;
    const lines: string[] = [];
    const broken = {
      packageJson: { name: "broken-bot", eldorado: { id: "broken-bot", pluginApi: 2 }, exports: { "./server": "./server.js" } },
      entry: (p: ServerPluginApi) => {
        api = p.declareTrading();
        throw new Error("boom");
      },
    };
    await load([broken], (l) => lines.push(l));
    expect(lines).toEqual([expect.stringContaining("boom")]);
    config.setTradeGrant(1, "broken-bot", true);
    expect(await api!.linkedPortfolios()).toMatchObject({ ok: false, reason: "no_trade_grant" });
  });

  it("fails its Plugin when declared twice, and can't be declared after the entry returns", async () => {
    const lines: string[] = [];
    let given: ServerPluginApi | undefined;
    const twice = {
      packageJson: { name: "twice-bot", eldorado: { id: "twice-bot", pluginApi: 2 }, exports: { "./server": "./server.js" } },
      entry: (p: ServerPluginApi) => {
        p.declareTrading();
        p.declareTrading();
      },
    };
    const late = {
      packageJson: { name: "late-bot", eldorado: { id: "late-bot", pluginApi: 2 }, exports: { "./server": "./server.js" } },
      entry: (p: ServerPluginApi) => {
        given = p;
      },
    };
    const result = await load([twice, late], (l) => lines.push(l));
    expect(lines).toEqual([expect.stringMatching(/twice-bot.*only once/)]);
    expect(result.loaded.find((p) => p.id === "late-bot")?.trades).toBe(false);
    expect(() => given!.declareTrading()).toThrow(/while the plugin loads/);
  });
});
