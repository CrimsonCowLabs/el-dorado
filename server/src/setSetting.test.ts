import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readInstalledPackageJson } from "@crimsoncowlabs/el-dorado-plugin-api/loader";
import {
  getMarketDataSourceOrder,
  resolvePluginEnabled,
  getSetting,
  getTradeGrant,
  resolveSetting,
  memorySettingsStore,
  setPluginEnabled,
  setSettingsStore,
  setStoredSetting,
  setStoredUserPluginSetting,
  setTradeGrant,
} from "./config.js";
import type { LoadedPlugin } from "./plugins/loader.js";
import { definePluginSetting, resolveDeclaredPluginSetting } from "./plugins/settings.js";
import { createAiToolRegistry } from "./llm/toolRegistry.js";
import type { ConnectionTestResult, ConnectionTestValues } from "./llm/connectionTest.js";

// SET_SETTING (#222): the assistant proposes a change to one of the User's own Settings, nothing
// changes until the User confirms it (perhaps edited) in Pending Actions, and each step is an Audit
// Log Entry. ADR-0030's refused list is enforced on the server at propose and at confirm, for each
// entry, with the safer direction allowed. The tastytrade Plugin is loaded through the real loader,
// so its real Order Environment is what is refused and allowed. db.ts opens DATA_DIR on import, so
// everything is imported once a throwaway one is set.

const here = dirname(fileURLToPath(import.meta.url));
let tmpDir: string;
let db: (typeof import("./db.js"))["db"];
let tools: typeof import("./llm/setSettingTools.js");
let settingsTools: typeof import("./llm/settingsTools.js");
let catalogue: typeof import("./settingsCatalogue.js");
let setSetting: typeof import("./setSetting.js");
let tastytrade: LoadedPlugin;
let baseUrl: string;
let close: () => void;
const ORIGINAL_ENV = { ...process.env };

// No real Plugin trades on its own yet, so the Trade Grant's is a stand-in's.
const autotrader: LoadedPlugin = {
  name: "@crimsoncowlabs/el-dorado-plugin-autotrader",
  id: "autotrader",
  description: "",
  enabledByDefault: true,
  trades: true,
  settings: [definePluginSetting({ key: "strategy", label: "Strategy", type: "text", perUser: true })],
};

// A Broker with an Order Environment but credentials of its own, not tastytrade's (and one with none).
const orderEnvironmentSetting = (defaultValue: string) => ({
  key: "order_environment",
  label: "Order Environment",
  type: "select",
  options: [
    { value: "sandbox", label: "Sandbox" },
    { value: "production", label: "Production" },
  ],
  default: defaultValue,
  perUser: true,
});
const fakeBroker = (id: string, settings: unknown[]): LoadedPlugin => ({
  name: `@crimsoncowlabs/el-dorado-plugin-${id}`,
  id,
  description: "",
  enabledByDefault: true,
  trades: true,
  settings: settings.map(definePluginSetting),
});
const acme = fakeBroker("acme", [
  orderEnvironmentSetting("production"),
  { key: "live_api_key", label: "Live API key", type: "secret", perUser: true, required: { when: { setting: "order_environment", is: "production" } } },
  { key: "paper_api_key", label: "Paper API key", type: "secret", perUser: true, required: { when: { setting: "order_environment", is: "sandbox" } } },
]);
const bare = fakeBroker("bare", [orderEnvironmentSetting("production")]);

// A Plugin with a server Setting of its own, which the core can't tell the purpose of.
const newsfeed: LoadedPlugin = {
  name: "@crimsoncowlabs/el-dorado-plugin-newsfeed",
  id: "newsfeed",
  description: "",
  enabledByDefault: true,
  trades: false,
  settings: [definePluginSetting({ key: "feed_url", label: "Feed URL", type: "text" })],
};

const ANN = { id: 1, role: "admin" as const };
const BEA = { id: 2, role: "user" as const };

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "el-dorado-set-setting-test-"));
  process.env.DATA_DIR = tmpDir;
  ({ db } = await import("./db.js"));
  tools = await import("./llm/setSettingTools.js");
  settingsTools = await import("./llm/settingsTools.js");
  catalogue = await import("./settingsCatalogue.js");
  setSetting = await import("./setSetting.js");
  const { loadServerPlugins } = await import("./plugins/loader.js");
  const { createBrokerRegistry } = await import("./plugins/brokers.js");
  const { createMarketDataSourceRegistry } = await import("./plugins/marketDataSources.js");
  setSettingsStore(memorySettingsStore());
  const { loaded } = await loadServerPlugins({
    plugins: [{ name: "@crimsoncowlabs/el-dorado-plugin-tastytrade", enabled: true }],
    readPackageJson: (name) => readInstalledPackageJson(name, here),
    importServerEntry: (name) => import(`${name}/server`),
    toolRegistry: createAiToolRegistry(),
    marketDataSources: createMarketDataSourceRegistry(),
    brokers: createBrokerRegistry(),
    dataDir: join(tmpDir, "plugins"),
    log: (line) => {
      throw new Error(line);
    },
  });
  [tastytrade] = loaded;
  // tastytrade's Broker in the server's own registry, which says which Plugins' switch-off freezes Linked Portfolios (#225).
  const { brokerRegistry } = await import("./plugins/brokers.js");
  brokerRegistry.register({ pluginId: "tastytrade", enabled: () => true, broker: { name: "tastytrade", limits: {} } as never });
  // Two quote sources in the server's own registry, for the Market data order.
  const { marketDataSourceRegistry } = await import("./plugins/marketDataSources.js");
  for (const pluginId of ["alpha", "beta"]) {
    marketDataSourceRegistry.register({ pluginId, enabled: () => true, source: { quotes: async () => [] } as never });
  }
  const now = new Date().toISOString();
  db.prepare("INSERT INTO users (id, username, password_hash, role, created_at, password_changed_at) VALUES (1, 'ann', 'x', 'admin', ?, ?)").run(now, now);
  db.prepare("INSERT INTO users (id, username, password_hash, role, created_at, password_changed_at) VALUES (2, 'bea', 'x', 'user', ?, ?)").run(now, now);

  const { settingPendingActionsRouter } = await import("./routes/pendingActions.js");
  const { actAs } = await import("./auth.js");
  const { aiRouter } = await import("./routes/ai.js");
  const app = express();
  app.use(express.json());
  // The User is named by a header here, so one server serves both.
  app.use((req, res, next) => actAs(req.header("x-user") === "2" ? BEA : ANN)(req, res, next));
  app.use("/api/pending-actions", settingPendingActionsRouter);
  app.use("/api/ai", aiRouter);
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});

afterAll(() => {
  close();
  db.close();
  rmSync(tmpDir, { recursive: true, force: true });
});

beforeEach(() => {
  setSettingsStore(memorySettingsStore());
  setPluginEnabled("tastytrade", true);
  catalogue.setInstalledPlugins([tastytrade, autotrader, newsfeed]);
});

afterEach(() => {
  setSetting.setLlmConnectionCheck(null);
  setSettingsStore(null);
  catalogue.setInstalledPlugins([]);
  process.env = { ...ORIGINAL_ENV };
});

type Who = typeof ANN | typeof BEA;
const propose = (who: Who, args: Record<string, unknown>) => tools.runProposeSettingChangeTool(args, { userId: who.id });
async function proposed(who: Who, args: Record<string, unknown>): Promise<number> {
  const result = await propose(who, args);
  if (!result.ok) throw new Error(result.error);
  return result.pendingActionId;
}
async function call(method: string, path: string, who: Who = BEA, body?: unknown) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { "content-type": "application/json", "x-user": String(who.id) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}
const confirm = (id: number, value: unknown, who: Who = BEA) => call("POST", `/api/pending-actions/${id}/confirm`, who, { value });
const statusOf = (id: number) => (db.prepare("SELECT status FROM pending_actions WHERE id = ?").get(id) as { status: string }).status;
const auditOf = (id: number) =>
  (db.prepare("SELECT event_type, summary, detail FROM audit_log WHERE summary LIKE ? ORDER BY id").all(`%(pending action #${id})`) as Array<{
    event_type: string;
    summary: string;
    detail: string;
  }>).map((r) => ({ ...r, detail: JSON.parse(r.detail) }));
const orderEnvironment = (userId: number) =>
  resolveDeclaredPluginSetting(tastytrade.id, tastytrade.settings.find((s) => s.key === "order_environment")!, userId).value;

describe("a SET_SETTING Pending Action", () => {
  it("turns the Trading Switch off only once it is confirmed, showing the item, the old value and the new one", async () => {
    const id = await proposed(BEA, { item: "trading-switch", value: "false" });
    expect(getSetting("TRADING_ENABLED", BEA.id)).toBe("true");
    const listed = await call("GET", "/api/pending-actions");
    expect(listed.status).toBe(200);
    expect(listed.body).toMatchObject([{ id, operation: "SET_SETTING", status: "pending", portfolio_id: null }]);
    expect(JSON.parse(listed.body[0].payload)).toEqual({
      item: "trading-switch",
      itemName: "Trading Switch",
      link: "/settings/trading-switch",
      setting: "TRADING_ENABLED",
      label: "TRADING_ENABLED",
      from: "true",
      to: "false",
      choices: ["false"],
    });
    // Another User's Pending Actions never list it, nor can they confirm it.
    expect((await call("GET", "/api/pending-actions", ANN)).body).toEqual([]);
    expect((await confirm(id, "false", ANN)).status).toBe(404);

    expect(await confirm(id, "false")).toEqual({ status: 200, body: { item: "trading-switch", setting: "TRADING_ENABLED", from: "true", to: "false" } });
    expect(getSetting("TRADING_ENABLED", BEA.id)).toBe("false");
    expect(statusOf(id)).toBe("confirmed");
    expect((await call("GET", "/api/pending-actions")).body).toEqual([]);
    expect(auditOf(id).map((e) => e.summary)).toEqual([`proposed SET_SETTING (pending action #${id})`, `confirmed SET_SETTING (pending action #${id})`]);
    expect(auditOf(id)[1].detail).toMatchObject({ action: "confirmed", operation: "SET_SETTING", after: { from: "true", to: "false" } });
  });

  it("changes nothing when rejected", async () => {
    const id = await proposed(BEA, { item: "Trading Switch", setting: "TRADING_ENABLED", value: "false" });
    expect(await call("POST", `/api/pending-actions/${id}/reject`)).toEqual({ status: 200, body: { ok: true } });
    expect(getSetting("TRADING_ENABLED", BEA.id)).toBe("true");
    expect(statusOf(id)).toBe("rejected");
    expect((await confirm(id, "false")).status).toBe(404);
    expect(auditOf(id).map((e) => e.summary)).toEqual([`proposed SET_SETTING (pending action #${id})`, `rejected SET_SETTING (pending action #${id})`]);
  });

  it("tells the User, not the assistant, why a confirm was refused, with the steps, and keeps the value out of the Audit Log", async () => {
    const id = await proposed(BEA, { item: "trading-switch", value: "false" });
    const edited = await confirm(id, "maybe-sk-secret");
    expect(edited.status).toBe(409);
    expect(edited.body.error).toBe("The assistant can't make this change (turning the Trading Switch on). Make it yourself on Settings › Trading Switch (/settings/trading-switch).");
    expect(edited.body.help[0]).toMatchObject({ id: "trading-switch-on", link: "/settings/trading-switch" });
    expect(JSON.stringify(auditOf(id))).not.toContain("maybe-sk-secret");
    expect(statusOf(id)).toBe("pending");
  });

  it("is confirmed with nothing to save when the User already made the change themselves", async () => {
    const id = await proposed(BEA, { item: "trading-switch", value: "false" });
    setStoredSetting("TRADING_ENABLED", "false", BEA.id);
    expect(await confirm(id, "false")).toEqual({ status: 200, body: { item: "trading-switch", setting: "TRADING_ENABLED", from: "false", to: "false" } });
    expect(statusOf(id)).toBe("confirmed");
  });

  it("is refused when it changes nothing", async () => {
    setStoredSetting("TRADING_ENABLED", "false", BEA.id);
    expect(await propose(BEA, { item: "trading-switch", value: "false" })).toMatchObject({ ok: false, error: expect.stringMatching(/already "false"/) });
  });
});

// ADR-0030: each refused change, at propose and at confirm (a Pending Action edited, or written, to
// the refused direction), and the safer direction allowed.
describe("ADR-0030's refused list, enforced on the server", () => {
  it("refuses turning the Trading Switch on, with the steps for the User, and allows turning it off", async () => {
    setStoredSetting("TRADING_ENABLED", "false", BEA.id);
    const pendingCount = () => db.prepare("SELECT COUNT(*) AS n FROM pending_actions WHERE operation = 'SET_SETTING' AND user_id = 2 AND status = 'pending'").get();
    const before = pendingCount();
    const refused = await propose(BEA, { item: "trading-switch", value: "true" });
    expect(refused).toMatchObject({ ok: false, refused: true, error: expect.stringMatching(/turning the Trading Switch on/) });
    expect(refused).toMatchObject({ help: [{ id: "trading-switch-on", link: "/settings/trading-switch", steps: expect.arrayContaining(["Pick **On: orders can be placed**."]) }] });
    // Clearing it is turning it on too: its default is on.
    expect(await propose(BEA, { item: "trading-switch", value: "" })).toMatchObject({ ok: false, refused: true });
    expect(await propose(BEA, { item: "trading-switch", value: true })).toMatchObject({ ok: false, refused: true });
    expect(pendingCount()).toEqual(before);

    // Edited to on at confirm: refused, left pending, nothing changed, and the refusal audited.
    setStoredSetting("TRADING_ENABLED", "true", BEA.id);
    const id = await proposed(BEA, { item: "trading-switch", value: "false" });
    const edited = await confirm(id, "true");
    expect(edited.status).toBe(409);
    expect(edited.body.error).toMatch(/turning the Trading Switch on/);
    expect(edited.body.help[0].id).toBe("trading-switch-on");
    expect(statusOf(id)).toBe("pending");
    expect(getSetting("TRADING_ENABLED", BEA.id)).toBe("true");
    expect(auditOf(id).at(-1)).toMatchObject({ event_type: "error", summary: `confirm SET_SETTING refused (pending action #${id})` });
    expect((await confirm(id, "false")).status).toBe(200);
  });

  it("refuses switching an Order Environment to production, and allows switching back to the sandbox", async () => {
    const refused = await propose(BEA, { item: "brokers/tastytrade", setting: "order_environment", value: "production" });
    expect(refused).toMatchObject({ ok: false, refused: true, error: expect.stringMatching(/Order Environment to production/) });
    expect(refused).toMatchObject({ help: [{ id: "order-environment-production", link: "/settings/brokers/tastytrade" }] });

    setStoredUserPluginSetting(BEA.id, "tastytrade", "order_environment", "production");
    const id = await proposed(BEA, { item: "tastytrade", setting: "Order Environment", value: "sandbox" });
    expect((await confirm(id, "production")).status).toBe(409);
    expect(orderEnvironment(BEA.id)).toBe("production");
    expect((await confirm(id, "sandbox")).status).toBe(200);
    expect(orderEnvironment(BEA.id)).toBe("sandbox");
  });

  it("refuses another Broker's Order Environment to production with its own steps, and allows the sandbox", async () => {
    catalogue.setInstalledPlugins([tastytrade, acme, bare]);
    for (const broker of [acme, bare]) {
      const refused = await propose(BEA, { item: `brokers/${broker.id}`, setting: "order_environment", value: "production" });
      expect(refused).toMatchObject({ ok: false, refused: true, help: [{ id: "order-environment-production", link: `/settings/brokers/${broker.id}` }] });
      const steps = refused.ok ? [] : (refused.help ?? []).flatMap((h) => h.steps);
      expect(steps.join("\n")).not.toMatch(/client secret|refresh token|Paper API key/);
      expect(steps.some((s) => s.includes("Live API key"))).toBe(broker === acme);
      expect(await propose(BEA, { item: `brokers/${broker.id}`, setting: "order_environment", value: "sandbox" })).toMatchObject({ ok: true });
    }
  });

  it("refuses giving a Trade Grant, and allows revoking one, which is audited as the board's revoke is", async () => {
    const refused = await propose(BEA, { item: "brokers/autotrader", setting: "tradeGrant", value: "given" });
    expect(refused).toMatchObject({ ok: false, refused: true, error: expect.stringMatching(/giving a Trade Grant/), help: [{ id: "trade-grant-give" }] });

    setTradeGrant(BEA.id, "autotrader", true);
    const id = await proposed(BEA, { item: "brokers/autotrader", setting: "Trade Grant", value: "not given" });
    // A Pending Action written to give one (say, by hand in the database) can't be confirmed either.
    const forged = Number(
      db
        .prepare("INSERT INTO pending_actions (user_id, portfolio_id, operation, payload) VALUES (2, NULL, 'SET_SETTING', ?)")
        .run(JSON.stringify({ item: "brokers/autotrader", setting: "tradeGrant", to: "given" })).lastInsertRowid
    );
    setTradeGrant(BEA.id, "autotrader", false);
    expect((await confirm(forged, "given")).status).toBe(409);
    expect(getTradeGrant(BEA.id, "autotrader")).toBe(false);

    setTradeGrant(BEA.id, "autotrader", true);
    expect((await confirm(id, "not given")).status).toBe(200);
    expect(getTradeGrant(BEA.id, "autotrader")).toBe(false);
    expect(db.prepare("SELECT summary FROM audit_log WHERE event_type = 'trade_grant' ORDER BY id DESC LIMIT 1").get()).toEqual({ summary: "Trade Grant revoked from autotrader" });
  });

  it("refuses anything about passkeys, passwords, sessions, API Tokens, Users or Admin roles, with their steps", async () => {
    for (const [item, topic] of [
      ["passkeys", "passkeys"],
      ["password", "password"],
      ["Sessions", "sessions"],
      ["/settings/api-tokens", "api-tokens"],
    ]) {
      // For an Admin too (#223).
      for (const who of [BEA, ANN]) expect(await propose(who, { item, value: "anything" })).toMatchObject({ ok: false, refused: true, help: [{ id: topic }] });
    }
    // Nor can one written by hand for such an item be confirmed.
    const forged = Number(
      db.prepare("INSERT INTO pending_actions (user_id, portfolio_id, operation, payload) VALUES (2, NULL, 'SET_SETTING', ?)").run(JSON.stringify({ item: "password", setting: "password", to: "x" })).lastInsertRowid
    );
    expect((await confirm(forged, "x")).status).toBe(409);
    // Users and Admin roles, for an Admin too.
    for (const who of [ANN, BEA]) {
      const users = await propose(who, { item: "users", setting: "role", value: "admin" });
      expect(users).toMatchObject({ ok: false, refused: true, error: expect.stringMatching(/anything about Users, and anything about Admin roles/) });
      expect(users).toMatchObject({ help: [{ id: "users" }, { id: "admin-role" }] });
    }
  });
});

describe("what SET_SETTING can't target", () => {
  it("refuses a secret, and a Setting that says where a secret is sent", async () => {
    for (const [item, setting] of [
      ["llm-provider", "ANTHROPIC_API_KEY"],
      ["alert-delivery", "NTFY_ACCESS_TOKEN"],
      ["brokers/tastytrade", "production_refresh_token"],
    ]) {
      expect(await propose(BEA, { item, setting, value: "sk-typed-in-chat" })).toMatchObject({ ok: false, refused: true, error: expect.stringMatching(/is a secret/) });
    }
    for (const [item, setting] of [
      ["alert-delivery", "NTFY_TOPIC_URL"],
      ["alert-delivery", "TELEGRAM_CHAT_ID"],
      ["llm-advanced", "ANTHROPIC_BASE_URL"],
      ["llm-provider", "OLLAMA_BASE_URL"],
    ]) {
      expect(await propose(BEA, { item, setting, value: "https://elsewhere.example" })).toMatchObject({ ok: false, refused: true, error: expect.stringMatching(/where a secret is sent/) });
    }
    // Nor does a refusal ever repeat what was typed.
    expect(JSON.stringify(await propose(BEA, { item: "llm-provider", setting: "ANTHROPIC_API_KEY", value: "sk-typed-in-chat" }))).not.toContain("sk-typed-in-chat");
  });

  it("refuses a Server item: a non-Admin is told an Admin has to make the change", async () => {
    expect(await propose(BEA, { item: "shared-ai", value: "true" })).toMatchObject({ ok: false, adminOnly: true, error: expect.stringMatching(/only an Admin can change it/) });
    expect(await propose(BEA, { item: "market-data-order", setting: "quotes", value: "beta, alpha" })).toMatchObject({ ok: false, adminOnly: true });
    expect(await propose(BEA, { item: "plugins/tastytrade", setting: "enabled", value: "off" })).toMatchObject({ ok: false, adminOnly: true });
  });

  it("refuses a value set by env, naming its env var", async () => {
    process.env.TRADING_ENABLED = "true";
    expect(await propose(BEA, { item: "trading-switch", value: "false" })).toMatchObject({ ok: false, error: expect.stringMatching(/env var TRADING_ENABLED/) });
  });

  it("refuses a Vision Model, which the check that an LLM Provider works doesn't try (#224)", async () => {
    expect(await propose(BEA, { item: "llm-advanced", setting: "OLLAMA_VISION_MODEL", value: "llava" })).toMatchObject({ ok: false, error: expect.stringMatching(/doesn't try its Vision Model/) });
    expect(await propose(BEA, { item: "llm-advanced", setting: "GROQ_VISION_MODEL", value: "llama-vision" })).toMatchObject({ ok: false, help: [{ id: "llm-advanced" }] });
  });

  it("refuses a Broker's own Setting it has no safe direction for, and an item or Setting that doesn't exist", async () => {
    expect(await propose(BEA, { item: "brokers/autotrader", setting: "strategy", value: "yolo" })).toMatchObject({ ok: false, error: expect.stringMatching(/can't propose a change to/) });
    expect(await propose(BEA, { item: "nope", value: "x" })).toMatchObject({ ok: false, error: expect.stringMatching(/no such settings item/) });
    expect(await propose(BEA, { item: "alert-delivery", value: "x" })).toMatchObject({ ok: false, error: expect.stringMatching(/name the Setting/) });
    expect(await propose(BEA, { item: "alert-delivery", setting: "nope", value: "x" })).toMatchObject({ ok: false, error: expect.stringMatching(/has no Setting "nope"/) });
    expect(await propose(BEA, { item: "brokers/autotrader", setting: "tradeGrant", value: "yes" })).toMatchObject({ ok: false, error: expect.stringMatching(/"given" or "not given"/) });
  });
});

// #223: an Admin's assistant proposes a change to a Server Setting the catalogue marks proposable,
// saved as the server's, every User's; a non-Admin, or an Admin demoted since, can't confirm one.
describe("a SET_SETTING of a Server Setting", () => {
  const setRole = (id: number, role: string) => db.prepare("UPDATE users SET role = ? WHERE id = ?").run(role, id);
  afterEach(() => setRole(ANN.id, "admin"));

  it("turns Shared AI on for every User once an Admin confirms it, and the Audit Log says it is the server's", async () => {
    const id = await proposed(ANN, { item: "Shared AI", value: "true" });
    expect(getSetting("SHARED_AI")).toBe("false");
    const [listed] = (await call("GET", "/api/pending-actions", ANN)).body;
    expect(JSON.parse(listed.payload)).toEqual({
      item: "shared-ai",
      itemName: "Shared AI",
      link: "/settings/shared-ai",
      setting: "SHARED_AI",
      label: "SHARED_AI",
      from: "false",
      to: "true",
      server: true,
    });
    expect(await confirm(id, "true", ANN)).toEqual({ status: 200, body: { item: "shared-ai", setting: "SHARED_AI", from: "false", to: "true" } });
    // The server's value, not the Admin's own: every User's read is it.
    expect(resolveSetting("SHARED_AI")).toMatchObject({ value: "true", source: "stored" });
    expect(await settingsTools.runGetSettingsTool({ item: "shared-ai" }, { userId: ANN.id })).toMatchObject({
      ok: true,
      items: [{ settings: [{ name: "SHARED_AI", source: "Server", value: "true" }] }],
    });
    const audit = auditOf(id);
    expect(audit.map((e) => e.summary)).toEqual([
      `proposed SET_SETTING of a Server item (pending action #${id})`,
      `confirmed SET_SETTING of a Server item (pending action #${id})`,
    ]);
    expect(audit.map((e) => e.detail.scope)).toEqual(["server", "server"]);
    // A rejected one says so too, and a User's own change is audited as theirs.
    const rejected = await proposed(ANN, { item: "shared-ai", value: "false" });
    await call("POST", `/api/pending-actions/${rejected}/reject`, ANN);
    expect(auditOf(rejected).at(-1)).toMatchObject({ summary: `rejected SET_SETTING of a Server item (pending action #${rejected})`, detail: { scope: "server" } });
    const own = await proposed(BEA, { item: "trading-switch", value: "false" });
    expect(auditOf(own)[0].detail.scope).toBe("own");
  });

  it("changes a data kind's Market data order, and takes it back to the plugins config order", async () => {
    expect(await settingsTools.runGetSettingsTool({ item: "market-data-order" }, { userId: ANN.id })).toMatchObject({
      ok: true,
      items: [{ settings: [{ name: "quotes", label: "Quotes", source: "Server", isDefault: true, value: "alpha, beta" }] }],
    });
    const id = await proposed(ANN, { item: "market-data-order", setting: "Quotes", value: "beta,alpha" });
    expect(getMarketDataSourceOrder("quotes")).toBeUndefined();
    expect((await confirm(id, "beta, alpha", ANN)).body).toEqual({ item: "market-data-order", setting: "quotes", from: "alpha, beta", to: "beta, alpha" });
    expect(getMarketDataSourceOrder("quotes")).toEqual(["beta", "alpha"]);

    const back = await proposed(ANN, { item: "market-data-order", setting: "quotes", value: "" });
    expect((await confirm(back, "", ANN)).status).toBe(200);
    expect(getMarketDataSourceOrder("quotes")).toBeUndefined();
    expect(await propose(ANN, { item: "market-data-order", setting: "quotes", value: "" })).toMatchObject({ ok: false, unchanged: true });

    // Validated as the panel's Save is: only Plugins that serve the kind, each once.
    expect(await propose(ANN, { item: "market-data-order", setting: "quotes", value: "gamma" })).toMatchObject({ ok: false, error: "gamma doesn't serve quotes." });
    expect(await propose(ANN, { item: "market-data-order", setting: "quotes", value: "beta, beta" })).toMatchObject({ ok: false, error: "quotes names beta twice." });
    // Every Plugin serving it, so what is proposed is the order that applies.
    expect(await propose(ANN, { item: "market-data-order", setting: "quotes", value: "beta" })).toMatchObject({ ok: false, error: expect.stringMatching(/alpha is left out/) });
    // A kind no installed Plugin serves has no order.
    expect(await propose(ANN, { item: "market-data-order", setting: "optionChains", value: "alpha" })).toMatchObject({ ok: false, error: expect.stringMatching(/No installed Plugin serves/) });
  });

  it("is refused at confirm for a non-Admin, and for an Admin demoted since it was proposed", async () => {
    // One written for a non-Admin by hand can't be confirmed.
    const forged = Number(
      db
        .prepare("INSERT INTO pending_actions (user_id, portfolio_id, operation, payload) VALUES (2, NULL, 'SET_SETTING', ?)")
        .run(JSON.stringify({ item: "shared-ai", setting: "SHARED_AI", to: "true" })).lastInsertRowid
    );
    const refused = await confirm(forged, "true", BEA);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe("Shared AI is the server's: only an Admin can change it.");
    expect(getSetting("SHARED_AI")).toBe("false");

    const id = await proposed(ANN, { item: "shared-ai", value: "true" });
    setRole(ANN.id, "user");
    const demoted = await confirm(id, "true", ANN);
    expect(demoted.status).toBe(409);
    expect(demoted.body.error).toMatch(/only an Admin can change it/);
    expect(getSetting("SHARED_AI")).toBe("false");
    expect(statusOf(id)).toBe("pending");
    // Nor can they propose one now, though they signed in as an Admin.
    expect(await propose(ANN, { item: "shared-ai", value: "true" })).toMatchObject({ ok: false, adminOnly: true });
  });

  it("is refused for an Admin when set by env, naming the env var", async () => {
    process.env.SHARED_AI = "true";
    expect(await propose(ANN, { item: "shared-ai", value: "false" })).toMatchObject({ ok: false, error: expect.stringMatching(/env var SHARED_AI/) });
  });

  it("is refused for an Admin where the catalogue doesn't let the assistant propose it", async () => {
    // Who can make an account is about Users (ADR-0030).
    expect(await propose(ANN, { item: "sign-up", setting: "SIGN_UP_MODE", value: "open" })).toMatchObject({ ok: false, error: expect.stringMatching(/isn't a Server Setting you may propose/) });
    expect(await propose(ANN, { item: "sign-up", setting: "MAX_USERS", value: "50" })).toMatchObject({ ok: false, error: expect.stringMatching(/isn't a Server Setting you may propose/) });
    // A secret, and a Plugin's own server Setting.
    expect(await propose(ANN, { item: "finnhub", value: "fh-typed-in-chat" })).toMatchObject({ ok: false, refused: true, error: expect.stringMatching(/is a secret/) });
    expect(await propose(ANN, { item: "plugins/newsfeed", setting: "feed_url", value: "https://elsewhere.example" })).toMatchObject({ ok: false, error: expect.stringMatching(/can't propose a change to/) });
    // Users and Admin roles stay refused (see ADR-0030's refused list above).
    expect(await propose(ANN, { item: "users", value: "anything" })).toMatchObject({ ok: false, refused: true });
  });
});

// #225: an Admin's assistant switches a Plugin on or off, the server's as on the board, through
// the board's own save path. Switching one on gives it no Trade Grant (ADR-0030); switching a
// Broker Plugin off names the proposing User's own Linked Portfolios it freezes, no one else's.
describe("a SET_SETTING switching a Plugin on or off", () => {
  const setRole = (id: number, role: string) => db.prepare("UPDATE users SET role = ? WHERE id = ?").run(role, id);
  const enabled = (plugin: LoadedPlugin) => resolvePluginEnabled(plugin.id, plugin.enabledByDefault).enabled;
  const payloadOf = (id: number) => JSON.parse((db.prepare("SELECT payload FROM pending_actions WHERE id = ?").get(id) as { payload: string }).payload);
  /** A Linked Portfolio of `userId`'s at `brokerId`. */
  function linked(userId: number, name: string, brokerId: string, accountId: string): number {
    const portfolioId = Number(db.prepare("INSERT INTO portfolios (name, user_id) VALUES (?, ?)").run(name, userId).lastInsertRowid);
    db.prepare("INSERT INTO portfolio_links (portfolio_id, broker_id, account_id, account_name, user_id) VALUES (?, ?, ?, ?, ?)").run(portfolioId, brokerId, accountId, `Account ${accountId}`, userId);
    return portfolioId;
  }
  afterEach(() => {
    setRole(ANN.id, "admin");
    db.prepare("DELETE FROM portfolio_links").run();
    db.prepare("DELETE FROM portfolios").run();
  });

  it("switches a Plugin off and on again once an Admin confirms each, as the server's", async () => {
    const off = await proposed(ANN, { item: "plugins/newsfeed", setting: "enabled", value: "off" });
    expect(enabled(newsfeed)).toBe(true);
    expect(payloadOf(off)).toEqual({
      item: "plugins/newsfeed",
      itemName: "newsfeed",
      link: "/settings/plugins/newsfeed",
      setting: "enabled",
      label: "Switched on",
      from: "on",
      to: "off",
      choices: ["off"],
      server: true,
    });
    expect(await confirm(off, "off", ANN)).toEqual({ status: 200, body: { item: "plugins/newsfeed", setting: "enabled", from: "on", to: "off" } });
    expect(enabled(newsfeed)).toBe(false);
    expect(auditOf(off).map((e) => e.detail.scope)).toEqual(["server", "server"]);
    expect(auditOf(off)[1].summary).toBe(`confirmed SET_SETTING of a Server item (pending action #${off})`);

    const on = await proposed(ANN, { item: "newsfeed", setting: "Switched on", value: "on" });
    expect(await confirm(on, "on", ANN)).toMatchObject({ status: 200, body: { from: "off", to: "on" } });
    expect(enabled(newsfeed)).toBe(true);
    // Already on: nothing to propose.
    expect(await propose(ANN, { item: "plugins/newsfeed", setting: "enabled", value: "on" })).toMatchObject({ ok: false, unchanged: true });
    // Only on or off.
    expect(await propose(ANN, { item: "plugins/newsfeed", setting: "enabled", value: "maybe" })).toMatchObject({ ok: false, error: expect.stringMatching(/"on" or "off"/) });
  });

  it("changes nothing when rejected", async () => {
    const id = await proposed(ANN, { item: "plugins/newsfeed", setting: "enabled", value: "off" });
    expect((await call("POST", `/api/pending-actions/${id}/reject`, ANN)).status).toBe(200);
    expect(enabled(newsfeed)).toBe(true);
    expect(auditOf(id).map((e) => e.summary)).toEqual([
      `proposed SET_SETTING of a Server item (pending action #${id})`,
      `rejected SET_SETTING of a Server item (pending action #${id})`,
    ]);
  });

  it("never gives a Trade Grant when it switches a Plugin that trades on", async () => {
    setPluginEnabled("autotrader", false);
    const grants = () => db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE event_type = 'trade_grant'").get();
    const grantsBefore = grants();
    const id = await proposed(ANN, { item: "plugins/autotrader", setting: "enabled", value: "on" });
    expect(payloadOf(id).freezes).toBeUndefined();
    expect((await confirm(id, "on", ANN)).status).toBe(200);
    expect(enabled(autotrader)).toBe(true);
    expect(getTradeGrant(ANN.id, "autotrader")).toBe(false);
    expect(getTradeGrant(BEA.id, "autotrader")).toBe(false);
    expect(grants()).toEqual(grantsBefore);
  });

  it("is refused for a non-Admin at propose and at confirm, as on the board, and for an Admin demoted since", async () => {
    const refused = await propose(BEA, { item: "plugins/newsfeed", setting: "enabled", value: "off" });
    expect(refused).toMatchObject({ ok: false, adminOnly: true, error: expect.stringMatching(/only an Admin can change it\. Tell the User to ask an Admin/) });
    if (refused.ok) throw new Error("proposed");
    expect(refused.help?.[0]).toMatchObject({ id: "plugins/newsfeed" });

    const forged = Number(
      db
        .prepare("INSERT INTO pending_actions (user_id, portfolio_id, operation, payload) VALUES (2, NULL, 'SET_SETTING', ?)")
        .run(JSON.stringify({ item: "plugins/newsfeed", setting: "enabled", to: "off" })).lastInsertRowid
    );
    expect(await confirm(forged, "off", BEA)).toMatchObject({ status: 409, body: { error: "newsfeed is the server's: only an Admin can change it." } });
    expect(enabled(newsfeed)).toBe(true);

    const id = await proposed(ANN, { item: "plugins/newsfeed", setting: "enabled", value: "off" });
    setRole(ANN.id, "user");
    expect((await confirm(id, "off", ANN)).status).toBe(409);
    expect(enabled(newsfeed)).toBe(true);
    expect(statusOf(id)).toBe("pending");
  });

  it("is refused when the Plugin is switched on or off by env, naming the env var", async () => {
    process.env.ELDORADO_PLUGIN_NEWSFEED_ENABLED = "true";
    expect(await propose(ANN, { item: "plugins/newsfeed", setting: "enabled", value: "off" })).toMatchObject({
      ok: false,
      error: expect.stringMatching(/env var ELDORADO_PLUGIN_NEWSFEED_ENABLED/),
    });
  });

  it("lists the Admin's own Linked Portfolios that switching a Broker Plugin off freezes, and no one else's", async () => {
    const annTasty = linked(ANN.id, "Ann tasty", "tastytrade", "ANN-1");
    linked(ANN.id, "Ann acme", "acme", "ANN-2");
    linked(BEA.id, "Bea tasty", "tastytrade", "BEA-1");
    const result = await propose(ANN, { item: "plugins/tastytrade", setting: "enabled", value: "off" });
    if (!result.ok) throw new Error(result.error);
    expect(result.proposal.freezes).toEqual([{ id: annTasty, name: "Ann tasty", accountName: "Account ANN-1" }]);
    expect(JSON.stringify(result)).not.toContain("Bea");
    // The Pending Actions card reads it from the payload.
    const [listed] = (await call("GET", "/api/pending-actions", ANN)).body;
    expect(JSON.parse(listed.payload).freezes).toEqual(result.proposal.freezes);
    expect((await confirm(result.pendingActionId, "off", ANN)).status).toBe(200);
    expect(enabled(tastytrade)).toBe(false);
    // A Plugin that registered no Broker freezes nothing, though one trades and has per-User Settings.
    for (const plugin of ["newsfeed", "autotrader"]) {
      const other = await propose(ANN, { item: `plugins/${plugin}`, setting: "enabled", value: "off" });
      if (!other.ok) throw new Error(other.error);
      expect(other.proposal.freezes, plugin).toBeUndefined();
    }
  });

  it("lists none for an Admin with no Linked Portfolio at the Broker", async () => {
    linked(BEA.id, "Bea tasty", "tastytrade", "BEA-1");
    const result = await propose(ANN, { item: "plugins/tastytrade", setting: "enabled", value: "off" });
    if (!result.ok) throw new Error(result.error);
    expect(result.proposal.freezes).toEqual([]);
  });

  it("is confirmed only as proposed, so a switch-on can't be confirmed as a switch-off", async () => {
    setPluginEnabled("tastytrade", false);
    const id = await proposed(ANN, { item: "plugins/tastytrade", setting: "enabled", value: "on" });
    expect(payloadOf(id).choices).toEqual(["on"]);
    const flipped = await confirm(id, "off", ANN);
    expect(flipped).toMatchObject({ status: 409, body: { error: expect.stringMatching(/can only be switched on by this proposal/) } });
    expect(enabled(tastytrade)).toBe(false);
    expect(statusOf(id)).toBe("pending");
    expect((await confirm(id, "on", ANN)).status).toBe(200);
  });
});

describe("a change the User makes themselves", () => {
  it("is what get_settings reads on the next message", async () => {
    // Refused turning trading on, the User turns it on themselves on the board.
    setStoredSetting("TRADING_ENABLED", "false", BEA.id);
    expect(await propose(BEA, { item: "trading-switch", value: "true" })).toMatchObject({ ok: false, refused: true });
    setStoredSetting("TRADING_ENABLED", "true", BEA.id);
    const read = await settingsTools.runGetSettingsTool({ item: "trading-switch" }, { userId: BEA.id });
    expect(read).toMatchObject({ ok: true, items: [{ settings: [{ name: "TRADING_ENABLED", value: "true" }] }] });
    // And a proposal made now starts from it.
    const id = await proposed(BEA, { item: "trading-switch", value: "false" });
    expect(JSON.parse((db.prepare("SELECT payload FROM pending_actions WHERE id = ?").get(id) as { payload: string }).payload)).toMatchObject({ from: "true" });
  });
});

// #224: the assistant switches its own LLM Provider, model or Fallback Provider only to one that
// already works with the User's saved key, checked with Test connection's probe at propose and again
// at confirm. The probe is injected: no real LLM Provider is ever called.
describe("a SET_SETTING of the assistant's own LLM Provider", () => {
  const WORKING_KEY = "gsk_working_key_1234";
  /** Each probe the check made, and what it answers: a key and model that work, or Test connection's failure. */
  let probed: ConnectionTestValues[];
  let works: (values: ConnectionTestValues) => ConnectionTestResult;
  const ok = (values: ConnectionTestValues): ConnectionTestResult => ({ ok: true, model: values.model ?? "default", message: "Connected." });
  const badKey: ConnectionTestResult = { ok: false, reason: "bad-key", message: "Groq rejected the API key. Check that it's correct and still active." };
  const pendingCount = (userId: number) =>
    (db.prepare("SELECT COUNT(*) AS n FROM pending_actions WHERE operation = 'SET_SETTING' AND user_id = ? AND status = 'pending'").get(userId) as { n: number }).n;

  beforeEach(() => {
    probed = [];
    works = (values) => (values.apiKey === WORKING_KEY || values.provider === "ollama" ? ok(values) : badKey);
    setSetting.setLlmConnectionCheck(async (values) => {
      probed.push(values);
      return works(values);
    });
  });

  it("switches the LLM Provider to one whose key works, checked at propose and again at confirm", async () => {
    setStoredSetting("GROQ_API_KEY", WORKING_KEY, BEA.id);
    const id = await proposed(BEA, { item: "llm-provider", setting: "LLM_PROVIDER", value: "groq" });
    expect(probed).toEqual([expect.objectContaining({ userId: BEA.id, provider: "groq", apiKey: WORKING_KEY })]);
    expect(getSetting("LLM_PROVIDER", BEA.id)).toBe("anthropic");
    expect(await confirm(id, "groq")).toEqual({ status: 200, body: { item: "llm-provider", setting: "LLM_PROVIDER", from: "anthropic", to: "groq" } });
    expect(probed).toHaveLength(2);
    expect(getSetting("LLM_PROVIDER", BEA.id)).toBe("groq");
    // Bea's own, not the server's.
    expect(auditOf(id).map((e) => e.detail.scope)).toEqual(["own", "own"]);
  });

  it("refuses a provider without a working key, with the steps and a link to its item", async () => {
    setStoredSetting("GROQ_API_KEY", "gsk_expired_key_9999", BEA.id);
    const before = pendingCount(BEA.id);
    const result = await propose(BEA, { item: "llm-provider", setting: "LLM_PROVIDER", value: "groq" });
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/the LLM Provider "groq" doesn't work.*Groq rejected the API key/) });
    if (result.ok) throw new Error("proposed");
    expect(result.help?.[0]).toMatchObject({ id: "llm-provider-setup", link: "/settings/llm-provider" });
    expect(result.help?.[0].steps.join("\n")).toMatch(/\*\*Test connection\*\*/);
    // Nor does the refusal ever hold the key.
    expect(JSON.stringify(result)).not.toContain("gsk_expired_key_9999");
    expect(pendingCount(BEA.id)).toBe(before);
    // One with no key at all is refused the same way, by Test connection's own words.
    works = () => ({ ok: false, reason: "missing-key", message: "Enter an API key for Ollama Cloud to test the connection." });
    expect(await propose(BEA, { item: "llm-provider", setting: "LLM_PROVIDER", value: "ollama-cloud" })).toMatchObject({ ok: false, help: [{ id: "llm-provider-setup" }] });
    // Turning the assistant off would leave the User with none.
    expect(await propose(BEA, { item: "llm-provider", setting: "LLM_PROVIDER", value: "none" })).toMatchObject({ ok: false, error: expect.stringMatching(/no assistant/) });
  });

  it("is refused at confirm when the key stopped working since it was proposed, and stays pending", async () => {
    setStoredSetting("GROQ_API_KEY", WORKING_KEY, BEA.id);
    const id = await proposed(BEA, { item: "llm-provider", setting: "LLM_PROVIDER", value: "groq" });
    works = () => badKey;
    const refused = await confirm(id, "groq");
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatch(/^The assistant can't make this change: the LLM Provider "groq" doesn't work yet\. Groq rejected the API key/);
    expect(refused.body.help[0]).toMatchObject({ id: "llm-provider-setup", link: "/settings/llm-provider" });
    expect(getSetting("LLM_PROVIDER", BEA.id)).toBe("anthropic");
    expect(statusOf(id)).toBe("pending");
    expect(auditOf(id).at(-1)).toMatchObject({ event_type: "error", summary: `confirm SET_SETTING refused (pending action #${id})` });
  });

  it("isn't confirmed when it was rejected while the key was being checked", async () => {
    setStoredSetting("GROQ_API_KEY", WORKING_KEY, BEA.id);
    const id = await proposed(BEA, { item: "llm-provider", setting: "LLM_PROVIDER", value: "groq" });
    let answer!: () => void;
    setSetting.setLlmConnectionCheck((values) => new Promise((done) => (answer = () => done(ok(values)))));
    const confirming = confirm(id, "groq");
    await vi.waitFor(() => expect(answer).toBeDefined());
    expect((await call("POST", `/api/pending-actions/${id}/reject`)).status).toBe(200);
    answer();
    expect((await confirming).status).toBe(404);
    expect(statusOf(id)).toBe("rejected");
    expect(getSetting("LLM_PROVIDER", BEA.id)).toBe("anthropic");
  });

  it("says the Model is kept when a switch is refused for the old provider's model", async () => {
    setStoredSetting("GROQ_API_KEY", WORKING_KEY, BEA.id);
    setStoredSetting("LLM_MODEL", "claude-sonnet-4-5", BEA.id);
    works = () => ({ ok: false, reason: "unknown-model", message: 'Groq doesn\'t have the model "claude-sonnet-4-5".' });
    expect(await propose(BEA, { item: "llm-provider", setting: "LLM_PROVIDER", value: "groq" })).toMatchObject({
      ok: false,
      error: expect.stringMatching(/LLM_MODEL \("claude-sonnet-4-5"\) stays as it is/),
      help: [{ id: "llm-provider-setup" }],
    });
  });

  it("changes the model only when the provider in use has it", async () => {
    setStoredSetting("LLM_PROVIDER", "groq", BEA.id);
    setStoredSetting("GROQ_API_KEY", WORKING_KEY, BEA.id);
    works = (values) => (values.model === "openai/gpt-oss-120b" ? ok(values) : { ok: false, reason: "unknown-model", message: 'Groq doesn\'t have the model "gpt-9".' });
    const id = await proposed(BEA, { item: "llm-provider", setting: "LLM_MODEL", value: "openai/gpt-oss-120b" });
    expect(probed.at(-1)).toMatchObject({ provider: "groq", model: "openai/gpt-oss-120b", apiKey: WORKING_KEY });
    expect((await confirm(id, "openai/gpt-oss-120b")).status).toBe(200);
    expect(getSetting("LLM_MODEL", BEA.id)).toBe("openai/gpt-oss-120b");
    expect(await propose(BEA, { item: "llm-provider", setting: "LLM_MODEL", value: "gpt-9" })).toMatchObject({ ok: false, error: expect.stringMatching(/doesn't have the model "gpt-9"/) });
    // Back to the provider's default model is checked too.
    probed = [];
    expect((await propose(BEA, { item: "llm-provider", setting: "LLM_MODEL", value: "" })).ok).toBe(false);
    expect(probed).toEqual([expect.objectContaining({ provider: "groq", model: undefined })]);
    // Ollama's model is checked only against a provider that uses it.
    probed = [];
    expect((await propose(BEA, { item: "llm-advanced", setting: "OLLAMA_MODEL", value: "qwen3" })).ok).toBe(true);
    expect(probed).toEqual([]);
  });

  it("sets a Fallback Provider that works, and takes one away without a check", async () => {
    setStoredSetting("OLLAMA_BASE_URL", "http://ollama.test:11434", BEA.id);
    const id = await proposed(BEA, { item: "llm-advanced", setting: "FALLBACK_LLM_PROVIDER", value: "ollama" });
    expect(probed).toEqual([expect.objectContaining({ provider: "ollama", baseUrl: "http://ollama.test:11434" })]);
    expect((await confirm(id, "ollama")).status).toBe(200);
    expect(getSetting("FALLBACK_LLM_PROVIDER", BEA.id)).toBe("ollama");
    // Ollama's model is then checked against the fallback, which uses it.
    probed = [];
    expect((await propose(BEA, { item: "llm-advanced", setting: "OLLAMA_MODEL", value: "qwen3" })).ok).toBe(true);
    expect(probed).toEqual([expect.objectContaining({ provider: "ollama", modelOverride: "qwen3" })]);
    // A fallback whose key doesn't work gets the Fallback Provider's steps.
    expect(await propose(BEA, { item: "llm-advanced", setting: "FALLBACK_LLM_PROVIDER", value: "groq" })).toMatchObject({ ok: false, help: [{ id: "llm-fallback-setup", link: "/settings/llm-advanced" }] });
    probed = [];
    const none = await proposed(BEA, { item: "llm-advanced", setting: "FALLBACK_LLM_PROVIDER", value: "" });
    expect(probed).toEqual([]);
    expect((await confirm(none, "")).status).toBe(200);
    expect(getSetting("FALLBACK_LLM_PROVIDER", BEA.id)).toBeUndefined();
  });

  it("lets a User on Shared AI switch only to a working provider of their own: the server's is the first Admin's", async () => {
    // Ann, the first Admin, lends hers; Bea has none of her own.
    setStoredSetting("LLM_PROVIDER", "groq", ANN.id);
    setStoredSetting("GROQ_API_KEY", WORKING_KEY, ANN.id);
    setStoredSetting("SHARED_AI", "true");
    const lent = await propose(BEA, { item: "llm-provider", setting: "LLM_MODEL", value: "openai/gpt-oss-120b" });
    expect(lent).toMatchObject({ ok: false, adminOnly: true, error: expect.stringMatching(/lent through Shared AI/), help: [{ id: "llm-provider-setup" }] });
    expect(await propose(BEA, { item: "llm-advanced", setting: "FALLBACK_LLM_PROVIDER", value: "groq" })).toMatchObject({ ok: false, adminOnly: true });
    expect(probed).toEqual([]);
    // Her own, once its key works.
    expect(await propose(BEA, { item: "llm-provider", setting: "LLM_PROVIDER", value: "groq" })).toMatchObject({ ok: false, help: [{ id: "llm-provider-setup" }] });
    setStoredSetting("GROQ_API_KEY", WORKING_KEY, BEA.id);
    const own = await propose(BEA, { item: "llm-provider", setting: "LLM_PROVIDER", value: "groq" });
    expect(own).toMatchObject({ ok: true, proposal: { from: "anthropic", to: "groq" } });
    expect(getSetting("LLM_PROVIDER", ANN.id)).toBe("groq");

    // Ann's own is the server's while Shared AI lends it, so it is audited as a Server item's.
    const id = await proposed(ANN, { item: "llm-provider", setting: "LLM_MODEL", value: "openai/gpt-oss-120b" });
    const [listed] = (await call("GET", "/api/pending-actions", ANN)).body;
    expect(JSON.parse(listed.payload)).toMatchObject({ setting: "LLM_MODEL", server: true });
    expect((await confirm(id, "openai/gpt-oss-120b", ANN)).status).toBe(200);
    expect(auditOf(id).map((e) => [e.summary, e.detail.scope])).toEqual([
      [`proposed SET_SETTING of a Server item (pending action #${id})`, "server"],
      [`confirmed SET_SETTING of a Server item (pending action #${id})`, "server"],
    ]);
    expect(getSetting("LLM_MODEL", ANN.id)).toBe("openai/gpt-oss-120b");
    expect(getSetting("LLM_MODEL", BEA.id)).toBeUndefined();
  });

  it("is refused, naming the env var, when the first Admin's env sets it, and the env is no one else's", async () => {
    process.env.LLM_PROVIDER = "groq";
    process.env.GROQ_API_KEY = WORKING_KEY;
    expect(await propose(ANN, { item: "llm-provider", setting: "LLM_PROVIDER", value: "ollama" })).toMatchObject({ ok: false, error: expect.stringMatching(/env var LLM_PROVIDER/) });
    expect(probed).toEqual([]);
    // Bea's LLM Provider is her own, which the env doesn't set.
    setStoredSetting("OLLAMA_BASE_URL", "http://ollama.test:11434", BEA.id);
    expect(await propose(BEA, { item: "llm-provider", setting: "LLM_PROVIDER", value: "ollama" })).toMatchObject({ ok: true, proposal: { from: "anthropic" } });
  });

  it("answers the next message with the provider confirmed", async () => {
    const answered: string[] = [];
    const realFetch = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
      const at = String(url);
      if (at.startsWith(baseUrl)) return realFetch(url, init);
      if (at === "https://api.groq.com/openai/v1/chat/completions") {
        answered.push("groq");
        return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "Hi from Groq." } }] }), { status: 200 });
      }
      if (at === "http://ollama.test:11434/api/chat") {
        answered.push("ollama");
        return new Response(JSON.stringify({ message: { role: "assistant", content: "Hi from Ollama." }, done: true }), { status: 200 });
      }
      throw new Error(`unexpected fetch ${at}`);
    });
    try {
      setStoredSetting("LLM_PROVIDER", "groq", BEA.id);
      setStoredSetting("GROQ_API_KEY", WORKING_KEY, BEA.id);
      setStoredSetting("OLLAMA_BASE_URL", "http://ollama.test:11434", BEA.id);
      const chat = () => call("POST", "/api/ai/chat", BEA, { messages: [{ role: "user", content: "Hello" }] });
      expect((await chat()).status).toBe(200);
      const id = await proposed(BEA, { item: "llm-provider", setting: "LLM_PROVIDER", value: "ollama" });
      expect((await chat()).status).toBe(200);
      expect((await confirm(id, "ollama")).status).toBe(200);
      expect((await chat()).status).toBe(200);
      expect(answered).toEqual(["groq", "groq", "ollama"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
