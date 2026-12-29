import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { LoadedPlugin } from "../plugins/loader.js";
import { definePluginSetting } from "../plugins/settings.js";

// Only an Admin changes the server (ADR-0021, #64). Ann, the first Admin, and Bea, a User who
// isn't one, sign in to the same server: Bea is refused every server-wide write (the server's
// Settings, Shared AI, the License Key, switching a Plugin, its Settings, the order of Market Data
// Sources) and sees none of the server's Settings, yet still keeps her own Trading Switch, Trade
// Grants and LLM Provider (whose isolation is aiProviderIsolation.test.ts). The routers are mounted behind
// requireApiKey as index.ts mounts them, and each User is told apart by the Web Session the web
// proxy forwards.

const API_KEY = "admin-only-test-key";
const ORIGINAL_ENV = { ...process.env };
const ANN = 1;
const BEA = 2;
const ANN_SESSION = { "x-api-key": API_KEY, "x-session-id": "ann-session" };
const BEA_SESSION = { "x-api-key": API_KEY, "x-session-id": "bea-session" };

const BROKER: LoadedPlugin = {
  name: "@acme/plugin-broker",
  id: "broker",
  description: "",
  enabledByDefault: true,
  settings: [definePluginSetting({ key: "host", type: "text", label: "Host" })],
  trades: true,
};

let tmpDir: string;
let config: typeof import("../config.js");
let baseUrl: string;
let close: () => void;

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-admin-only-test-"));
  process.env.DATA_DIR = tmpDir;
  process.env.API_KEY = API_KEY;
  for (const name of ["LLM_PROVIDER", "FINNHUB_API_KEY", "ELDORADO_LICENSE_KEY", "TRADING_ENABLED"]) delete process.env[name];
  config = await import("../config.js");
  const auth = await import("../auth.js");
  const { mountSettingsRoutes } = await import("./settings.js");
  const { mountPluginSettingsRoutes } = await import("./pluginSettings.js");
  const { createMarketDataSourceRegistry } = await import("../plugins/marketDataSources.js");

  const sessions: Record<string, { id: number; role: "admin" | "user" }> = {
    "ann-session": { id: ANN, role: "admin" },
    "bea-session": { id: BEA, role: "user" },
  };
  auth.setSessionUserLookup((id) => sessions[id] ?? null);

  const app = express();
  mountSettingsRoutes(app);
  mountPluginSettingsRoutes(app, [BROKER], createMarketDataSourceRegistry());
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});

beforeEach(() => {
  config.setSettingsStore(config.memorySettingsStore());
});

afterAll(() => {
  close();
  config.setSettingsStore(null);
  rmSync(tmpDir, { recursive: true, force: true });
  process.env = { ...ORIGINAL_ENV };
});

async function call(method: string, path: string, headers: Record<string, string>, body?: unknown) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { ...headers, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : undefined };
}

const hostOf = () => config.resolvePluginSetting("broker", "host", (raw) => raw, undefined).value;
const names = (body: { settings: Array<{ name: string }> }) => body.settings.map((s) => s.name);
/** The Settings a User who isn't an Admin sees: their own, their LLM Provider's, Trading Switch and
 * Price Alert delivery channels (#165). */
const OWN_SETTINGS = [
  "LLM_PROVIDER",
  "LLM_MODEL",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_BASE_URL",
  "OLLAMA_API_KEY",
  "OLLAMA_BASE_URL",
  "OLLAMA_MODEL",
  "OLLAMA_VISION_MODEL",
  "GROQ_API_KEY",
  "GROQ_VISION_MODEL",
  "FALLBACK_LLM_PROVIDER",
  "TRADING_ENABLED",
  "NTFY_TOPIC_URL",
  "NTFY_ACCESS_TOKEN",
  "TELEGRAM_BOT_TOKEN",
  "TELEGRAM_CHAT_ID",
];

describe("the server's Settings", () => {
  it("are all an Admin's to read", async () => {
    const res = await call("GET", "/api/settings", ANN_SESSION);
    expect(res.status).toBe(200);
    expect(names(res.body)).toEqual(
      expect.arrayContaining(["LLM_PROVIDER", "FINNHUB_API_KEY", "ELDORADO_LICENSE_KEY", "TRADING_ENABLED", "SHARED_AI"])
    );
  });

  it("aren't shown to a User who isn't an Admin, who sees only their own", async () => {
    const res = await call("GET", "/api/settings", BEA_SESSION);
    expect(res.status).toBe(200);
    expect(names(res.body)).toEqual(OWN_SETTINGS);
  });

  it("are changed by an Admin", async () => {
    expect((await call("PUT", "/api/settings", ANN_SESSION, { FINNHUB_API_KEY: "finnhub-key-1234" })).status).toBe(200);
    expect(config.getSetting("FINNHUB_API_KEY")).toBe("finnhub-key-1234");
  });

  it.each([
    ["a market data key", { FINNHUB_API_KEY: "bea-finnhub-key" }],
    ["Shared AI", { SHARED_AI: "true" }],
    ["the License Key", { ELDORADO_LICENSE_KEY: "bea-license-key" }],
  ])("refuse %s from a User who isn't an Admin", async (_what, body) => {
    const res = await call("PUT", "/api/settings", BEA_SESSION, body);
    expect(res).toEqual({ status: 403, body: { error: "Only an Admin can change the server's settings." } });
    for (const name of Object.keys(body)) expect(config.resolveSetting(name as never).source).toBe("default");
  });

  it("save nothing when a non-Admin's PUT also names their own Trading Switch", async () => {
    const res = await call("PUT", "/api/settings", BEA_SESSION, { TRADING_ENABLED: "false", FINNHUB_API_KEY: "bea-key" });
    expect(res.status).toBe(403);
    expect(config.getSetting("TRADING_ENABLED", BEA)).toBe("true");
  });

  it("leave a non-Admin their own Trading Switch", async () => {
    const res = await call("PUT", "/api/settings", BEA_SESSION, { TRADING_ENABLED: "false" });
    expect(res.status).toBe(200);
    expect(names(res.body)).toEqual(OWN_SETTINGS);
    expect(config.getSetting("TRADING_ENABLED", BEA)).toBe("false");
    expect(config.getSetting("TRADING_ENABLED", ANN)).toBe("true");
  });
});

describe("the Plugins", () => {
  it("are switched on or off, and their Settings changed, only by an Admin", async () => {
    expect((await call("PUT", "/api/settings/plugins", BEA_SESSION, { broker: { enabled: false } })).status).toBe(403);
    expect((await call("PUT", "/api/settings/plugins", BEA_SESSION, { broker: { host: "evil.example" } })).status).toBe(403);
    expect(config.resolvePluginEnabled("broker", true).enabled).toBe(true);
    expect(hostOf()).toBeUndefined();

    expect((await call("PUT", "/api/settings/plugins", ANN_SESSION, { broker: { enabled: false, host: "broker.example" } })).status).toBe(200);
    expect(config.resolvePluginEnabled("broker", true).enabled).toBe(false);
    expect(hostOf()).toBe("broker.example");
  });

  it("refuse a non-Admin's Trade Grant sent with a server change, saving neither", async () => {
    const res = await call("PUT", "/api/settings/plugins", BEA_SESSION, { broker: { tradeGrant: true, enabled: false } });
    expect(res.status).toBe(403);
    expect(config.getTradeGrant(BEA, "broker")).toBe(false);
  });

  it("take a non-Admin's own Trade Grant", async () => {
    const res = await call("PUT", "/api/settings/plugins", BEA_SESSION, { broker: { tradeGrant: true } });
    expect(res.status).toBe(200);
    expect(config.getTradeGrant(BEA, "broker")).toBe(true);
    expect(config.getTradeGrant(ANN, "broker")).toBe(false);
  });

  it("are listed for a non-Admin, who needs to know which are on", async () => {
    const res = await call("GET", "/api/settings/plugins", BEA_SESSION);
    expect(res.status).toBe(200);
    expect(res.body.plugins.map((p: { id: string }) => p.id)).toEqual(["broker"]);
  });

  it("are checked only by an Admin, since a check updates the server's status", async () => {
    expect((await call("POST", "/api/settings/plugins/broker/check", BEA_SESSION)).status).toBe(403);
    // The broker has nothing to check, so an Admin gets past the gate to a 404.
    expect((await call("POST", "/api/settings/plugins/broker/check", ANN_SESSION)).status).toBe(404);
  });

  it("have their Market Data Sources ordered only by an Admin", async () => {
    expect((await call("PUT", "/api/settings/plugins/market-data-sources", BEA_SESSION, {})).status).toBe(403);
    expect((await call("PUT", "/api/settings/plugins/market-data-sources", ANN_SESSION, {})).status).toBe(200);
  });
});
