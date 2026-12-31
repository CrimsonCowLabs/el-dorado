import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { memorySettingsStore, setPluginEnabled, setSettingsStore, setStoredSetting, setStoredUserPluginSetting, setTradeGrant } from "../config.js";
import type { LoadedPlugin } from "../plugins/loader.js";
import { definePluginSetting } from "../plugins/settings.js";
import { recordConnectionReport, resetPluginConnections } from "../plugins/connectionChecks.js";
import { llmOnLoadChecks, resetLlmOnLoadChecks } from "./onLoadCheck.js";

// The AI assistant's get_settings (#220): the Settings board's items the User sees, from the shared
// settings catalogue, each Setting with its value and Setting Source, each item with its last check
// and link, and a secret only ever set or not set (ADR-0030). db.ts opens DATA_DIR on import, so the
// tool is imported once a throwaway one is set.

let tmpDir: string;
let tools: typeof import("./settingsTools.js");
let catalogue: typeof import("../settingsCatalogue.js");
let db: (typeof import("../db.js"))["db"];
const ORIGINAL_ENV = { ...process.env };

const ADMIN = { id: 1, role: "admin" as const };
const BEA = { id: 2, role: "user" as const };

const tastytrade: LoadedPlugin = {
  name: "@crimsoncowlabs/el-dorado-plugin-tastytrade",
  id: "tastytrade",
  description: "",
  enabledByDefault: true,
  trades: true,
  connectionCheck: async () => ({ ok: true }),
  settings: [
    definePluginSetting({ key: "username", label: "Username", type: "text", perUser: true, required: true }),
    definePluginSetting({ key: "password", label: "Password", type: "secret", perUser: true, required: true }),
    definePluginSetting({ key: "environment", label: "Order Environment", type: "select", options: ["sandbox", "production"], default: "sandbox", perUser: true }),
    definePluginSetting({ key: "client_secret", label: "Client secret", type: "secret" }),
  ],
};
const PLUGINS = [tastytrade];

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "el-dorado-settings-tools-test-"));
  process.env.DATA_DIR = tmpDir;
  ({ db } = await import("../db.js"));
  tools = await import("./settingsTools.js");
  catalogue = await import("../settingsCatalogue.js");
  const now = new Date().toISOString();
  db.prepare("INSERT INTO users (id, username, password_hash, role, created_at, password_changed_at) VALUES (1, 'ann', 'x', 'admin', ?, ?)").run(now, now);
  db.prepare("INSERT INTO users (id, username, password_hash, role, created_at, password_changed_at) VALUES (2, 'bea', 'x', 'user', ?, ?)").run(now, now);
});

afterAll(() => {
  db.close();
  rmSync(tmpDir, { recursive: true, force: true });
});

beforeEach(() => {
  setSettingsStore(memorySettingsStore());
  catalogue.setInstalledPlugins(PLUGINS);
});

afterEach(() => {
  setSettingsStore(null);
  catalogue.setInstalledPlugins([]);
  resetPluginConnections();
  resetLlmOnLoadChecks();
  vi.unstubAllGlobals();
  process.env = { ...ORIGINAL_ENV };
});

const read = (user: typeof ADMIN | typeof BEA, item?: string) => {
  const result = tools.readSettings(user, PLUGINS, item);
  if (!result.ok) throw new Error(result.error);
  return result.items;
};
const one = (user: typeof ADMIN | typeof BEA, item: string) => read(user, item)[0];

describe("get_settings", () => {
  it("says whether trading is on, whose value it is, and links to it", () => {
    expect(one(BEA, "trading-switch")).toEqual({
      id: "trading-switch",
      name: "Trading Switch",
      group: "Personal",
      link: "/settings/trading-switch",
      settings: [{ name: "TRADING_ENABLED", source: "Own", isDefault: true, value: "true" }],
    });
    setStoredSetting("TRADING_ENABLED", "false", BEA.id);
    expect(one(BEA, "trading-switch").settings).toEqual([{ name: "TRADING_ENABLED", source: "Own", value: "false" }]);
  });

  it("says an Env value is the environment's and names its env var", () => {
    process.env.TRADING_ENABLED = "false";
    expect(one(BEA, "trading-switch")).toMatchObject({
      settings: [{ name: "TRADING_ENABLED", source: "Env", envVar: "TRADING_ENABLED", value: "false" }],
    });
    process.env.ELDORADO_PLUGIN_TASTYTRADE_ENABLED = "true";
    expect(one(ADMIN, "plugins/tastytrade").settings[0]).toEqual({
      name: "enabled",
      label: "Switched on",
      source: "Env",
      envVar: "ELDORADO_PLUGIN_TASTYTRADE_ENABLED",
      value: "on",
    });
  });

  it("finds one item by its id, link or name, and lists every item without one", () => {
    expect(one(BEA, "/settings/brokers/tastytrade").id).toBe("brokers/tastytrade");
    expect(one(BEA, "TastyTrade").id).toBe("brokers/tastytrade");
    expect(one(BEA, "LLM Provider").id).toBe("llm-provider");
    // A Plugin's id alone names its items: a non-Admin's Broker item, an Admin's Plugin item too.
    expect(read(BEA, "tastytrade").map((i) => i.id)).toEqual(["brokers/tastytrade"]);
    expect(read(ADMIN, "tastytrade").map((i) => i.id)).toEqual(["brokers/tastytrade", "plugins/tastytrade"]);
    expect(read(BEA).map((i) => i.id)).toEqual(catalogue.settingsItemsFor(BEA, PLUGINS).map((i) => i.id));
  });

  it("says which LLM Provider is in use and whose it is, a key only set or not", () => {
    setStoredSetting("LLM_PROVIDER", "groq", BEA.id);
    const llm = one(BEA, "llm-provider");
    expect(llm.settings[0]).toEqual({ name: "LLM_PROVIDER", source: "Own", value: "groq" });
    expect(llm.settings.find((s) => s.name === "GROQ_API_KEY")).toEqual({ name: "GROQ_API_KEY", source: "Own", isDefault: true, secret: true, set: false });
    expect(llm.answeredBy).toMatch(/^none/);
    expect(llm.check).toEqual({ state: "not checked yet" });
  });

  it("says why the LLM Provider failed, from its last on-load check, never running one itself", async () => {
    setStoredSetting("LLM_PROVIDER", "groq", BEA.id);
    setStoredSetting("GROQ_API_KEY", "gsk_live_secret_value_WXYZ", BEA.id);
    const fetchMock = vi.fn().mockResolvedValue({ ok: false, status: 401, json: async () => ({}), text: async () => "{}" });
    vi.stubGlobal("fetch", fetchMock);
    expect(one(BEA, "llm-provider").check).toEqual({ state: "not checked yet" });
    expect(fetchMock).not.toHaveBeenCalled();
    await llmOnLoadChecks(BEA.id);
    expect(one(BEA, "llm-provider").check).toEqual({ state: "failed", reason: "bad-key", message: expect.any(String), checkedAt: expect.any(String) });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // A new key is a new check: the old answer is no longer its.
    setStoredSetting("GROQ_API_KEY", "gsk_live_other_value_ABCD", BEA.id);
    expect(one(BEA, "llm-provider").check).toEqual({ state: "not checked yet" });
  });

  it("says why a Broker failed, from its last connection check, and what it is missing", () => {
    setStoredUserPluginSetting(BEA.id, "tastytrade", "username", "bea");
    recordConnectionReport("tastytrade", { ok: false, message: "tastytrade refused the sign-in" }, BEA.id);
    const broker = one(BEA, "brokers/tastytrade");
    expect(broker.check).toMatchObject({ state: "failed", message: "tastytrade refused the sign-in" });
    expect(broker.missing).toEqual(["Password"]);
    expect(broker.settings).toEqual([
      { name: "username", label: "Username", source: "Own", value: "bea" },
      { name: "password", label: "Password", source: "Own", isDefault: true, secret: true, set: false },
      { name: "environment", label: "Order Environment", source: "Own", isDefault: true, value: "sandbox" },
      { name: "tradeGrant", label: "Trade Grant", source: "Own", value: "not given" },
    ]);
    setTradeGrant(BEA.id, "tastytrade", true);
    expect(one(BEA, "brokers/tastytrade").settings.at(-1)).toMatchObject({ value: "given" });
    // Another User's check is theirs alone.
    expect(one(ADMIN, "brokers/tastytrade").check).toEqual({ state: "not checked yet" });
  });

  it("never gives a User who isn't an Admin a Server item, nor names one", () => {
    const ids = read(BEA).map((i) => i.id);
    expect(ids.every((id) => !id.startsWith("plugins/"))).toBe(true);
    for (const server of ["finnhub", "license-key", "shared-ai", "plugins/tastytrade", "Finnhub key", "/settings/users"]) {
      const refused = tools.readSettings(BEA, PLUGINS, server);
      if (refused.ok) throw new Error(`${server} was given`);
      expect(refused).toMatchObject({ ok: false, error: expect.stringMatching(/^no such settings item/) });
      // Refused as an item that doesn't exist is, naming only the items Bea has.
      expect(refused).toEqual(tools.readSettings(BEA, PLUGINS, "no-such-item"));
      expect(JSON.stringify(refused)).not.toMatch(/finnhub|license-key|shared-ai|plugins\/|bargo|sign-up/);
    }
    expect(read(ADMIN).map((i) => i.id)).toEqual(expect.arrayContaining(["finnhub", "shared-ai", "plugins/tastytrade"]));
    expect(one(ADMIN, "finnhub")).toMatchObject({ group: "Server", settings: [expect.objectContaining({ source: "Server" })] });
  });

  it("goes by the role the users table gives the User whose turn it is", async () => {
    const asBea = (await tools.runGetSettingsTool({}, { userId: BEA.id })) as { ok: true; items: Array<{ id: string }> };
    expect(asBea.items.some((i) => i.id === "finnhub")).toBe(false);
    const asAnn = (await tools.runGetSettingsTool({ item: "finnhub" }, { userId: ADMIN.id })) as { ok: true; items: Array<{ id: string }> };
    expect(asAnn.items.map((i) => i.id)).toEqual(["finnhub"]);
  });

  it("never gives a secret's value, nor any part of it", () => {
    const secrets = {
      ANTHROPIC_API_KEY: "sk-ant-api03-Zq8vXw2LmN4pR7tY9uK1bH6",
      GROQ_API_KEY: "gsk_T5yU8iO2pA4sD6fG9hJ1kL3",
      OLLAMA_API_KEY: "olk_M7nB3vC5xZ9qW1eR4tY8uI2",
      NTFY_ACCESS_TOKEN: "tk_Hj4Kl6Mn8Pq0Rs2Tu4Vw6",
      TELEGRAM_BOT_TOKEN: "123456789:AAFx9Kd3Lm5Np7Qr1St3Uv5Wx",
      FINNHUB_API_KEY: "c9fin8hub7key6Qw5Er4Ty3",
      BARGO_API_KEY: "bargo_Lk9Jh7Gf5Ds3Az1Xc8Vb6",
      ELDORADO_LICENSE_KEY: "ELD-LIC-7F3K-9Q2M-X8V4-B6N1",
    };
    for (const [name, value] of Object.entries(secrets)) setStoredSetting(name as keyof typeof secrets, value, ADMIN.id);
    process.env.ANTHROPIC_API_KEY = secrets.ANTHROPIC_API_KEY;
    const password = "Tasty-Pa55word-Q9z!x7Lm";
    const clientSecret = "cs_live_8Hd7Fg6Jk5Lz4Mx3Nc2";
    setStoredUserPluginSetting(ADMIN.id, "tastytrade", "password", password);
    setPluginEnabled("tastytrade", true);
    process.env.ELDORADO_PLUGIN_TASTYTRADE_CLIENT_SECRET = clientSecret;
    // A check whose message repeats a secret has it blanked.
    recordConnectionReport("tastytrade", { ok: false, message: `login failed for password ${password}` }, ADMIN.id);

    const items = read(ADMIN);
    const text = JSON.stringify(items);
    for (const secret of [...Object.values(secrets), password, clientSecret]) {
      expect(text).not.toContain(secret);
      // Nor its last 4 characters, which the board may show, nor any run of 6 of them.
      for (let i = 0; i + 6 <= secret.length; i++) expect(text).not.toContain(secret.slice(i, i + 6));
      expect(text).not.toContain(`"${secret.slice(-4)}"`);
    }
    expect(text).not.toMatch(/last4/);
    expect(one(ADMIN, "brokers/tastytrade").check?.message).toBe("login failed for password [secret]");
    // Whichever items are asked for, every secret of the User's is blanked: here the client secret,
    // a Plugin item's, out of the Broker item's check.
    recordConnectionReport("tastytrade", { ok: false, message: `bad client ${clientSecret}` }, ADMIN.id);
    expect(one(ADMIN, "brokers/tastytrade").check?.message).toBe("bad client [secret]");
    expect(one(ADMIN, "llm-provider").settings.find((s) => s.name === "ANTHROPIC_API_KEY")).toEqual({
      name: "ANTHROPIC_API_KEY",
      source: "Env",
      envVar: "ANTHROPIC_API_KEY",
      secret: true,
      set: true,
    });
    expect(one(ADMIN, "plugins/tastytrade").settings.find((s) => s.name === "client_secret")).toMatchObject({ secret: true, set: true, source: "Env" });
  });
});
