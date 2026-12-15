import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PluginOrderDraft, PluginTradingApi } from "@crimsoncowlabs/el-dorado-plugin-api";
import { createPaperBroker } from "@crimsoncowlabs/el-dorado-plugin-paper-broker/paperBroker";

// Each User's Workspace, Markers, Trading Switch and Trade Grants are their own (ADR-0021, #63).
// Ann, the first Admin, and Bea, a second User, each have a Linked Portfolio and sign in to the
// same server: what one saves, sets, switches or grants, the other never sees, and a Plugin with a
// Trade Grant from one of them trades only that User's Portfolios. The routers are mounted behind
// requireApiKey as index.ts mounts them, and each User is told apart by the Web Session the web
// proxy forwards.

const API_KEY = "personal-isolation-test-key";
/** The paper broker's clock: 10:00 ET, in core (ADR-0013). */
const IN_CORE = new Date("2026-12-08T15:00:00.000Z");
const ORDER: PluginOrderDraft = { legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "BUY", quantity: 1 }], type: "limit", timeInForce: "day", limitPrice: 150 };

let tmpDir: string;
let db: (typeof import("../db.js"))["db"];
let baseUrl: string;
let close: () => void;
let plugin: PluginTradingApi;
const ANN = 1;
let bea: number;
let annLinked: number;
let beaLinked: number;

const annsWorkspace = {
  activeSymbol: "NVDA",
  widgets: [{ id: "w-chart", type: "chart", linked: true }],
  layout: [{ i: "w-chart", x: 0, y: 0, w: 7, h: 12 }],
  watchlist: ["NVDA", "SPY"],
};
const beasWorkspace = { ...annsWorkspace, activeSymbol: "TSLA", watchlist: ["TSLA"] };

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-personal-isolation-test-"));
  process.env.DATA_DIR = tmpDir;
  process.env.API_KEY = API_KEY;
  ({ db } = await import("../db.js"));
  const auth = await import("../auth.js");
  const config = await import("../config.js");
  const { brokerRegistry } = await import("../plugins/brokers.js");
  const { createPluginTradingApi } = await import("../plugins/trading.js");
  const { linkAccount } = await import("../linkedPortfolios.js");
  const { openWorkspaceStore } = await import("../workspace.js");
  const { mountWorkspaceRoutes } = await import("./workspace.js");
  const { mountMarkerRoutes } = await import("./markers.js");
  const { mountSettingsRoutes } = await import("./settings.js");
  const { mountPluginSettingsRoutes } = await import("./pluginSettings.js");
  const { ordersRouter } = await import("./orders.js");

  config.setSettingsStore(config.openSettingsStore(db));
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
  const annsAccount = await linkAccount(brokerRegistry, { userId: ANN, brokerId: "paper-broker", accountId: "PAPER-MARGIN", name: "Ann's margin" });
  const beasAccount = await linkAccount(brokerRegistry, { userId: bea, brokerId: "paper-broker", accountId: "PAPER-IRA", name: "Bea's IRA" });
  if (!annsAccount.ok || !beasAccount.ok) throw new Error("couldn't link the paper accounts");
  annLinked = annsAccount.portfolio.id;
  beaLinked = beasAccount.portfolio.id;
  plugin = createPluginTradingApi({ pluginId: "trade-bot", loaded: () => true, enabled: () => true }, brokerRegistry);

  const app = express();
  mountWorkspaceRoutes(app, openWorkspaceStore(db));
  app.use(express.json());
  mountMarkerRoutes(app);
  mountSettingsRoutes(app);
  mountPluginSettingsRoutes(app, [
    { name: "eldorado-plugin-trade-bot", id: "trade-bot", description: "", enabledByDefault: true, settings: [], trades: true },
  ]);
  app.use("/api/portfolios", auth.requireApiKey, ordersRouter);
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
const asAnn = (method: string, path: string, body?: unknown) => as("ann-session", method, path, body);
const asBea = (method: string, path: string, body?: unknown) => as("bea-session", method, path, body);

const tradingSwitch = async (ask: typeof asAnn) =>
  ((await ask("GET", "/api/settings")).body.settings as Array<{ name: string; value: string }>).find((s) => s.name === "TRADING_ENABLED")?.value;
const tradeGrant = async (ask: typeof asAnn) =>
  ((await ask("GET", "/api/settings/plugins")).body.plugins as Array<{ id: string; tradeGrant?: boolean }>).find((p) => p.id === "trade-bot")
    ?.tradeGrant;

describe("each User's Workspace", () => {
  it("is their own, with its own version and identity, and another User's is never seen or saved over", async () => {
    const anns = await asAnn("PUT", "/api/workspace", { workspace: annsWorkspace });
    expect(anns.body).toMatchObject({ workspace: annsWorkspace, version: 1, user: ANN });
    await asAnn("PUT", "/api/workspace", { workspace: annsWorkspace });

    // Bea has none, even asking about the version and identity of Ann's.
    const empty = { workspace: null, version: 0, updatedAt: null, identity: null, user: bea };
    expect(await asBea("GET", "/api/workspace")).toEqual({ status: 200, body: empty });
    expect(await asBea("GET", `/api/workspace?known=2&identity=${anns.body.identity}`)).toEqual({ status: 200, body: empty });

    // A save from a browser whose copy is Ann's is refused for Bea; her own is taken.
    expect((await asBea("PUT", "/api/workspace", { workspace: annsWorkspace, user: ANN })).status).toBe(409);
    const beas = await asBea("PUT", "/api/workspace", { workspace: beasWorkspace, user: bea });
    expect(beas.body).toMatchObject({ workspace: beasWorkspace, version: 1, user: bea });
    expect(beas.body.identity).not.toBe(anns.body.identity);
    expect((await asBea("PUT", "/api/workspace", { workspace: beasWorkspace, identity: anns.body.identity })).status).toBe(409);

    expect((await asAnn("GET", "/api/workspace")).body).toMatchObject({ workspace: annsWorkspace, version: 2, identity: anns.body.identity, user: ANN });
    expect((await asBea("GET", "/api/workspace")).body).toMatchObject({ workspace: beasWorkspace, version: 1, identity: beas.body.identity });
  });
});

describe("each User's Markers", () => {
  it("are their own: Ann finishing the Setup Wizard and Bea the Tour sets neither for the other", async () => {
    expect((await asAnn("PUT", "/api/markers/setup.completedAt")).body.markers["setup.completedAt"]).toEqual(expect.any(String));
    expect((await asBea("GET", "/api/markers")).body).toEqual({ markers: { "setup.completedAt": null, "tour.completedAt": null } });
    expect((await asBea("PUT", "/api/markers/tour.completedAt")).body.markers).toEqual({
      "setup.completedAt": null,
      "tour.completedAt": expect.any(String),
    });
    expect((await asAnn("GET", "/api/markers")).body.markers["tour.completedAt"]).toBeNull();
  });
});

describe("each User's Trading Switch", () => {
  it("stops only their own orders", async () => {
    expect((await asBea("PUT", "/api/settings", { TRADING_ENABLED: "false" })).status).toBe(200);
    expect(await tradingSwitch(asBea)).toBe("false");
    expect(await tradingSwitch(asAnn)).toBe("true");

    const beas = await asBea("POST", `/api/portfolios/${beaLinked}/orders/preview`, { order: ORDER });
    expect(beas).toMatchObject({ status: 403, body: { reason: "trading_off" } });
    expect((await asAnn("POST", `/api/portfolios/${annLinked}/orders/preview`, { order: ORDER })).status).toBe(200);

    expect((await asBea("PUT", "/api/settings", { TRADING_ENABLED: "true" })).status).toBe(200);
    expect((await asBea("POST", `/api/portfolios/${beaLinked}/orders/preview`, { order: ORDER })).status).toBe(200);
  });
});

describe("each User's Trade Grants", () => {
  it("are their own, each in its User's Audit Log", async () => {
    expect(await tradeGrant(asAnn)).toBe(false);
    expect((await asAnn("PUT", "/api/settings/plugins", { "trade-bot": { tradeGrant: true } })).status).toBe(200);
    expect(await tradeGrant(asAnn)).toBe(true);
    expect(await tradeGrant(asBea)).toBe(false);
    expect(db.prepare("SELECT user_id FROM audit_log WHERE event_type = 'trade_grant'").all()).toEqual([{ user_id: ANN }]);
  });

  it("let the Plugin see and trade only the Portfolios of the Users who gave one", async () => {
    expect(await plugin.linkedPortfolios()).toMatchObject({ ok: true, portfolios: [{ id: annLinked }] });
    expect(await plugin.previewOrder({ portfolioId: annLinked, order: ORDER })).toMatchObject({ ok: true });
    expect(await plugin.previewOrder({ portfolioId: beaLinked, order: ORDER })).toMatchObject({ ok: false, reason: "no_trade_grant" });
    expect(await plugin.openOrders(beaLinked)).toMatchObject({ ok: false, reason: "no_trade_grant" });

    // With Bea's grant too it sees both, and her Trading Switch stops it on hers alone.
    await asBea("PUT", "/api/settings/plugins", { "trade-bot": { tradeGrant: true } });
    expect((await plugin.linkedPortfolios()) as { portfolios: Array<{ id: number }> }).toMatchObject({
      portfolios: [{ id: annLinked }, { id: beaLinked }],
    });
    await asBea("PUT", "/api/settings", { TRADING_ENABLED: "false" });
    expect(await plugin.previewOrder({ portfolioId: beaLinked, order: ORDER })).toMatchObject({ ok: false, reason: "trading_off" });
    expect(await plugin.previewOrder({ portfolioId: annLinked, order: ORDER })).toMatchObject({ ok: true });
    await asBea("PUT", "/api/settings", { TRADING_ENABLED: "true" });

    // Ann revoking hers leaves only Bea's.
    await asAnn("PUT", "/api/settings/plugins", { "trade-bot": { tradeGrant: false } });
    expect(await plugin.linkedPortfolios()).toMatchObject({ ok: true, portfolios: [{ id: beaLinked }] });
    expect(await plugin.previewOrder({ portfolioId: annLinked, order: ORDER })).toMatchObject({ ok: false, reason: "no_trade_grant" });
  });

  it("with none given, refuse the Plugin its Linked Portfolios", async () => {
    await asBea("PUT", "/api/settings/plugins", { "trade-bot": { tradeGrant: false } });
    expect(await plugin.linkedPortfolios()).toMatchObject({ ok: false, reason: "no_trade_grant" });
  });
});
