import express from "express";
import type { AddressInfo, Server } from "node:net";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, describe, it, vi } from "vitest";
import { readInstalledPackageJson } from "@crimsoncowlabs/el-dorado-plugin-api/loader";
import { memorySettingsStore, setSettingsStore } from "../config.js";
import { createAiToolRegistry } from "../llm/toolRegistry.js";
import { createFakeRobinhood } from "../../../plugins/robinhood/testing/fakeRobinhood.js";
import { createBrokerRegistry } from "./brokers.js";
import { createMarketDataSourceRegistry } from "./marketDataSources.js";
import { tempDataDir } from "./dataDir.testSupport.js";

// The Robinhood plugin (ADR-0026, #124), loaded through the real loader from its installed package
// beside tastytrade, and signed in to over HTTP as two Users with their own Web Sessions, as the web
// app's proxy reaches it. Robinhood is the plugin's own fake MCP server. Its own tests
// (plugins/robinhood) cover the OAuth flow, refreshes and the MCP client.
const here = dirname(fileURLToPath(import.meta.url));
const NAME = "@crimsoncowlabs/el-dorado-plugin-robinhood";
const TASTYTRADE = "@crimsoncowlabs/el-dorado-plugin-tastytrade";
const ORIGINAL_ENV = { ...process.env };
const realFetch = globalThis.fetch;
const fake = createFakeRobinhood({ now: () => new Date() });
const values = new Map<string, string>();
const log = vi.fn();
let server: Server;

type Answer = { status: number; body: any };

async function call(user: "ann" | "bea", method: string, path: string, body?: unknown): Promise<Answer> {
  const res = await realFetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
    method,
    headers: { "x-api-key": "test-api-key", "x-session-id": user, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: res.headers.get("content-type")?.includes("json") ? JSON.parse(text) : text };
}
const robinhoodOf = async (user: "ann" | "bea") =>
  (await call(user, "GET", "/api/settings/plugins")).body.plugins.find((p: { id: string }) => p.id === "robinhood");

beforeAll(async () => {
  process.env.API_KEY = "test-api-key";
  setSettingsStore(memorySettingsStore(values));
  vi.stubGlobal("fetch", fake.fetch);
  // auth.ts reads API_KEY at import time.
  (await import("../auth.js")).setSessionUserLookup((id) => (id === "ann" ? { id: 1, role: "admin" } : id === "bea" ? { id: 2, role: "user" } : null));
  const { loadServerPlugins } = await import("./loader.js");
  const { loaded, router } = await loadServerPlugins({
    plugins: [
      { name: TASTYTRADE, enabled: false },
      { name: NAME, enabled: false },
    ],
    readPackageJson: (name) => readInstalledPackageJson(name, here),
    importServerEntry: (name) => import(`${name}/server`),
    toolRegistry: createAiToolRegistry(),
    marketDataSources: createMarketDataSourceRegistry(),
    brokers: createBrokerRegistry(),
    dataDir: tempDataDir(),
    log,
  });
  const app = express();
  (await import("../routes/pluginSettings.js")).mountPluginSettingsRoutes(app, loaded);
  (await import("./mount.js")).mountPluginRoutes(app, router);
  server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
});

afterAll(() => {
  server.close();
  setSettingsStore(null);
  vi.unstubAllGlobals();
  process.env = { ...ORIGINAL_ENV };
});

describe("the robinhood plugin", () => {
  it("loads beside tastytrade, switched off until an Admin switches it on", async () => {
    expect(log).not.toHaveBeenCalled();
    expect((await call("ann", "GET", "/api/settings/plugins")).body.plugins.map((p: { id: string }) => p.id)).toEqual(["tastytrade", "robinhood"]);
    expect(await robinhoodOf("bea")).toMatchObject({ enabled: false, connection: { state: "not-checked" } });
    expect((await call("bea", "POST", "/api/plugins/robinhood/sign-in", { origin: "http://localhost:3000" })).status).toBe(404);
    expect((await call("bea", "PUT", "/api/settings/plugins", { robinhood: { enabled: true } })).status).toBe(403);
    expect((await call("ann", "PUT", "/api/settings/plugins", { robinhood: { enabled: true } })).status).toBe(200);
  });

  it("shows a User who hasn't signed in why their row is red when the board loads", async () => {
    await call("bea", "POST", "/api/settings/plugins/robinhood/check-on-load", {});
    expect((await robinhoodOf("bea")).connection).toMatchObject({ state: "failed", message: "Signed out of Robinhood. Click Sign in with Robinhood." });
    expect((await robinhoodOf("ann")).connection).toEqual({ state: "not-checked" });
  });

  it("signs one User in and out through its own routes, lighting only their row, and never shows the token", async () => {
    const { setupSteps } = await robinhoodOf("bea");
    const { action } = setupSteps.find((s: { action?: { label: string } }) => s.action?.label === "Sign in with Robinhood");
    const started = await call("bea", "POST", `/api/plugins/robinhood${action.path}`, { origin: "http://localhost:3000" });
    const back = await fake.allow(started.body.url);
    // As the web app's /callback hands it over.
    expect((await call("ann", "GET", `/api/plugins/robinhood/callback?state=robinhood.guess&code=x`)).status).toBe(400);
    expect((await call("bea", "GET", `/api/plugins/robinhood/callback${back.search}`)).status).toBe(200);

    const bea = await robinhoodOf("bea");
    expect(bea.connection).toMatchObject({ state: "ok", message: expect.stringMatching(/^Connected: 2 accounts/) });
    expect(bea.settings).toEqual([expect.objectContaining({ key: "sign_in", managed: true, perUser: true, set: true, last4: null })]);
    expect(bea.setupSteps.filter((s: { kind: string }) => s.kind !== "info").every((s: { done: boolean }) => s.done)).toBe(true);
    const ann = await robinhoodOf("ann");
    expect(ann.connection).toEqual({ state: "not-checked" });
    expect(ann.settings[0].set).toBe(false);
    for (const token of fake.log.issuedTokens) expect(JSON.stringify([bea, ann])).not.toContain(token);
    // Kept as Bea's alone.
    expect([...values.entries()].filter(([, value]) => value.includes("fake-refresh-"))).toHaveLength(1);

    expect(await call("bea", "POST", "/api/plugins/robinhood/sign-out", {})).toEqual({ status: 200, body: {} });
    expect(await robinhoodOf("bea")).toMatchObject({ connection: { state: "failed", message: "Signed out of Robinhood." }, settings: [{ set: false }] });
    expect([...values.values()].some((value) => value.includes("fake-refresh-"))).toBe(false);
  });
});
