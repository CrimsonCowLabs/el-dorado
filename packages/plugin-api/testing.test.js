import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupFakeServerPluginApis, fakeServerPluginApi } from "./testing.js";

afterEach(cleanupFakeServerPluginApis);

const here = dirname(fileURLToPath(import.meta.url));

describe("fakeServerPluginApi (#152)", () => {
  it("is mounted where the core would mount the plugin", () => {
    expect(fakeServerPluginApi({ pluginId: "foo" }).api).toMatchObject({ pluginId: "foo", routePrefix: "/api/plugins/foo" });
    expect(fakeServerPluginApi().api.pluginId).toBe("fake");
  });

  it("keeps every registration, in order", () => {
    const fake = fakeServerPluginApi();
    const { api } = fake;
    const router = () => {};
    const tool = { def: { name: "t", description: "", input_schema: { type: "object" } }, run: async () => ({}) };
    const source = { quotes: async () => [], optionChains: async () => null };
    const broker = /** @type {any} */ ({ name: "B" });
    const check = async () => ({ ok: /** @type {const} */ (true) });
    const steps = [{ text: "Do it." }];
    const listener = () => {};
    /** @type {import("./index.js").IndicatorDefinition} */
    const indicator = {
      id: "i",
      name: "I",
      placement: "pane",
      parameters: [],
      outputs: [{ key: "v", label: "V", color: "#ffffff" }],
      lookback: () => 0,
      calculate: ({ bars }) => ({ v: bars.map((b) => b.close) }),
    };
    /** @type {import("./index.js").ChartOverlayDefinition} */
    const overlay = { id: "o", name: "O", label: "O", color: "#ffffff", events: () => [{ date: "2026-01-02", title: "T" }] };
    api.registerRouter(router);
    api.registerAiTool(/** @type {any} */ (tool));
    api.registerSetting({ key: "a", label: "A", type: "text" });
    api.registerMarketDataSource(source);
    api.registerBroker(broker);
    api.registerConnectionCheck(check);
    api.registerSetupSteps(steps);
    api.onUserRemoved(listener);
    api.registerIndicator(indicator);
    api.registerChartOverlay(overlay);
    expect(fake.routers).toEqual([router]);
    expect(fake.aiTools).toEqual([tool]);
    expect(fake.settingDefinitions).toEqual([{ key: "a", label: "A", type: "text" }]);
    expect(fake.marketDataSources).toEqual([source]);
    expect(fake.brokers).toEqual([broker]);
    expect(fake.connectionChecks).toEqual([check]);
    expect(fake.setupSteps).toEqual([steps]);
    expect(fake.userRemovedListeners).toEqual([listener]);
    expect(fake.indicators).toEqual([indicator]);
    expect(fake.chartOverlays).toEqual([overlay]);
  });

  describe("Settings", () => {
    it("reads the given values live, else the default, always as a string, and refuses an undeclared key", () => {
      const settings = { topic: "risk" };
      const { api } = fakeServerPluginApi({ settings });
      api.registerSetting({ key: "topic", label: "Topic", type: "select", options: ["risk", "trend"], default: "trend" });
      api.registerSetting({ key: "sign", label: "Sign", type: "boolean" });
      api.registerSetting({ key: "on", label: "On", type: "boolean", default: true });
      api.registerSetting({ key: "token", label: "Token", type: "secret" });
      expect(api.getSetting("topic")).toBe("risk");
      delete (/** @type {Record<string, string>} */ (settings)).topic;
      expect(api.getSetting("topic")).toBe("trend");
      expect(api.getSetting("sign")).toBe("false");
      expect(api.getSetting("on")).toBe("true");
      expect(api.getSetting("token")).toBeUndefined();
      expect(() => api.getSetting("nope")).toThrow(/declared no Setting nope/);
    });

    it("reads a per-user Setting as the acting User's, the named User's or the first Admin's, else its default, as the core does", () => {
      const fake = fakeServerPluginApi({ settings: { key: "server's" }, userSettings: { 1: { key: "ann" }, 2: { key: "bea" } } });
      const { api } = fake;
      api.registerSetting({ key: "key", label: "Key", type: "text", default: "none", perUser: true });
      api.registerSetting({ key: "server_only", label: "Server", type: "text" });
      expect(api.getSetting("key")).toBe("none");
      fake.actAs(2);
      expect(api.getSetting("key")).toBe("bea");
      expect(api.getSetting("key", { userId: 1 })).toBe("ann");
      expect(api.getSetting("key", { server: true })).toBe("ann");
      expect(api.getSetting("key", { userId: 3 })).toBe("none");
      fake.userSettings[1].server_only = "ignored";
      expect(api.getSetting("server_only", { userId: 1 })).toBeUndefined();
    });

    it("reads every Setting from settings once actingUserId is deleted, as a core before 2.6.0 ignored perUser", () => {
      const { api } = fakeServerPluginApi({ settings: { key: "only" } });
      delete (/** @type {any} */ (api)).actingUserId;
      api.registerSetting({ key: "key", label: "Key", type: "secret", perUser: true, managed: true });
      expect(api.getSetting("key")).toBe("only");
      api.setSetting("key", "saved");
      expect(api.getSetting("key")).toBe("saved");
    });

    it("saves a managed Setting for whose it is, clears it with an empty value, and refuses what the core refuses", () => {
      const fake = fakeServerPluginApi({ firstAdminId: 7 });
      const { api } = fake;
      api.registerSetting({ key: "token", label: "Token", type: "secret", perUser: true, managed: true });
      api.registerSetting({ key: "mode", label: "Mode", type: "select", options: [{ value: "a", label: "A" }], managed: true });
      api.registerSetting({ key: "typed", label: "Typed", type: "text" });
      fake.runAs(2, () => api.setSetting("token", "bea-token"));
      api.setSetting("token", "admin-token", { server: true });
      api.setSetting("mode", "a");
      expect(fake.userSettings).toEqual({ 2: { token: "bea-token" }, 7: { token: "admin-token" } });
      expect(fake.settings).toEqual({ mode: "a" });
      expect(api.getSetting("token", { userId: 2 })).toBe("bea-token");
      api.setSetting("token", "", { userId: 2 });
      expect(fake.userSettings[2]).toEqual({});
      expect(() => api.setSetting("token", "x")).toThrow(/per-user, and no User/);
      expect(() => api.setSetting("typed", "x")).toThrow(/isn't managed/);
      expect(() => api.setSetting("mode", "b")).toThrow(/can't have that value/);
      expect(() => api.setSetting("nope", "x")).toThrow(/declared no Setting/);
    });
  });

  describe("the acting User", () => {
    it("is none, the given one, or the one actAs sets, and runAs's inside it and the work it starts", async () => {
      expect(fakeServerPluginApi().api.actingUserId()).toBeUndefined();
      const fake = fakeServerPluginApi({ actingUserId: 1 });
      expect(fake.api.actingUserId()).toBe(1);
      const later = fake.runAs(2, async () => {
        await new Promise((resolve) => setTimeout(resolve, 1));
        return fake.api.actingUserId();
      });
      expect(fake.api.actingUserId()).toBe(1);
      expect(await later).toBe(2);
      expect(fake.runAs(undefined, () => fake.api.actingUserId())).toBeUndefined();
      fake.actAs(3);
      expect(fake.api.actingUserId()).toBe(3);
    });

    it("keeps each connection report with whose it is", () => {
      const fake = fakeServerPluginApi({ firstAdminId: 5 });
      const down = { ok: /** @type {const} */ (false), message: "Down." };
      fake.api.reportConnectionStatus(down);
      fake.runAs(2, () => fake.api.reportConnectionStatus(down));
      fake.api.reportConnectionStatus(down, { server: true });
      fake.api.reportConnectionStatus(down, { userId: 3 });
      expect(fake.connectionReports.map((r) => r.userId)).toEqual([undefined, 2, 5, 3]);
      expect(fake.connectionReports[0].status).toBe(down);
    });

    it("is removed as an Admin removes one: their Settings, then each listener", () => {
      const fake = fakeServerPluginApi({ userSettings: { 2: { token: "t" } } });
      /** @type {Array<[number, unknown]>} */
      const told = [];
      fake.api.onUserRemoved((userId) => told.push([userId, fake.userSettings[userId]]));
      fake.removeUser(2);
      expect(told).toEqual([[2, undefined]]);
    });
  });

  describe("its data directory", () => {
    it("is a new temporary directory, the same on every call, never the real DATA_DIR, removed by cleanup", () => {
      const fake = fakeServerPluginApi({ pluginId: "foo" });
      const dir = fake.api.dataDir();
      expect(dir.startsWith(join(tmpdir(), "el-dorado-plugin-foo-"))).toBe(true);
      expect(fake.api.dataDir()).toBe(dir);
      expect(fakeServerPluginApi({ pluginId: "foo" }).api.dataDir()).not.toBe(dir);
      writeFileSync(join(dir, "state.json"), "{}");
      fake.cleanup();
      fake.cleanup();
      expect(existsSync(dir)).toBe(false);
    });

    it("is removed for every fake by cleanupFakeServerPluginApis", () => {
      const dirs = [fakeServerPluginApi().api.dataDir(), fakeServerPluginApi().api.dataDir()];
      cleanupFakeServerPluginApis();
      expect(dirs.filter((dir) => existsSync(dir))).toEqual([]);
    });

    it("is a given directory, made if need be and left in place, so a test can start a plugin again over it", () => {
      const parent = mkdtempSync(join(tmpdir(), "el-dorado-plugin-api-test-"));
      try {
        const given = join(parent, "plugins", "foo");
        const fake = fakeServerPluginApi({ dataDir: given });
        expect(fake.api.dataDir()).toBe(given);
        fake.cleanup();
        expect(existsSync(given)).toBe(true);
      } finally {
        rmSync(parent, { recursive: true, force: true });
      }
    });

    it("isn't made until asked for", () => {
      const fake = fakeServerPluginApi();
      expect(() => fake.cleanup()).not.toThrow();
    });
  });

  it("answers hosted-API calls as the test says, keeping each client and call, and missing-key by default", async () => {
    const fake = fakeServerPluginApi({ hostedApi: ({ path }) => ({ ok: true, data: { path }, deprecated: false }) });
    const client = fake.api.hostedApiClient("https://hosted.example", { statusPath: "/status" });
    expect(await client.get("/a")).toEqual({ ok: true, data: { path: "/a" }, deprecated: false });
    await client.send("POST", "/b", { x: 1 });
    await client.send("DELETE", "/c");
    expect(fake.hostedApiClients).toEqual([{ baseUrl: "https://hosted.example", options: { statusPath: "/status" } }]);
    expect(fake.hostedApiCalls).toEqual([
      { baseUrl: "https://hosted.example", method: "GET", path: "/a" },
      { baseUrl: "https://hosted.example", method: "POST", path: "/b", body: { x: 1 } },
      { baseUrl: "https://hosted.example", method: "DELETE", path: "/c" },
    ]);
    expect(await fakeServerPluginApi().api.hostedApiClient("https://x.example").get("/")).toEqual({ ok: false, reason: "missing-key", deprecated: false });
  });

  it("gives a trading API that refuses with no_trade_grant, but for the methods the test gives", async () => {
    const portfolios = { ok: /** @type {const} */ (true), portfolios: [] };
    const fake = fakeServerPluginApi({ trading: { linkedPortfolios: async () => portfolios } });
    const trading = fake.api.declareTrading();
    expect(fake.tradingApis).toEqual([trading]);
    expect(await trading.linkedPortfolios()).toBe(portfolios);
    expect(await trading.cancelOrder({ portfolioId: 1, orderId: "o" })).toMatchObject({ ok: false, reason: "no_trade_grant" });
  });

  // The whole point of the fake (#152): it can't fall behind the interface unnoticed.
  it("fails the package's typecheck when it lacks a member ServerPluginApi requires", () => {
    const dir = mkdtempSync(join(tmpdir(), "el-dorado-plugin-api-typecheck-"));
    try {
      for (const file of ["index.js", "index.d.ts", "testing.d.ts"]) copyFileSync(join(here, file), join(dir, file));
      const source = readFileSync(join(here, "testing.js"), "utf8");
      const member = "    onUserRemoved: (listener) => void fake.userRemovedListeners.push(listener),\n";
      expect(source).toContain(member);
      writeFileSync(join(dir, "testing.js"), source.replace(member, ""));
      const require = createRequire(join(here, "package.json"));
      const nodeTypes = dirname(require.resolve("@types/node/package.json"));
      writeFileSync(
        join(dir, "tsconfig.json"),
        JSON.stringify({ extends: join(here, "tsconfig.json"), compilerOptions: { typeRoots: [dirname(nodeTypes)] }, include: [], files: [join(dir, "testing.js")] })
      );
      const tsc = require.resolve("typescript/bin/tsc");
      const { status, stdout } = spawnSync(process.execPath, [tsc, "-p", dir], { encoding: "utf8" });
      expect(status).not.toBe(0);
      expect(stdout).toMatch(/Property 'onUserRemoved' is missing in type .* but required in type 'ServerPluginApi'/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
