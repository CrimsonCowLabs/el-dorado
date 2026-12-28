import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BrokerAccount, ServerPluginApi } from "@crimsoncowlabs/el-dorado-plugin-api";
import { tempDataDir } from "../plugins/dataDir.testSupport.js";

// Each User's Broker credentials are their own (Plugin API 2.6.0, ADR-0021, #65). A Broker Plugin
// declares its credentials per-user and its host as a server Setting. Ann, the first Admin, and
// Bea, a second User, each save their own credentials: neither sees the other's, the Broker lists
// each only the accounts their own credentials reach, a Check is each one's own, and Bea can't
// link (or reach through her Linked Portfolio) one of Ann's accounts. The Plugin is loaded through
// the real loader, and the routers are mounted behind requireApiKey as index.ts mounts them; each
// User is told apart by the Web Session the web proxy forwards.

const API_KEY = "broker-isolation-test-key";
const ANN = 1;
const ANNS_TOKEN = "ann-token-1111";
const BEAS_TOKEN = "bea-token-2222";
/** The accounts each set of credentials reaches at the fake brokerage. */
const ACCOUNTS: Record<string, BrokerAccount[]> = {
  [ANNS_TOKEN]: [{ id: "ANN-1", name: "Ann's margin" }],
  [BEAS_TOKEN]: [{ id: "BEA-1", name: "Bea's IRA" }],
};

let tmpDir: string;
let db: (typeof import("../db.js"))["db"];
let baseUrl: string;
let close: () => void;
let bea: number;
let api: ServerPluginApi;
/** Each Broker call the fake brokerage took: the method, the account and the credentials it came with. */
const calls: Array<{ method: string; accountId?: string; token?: string }> = [];

/** The fake brokerage: answers an account only to the credentials that reach it. */
function reach(method: string, accountId?: string): BrokerAccount[] {
  const token = api.getSetting("token");
  calls.push({ method, accountId, token });
  const accounts = token ? ACCOUNTS[token] ?? [] : [];
  if (accountId !== undefined && !accounts.some((a) => a.id === accountId)) throw new Error(`no account ${accountId} for these credentials`);
  return accounts;
}

/** A Broker Plugin with a server-wide host and per-user credentials, as tastytrade has. */
async function entry(pluginApi: ServerPluginApi) {
  api = pluginApi;
  api.registerSetting({ key: "host", label: "Host", type: "text", default: "https://broker.test" });
  api.registerSetting({ key: "token", label: "Token", type: "secret", perUser: true, required: true });
  api.registerConnectionCheck(async () => {
    const token = api.getSetting("token");
    return token ? { ok: true, message: `signed in as ${token.slice(0, 3)}` } : { ok: false, message: "no token" };
  });
  api.registerBroker({
    name: "Fake broker",
    limits: { maxLegs: 1, instrumentTypes: ["EQUITY"], orderTypes: ["limit"], timeInForce: ["day"] },
    accounts: async () => reach("accounts"),
    balances: async (id) => (reach("balances", id), { cash: 100, buyingPower: null, netLiquidation: null, currency: "USD" }),
    positions: async (id) => (reach("positions", id), []),
    fills: async (id) => (reach("fills", id), []),
    orders: async (id) => (reach("orders", id), []),
    previewOrder: async () => {
      throw new Error("not in this test");
    },
    placeOrder: async () => {
      throw new Error("not in this test");
    },
    replaceOrder: async () => {
      throw new Error("not in this test");
    },
    cancelOrder: async () => {
      throw new Error("not in this test");
    },
  });
  const router = express.Router();
  // Who the core calls a router for, also past a body parser's stream events.
  router.post("/whoami", express.json(), (_req, res) => {
    res.json({ userId: api.actingUserId(), token: api.getSetting("token") ?? null });
  });
  api.registerRouter(router);
}

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-broker-isolation-test-"));
  process.env.DATA_DIR = tmpDir;
  process.env.API_KEY = API_KEY;
  ({ db } = await import("../db.js"));
  const auth = await import("../auth.js");
  const config = await import("../config.js");
  const { brokerRegistry } = await import("../plugins/brokers.js");
  const { loadServerPlugins } = await import("../plugins/loader.js");
  const { mountPluginRoutes } = await import("../plugins/mount.js");
  const { createAiToolRegistry } = await import("../llm/toolRegistry.js");
  const { createMarketDataSourceRegistry } = await import("../plugins/marketDataSources.js");
  const { mountPluginSettingsRoutes } = await import("./pluginSettings.js");
  const { brokersRouter } = await import("./brokers.js");
  const { portfolioRouter } = await import("./portfolio.js");

  const store = config.openSettingsStore(db);
  config.setSettingsStore(store);
  // Saved before there were Users, when the one owner's credentials were the server's: they become Ann's.
  store.set(config.pluginSettingName("fake-broker", "token"), ANNS_TOKEN);
  const now = new Date().toISOString();
  const addUser = db.prepare("INSERT INTO users (username, password_hash, role, created_at, password_changed_at) VALUES (?, 'x', ?, ?, ?)");
  addUser.run("ann", "admin", now, now);
  bea = Number(addUser.run("bea", "user", now, now).lastInsertRowid);
  const sessions: Record<string, { id: number; role: "admin" | "user" }> = {
    "ann-session": { id: ANN, role: "admin" },
    "bea-session": { id: bea, role: "user" },
  };
  auth.setSessionUserLookup((id) => sessions[id] ?? null);

  const plugins = await loadServerPlugins({
    plugins: [{ name: "fake-broker", enabled: true }],
    readPackageJson: () => ({ name: "fake-broker", eldorado: { id: "fake-broker", pluginApi: 2 }, exports: { "./server": "./server.js" } }),
    importServerEntry: async () => ({ default: entry }),
    toolRegistry: createAiToolRegistry(),
    marketDataSources: createMarketDataSourceRegistry(),
    brokers: brokerRegistry,
    dataDir: tempDataDir(),
    log: (line) => {
      throw new Error(line);
    },
  });

  const app = express();
  // Before the blanket body parser index.ts has, so the Plugin's own parser reads the body.
  mountPluginRoutes(app, plugins.router);
  app.use(express.json());

  mountPluginSettingsRoutes(app, plugins.loaded);
  app.use("/api/brokers", auth.requireApiKey, brokersRouter);
  app.use("/api/portfolios", auth.requireApiKey, portfolioRouter);
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});

afterAll(async () => {
  close?.();
  (await import("../config.js")).setSettingsStore(null);
  db?.close();
  rmSync(tmpDir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
  delete process.env.API_KEY;
});

async function call(method: string, path: string, session: string, body?: unknown) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { "x-api-key": API_KEY, "x-session-id": session, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

type SettingView = { key: string; perUser: boolean; set?: boolean; last4?: string | null; value?: string | null };
type PluginView = { id: string; settings: SettingView[]; needsSetup: boolean; connection?: { state: string; message?: string } };

async function pluginAs(session: string): Promise<PluginView> {
  const res = await call("GET", "/api/settings/plugins", session);
  return (res.body.plugins as PluginView[]).find((p) => p.id === "fake-broker")!;
}
const setting = (plugin: PluginView, key: string) => plugin.settings.find((s) => s.key === key);

describe("a per-user Plugin Setting", () => {
  it("gives the first Admin the credentials saved before there were Users, and no one else", async () => {
    expect(setting(await pluginAs("ann-session"), "token")).toMatchObject({ perUser: true, set: true, last4: "1111" });
    expect(setting(await pluginAs("bea-session"), "token")).toMatchObject({ perUser: true, set: false, last4: null });
    expect((await pluginAs("bea-session")).needsSetup).toBe(true);
  });

  it("is saved by each User for themselves alone, and shown to each only as their own", async () => {
    const saved = await call("PUT", "/api/settings/plugins", "bea-session", { "fake-broker": { token: BEAS_TOKEN } });
    expect(saved.status).toBe(200);
    expect(setting(await pluginAs("bea-session"), "token")).toMatchObject({ set: true, last4: "2222" });
    expect(setting(await pluginAs("ann-session"), "token")).toMatchObject({ set: true, last4: "1111" });
    expect((await pluginAs("bea-session")).needsSetup).toBe(false);
    // Never the value itself, to either.
    expect(JSON.stringify((await call("GET", "/api/settings/plugins", "bea-session")).body)).not.toContain(ANNS_TOKEN);
  });

  it("leaves the server Settings to an Admin: hidden from anyone else, and refused to them", async () => {
    expect(setting(await pluginAs("bea-session"), "host")).toBeUndefined();
    expect(setting(await pluginAs("ann-session"), "host")).toMatchObject({ perUser: false, value: "https://broker.test" });
    const refused = await call("PUT", "/api/settings/plugins", "bea-session", { "fake-broker": { token: BEAS_TOKEN, host: "https://evil.test" } });
    expect(refused.status).toBe(403);
    expect(setting(await pluginAs("ann-session"), "host")).toMatchObject({ value: "https://broker.test" });
  });

  it("is read by the Plugin as the User whose request it serves, past a body parser too", async () => {
    expect((await call("POST", "/api/plugins/fake-broker/whoami", "bea-session", {})).body).toEqual({ userId: bea, token: BEAS_TOKEN });
    expect((await call("POST", "/api/plugins/fake-broker/whoami", "ann-session", {})).body).toEqual({ userId: ANN, token: ANNS_TOKEN });
  });

  it("takes its env var as the first Admin's value only", async () => {
    const config = await import("../config.js");
    const envVar = config.pluginSettingEnvVar("fake-broker", "token");
    process.env[envVar] = "env-token-9999";
    try {
      expect(setting(await pluginAs("ann-session"), "token")).toMatchObject({ set: true, last4: "9999" });
      expect(setting(await pluginAs("bea-session"), "token")).toMatchObject({ set: true, last4: "2222" });
    } finally {
      delete process.env[envVar];
    }
  });
});

describe("a Broker with per-user credentials", () => {
  it("lists each User only the accounts their own credentials reach", async () => {
    const anns = await call("GET", "/api/brokers/fake-broker/accounts", "ann-session");
    const beas = await call("GET", "/api/brokers/fake-broker/accounts", "bea-session");
    expect(anns.body.map((a: { id: string }) => a.id)).toEqual(["ANN-1"]);
    expect(beas.body.map((a: { id: string }) => a.id)).toEqual(["BEA-1"]);
  });

  it("won't link another User's account with one's own credentials", async () => {
    const refused = await call("POST", "/api/portfolios/linked", "bea-session", { brokerId: "fake-broker", accountId: "ANN-1" });
    expect(refused.status).toBe(404);
    expect(db.prepare("SELECT COUNT(*) AS n FROM portfolio_links WHERE account_id = 'ANN-1'").get()).toEqual({ n: 0 });
  });

  it("syncs each User's Linked Portfolio with that User's own credentials", async () => {
    calls.length = 0;
    const beas = await call("POST", "/api/portfolios/linked", "bea-session", { brokerId: "fake-broker", accountId: "BEA-1" });
    const anns = await call("POST", "/api/portfolios/linked", "ann-session", { brokerId: "fake-broker", accountId: "ANN-1" });
    expect([beas.status, anns.status]).toEqual([201, 201]);
    const tokenFor = (accountId: string) => new Set(calls.filter((c) => c.accountId === accountId).map((c) => c.token));
    expect(tokenFor("BEA-1")).toEqual(new Set([BEAS_TOKEN]));
    expect(tokenFor("ANN-1")).toEqual(new Set([ANNS_TOKEN]));
    // And from a server job, with no request: the fill importer and the sync ask as the Portfolio's User.
    const { brokerRegistry } = await import("../plugins/brokers.js");
    const { syncLinkedPortfolio } = await import("../linkedPortfolios.js");
    calls.length = 0;
    expect(await syncLinkedPortfolio(brokerRegistry, beas.body.id)).toBe(true);
    expect(tokenFor("BEA-1")).toEqual(new Set([BEAS_TOKEN]));
  });

  it("shows no User the connection the Plugin reports outside any User's call, nor ticks their Check step", async () => {
    api.reportConnectionStatus({ ok: true, message: "market data flowing" });
    expect((await pluginAs("bea-session")).connection).toEqual({ state: "not-checked" });
    expect((await pluginAs("ann-session")).connection).toEqual({ state: "not-checked" });
  });

  it("is checked by each User with their own credentials, each seeing only their own answer", async () => {
    const beas = await call("POST", "/api/settings/plugins/fake-broker/check", "bea-session");
    expect(beas.status).toBe(200);
    expect((await pluginAs("bea-session")).connection).toMatchObject({ state: "ok", message: "signed in as bea" });
    expect((await pluginAs("ann-session")).connection).toEqual({ state: "not-checked" });
    await call("POST", "/api/settings/plugins/fake-broker/check", "ann-session");
    expect((await pluginAs("ann-session")).connection).toMatchObject({ state: "ok", message: "signed in as ann" });
    expect((await pluginAs("bea-session")).connection).toMatchObject({ message: "signed in as bea" });
  });

  it("is checked on load with each User's own credentials, never answered from another User's check (#88)", async () => {
    const { resetPluginConnections } = await import("../plugins/connectionChecks.js");
    resetPluginConnections();
    await call("POST", "/api/settings/plugins/fake-broker/check", "ann-session");
    const beas = await call("POST", "/api/settings/plugins/fake-broker/check-on-load", "bea-session");
    expect(beas.body.plugins.find((p: PluginView) => p.id === "fake-broker").connection).toMatchObject({
      state: "ok",
      message: "signed in as bea",
    });
    expect((await pluginAs("ann-session")).connection).toMatchObject({ message: "signed in as ann" });
  });
});
