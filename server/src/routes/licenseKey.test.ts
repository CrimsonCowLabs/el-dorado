import Database from "better-sqlite3";
import express from "express";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { firstAdminHeaders, firstAdminSession } from "../auth.testSupport.js";
import { openSettingsStore, SETTINGS, SETTINGS_TABLE_SQL, setSettingsStore } from "../config.js";
// The example plugin's own fake hosted API: it accepts only DEMO_HOSTED_TOKEN as the bearer
// token and answers 401 to anything else, so which key the proxy sent shows in the answer.
import { DEMO_HOSTED_TOKEN, startHostedApiStub } from "../../../plugins/example/hostedApiStub.js";
import { createMarketDataSourceRegistry } from "../plugins/marketDataSources.js";
import { createBrokerRegistry } from "../plugins/brokers.js";
import { tempDataDir } from "../plugins/dataDir.testSupport.js";

// The acceptance tests for eodgooch/OpenTerminal#179 (ADR-0010, "The License Key becomes a UI setting, one per
// account"): the License Key saved on the Plugins page through PUT /api/settings is what the
// real example plugin's proxied hosted-API call sends next, with no restart; the env var still
// wins; the raw key never comes back in a response or lands in the Audit Log; and clearing it
// leaves the plugin's premium route failing the ADR-0008 way while its free AI tool still works.
//
// auth.ts and db.ts read API_KEY and DATA_DIR at import time, and the example plugin reads its
// hosted base URL at import time, so all three are set before anything is imported.

const API_KEY = "test-api-key";
const OTHER_KEY = "ot_live_not-the-demo-token-Q7rZ";
const ORIGINAL_ENV = { ...process.env };
let tmpDir: string;
let stub: { baseUrl: string; close: () => Promise<void> };
let app: express.Express;
let sqlite: Database.Database;
let db: (typeof import("../db.js"))["db"];

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-license-key-test-"));
  process.env.DATA_DIR = tmpDir;
  process.env.API_KEY = API_KEY;
  // As the first Admin, through a Web Session as the web proxy sends one: API_KEY alone names no User (#72).
  (await import("../auth.js")).setSessionUserLookup(firstAdminSession);
  stub = (await startHostedApiStub()) as typeof stub;
  process.env.EXAMPLE_PLUGIN_HOSTED_BASE_URL = stub.baseUrl;

  ({ db } = await import("../db.js"));
  const { mountSettingsRoutes } = await import("./settings.js");
  const { mountPluginSettingsRoutes } = await import("./pluginSettings.js");
  const { mountPluginRoutes } = await import("../plugins/mount.js");
  const { loadServerPlugins } = await import("../plugins/loader.js");
  const { aiRouter } = await import("./ai.js");
  const { aiToolRegistry } = await import("../llm/aiTools.js");
  const { router, loaded } = await loadServerPlugins({
    plugins: [{ name: "@crimsoncowlabs/el-dorado-plugin-example", enabled: true }],
    readPackageJson: () => ({ eldorado: { id: "example", pluginApi: 2 }, exports: { "./server": "./server.js" } }),
    importServerEntry: (name) => import(`${name}/server`),
    toolRegistry: aiToolRegistry,
    marketDataSources: createMarketDataSourceRegistry(),
    brokers: createBrokerRegistry(),
    dataDir: tempDataDir(),
    log: (line) => {
      throw new Error(line);
    },
  });
  app = express();
  mountSettingsRoutes(app);
  mountPluginSettingsRoutes(app, loaded);
  mountPluginRoutes(app, router);
  app.use("/api/ai", (await import("../auth.js")).actAs(), express.json(), aiRouter);
});

afterAll(async () => {
  await stub.close();
  db.close();
  rmSync(tmpDir, { recursive: true, force: true });
  process.env = { ...ORIGINAL_ENV };
});

beforeEach(() => {
  for (const name of Object.keys(SETTINGS)) delete process.env[name];
  sqlite = new Database(":memory:");
  sqlite.exec(SETTINGS_TABLE_SQL);
  setSettingsStore(openSettingsStore(sqlite));
});

afterEach(() => {
  vi.unstubAllGlobals();
  setSettingsStore(null);
  sqlite.close();
  for (const name of Object.keys(SETTINGS)) delete process.env[name];
});

// Kept before any test stubs global fetch, so calls to the app under test still go out.
const realFetch = globalThis.fetch;

async function call(path: string, method = "GET", body?: unknown) {
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  try {
    const res = await realFetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
      method,
      headers: { ...firstAdminHeaders(API_KEY), ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, text, body: text ? JSON.parse(text) : undefined };
  } finally {
    server.close();
  }
}

const saveLicenseKey = (value: string | null) => call("/api/settings", "PUT", { ELDORADO_LICENSE_KEY: value });
// Each test asks for its own topic, so it gets its own cache entry rather than one an
// earlier test's successful call left in the plugin's (module-wide) hosted-API cache.
const proverb = (topic: string) => call(`/api/plugins/example/proverb?topic=${topic}`);
/** One AI chat turn in which the model (a stubbed Anthropic) calls the example plugin's free
 * AI tool, which answers locally with no License Key involved. */
function chatCallingTheProverbTool() {
  process.env.ANTHROPIC_API_KEY = "test-anthropic-key";
  const replies = [
    { stop_reason: "tool_use", content: [{ type: "tool_use", id: "call_1", name: "example_market_proverb", input: { topic: "risk" } }] },
    { stop_reason: "end_turn", content: [{ type: "text", text: "Here's one." }] },
  ];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL, init?: RequestInit) => {
      if (!String(url).startsWith("https://api.anthropic.com")) return realFetch(url, init);
      return new Response(JSON.stringify(replies.shift()), { status: 200, headers: { "content-type": "application/json" } });
    })
  );
  return call("/api/ai/chat", "POST", { messages: [{ role: "user", content: "A proverb about risk?" }] });
}

const licenseKeyView = async () =>
  (await call("/api/settings")).body.settings.find((s: { name: string }) => s.name === "ELDORADO_LICENSE_KEY");

describe("the License Key saved in Settings", () => {
  it("is sent as the bearer token on the next proxied hosted-API call, with no restart", async () => {
    expect((await proverb("risk")).body).toMatchObject({ status: "missing-key" });

    const saved = await saveLicenseKey(DEMO_HOSTED_TOKEN);
    expect(saved.status).toBe(200);
    const res = await proverb("risk");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "ok", topic: "risk" });
  });

  it("is shown only as set, with its last 4 characters, and as editable", async () => {
    await saveLicenseKey(DEMO_HOSTED_TOKEN);
    expect(await licenseKeyView()).toEqual({
      name: "ELDORADO_LICENSE_KEY",
      tier: "plugins",
      source: "stored",
      editable: true,
      secret: true,
      set: true,
      last4: DEMO_HOSTED_TOKEN.slice(-4),
    });
  });

  it("replaced by another key, sends the new one at once, never serving what the old one cached", async () => {
    await saveLicenseKey(DEMO_HOSTED_TOKEN);
    expect((await proverb("trend")).body).toMatchObject({ status: "ok" }); // now cached

    await saveLicenseKey(OTHER_KEY);
    const res = await proverb("trend");
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ status: "invalid-key", deprecated: false });
  });

  it("set by environment, shows as such, can't be changed, and is the key that's sent", async () => {
    process.env.ELDORADO_LICENSE_KEY = DEMO_HOSTED_TOKEN;
    expect(await licenseKeyView()).toMatchObject({ source: "env", editable: false, set: true });

    const refused = await saveLicenseKey(OTHER_KEY);
    expect(refused.status).toBe(409);
    expect(refused.text).not.toContain(OTHER_KEY);
    expect((await proverb("patience")).body).toMatchObject({ status: "ok" });

    // Even with a different key stored underneath, the env value is the one sent.
    sqlite.prepare("INSERT INTO settings (name, value) VALUES (?, ?)").run("ELDORADO_LICENSE_KEY", OTHER_KEY);
    expect((await proverb("crowd")).body).toMatchObject({ status: "ok" });
  });

  it("cleared, fails proxied calls as missing-key without calling the hosted API, while the free AI tool still works", async () => {
    await saveLicenseKey(DEMO_HOSTED_TOKEN);
    expect((await proverb("crowd")).body).toMatchObject({ status: "ok" }); // now cached

    const cleared = await saveLicenseKey(null);
    expect(cleared.status).toBe(200);
    expect(await licenseKeyView()).toMatchObject({ source: "default", set: false, last4: null });
    // ADR-0008: a missing key disables only the panel that needs it, and nothing is served from cache.
    const res = await proverb("crowd");
    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: "missing-key", deprecated: false });

    // The free half of the plugin, its AI tool, answers locally with no key at all.
    const chat = await chatCallingTheProverbTool();
    expect(chat.status).toBe(200);
    expect(chat.body).toMatchObject({ text: "Here's one.", toolCalls: [{ name: "example_market_proverb" }] });
  });

  it("never appears raw in an API response or an Audit Log Entry", async () => {
    const responses: string[] = [];
    const record = async (p: Promise<{ text: string }>) => responses.push((await p).text);
    await record(saveLicenseKey(DEMO_HOSTED_TOKEN));
    await record(call("/api/settings"));
    await record(call("/api/settings/plugins"));
    await record(proverb("risk"));
    await record(saveLicenseKey(OTHER_KEY));
    await record(proverb("risk"));
    await record(saveLicenseKey(null));
    process.env.ELDORADO_LICENSE_KEY = DEMO_HOSTED_TOKEN;
    await record(call("/api/settings"));
    await record(saveLicenseKey(OTHER_KEY));
    // A chat with a plugin Tool Call writes Audit Log Entries while the key is set.
    const auditedBefore = (db.prepare("SELECT COUNT(*) AS n FROM audit_log").get() as { n: number }).n;
    await record(chatCallingTheProverbTool());

    for (const text of responses) {
      expect(text).not.toContain(DEMO_HOSTED_TOKEN);
      expect(text).not.toContain(OTHER_KEY);
    }
    const entries = db.prepare("SELECT * FROM audit_log").all();
    expect(entries.length).toBeGreaterThan(auditedBefore);
    const auditLog = JSON.stringify(entries);
    expect(auditLog).not.toContain(DEMO_HOSTED_TOKEN);
    expect(auditLog).not.toContain(OTHER_KEY);
  });
});
