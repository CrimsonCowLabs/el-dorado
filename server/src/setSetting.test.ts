import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readInstalledPackageJson } from "@crimsoncowlabs/el-dorado-plugin-api/loader";
import {
  getSetting,
  getTradeGrant,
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

const ANN = { id: 1, role: "admin" as const };
const BEA = { id: 2, role: "user" as const };

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "el-dorado-set-setting-test-"));
  process.env.DATA_DIR = tmpDir;
  ({ db } = await import("./db.js"));
  tools = await import("./llm/setSettingTools.js");
  settingsTools = await import("./llm/settingsTools.js");
  catalogue = await import("./settingsCatalogue.js");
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
  const now = new Date().toISOString();
  db.prepare("INSERT INTO users (id, username, password_hash, role, created_at, password_changed_at) VALUES (1, 'ann', 'x', 'admin', ?, ?)").run(now, now);
  db.prepare("INSERT INTO users (id, username, password_hash, role, created_at, password_changed_at) VALUES (2, 'bea', 'x', 'user', ?, ?)").run(now, now);

  const { settingPendingActionsRouter } = await import("./routes/pendingActions.js");
  const { actAs } = await import("./auth.js");
  const app = express();
  app.use(express.json());
  // The User is named by a header here, so one server serves both.
  app.use((req, res, next) => actAs(req.header("x-user") === "2" ? BEA : ANN)(req, res, next));
  app.use("/api/pending-actions", settingPendingActionsRouter);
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
  catalogue.setInstalledPlugins([tastytrade, autotrader]);
});

afterEach(() => {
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
      expect(await propose(BEA, { item, value: "anything" })).toMatchObject({ ok: false, refused: true, help: [{ id: topic }] });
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
    expect(await propose(BEA, { item: "plugins/tastytrade", setting: "enabled", value: "off" })).toMatchObject({ ok: false, adminOnly: true });
    // An Admin's proposals for Server items are #223's.
    expect(await propose(ANN, { item: "shared-ai", value: "true" })).toMatchObject({ ok: false, error: expect.stringMatching(/Server Setting can't be proposed yet/) });
  });

  it("refuses a value set by env, naming its env var", async () => {
    process.env.TRADING_ENABLED = "true";
    expect(await propose(BEA, { item: "trading-switch", value: "false" })).toMatchObject({ ok: false, error: expect.stringMatching(/env var TRADING_ENABLED/) });
  });

  it("refuses the LLM Provider and its model until the new one can be checked (#224)", async () => {
    expect(await propose(BEA, { item: "llm-provider", setting: "LLM_PROVIDER", value: "ollama-cloud" })).toMatchObject({ ok: false, error: expect.stringMatching(/can't be proposed yet/) });
    expect(await propose(BEA, { item: "llm-advanced", setting: "OLLAMA_VISION_MODEL", value: "llava" })).toMatchObject({ ok: false, error: expect.stringMatching(/can't be proposed yet/) });
  });

  it("refuses a Broker's own Setting it has no safe direction for, and an item or Setting that doesn't exist", async () => {
    expect(await propose(BEA, { item: "brokers/autotrader", setting: "strategy", value: "yolo" })).toMatchObject({ ok: false, error: expect.stringMatching(/can't propose a change to/) });
    expect(await propose(BEA, { item: "nope", value: "x" })).toMatchObject({ ok: false, error: expect.stringMatching(/no such settings item/) });
    expect(await propose(BEA, { item: "alert-delivery", value: "x" })).toMatchObject({ ok: false, error: expect.stringMatching(/name the Setting/) });
    expect(await propose(BEA, { item: "alert-delivery", setting: "nope", value: "x" })).toMatchObject({ ok: false, error: expect.stringMatching(/has no Setting "nope"/) });
    expect(await propose(BEA, { item: "brokers/autotrader", setting: "tradeGrant", value: "yes" })).toMatchObject({ ok: false, error: expect.stringMatching(/"given" or "not given"/) });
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
