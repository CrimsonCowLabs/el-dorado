import express, { Router } from "express";
import { actAs } from "../auth.js";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ServerPluginEntry } from "@crimsoncowlabs/el-dorado-plugin-api";
import type { PluginConfigEntry } from "@crimsoncowlabs/el-dorado-plugin-api/loader";
import { pluginSettingName, setPluginEnabled, memorySettingsStore, setSettingsStore } from "../config.js";
import { createAiToolRegistry, executeToolCall } from "../llm/toolRegistry.js";
import type { ToolDef } from "../llm/types.js";
import { actAsUser } from "./actingUser.js";
import { loadServerPlugins, notifyPluginsUserRemoved, pluginDisplayName, resetUserRemovedListeners } from "./loader.js";
import { createMarketDataSourceRegistry } from "./marketDataSources.js";
import { createBrokerRegistry } from "./brokers.js";
import { pluginConnectionStatus, resetPluginConnections, runConnectionCheck } from "./connectionChecks.js";
import { tempDataDir } from "./dataDir.testSupport.js";
import { createIndicatorRegistry } from "../indicators/registry.js";
import { CORE_INDICATORS, registerCoreIndicators } from "../indicators/builtins.js";
import { createChartOverlayRegistry, type ChartOverlayRegistry } from "../chartOverlays/registry.js";
import { registerCoreChartOverlays } from "../chartOverlays/builtins.js";

const BUILTIN: ToolDef = { name: "get_quote", description: "built-in", parameters: { type: "object", properties: {} } };
const builtinRun = async () => ({ builtin: true });

function tool(name: string) {
  return { def: { name, description: name, parameters: { type: "object" as const, properties: {} } }, run: async () => ({ from: name }) };
}

function manifest(id: string, pluginApi: unknown = 2) {
  return { name: id, eldorado: { id, pluginApi }, exports: { "./server": "./server.js" } };
}

/**
 * Builds the loader's injected dependencies from an in-memory table of fake plugin packages,
 * keyed by package name, each with its package.json and its server entry module.
 */
function setup(packages: Record<string, { pkg: unknown; entry?: () => Promise<unknown> }>) {
  const toolRegistry = createAiToolRegistry();
  toolRegistry.register({ def: BUILTIN, run: builtinRun });
  const marketDataSources = createMarketDataSourceRegistry();
  const brokers = createBrokerRegistry();
  const log = vi.fn<(line: string) => void>();
  const importServerEntry = vi.fn(async (name: string) => {
    const entry = packages[name]?.entry;
    if (!entry) throw new Error(`no entry for ${name}`);
    return entry();
  });
  // A plain name is a plugins config entry that starts switched on, as in the config file.
  const load = (entries: Array<string | PluginConfigEntry>) =>
    loadServerPlugins({
      plugins: entries.map((e) => (typeof e === "string" ? { name: e, enabled: true } : e)),
      readPackageJson: (name) => packages[name]?.pkg ?? null,
      importServerEntry,
      toolRegistry,
      marketDataSources,
      brokers,
      dataDir: tempDataDir(),
      log,
    });
  return { toolRegistry, marketDataSources, brokers, log, importServerEntry, load };
}

/** Mounts `router` the way index.ts does (minus the API key, covered in mount.test.ts, so as the first Admin) and GETs `path`. */
async function get(router: Router, path: string): Promise<{ status: number; body: unknown }> {
  const app = express();
  app.use("/api/plugins", actAs(), router);
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`);
    return { status: res.status, body: res.headers.get("content-type")?.includes("json") ? await res.json() : await res.text() };
  } finally {
    server.close();
  }
}

const helloPlugin: ServerPluginEntry = (api) => {
  api.registerAiTool(tool("hello_tool"));
  const router = Router();
  router.get("/hello", (_req, res) => {
    res.json({ hello: api.pluginId, prefix: api.routePrefix });
  });
  api.registerRouter(router);
};

describe("loadServerPlugins", () => {
  it("with no plugins configured, registers nothing, mounts nothing and logs nothing", async () => {
    const { toolRegistry, log, load } = setup({});
    const result = await load([]);
    expect(result).toEqual({ router: null, loaded: [] });
    expect(toolRegistry.definitions()).toEqual([BUILTIN]);
    expect(log).not.toHaveBeenCalled();
  });

  it("registers a plugin's AI tool after the built-ins and mounts its router under /api/plugins/<id>", async () => {
    const { toolRegistry, log, load } = setup({ "@acme/hello": { pkg: manifest("hello"), entry: async () => ({ default: helloPlugin }) } });
    const result = await load(["@acme/hello"]);

    expect(result.loaded.map((p) => p.name)).toEqual(["@acme/hello"]);
    expect(toolRegistry.definitions().map((d) => d.name)).toEqual(["get_quote", "hello_tool"]);
    expect(await toolRegistry.get("hello_tool")!.run({}, { userId: 1 })).toEqual({ from: "hello_tool" });
    expect(log).not.toHaveBeenCalled();

    expect(result.router).not.toBeNull();
    expect(await get(result.router!, "/api/plugins/hello/hello")).toEqual({
      status: 200,
      body: { hello: "hello", prefix: "/api/plugins/hello" },
    });
  });

  it("awaits an async entry", async () => {
    const asyncPlugin: ServerPluginEntry = async (api) => {
      await new Promise((r) => setTimeout(r, 1));
      api.registerAiTool(tool("late_tool"));
    };
    const { toolRegistry, load } = setup({ late: { pkg: manifest("late"), entry: async () => ({ default: asyncPlugin }) } });
    await load(["late"]);
    expect(toolRegistry.get("late_tool")).toBeDefined();
  });

  it("skips a plugin built for pluginApi 1 with exactly one log line, without importing it, and loads the rest", async () => {
    const { toolRegistry, log, importServerEntry, load } = setup({
      legacy: { pkg: manifest("legacy", 1), entry: async () => ({ default: helloPlugin }) },
      ok: { pkg: manifest("ok"), entry: async () => ({ default: (api: any) => api.registerAiTool(tool("ok_tool")) }) },
    });
    const result = await load(["legacy", "ok"]);

    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(
      '[plugins] Skipping plugin "legacy": it targets pluginApi 1.x, but this El Dorado provides pluginApi 2.12.0'
    );
    expect(importServerEntry).not.toHaveBeenCalledWith("legacy");
    expect(result.loaded.map((p) => p.name)).toEqual(["ok"]);
    expect(toolRegistry.get("hello_tool")).toBeUndefined();
    expect(toolRegistry.get("ok_tool")).toBeDefined();
  });

  it("skips a plugin whose entry throws on import, with one log line", async () => {
    const { log, load } = setup({ broken: { pkg: manifest("broken"), entry: async () => { throw new Error("boom\nsecond line"); } } });
    const result = await load(["broken"]);
    expect(result).toEqual({ router: null, loaded: [] });
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toMatch(/^\[plugins\] Skipping plugin "broken": its server entry failed: boom/);
    expect(log.mock.calls[0][0]).not.toContain("\n");
  });

  it("skips a plugin whose register function throws, keeping nothing it registered before the throw", async () => {
    const halfway: ServerPluginEntry = (api) => {
      api.registerAiTool(tool("half_tool"));
      api.registerRouter(Router());
      throw new Error("register blew up");
    };
    const { toolRegistry, log, load } = setup({ half: { pkg: manifest("half"), entry: async () => ({ default: halfway }) } });
    const result = await load(["half"]);
    expect(result).toEqual({ router: null, loaded: [] });
    expect(toolRegistry.get("half_tool")).toBeUndefined();
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toMatch(/"half": its server entry failed: register blew up/);
  });

  it("skips a plugin whose entry has no default export function", async () => {
    const { log, load } = setup({ odd: { pkg: manifest("odd"), entry: async () => ({ default: { not: "a function" } }) } });
    await load(["odd"]);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toMatch(/"odd": .*default export must be a function/);
  });

  it("fails a plugin whose tool name collides with a built-in: the built-in keeps its runner and none of the plugin's registrations land", async () => {
    const clash: ServerPluginEntry = (api) => {
      api.registerAiTool(tool("innocent_tool"));
      api.registerAiTool(tool("get_quote"));
      api.registerRouter(Router());
    };
    const { toolRegistry, log, load } = setup({ clash: { pkg: manifest("clash"), entry: async () => ({ default: clash }) } });
    const result = await load(["clash"]);

    expect(result).toEqual({ router: null, loaded: [] });
    expect(toolRegistry.get("get_quote")!.run).toBe(builtinRun);
    expect(toolRegistry.get("innocent_tool")).toBeUndefined();
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toMatch(/"clash": .*AI tool "get_quote" is already registered/);
  });

  it("fails the second of two plugins registering the same tool name", async () => {
    const { toolRegistry, log, load } = setup({
      a: { pkg: manifest("a"), entry: async () => ({ default: (api: any) => api.registerAiTool(tool("shared")) }) },
      b: { pkg: manifest("b"), entry: async () => ({ default: (api: any) => api.registerAiTool(tool("shared")) }) },
    });
    const result = await load(["a", "b"]);
    expect(result.loaded.map((p) => p.name)).toEqual(["a"]);
    expect(await toolRegistry.get("shared")!.run({}, { userId: 1 })).toEqual({ from: "shared" });
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toMatch(/"b": .*AI tool "shared" is already registered/);
  });

  it("fails a plugin that tries to register two routers", async () => {
    const twice: ServerPluginEntry = (api) => {
      api.registerRouter(Router());
      api.registerRouter(Router());
    };
    const { log, load } = setup({ twice: { pkg: manifest("twice"), entry: async () => ({ default: twice }) } });
    expect((await load(["twice"])).loaded.map((p) => p.name)).toEqual([]);
    expect(log.mock.calls[0][0]).toMatch(/only one router/);
  });

  it("counts a web-only plugin as loaded without importing a server entry", async () => {
    const { importServerEntry, log, load } = setup({
      webby: { pkg: { eldorado: { id: "webby", pluginApi: 2 }, exports: { "./web": "./web.js" } } },
    });
    expect((await load(["webby"])).loaded.map((p) => p.name)).toEqual(["webby"]);
    expect(importServerEntry).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });

  it("gives each plugin's entry a working hostedApiClient scoped to its own plugin id (ADR-0008, eodgooch/OpenTerminal#146)", async () => {
    const seen: unknown[] = [];
    const usesHostedClient: ServerPluginEntry = async (api) => {
      delete process.env.ELDORADO_LICENSE_KEY;
      seen.push(await api.hostedApiClient("https://hosted.example.invalid").get("/thing"));
    };
    const { load } = setup({ licensed: { pkg: manifest("licensed"), entry: async () => ({ default: usesHostedClient }) } });
    const result = await load(["licensed"]);
    expect(result.loaded.map((p) => p.name)).toEqual(["licensed"]);
    // No real licensing decision happens here (ADR-0008: the loader/registry stays generic) --
    // this only proves the real hosted-API client (server/src/plugins/hostedApiClient.ts,
    // tested on its own in hostedApiClient.test.ts) is actually reachable through the api
    // object a plugin's entry is handed, not a stub.
    expect(seen).toEqual([{ ok: false, reason: "missing-key", deprecated: false }]);
  });

  it("reports each loaded plugin's id, its package description and its config default for being switched on", async () => {
    const { load } = setup({
      "@acme/hello": { pkg: { ...manifest("hello"), description: "Says hello." }, entry: async () => ({ default: helloPlugin }) },
      webby: { pkg: { eldorado: { id: "webby", pluginApi: 2 }, exports: { "./web": "./web.js" } } },
    });
    const result = await load(["@acme/hello", { name: "webby", enabled: false }]);
    expect(result.loaded).toEqual([
      { name: "@acme/hello", id: "hello", description: "Says hello.", enabledByDefault: true, settings: [], trades: false },
      { name: "webby", id: "webby", description: "", enabledByDefault: false, settings: [], trades: false },
    ]);
  });
});

// ADR-0010, "Plugins: compiled in, switched on or off at runtime" (eodgooch/OpenTerminal#176): every listed plugin
// is loaded, and each request is gated on its plugin.<id>.enabled Setting.
describe("a switched-off plugin", () => {
  afterEach(() => setSettingsStore(null));

  function memoryStore() {
    const values = new Map<string, string>();
    setSettingsStore(memorySettingsStore(values));
  }

  it("answers 404 on its route and isn't offered to the AI, and switches back on, all without reloading", async () => {
    memoryStore();
    const { toolRegistry, load } = setup({ "@acme/hello": { pkg: manifest("hello"), entry: async () => ({ default: helloPlugin }) } });
    const { router } = await load(["@acme/hello"]);

    setPluginEnabled("hello", false);
    expect((await get(router!, "/api/plugins/hello/hello")).status).toBe(404);
    expect(toolRegistry.definitions().map((d) => d.name)).toEqual(["get_quote"]);
    expect(await executeToolCall(toolRegistry, { name: "hello_tool", arguments: {} }, { userId: 1 })).toEqual({
      ok: false,
      error: 'tool "hello_tool" is switched off',
    });

    setPluginEnabled("hello", true);
    expect((await get(router!, "/api/plugins/hello/hello")).status).toBe(200);
    expect(toolRegistry.definitions().map((d) => d.name)).toEqual(["get_quote", "hello_tool"]);
  });

  it("starts switched off when its config entry says enabled: false, yet is still loaded", async () => {
    const { toolRegistry, load } = setup({ "@acme/hello": { pkg: manifest("hello"), entry: async () => ({ default: helloPlugin }) } });
    const { router, loaded } = await load([{ name: "@acme/hello", enabled: false }]);
    expect(loaded.map((p) => p.name)).toEqual(["@acme/hello"]);
    expect((await get(router!, "/api/plugins/hello/hello")).status).toBe(404);
    expect(toolRegistry.get("hello_tool")).toBeDefined();
    expect(toolRegistry.definitions().map((d) => d.name)).toEqual(["get_quote"]);
  });

  it("doesn't affect another plugin", async () => {
    memoryStore();
    const other: ServerPluginEntry = (api) => {
      const router = Router();
      router.get("/hi", (_req, res) => void res.json({ ok: true }));
      api.registerRouter(router);
    };
    const { load } = setup({
      "@acme/hello": { pkg: manifest("hello"), entry: async () => ({ default: helloPlugin }) },
      other: { pkg: manifest("other"), entry: async () => ({ default: other }) },
    });
    const { router } = await load(["@acme/hello", "other"]);
    setPluginEnabled("hello", false);
    expect((await get(router!, "/api/plugins/other/hi")).status).toBe(200);
  });
});

// Plugin API 1.1.0 (ADR-0010, eodgooch/OpenTerminal#177): a server entry declares Plugin Settings with
// registerSetting and reads them with getSetting, env > stored > default, on every call.
describe("Plugin Settings", () => {
  const values = new Map<string, string>();
  const touchedEnv: string[] = [];
  function setEnv(name: string, value: string) {
    touchedEnv.push(name);
    process.env[name] = value;
  }
  afterEach(() => {
    setSettingsStore(null);
    values.clear();
    for (const name of touchedEnv.splice(0)) delete process.env[name];
  });
  function memoryStore() {
    setSettingsStore(memorySettingsStore(values));
  }

  /** A plugin that declares `settings` and hands back its api, so a test can call getSetting later. */
  function withSettings(settings: unknown[]) {
    let api: Parameters<ServerPluginEntry>[0] | undefined;
    const entry: ServerPluginEntry = (a) => {
      for (const s of settings) a.registerSetting(s as any);
      api = a;
    };
    return { entry: async () => ({ default: entry }), api: () => api! };
  }

  const TOPIC = {
    key: "topic",
    label: "Topic",
    description: "What to talk about.",
    type: "select",
    options: ["any", { value: "risk", label: "Risk" }],
    default: "any",
  };

  it("reports the declared settings on the loaded plugin, with options normalized", async () => {
    memoryStore();
    const p = withSettings([TOPIC, { key: "token", label: "Token", type: "secret" }, { key: "loud", label: "Loud", type: "boolean" }]);
    const { load, log } = setup({ a: { pkg: manifest("a"), entry: p.entry } });
    const { loaded } = await load(["a"]);
    expect(log).not.toHaveBeenCalled();
    expect(loaded[0].settings).toEqual([
      {
        key: "topic",
        label: "Topic",
        description: "What to talk about.",
        type: "select",
        options: [{ value: "any", label: "any" }, { value: "risk", label: "Risk" }],
        default: "any",
        required: false,
        perUser: false,
      },
      { key: "token", label: "Token", description: "", type: "secret", options: [], default: undefined, required: false, perUser: false },
      { key: "loud", label: "Loud", description: "", type: "boolean", options: [], default: "false", required: false, perUser: false },
    ]);
  });

  it("reads env over stored over default, fresh on every call", async () => {
    memoryStore();
    const p = withSettings([TOPIC]);
    const { load } = setup({ a: { pkg: manifest("a"), entry: p.entry } });
    await load(["a"]);
    expect(p.api().getSetting("topic")).toBe("any");
    values.set(pluginSettingName("a", "topic"), "risk");
    expect(p.api().getSetting("topic")).toBe("risk");
    setEnv("ELDORADO_PLUGIN_A_TOPIC", "any");
    expect(p.api().getSetting("topic")).toBe("any");
  });

  it("ignores a select value that isn't one of its options, and a boolean that isn't yes or no", async () => {
    memoryStore();
    const p = withSettings([TOPIC, { key: "loud", label: "Loud", type: "boolean", default: true }]);
    const { load } = setup({ a: { pkg: manifest("a"), entry: p.entry } });
    await load(["a"]);
    values.set("plugin.a.topic", "nonsense");
    setEnv("ELDORADO_PLUGIN_A_LOUD", "maybe");
    expect(p.api().getSetting("topic")).toBe("any");
    expect(p.api().getSetting("loud")).toBe("true");
    setEnv("ELDORADO_PLUGIN_A_LOUD", "off");
    expect(p.api().getSetting("loud")).toBe("false");
  });

  it("keeps two plugins' settings with the same key apart", async () => {
    memoryStore();
    const a = withSettings([{ key: "name", label: "Name", type: "text", default: "A" }]);
    const b = withSettings([{ key: "name", label: "Name", type: "text", default: "B" }]);
    const { load, log } = setup({ a: { pkg: manifest("a"), entry: a.entry }, b: { pkg: manifest("b"), entry: b.entry } });
    await load(["a", "b"]);
    expect(log).not.toHaveBeenCalled();
    expect([a.api().getSetting("name"), b.api().getSetting("name")]).toEqual(["A", "B"]);
    values.set("plugin.a.name", "stored for a");
    setEnv("ELDORADO_PLUGIN_B_NAME", "env for b");
    expect(a.api().getSetting("name")).toBe("stored for a");
    expect(b.api().getSetting("name")).toBe("env for b");
  });

  it("throws for a key the plugin didn't declare", async () => {
    const p = withSettings([TOPIC]);
    const { load } = setup({ a: { pkg: manifest("a"), entry: p.entry } });
    await load(["a"]);
    expect(() => p.api().getSetting("other")).toThrow(/"other" isn't a Setting/);
  });

  it("fails a plugin with a bad definition, with one log line, keeping its other registrations out", async () => {
    const bad: Array<[unknown, RegExp]> = [
      [{ key: "enabled", label: "On", type: "boolean" }, /"enabled" is reserved/],
      [{ key: "Has-Caps", label: "x", type: "text" }, /key must be/],
      [{ key: "x", label: "", type: "text" }, /needs a label/],
      [{ key: "x", label: "x", type: "colour" }, /type must be one of/],
      [{ key: "x", label: "x", type: "select" }, /needs options/],
      [{ key: "x", label: "x", type: "text", options: ["a"] }, /only a select has options/],
      [{ key: "x", label: "x", type: "select", options: ["a"], default: "b" }, /default must be one of its options/],
      [{ key: "x", label: "x", type: "secret", default: "hunter22" }, /a secret can't have a default/],
      [{ key: "x", label: "x", type: "boolean", default: "yes" }, /default must be true or false/],
      [{ key: "x", label: "x", type: "text", default: 3 }, /default must be a string/],
    ];
    for (const [definition, message] of bad) {
      const entry: ServerPluginEntry = (api) => {
        api.registerAiTool(tool("bad_tool"));
        api.registerSetting(definition as any);
      };
      const { load, log, toolRegistry } = setup({ bad: { pkg: manifest("bad"), entry: async () => ({ default: entry }) } });
      expect((await load(["bad"])).loaded).toEqual([]);
      expect(toolRegistry.get("bad_tool")).toBeUndefined();
      expect(log).toHaveBeenCalledTimes(1);
      expect(log.mock.calls[0][0]).toMatch(message);
      expect(log.mock.calls[0][0]).not.toContain("hunter22");
    }
  });

  it("fails a plugin that declares the same key twice", async () => {
    const p = withSettings([TOPIC, TOPIC]);
    const { load, log } = setup({ a: { pkg: manifest("a"), entry: p.entry } });
    expect((await load(["a"])).loaded).toEqual([]);
    expect(log.mock.calls[0][0]).toMatch(/"topic" is declared twice/);
  });

  it("fails a plugin whose setting's env var another plugin already uses", async () => {
    const first = withSettings([{ key: "c", label: "C", type: "text" }]);
    const second = withSettings([{ key: "b_c", label: "BC", type: "text" }]);
    const enabledClash = withSettings([{ key: "b_enabled", label: "x", type: "boolean" }]);
    const { load, log } = setup({
      "a-b": { pkg: manifest("a-b"), entry: first.entry },
      a: { pkg: manifest("a"), entry: second.entry },
      z: { pkg: manifest("a"), entry: enabledClash.entry },
    });
    expect((await load(["a-b", "a"])).loaded.map((p) => p.id)).toEqual(["a-b"]);
    expect(log.mock.calls[0][0]).toMatch(/ELDORADO_PLUGIN_A_B_C is already used by "a-b"/);
    log.mockClear();
    expect((await load(["z", "a-b"])).loaded.map((p) => p.id)).toEqual(["a-b"]);
    expect(log.mock.calls[0][0]).toMatch(/ELDORADO_PLUGIN_A_B_ENABLED is already used by "a-b"/);
  });

  it("refuses a setting registered after the entry has finished", async () => {
    const p = withSettings([]);
    const { load } = setup({ a: { pkg: manifest("a"), entry: p.entry } });
    await load(["a"]);
    expect(() => p.api().registerSetting(TOPIC as any)).toThrow(/while the plugin loads/);
  });

  describe("required (Plugin API 2.4.0, #40)", () => {
    const ENV = { key: "env", label: "Env", type: "select", options: ["sandbox", "production"], default: "sandbox" };
    const LIVE = { key: "live", label: "Live", type: "boolean" };

    it("accepts true and a when naming an earlier select or boolean, and keeps it normalized", async () => {
      const p = withSettings([
        ENV,
        LIVE,
        { key: "name", label: "Name", type: "text", required: true },
        { key: "secret", label: "Secret", type: "secret", required: { when: { setting: "env", is: "production" } } },
        { key: "token", label: "Token", type: "secret", required: { when: { setting: "live", is: ["true"] } } },
        { key: "plain", label: "Plain", type: "text" },
      ]);
      const { load, log } = setup({ a: { pkg: manifest("a"), entry: p.entry } });
      const { loaded } = await load(["a"]);
      expect(log).not.toHaveBeenCalled();
      expect(loaded[0].settings.map((s) => [s.key, s.required])).toEqual([
        ["env", false],
        ["live", false],
        ["name", true],
        ["secret", { when: { setting: "env", is: ["production"] } }],
        ["token", { when: { setting: "live", is: ["true"] } }],
        ["plain", false],
      ]);
    });

    it("fails the plugin, with one clear log line, on a when it can't check", async () => {
      const bad: Array<[unknown[], RegExp]> = [
        [[{ key: "x", label: "x", type: "text", required: "yes" }], /"x"'s required must be true or \{ when/],
        [[{ key: "x", label: "x", type: "text", required: { when: { setting: "env" } } }], /"x"'s required must be true or \{ when/],
        [[{ key: "x", label: "x", type: "text", required: { when: { setting: "env", is: [] } } }], /"x"'s required must be true or \{ when/],
        [[{ key: "x", label: "x", type: "text", required: { when: { setting: "nope", is: "a" } } }], /"x" is required when "nope", which isn't one of the plugin's Settings/],
        [[{ key: "x", label: "x", type: "text", required: { when: { setting: "env", is: "sandbox" } } }, ENV], /"x" is required when "env", which must be declared before it/],
        [[{ key: "x", label: "x", type: "text", required: { when: { setting: "x", is: "a" } } }], /"x" is required when "x", which must be declared before it/],
        [[{ key: "name", label: "n", type: "text" }, { key: "x", label: "x", type: "text", required: { when: { setting: "name", is: "a" } } }], /"x" is required when "name", a text: only a select or a boolean can decide that/],
        [[ENV, { key: "x", label: "x", type: "text", required: { when: { setting: "env", is: ["sandbox", "paper"] } } }], /"x" is required when "env" is "paper", which isn't one of its options/],
        [[LIVE, { key: "x", label: "x", type: "text", required: { when: { setting: "live", is: true } } }], /"x"'s required must be true or \{ when/],
        [[LIVE, { key: "x", label: "x", type: "text", required: { when: { setting: "live", is: "yes" } } }], /"x" is required when "live" is "yes", but a boolean is "true" or "false"/],
      ];
      for (const [settings, message] of bad) {
        const p = withSettings(settings);
        const { load, log } = setup({ a: { pkg: manifest("a"), entry: p.entry } });
        expect((await load(["a"])).loaded).toEqual([]);
        expect(log).toHaveBeenCalledTimes(1);
        expect(log.mock.calls[0][0]).toMatch(message);
      }
    });
  });

  describe("helpUrl (Plugin API 2.4.0, #41)", () => {
    it("keeps an https: helpUrl on the setting, and gives a setting without one none", async () => {
      const p = withSettings([
        { key: "token", label: "Token", type: "secret", helpUrl: "https://example.com/where-tokens-come-from" },
        { key: "plain", label: "Plain", type: "text" },
      ]);
      const { load, log } = setup({ a: { pkg: manifest("a"), entry: p.entry } });
      const { loaded } = await load(["a"]);
      expect(log).not.toHaveBeenCalled();
      expect(loaded[0].settings[0].helpUrl).toBe("https://example.com/where-tokens-come-from");
      expect(loaded[0].settings[1]).not.toHaveProperty("helpUrl");
    });

    it("fails the plugin, with one clear log line, on a helpUrl that isn't an https: URL", async () => {
      for (const helpUrl of ["http://example.com", "javascript:alert(1)", "example.com/help", "", "https://", 42]) {
        const p = withSettings([{ key: "token", label: "Token", type: "secret", helpUrl }]);
        const { load, log } = setup({ a: { pkg: manifest("a"), entry: p.entry } });
        expect((await load(["a"])).loaded).toEqual([]);
        expect(log).toHaveBeenCalledTimes(1);
        expect(log.mock.calls[0][0]).toMatch(/Setting "token"'s helpUrl must be an https: URL/);
      }
    });
  });

  // Plugin API 2.6.0 (#65): a per-user Setting is each User's own, read as the User the core is
  // calling the plugin for.
  describe("per-user", () => {
    const TOKEN = { key: "token", label: "Token", type: "secret", perUser: true };
    const MODE = { key: "mode", label: "Mode", type: "select", options: ["paper", "live"], default: "paper", perUser: true };
    const name = (key: string) => pluginSettingName("a", key);

    it("reads the acting User's value, a named User's, or the first Admin's for the server, and the default with none", async () => {
      memoryStore();
      const store = memorySettingsStore(values);
      store.setForUser(1, name("token"), "ann-token");
      store.setForUser(2, name("token"), "bea-token");
      store.setForUser(2, name("mode"), "live");
      const p = withSettings([TOKEN, MODE]);
      const { load } = setup({ a: { pkg: manifest("a"), entry: p.entry } });
      await load(["a"]);
      const api = p.api();
      expect(api.actingUserId()).toBeUndefined();
      expect(api.getSetting("token")).toBeUndefined();
      expect(api.getSetting("mode")).toBe("paper");
      expect(actAsUser(2, () => [api.actingUserId(), api.getSetting("token"), api.getSetting("mode")])).toEqual([2, "bea-token", "live"]);
      expect(api.getSetting("token", { userId: 1 })).toBe("ann-token");
      expect(api.getSetting("token", { server: true })).toBe("ann-token");
      // It stays with the async work the call starts.
      expect(await actAsUser(2, async () => (await Promise.resolve(), api.getSetting("token")))).toBe("bea-token");
    });

    it("takes its env var as the first Admin's value only", async () => {
      memoryStore();
      memorySettingsStore(values).setForUser(2, name("token"), "bea-token");
      setEnv("ELDORADO_PLUGIN_A_TOKEN", "env-token");
      const p = withSettings([TOKEN]);
      const { load } = setup({ a: { pkg: manifest("a"), entry: p.entry } });
      await load(["a"]);
      expect(p.api().getSetting("token", { userId: 1 })).toBe("env-token");
      expect(p.api().getSetting("token", { userId: 2 })).toBe("bea-token");
      expect(p.api().getSetting("token", { userId: 3 })).toBeUndefined();
    });

    it("gives the first Admin the server-wide value saved before it was per-user, once, never over their own", async () => {
      memoryStore();
      const store = memorySettingsStore(values);
      store.set(name("token"), "owners-token");
      store.set(name("mode"), "live");
      store.setForUser(1, name("mode"), "paper");
      const p = withSettings([TOKEN, MODE]);
      const { load } = setup({ a: { pkg: manifest("a"), entry: p.entry } });
      await load(["a"]);
      expect(store.getForUser(1, name("token"))).toBe("owners-token");
      expect(store.getForUser(1, name("mode"))).toBe("paper");
      expect(store.getForUser(2, name("token"))).toBeUndefined();
      // Cleared by the first Admin, it isn't brought back at the next start.
      store.deleteForUser(1, name("token"));
      await setup({ a: { pkg: manifest("a"), entry: withSettings([TOKEN, MODE]).entry } }).load(["a"]);
      expect(store.getForUser(1, name("token"))).toBeUndefined();
    });

    it("runs a plugin's AI tool for the User whose chat it is, and tells it who", async () => {
      memoryStore();
      memorySettingsStore(values).setForUser(2, name("token"), "bea-token");
      let api: Parameters<ServerPluginEntry>[0] | undefined;
      const entry: ServerPluginEntry = (a) => {
        api = a;
        a.registerSetting(TOKEN as any);
        a.registerAiTool({
          def: { name: "whose_token", description: "", parameters: { type: "object", properties: {} } },
          run: async (_args, context) => ({ context, acting: api!.actingUserId(), token: api!.getSetting("token") }),
        });
      };
      const { load, toolRegistry } = setup({ a: { pkg: manifest("a"), entry: async () => ({ default: entry }) } });
      await load(["a"]);
      expect(await executeToolCall(toolRegistry, { name: "whose_token", arguments: {} }, { userId: 2 })).toEqual({
        context: { userId: 2 },
        acting: 2,
        token: "bea-token",
      });
    });

    it("fails a plugin whose perUser isn't true or false", async () => {
      const p = withSettings([{ ...TOKEN, perUser: "yes" }]);
      const { load, log } = setup({ a: { pkg: manifest("a"), entry: p.entry } });
      expect((await load(["a"])).loaded).toEqual([]);
      expect(log.mock.calls[0][0]).toMatch(/Setting "token"'s perUser must be true or false/);
    });
  });

  describe("managed, saved by the plugin with setSetting (Plugin API 2.8.0, #124)", () => {
    const TOKEN = { key: "token", label: "Token", type: "secret", perUser: true, managed: true };
    const name = (key: string) => pluginSettingName("a", key);
    const loadWith = async (settings: unknown[]) => {
      const p = withSettings(settings);
      const { load, log } = setup({ a: { pkg: manifest("a"), entry: p.entry } });
      const { loaded } = await load(["a"]);
      return { loaded, log, api: p.api() };
    };

    it("saves a per-user one for the acting User, a named one or the first Admin, and clears it with an empty value", async () => {
      memoryStore();
      const store = memorySettingsStore(values);
      const { api, loaded } = await loadWith([TOKEN]);
      expect(loaded[0].settings[0]).toMatchObject({ key: "token", managed: true });
      actAsUser(2, () => api.setSetting("token", "bea-token"));
      api.setSetting("token", "cal-token", { userId: 3 });
      api.setSetting("token", "ann-token", { server: true });
      expect([1, 2, 3].map((id) => store.getForUser(id, name("token")))).toEqual(["ann-token", "bea-token", "cal-token"]);
      expect(api.getSetting("token", { userId: 2 })).toBe("bea-token");
      actAsUser(2, () => api.setSetting("token", ""));
      expect([1, 2, 3].map((id) => store.getForUser(id, name("token")))).toEqual(["ann-token", undefined, "cal-token"]);
    });

    it("saves a server one for the server", async () => {
      memoryStore();
      const { api } = await loadWith([{ key: "cursor", label: "Cursor", type: "text", managed: true }]);
      api.setSetting("cursor", "42");
      expect(api.getSetting("cursor")).toBe("42");
    });

    it("refuses a Setting that isn't managed or declared, a per-user one with no User, a value that doesn't fit, and one set by environment", async () => {
      memoryStore();
      const { api } = await loadWith([TOKEN, { ...TOKEN, key: "typed", managed: false }, { key: "mode", label: "Mode", type: "select", options: ["a"], managed: true }]);
      expect(() => api.setSetting("typed", "x", { userId: 2 })).toThrow(/"typed" isn't declared managed/);
      expect(() => api.setSetting("nope", "x")).toThrow(/"nope" isn't a Setting plugin "a" declared/);
      expect(() => api.setSetting("token", "secret-value")).toThrow(/"token" is each User's own/);
      expect(() => api.setSetting("mode", "secret-value")).toThrow(/^the Setting "mode" can't have that value$/);
      setEnv("ELDORADO_PLUGIN_A_TOKEN", "env-token");
      expect(() => api.setSetting("token", "secret-value", { server: true })).toThrow(/^the Setting "token" is set by environment/);
      api.setSetting("token", "bea-token", { userId: 2 });
      expect(api.getSetting("token", { userId: 2 })).toBe("bea-token");
    });

    it("fails a plugin whose managed isn't true or false", async () => {
      const { loaded, log } = await loadWith([{ ...TOKEN, managed: "yes" }]);
      expect(loaded).toEqual([]);
      expect(log.mock.calls[0][0]).toMatch(/Setting "token"'s managed must be true or false/);
    });
  });
});

describe("a hosted-API client's statusPath (Plugin API 1.1.0, eodgooch/OpenTerminal#180)", () => {
  const BASE = "https://hosted.example.invalid";
  const entryDeclaring = (...statusPaths: unknown[]) => {
    let given: Parameters<ServerPluginEntry>[0] | undefined;
    const entry: ServerPluginEntry = (api) => {
      given = api;
      for (const statusPath of statusPaths) api.hostedApiClient(BASE, { statusPath } as { statusPath: string });
    };
    return { entry: async () => ({ default: entry }), api: () => given! };
  };

  it("is reported on the loaded plugin with its client's base URL; a plugin without one has none", async () => {
    const { load } = setup({
      paid: { pkg: manifest("paid"), entry: entryDeclaring("/status").entry },
      free: { pkg: manifest("free"), entry: entryDeclaring().entry },
    });
    const { loaded } = await load(["paid", "free"]);
    expect(loaded.find((p) => p.id === "paid")?.statusProbe).toEqual({ baseUrl: BASE, statusPath: "/status" });
    expect(loaded.find((p) => p.id === "free")).not.toHaveProperty("statusProbe");
  });

  it("fails a plugin whose statusPath isn't a path, or that declares two", async () => {
    for (const [paths, message] of [
      [["status"], /statusPath must be a path starting with "\/"/],
      [[42], /statusPath must be a path/],
      [["/a", "/b"], /only one statusPath/],
    ] as const) {
      const { load, log } = setup({ a: { pkg: manifest("a"), entry: entryDeclaring(...paths).entry } });
      expect((await load(["a"])).loaded).toEqual([]);
      expect(log.mock.calls[0][0]).toMatch(message);
    }
  });

  it("refuses a statusPath declared after the entry has finished, though a plain client still works", async () => {
    const p = entryDeclaring();
    const { load } = setup({ a: { pkg: manifest("a"), entry: p.entry } });
    await load(["a"]);
    expect(() => p.api().hostedApiClient(BASE, { statusPath: "/status" })).toThrow(/while the plugin loads/);
    expect(() => p.api().hostedApiClient(BASE)).not.toThrow();
  });
});

describe("a connection check (Plugin API 1.2.0, eodgooch/OpenTerminal#204)", () => {
  const check = async () => ({ ok: true as const, message: "connected" });

  it("is kept on the loaded plugin; a plugin without one has none", async () => {
    const { load } = setup({
      checked: { pkg: manifest("checked"), entry: async () => ({ default: ((api) => api.registerConnectionCheck(check)) as ServerPluginEntry }) },
      plain: { pkg: manifest("plain"), entry: async () => ({ default: (() => {}) as ServerPluginEntry }) },
    });
    const { loaded } = await load(["checked", "plain"]);
    expect(loaded.find((p) => p.id === "checked")?.connectionCheck).toBe(check);
    expect(loaded.find((p) => p.id === "plain")).not.toHaveProperty("connectionCheck");
  });

  it("fails a plugin that registers two, or one that isn't a function", async () => {
    for (const [entry, message] of [
      [((api) => {
        api.registerConnectionCheck(check);
        api.registerConnectionCheck(check);
      }) as ServerPluginEntry, /only one connection check/],
      [((api) => api.registerConnectionCheck("nope" as never)) as ServerPluginEntry, /must be a function/],
    ] as const) {
      const { load, log } = setup({ a: { pkg: manifest("a"), entry: async () => ({ default: entry }) } });
      expect((await load(["a"])).loaded).toEqual([]);
      expect(log.mock.calls[0][0]).toMatch(message);
    }
  });

  it("refuses one registered after the entry has finished", async () => {
    let given: Parameters<ServerPluginEntry>[0] | undefined;
    const { load } = setup({ a: { pkg: manifest("a"), entry: async () => ({ default: ((api) => void (given = api)) as ServerPluginEntry }) } });
    await load(["a"]);
    expect(() => given!.registerConnectionCheck(check)).toThrow(/while the plugin loads/);
  });
});

// Plugin API 2.2.0 (#33): a plugin with a connection check reports its connection by itself,
// at any time after it has loaded, and the report replaces the check's last answer.
describe("a reported connection status (Plugin API 2.2.0, #33)", () => {
  const check = async () => ({ ok: true as const, message: "checked fine" });

  beforeEach(() => {
    resetPluginConnections();
    const values = new Map<string, string>();
    setSettingsStore(memorySettingsStore(values));
  });
  afterEach(() => setSettingsStore(null));

  /** Loads one plugin "a" and hands back the API its entry was given, kept for later calls. */
  async function loadKeeping(entry: ServerPluginEntry = (api) => api.registerConnectionCheck(check), enabled = true) {
    let given: Parameters<ServerPluginEntry>[0] | undefined;
    const { load, log } = setup({
      a: {
        pkg: manifest("a"),
        entry: async () => ({
          default: (async (api) => {
            given = api;
            await entry(api);
          }) as ServerPluginEntry,
        }),
      },
    });
    const { loaded } = await load([{ name: "a", enabled }]);
    return { api: given!, plugin: loaded[0], log };
  }

  it("shows a failed report with its message and when it was reported, and a later ok as connected", async () => {
    const { api } = await loadKeeping();
    api.reportConnectionStatus({ ok: false, message: "Order Environment locked." });
    expect(pluginConnectionStatus("a")).toEqual({ state: "failed", message: "Order Environment locked.", checkedAt: expect.any(String) });
    expect(Date.parse((pluginConnectionStatus("a") as { checkedAt: string }).checkedAt)).not.toBeNaN();

    api.reportConnectionStatus({ ok: true, message: "Unlocked." });
    expect(pluginConnectionStatus("a")).toMatchObject({ state: "ok", message: "Unlocked." });
    api.reportConnectionStatus({ ok: true });
    expect(pluginConnectionStatus("a")).toMatchObject({ state: "ok", message: "Connected." });
  });

  it("is the User's it names, or the first Admin's for the server, for a plugin with a per-user Setting (Plugin API 2.10.0, #127)", async () => {
    const { api } = await loadKeeping((given) => {
      given.registerSetting({ key: "token", label: "Token", type: "secret", perUser: true });
      given.registerConnectionCheck(check);
    });
    actAsUser(2, () => api.reportConnectionStatus({ ok: false, message: "Refused." }, { server: true }));
    expect(pluginConnectionStatus("a", 1)).toMatchObject({ state: "failed", message: "Refused." });
    expect(pluginConnectionStatus("a", 2)).toEqual({ state: "not-checked" });
    api.reportConnectionStatus({ ok: true }, { userId: 2 });
    expect(pluginConnectionStatus("a", 2)).toMatchObject({ state: "ok" });
    expect(pluginConnectionStatus("a")).toEqual({ state: "not-checked" });
  });

  it("is overwritten by the next Check", async () => {
    const { api, plugin } = await loadKeeping();
    api.reportConnectionStatus({ ok: false, message: "Locked." });
    await runConnectionCheck("a", plugin.connectionCheck!);
    expect(pluginConnectionStatus("a")).toMatchObject({ state: "ok", message: "checked fine" });
  });

  it("wins over the answer of a Check that was already running when it was made, being newer", async () => {
    const { api } = await loadKeeping();
    let answer!: (r: { ok: true; message: string }) => void;
    const running = runConnectionCheck("a", () => new Promise((r) => (answer = r)));
    api.reportConnectionStatus({ ok: false, message: "Locked meanwhile." });
    answer({ ok: true, message: "checked fine" });
    expect(await running).toMatchObject({ state: "failed", message: "Locked meanwhile." });
    expect(pluginConnectionStatus("a")).toMatchObject({ state: "failed", message: "Locked meanwhile." });
  });

  it("is ignored while the plugin is switched off", async () => {
    const { api } = await loadKeeping(undefined, false);
    api.reportConnectionStatus({ ok: false, message: "Locked." });
    expect(pluginConnectionStatus("a")).toEqual({ state: "not-checked" });

    setPluginEnabled("a", true);
    api.reportConnectionStatus({ ok: false, message: "Locked." });
    expect(pluginConnectionStatus("a")).toMatchObject({ state: "failed" });
    setPluginEnabled("a", false);
    api.reportConnectionStatus({ ok: true });
    expect(pluginConnectionStatus("a")).toMatchObject({ state: "failed" });
  });

  it("is ignored from a plugin with no connection check, and logged once", async () => {
    const { api, log } = await loadKeeping(() => {});
    api.reportConnectionStatus({ ok: false, message: "Locked." });
    api.reportConnectionStatus({ ok: false, message: "Locked." });
    expect(pluginConnectionStatus("a")).toEqual({ state: "not-checked" });
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toMatch(/"a".*no connection check/);
  });

  it("ignores a malformed report, keeping what is shown, and logs it once", async () => {
    const { api, log } = await loadKeeping();
    api.reportConnectionStatus({ ok: false, message: "Locked." });
    for (const bad of [undefined, null, {}, { ok: "no" }, { ok: false }, { ok: false, message: "" }, { ok: true, message: 3 }]) {
      api.reportConnectionStatus(bad as never);
    }
    expect(pluginConnectionStatus("a")).toMatchObject({ state: "failed", message: "Locked." });
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toMatch(/"a".*malformed connection status/);
  });

  it("is ignored while the entry is still loading, and from a plugin that failed to load", async () => {
    const { api, plugin } = await loadKeeping((api) => {
      api.registerConnectionCheck(check);
      api.reportConnectionStatus({ ok: false, message: "too early" });
      throw new Error("boom");
    });
    expect(plugin).toBeUndefined();
    api.reportConnectionStatus({ ok: false, message: "too late" });
    expect(pluginConnectionStatus("a")).toEqual({ state: "not-checked" });
  });
});

// Plugin API 1.2.0 (ADR-0011, eodgooch/OpenTerminal#193): a server entry registers a Market Data Source naming the
// data kinds it serves: quotes (eodgooch/OpenTerminal#193), Price Bars and option chains (eodgooch/OpenTerminal#194).
describe("a Market Data Source", () => {
  afterEach(() => setSettingsStore(null));

  const quotes = async (symbols: readonly string[]) => symbols.map((symbol) => ({ symbol, price: 1 }));
  /** Every source has option chains (Plugin API 2.12.0, #189); this one serves none. */
  const optionChains = async () => null;
  const registering =
    (source: unknown): ServerPluginEntry =>
    (api) =>
      api.registerMarketDataSource(source as never);

  it("is offered for quotes, in plugins config order, under the plugin's id", async () => {
    const { marketDataSources, log, load } = setup({
      a: { pkg: manifest("a"), entry: async () => ({ default: registering({ quotes, optionChains }) }) },
      b: { pkg: manifest("b"), entry: async () => ({ default: registering({ quotes, optionChains }) }) },
    });
    await load(["b", "a"]);
    expect(log).not.toHaveBeenCalled();
    expect(marketDataSources.quoteSources().map((s) => s.name)).toEqual(["plugin:b", "plugin:a"]);
  });

  it("is offered for Price Bars and option chains by a source that names them, and only for those", async () => {
    const priceBars = async () => [{ time: 1, open: 1, high: 1, low: 1, close: 1 }];
    const { marketDataSources, log, load } = setup({
      bars: { pkg: manifest("bars"), entry: async () => ({ default: registering({ priceBars, optionChains }) }) },
      chains: { pkg: manifest("chains"), entry: async () => ({ default: registering({ optionChains }) }) },
      all: { pkg: manifest("all"), entry: async () => ({ default: registering({ quotes, priceBars, optionChains }) }) },
    });
    await load(["bars", "chains", "all"]);
    expect(log).not.toHaveBeenCalled();
    expect(marketDataSources.quoteSources().map((s) => s.name)).toEqual(["plugin:all"]);
    expect(marketDataSources.priceBarSources().map((s) => s.name)).toEqual(["plugin:bars", "plugin:all"]);
    // Every source has option chains (Plugin API 2.12.0, #189), so every one is offered for them.
    expect(marketDataSources.optionChainSources().map((s) => s.name)).toEqual(["plugin:bars", "plugin:chains", "plugin:all"]);
  });

  it("carries the Market Sessions a Price Bar source declares, core when it declares none (Plugin API 1.3.0, eodgooch/OpenTerminal#215)", async () => {
    const priceBars = async () => [];
    const { marketDataSources, log, load } = setup({
      ext: { pkg: manifest("ext"), entry: async () => ({ default: registering({ priceBars, priceBarSessions: "all", optionChains }) }) },
      core: { pkg: manifest("core"), entry: async () => ({ default: registering({ priceBars, optionChains }) }) },
    });
    await load(["ext", "core"]);
    expect(log).not.toHaveBeenCalled();
    expect(marketDataSources.priceBarSources().map((s) => [s.name, s.sessions])).toEqual([
      ["plugin:ext", "all"],
      ["plugin:core", "core"],
    ]);
  });

  it("drops out while its plugin is switched off, and comes back on, with no reload", async () => {
    const values = new Map<string, string>();
    setSettingsStore(memorySettingsStore(values));
    const { marketDataSources, load } = setup({ a: { pkg: manifest("a"), entry: async () => ({ default: registering({ quotes, priceBars: async () => [], optionChains }) }) } });
    await load(["a"]);
    setPluginEnabled("a", false);
    expect(marketDataSources.quoteSources()).toEqual([]);
    expect(marketDataSources.priceBarSources()).toEqual([]);
    setPluginEnabled("a", true);
    expect(marketDataSources.quoteSources().map((s) => s.name)).toEqual(["plugin:a"]);
  });

  it.each([
    [
      { news: async () => [] },
      /Market Data Source names "news", a kind this build of El Dorado doesn't route \(it routes: quotes, priceBars, optionChains\)/,
    ],
    [{ quotes, fundamentals: async () => [] }, /names "fundamentals", a kind this build of El Dorado doesn't route/],
    [{}, /Market Data Source has no "optionChains", which every source must have: one that serves no chains answers null/],
    [{ quotes }, /Market Data Source has no "optionChains", which every source must have/],
    [{ optionChains: {} }, /Market Data Source's "optionChains" must be a function/],
    [{ quotes: "yes", optionChains }, /Market Data Source's "quotes" must be a function/],
    [null, /Market Data Source must be an object/],
    [
      { priceBars: async () => [], priceBarSessions: "extended", optionChains },
      /Market Data Source's "priceBarSessions" must be "core" or "all"/,
    ],
  ])("refuses %o with one log line, keeping the plugin's other registrations out", async (source, message) => {
    const entry: ServerPluginEntry = (api) => {
      api.registerAiTool(tool("bad_source_tool"));
      api.registerMarketDataSource(source as never);
    };
    const { toolRegistry, marketDataSources, log, load } = setup({ bad: { pkg: manifest("bad"), entry: async () => ({ default: entry }) } });
    const { loaded } = await load(["bad"]);
    expect(loaded).toEqual([]);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toMatch(/^\[plugins\] Skipping plugin "bad": its server entry failed: /);
    expect(log.mock.calls[0][0]).toMatch(message);
    expect(toolRegistry.get("bad_source_tool")).toBeUndefined();
    expect(marketDataSources.quoteSources()).toEqual([]);
  });

  it("accepts a class instance's method, and a routed kind left undefined", async () => {
    class Feed {
      price = 7;
      async quotes(symbols: readonly string[]) {
        return symbols.map((symbol) => ({ symbol, price: this.price }));
      }
      async optionChains() {
        return null;
      }
    }
    const { marketDataSources, log, load } = setup({
      cls: { pkg: manifest("cls"), entry: async () => ({ default: registering(new Feed()) }) },
      undef: { pkg: manifest("undef"), entry: async () => ({ default: registering({ quotes, priceBars: undefined, optionChains }) }) },
    });
    await load(["cls", "undef"]);
    expect(log).not.toHaveBeenCalled();
    const [cls] = marketDataSources.quoteSources();
    expect(cls.name).toBe("plugin:cls");
    expect(await cls.quotes(["X"])).toEqual([{ symbol: "X", price: 7 }]);
  });

  it("keeps a failed plugin's source out", async () => {
    const entry: ServerPluginEntry = (api) => {
      api.registerMarketDataSource({ quotes, optionChains });
      throw new Error("then blew up");
    };
    const { marketDataSources, load } = setup({ half: { pkg: manifest("half"), entry: async () => ({ default: entry }) } });
    await load(["half"]);
    expect(marketDataSources.quoteSources()).toEqual([]);
  });

  it("fails a plugin that registers two, or registers one after its entry has finished", async () => {
    const twice: ServerPluginEntry = (api) => {
      api.registerMarketDataSource({ quotes, optionChains });
      api.registerMarketDataSource({ quotes, optionChains });
    };
    const first = setup({ twice: { pkg: manifest("twice"), entry: async () => ({ default: twice }) } });
    expect((await first.load(["twice"])).loaded).toEqual([]);
    expect(first.log.mock.calls[0][0]).toMatch(/only one Market Data Source/);

    let given: Parameters<ServerPluginEntry>[0] | undefined;
    const late = setup({ late: { pkg: manifest("late"), entry: async () => ({ default: (api: Parameters<ServerPluginEntry>[0]) => void (given = api) }) } });
    await late.load(["late"]);
    expect(() => given!.registerMarketDataSource({ quotes, optionChains })).toThrow(/while the plugin loads/);
    expect(late.marketDataSources.quoteSources()).toEqual([]);
  });
});

// Plugin API 1.2.0 (ADR-0011, eodgooch/OpenTerminal#196): a server entry registers a Broker, under its plugin's id.
describe("a Broker", () => {
  afterEach(() => setSettingsStore(null));

  const limits = { maxLegs: 4, instrumentTypes: ["EQUITY", "OPTION"], orderTypes: ["market", "limit"], timeInForce: ["day", "gtc"] };
  const refuse = async (): Promise<never> => {
    throw new Error("not here");
  };
  const broker = (overrides: Record<string, unknown> = {}) => ({
    name: "Test broker",
    limits,
    accounts: async () => [{ id: "A1", name: "Margin" }],
    balances: async () => ({ cash: 1 }),
    positions: async () => [],
    fills: async () => [],
    orders: async () => [],
    previewOrder: async () => ({ warnings: [] }),
    placeOrder: refuse,
    replaceOrder: refuse,
    cancelOrder: refuse,
    ...overrides,
  });
  const registering =
    (b: unknown): ServerPluginEntry =>
    (api) =>
      api.registerBroker(b as never);

  it("is listed under its plugin's id with its name and limits, and answers through the core", async () => {
    const { brokers, log, load } = setup({ paper: { pkg: manifest("paper"), entry: async () => ({ default: registering(broker()) }) } });
    await load(["paper"]);
    expect(log).not.toHaveBeenCalled();
    expect(brokers.list()).toEqual([{ id: "paper", name: "Test broker", enabled: true, limits }]);
    expect(await brokers.get("paper", 1)!.accounts()).toEqual([{ id: "A1", name: "Margin" }]);
    expect(brokers.get("nope", 1)).toBeUndefined();
  });

  it("isn't reachable while its plugin is switched off, and is again once it's on, with no reload", async () => {
    const values = new Map<string, string>();
    setSettingsStore(memorySettingsStore(values));
    const { brokers, load } = setup({ paper: { pkg: manifest("paper"), entry: async () => ({ default: registering(broker()) }) } });
    await load(["paper"]);
    setPluginEnabled("paper", false);
    expect(brokers.get("paper", 1)).toBeUndefined();
    expect(brokers.list()).toMatchObject([{ id: "paper", enabled: false }]);
    setPluginEnabled("paper", true);
    expect(brokers.get("paper", 1)).toBeDefined();
  });

  it("accepts a class instance, keeping its methods bound", async () => {
    class Paper {
      name = "Class broker";
      limits = { maxLegs: 1, instrumentTypes: ["EQUITY"], orderTypes: ["market"], timeInForce: ["day"] };
      accountList = [{ id: "C", name: "Cash" }];
      async accounts() {
        return this.accountList;
      }
      async balances() {
        return { cash: 0 };
      }
      async positions() {
        return [];
      }
      async fills() {
        return [];
      }
      async orders() {
        return [];
      }
      async previewOrder() {
        return { warnings: [] };
      }
      placeOrder = refuse;
      replaceOrder = refuse;
      cancelOrder = refuse;
    }
    const { brokers, log, load } = setup({ cls: { pkg: manifest("cls"), entry: async () => ({ default: registering(new Paper()) }) } });
    await load(["cls"]);
    expect(log).not.toHaveBeenCalled();
    expect(await brokers.get("cls", 1)!.accounts()).toEqual([{ id: "C", name: "Cash" }]);
  });

  it("keeps an optional stream of live fills, bound to the plugin's object, and leaves it out when there's none", async () => {
    const stream = {
      listener: null as ((fill: unknown) => void) | null,
      subscribeFills(_accountId: string, onFill: (fill: unknown) => void) {
        this.listener = onFill;
        return () => void (this.listener = null);
      },
    };
    const { brokers, log, load } = setup({
      live: { pkg: manifest("live"), entry: async () => ({ default: registering(Object.assign(stream, broker())) }) },
      plain: { pkg: manifest("plain"), entry: async () => ({ default: registering(broker()) }) },
    });
    await load(["live", "plain"]);
    expect(log).not.toHaveBeenCalled();
    const stop = brokers.get("live", 1)!.subscribeFills!("A1", () => undefined);
    expect(stream.listener).not.toBeNull();
    stop();
    expect(stream.listener).toBeNull();
    expect(brokers.get("plain", 1)!.subscribeFills).toBeUndefined();
  });

  const withLimits = (l: Record<string, unknown>) => broker({ limits: { ...limits, ...l } });

  it("keeps the session sets a Broker declares (Plugin API 1.4.0, ADR-0013), each in trading-day order, and leaves them out when it declares none", async () => {
    const { brokers, log, load } = setup({
      ext: { pkg: manifest("ext"), entry: async () => ({ default: registering(withLimits({ sessions: [["core"], ["late", "core", "early"], ["overnight", "early", "core", "late"]] })) }) },
      plain: { pkg: manifest("plain"), entry: async () => ({ default: registering(broker()) }) },
    });
    await load(["ext", "plain"]);
    expect(log).not.toHaveBeenCalled();
    const [ext, plain] = brokers.list();
    expect(ext.limits.sessions).toEqual([["core"], ["early", "core", "late"], ["overnight", "early", "core", "late"]]);
    expect(plain.limits.sessions).toBeUndefined();
  });

  it("takes a Broker that declares no order types: it takes no orders (Plugin API 2.9.0, #125)", async () => {
    const { brokers, log, load } = setup({ view: { pkg: manifest("view"), entry: async () => ({ default: registering(withLimits({ orderTypes: [] })) }) } });
    await load(["view"]);
    expect(log).not.toHaveBeenCalled();
    expect(brokers.list()[0].limits.orderTypes).toEqual([]);
  });

  it("keeps a Broker's word that it can't replace an order (Plugin API 2.11.0, #130)", async () => {
    const { brokers, load } = setup({ fixed: { pkg: manifest("fixed"), entry: async () => ({ default: registering(withLimits({ replace: false })) }) } });
    await load(["fixed"]);
    expect(brokers.list()[0].limits.replace).toBe(false);
  });

  it.each([
    [broker({ subscribeFills: "yes" }), /its Broker's "subscribeFills" must be a function when given/],
    [null, /a Broker must be an object/],
    [broker({ name: "" }), /a Broker needs a name/],
    [broker({ cancelOrder: undefined }), /its Broker's "cancelOrder" must be a function/],
    [broker({ previewOrder: "soon" }), /its Broker's "previewOrder" must be a function/],
    [broker({ limits: undefined }), /its Broker must declare its limits/],
    [withLimits({ maxLegs: 5 }), /maxLegs must be a whole number from 1 to 4/],
    [withLimits({ maxLegs: 0 }), /maxLegs must be a whole number from 1 to 4/],
    [withLimits({ maxLegs: 1.5 }), /maxLegs must be a whole number from 1 to 4/],
    [withLimits({ instrumentTypes: ["FUTURE"] }), /instrumentTypes must list some of EQUITY, OPTION/],
    [withLimits({ instrumentTypes: [] }), /instrumentTypes must list some of EQUITY, OPTION/],
    [withLimits({ orderTypes: ["iceberg"] }), /orderTypes must list some of market, limit, stop, stop_limit/],
    [withLimits({ timeInForce: ["ioc"] }), /timeInForce must list some of day, gtc/],
    [withLimits({ replace: "no" }), /limits.replace must be true or false/],
    [withLimits({ sessions: [] }), /limits.sessions must list session sets, one of them \["core"\]/],
    [withLimits({ sessions: "all" }), /limits.sessions must list session sets/],
    [withLimits({ sessions: [["early", "core", "late"]] }), /limits.sessions must list session sets, one of them \["core"\]/],
    [withLimits({ sessions: [["core"], ["core", "afterhours"]] }), /each of its Broker's limits.sessions must list some of overnight, early, core, late/],
    [withLimits({ sessions: [["core"], []] }), /each of its Broker's limits.sessions must list some of/],
    [withLimits({ sessions: [["core"], ["late", "core", "late"]] }), /each of its Broker's limits.sessions must list some of/],
    [withLimits({ sessions: [["core"], ["core", "late"], ["late", "core"]] }), /limits.sessions lists the same set twice/],
  ])("refuses %o with one log line, keeping the plugin's other registrations out", async (b, message) => {
    const entry: ServerPluginEntry = (api) => {
      api.registerAiTool(tool("bad_broker_tool"));
      api.registerBroker(b as never);
    };
    const { toolRegistry, brokers, log, load } = setup({ bad: { pkg: manifest("bad"), entry: async () => ({ default: entry }) } });
    const { loaded } = await load(["bad"]);
    expect(loaded).toEqual([]);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toMatch(/^\[plugins\] Skipping plugin "bad": its server entry failed: /);
    expect(log.mock.calls[0][0]).toMatch(message);
    expect(toolRegistry.get("bad_broker_tool")).toBeUndefined();
    expect(brokers.list()).toEqual([]);
  });

  it("fails a plugin that registers two, or one after its entry has finished, and keeps a failed plugin's out", async () => {
    const twice: ServerPluginEntry = (api) => {
      api.registerBroker(broker() as never);
      api.registerBroker(broker() as never);
    };
    const first = setup({ twice: { pkg: manifest("twice"), entry: async () => ({ default: twice }) } });
    expect((await first.load(["twice"])).loaded).toEqual([]);
    expect(first.log.mock.calls[0][0]).toMatch(/only one Broker/);
    expect(first.brokers.list()).toEqual([]);

    let given: Parameters<ServerPluginEntry>[0] | undefined;
    const late = setup({ late: { pkg: manifest("late"), entry: async () => ({ default: (api: Parameters<ServerPluginEntry>[0]) => void (given = api) }) } });
    await late.load(["late"]);
    expect(() => given!.registerBroker(broker() as never)).toThrow(/while the plugin loads/);
    expect(late.brokers.list()).toEqual([]);
  });
});

// Plugin API 2.4.0 (#42): a plugin declares its setup steps once while its entry runs; the
// loader checks what they name once the entry has run.
describe("setup steps (Plugin API 2.4.0, #42)", () => {
  const check = async () => ({ ok: true as const, message: "connected" });
  const TOKEN = { key: "token", label: "Token", type: "secret" as const };
  const STEPS = [
    { text: "Make an account.", url: "https://example.com/sign-up" },
    { text: "Paste your token.", settings: ["token"] },
    { text: "Press Check.", connected: true as const },
  ];
  const loadOne = async (entry: ServerPluginEntry) => {
    const { load, log } = setup({ a: { pkg: manifest("a"), entry: async () => ({ default: entry }) } });
    return { loaded: (await load(["a"])).loaded, log };
  };

  it("keeps a plugin's steps, even ones naming a Setting registered after them; a plugin without any has none", async () => {
    const { loaded, log } = await loadOne((api) => {
      api.registerSetupSteps(STEPS);
      api.registerSetting(TOKEN);
      api.registerConnectionCheck(check);
    });
    expect(log).not.toHaveBeenCalled();
    expect(loaded[0].setupSteps).toEqual([
      { text: "Make an account.", url: "https://example.com/sign-up", kind: "info" },
      { text: "Paste your token.", kind: "settings", settings: ["token"] },
      { text: "Press Check.", kind: "connected" },
    ]);
    expect((await loadOne(() => {})).loaded[0]).not.toHaveProperty("setupSteps");
  });

  it("fails the plugin, with one clear log line, on each step it can't check", async () => {
    for (const [entry, message] of [
      [
        (api) => {
          api.registerSetting(TOKEN);
          api.registerSetupSteps([{ text: "One." }]);
          api.registerSetupSteps([{ text: "Two." }]);
        },
        /its setup steps only once/,
      ],
      [(api) => api.registerSetupSteps([{ text: "Go.", settings: ["token"], connected: true } as never]), /setup step 1 has both settings and connected/],
      [(api) => api.registerSetupSteps([{ text: "Paste.", settings: ["nope"] }]), /setup step 1 names "nope", which isn't one of the plugin's Settings/],
      [(api) => api.registerSetupSteps([{ text: "Check.", connected: true }]), /setup step 1 is done when connected, but the plugin registered no connection check/],
      [(api) => api.registerSetupSteps([{ text: "Go.", url: "http://example.com" }]), /setup step 1's url must be an https: URL/],
      [(api) => api.registerSetupSteps([{ text: "  " }]), /setup step 1 needs its text/],
      [(api) => api.registerSetupSteps([{ text: "Go.", action: { label: "Go", path: "/go" } }]), /setup step 1 has an action, but the plugin registered no router/],
      [(api) => api.registerSetupSteps([{ text: "Go.", action: { label: " ", path: "/go" } }]), /setup step 1's action needs a label/],
      ...["go", "//evil.example", "/../other", "/go?x=1", "/"].map((path) => [
        (api: Parameters<ServerPluginEntry>[0]) => api.registerSetupSteps([{ text: "Go.", action: { label: "Go", path } }]),
        /setup step 1's action needs a path on the plugin's own router/,
      ]),
    ] as Array<[ServerPluginEntry, RegExp]>) {
      const { loaded, log } = await loadOne(entry);
      expect(loaded).toEqual([]);
      expect(log).toHaveBeenCalledTimes(1);
      expect(log.mock.calls[0][0]).toMatch(/Skipping plugin "a": its server entry failed/);
      expect(log.mock.calls[0][0]).toMatch(message);
    }
  });

  it("keeps a step's action, a button on one of the plugin's own routes (Plugin API 2.8.0, #124)", async () => {
    const { loaded, log } = await loadOne((api) => {
      api.registerSetupSteps([{ text: "Sign in.", action: { label: " Sign in with Acme ", path: "/sign-in" } }]);
      api.registerRouter((_req, _res, next) => next());
    });
    expect(log).not.toHaveBeenCalled();
    expect(loaded[0].setupSteps).toEqual([{ text: "Sign in.", action: { label: "Sign in with Acme", path: "/sign-in" }, kind: "info" }]);
  });

  it("refuses steps registered after the entry has finished", async () => {
    let given: Parameters<ServerPluginEntry>[0] | undefined;
    await loadOne((api) => void (given = api));
    expect(() => given!.registerSetupSteps([{ text: "Late." }])).toThrow(/while the plugin loads/);
  });
});

// Plugin API 2.7.0 (#67): a plugin asks to be told when an Admin deletes a User, so it can close
// what it kept for them; the core also forgets every plugin's connection answer for them.
describe("onUserRemoved", () => {
  afterEach(() => {
    resetUserRemovedListeners();
    resetPluginConnections();
  });

  it("tells each plugin that asked, skipping one that throws, and forgets the User's connection answers", async () => {
    const told: string[] = [];
    const { load, log } = setup({
      a: { pkg: manifest("a"), entry: async () => ({ default: ((api) => api.onUserRemoved((id) => told.push(`a:${id}`))) as ServerPluginEntry }) },
      b: {
        pkg: manifest("b"),
        entry: async () => ({
          default: ((api) =>
            api.onUserRemoved(() => {
              throw new Error("boom");
            })) as ServerPluginEntry,
        }),
      },
      c: { pkg: manifest("c"), entry: async () => ({ default: ((api) => api.onUserRemoved((id) => told.push(`c:${id}`))) as ServerPluginEntry }) },
    });
    await load(["a", "b", "c"]);
    await runConnectionCheck("a", async () => ({ ok: true }), { userId: 2 });
    await runConnectionCheck("a", async () => ({ ok: true }), { userId: 3 });

    const logged: string[] = [];
    notifyPluginsUserRemoved(2, (line) => logged.push(line));

    expect(told).toEqual(["a:2", "c:2"]);
    expect(logged).toEqual(['[plugins] Plugin "b" failed while a User was removed: boom']);
    expect(pluginConnectionStatus("a", 2)).toEqual({ state: "not-checked" });
    expect(pluginConnectionStatus("a", 3).state).toBe("ok");
    expect(log).not.toHaveBeenCalled();
  });

  it("must be called while the plugin loads", async () => {
    let later: (() => void) | undefined;
    const { load } = setup({
      late: {
        pkg: manifest("late"),
        entry: async () => ({ default: ((api) => void (later = () => api.onUserRemoved(() => {}))) as ServerPluginEntry }),
      },
    });
    await load(["late"]);
    expect(later).toThrow(/while the plugin loads/);
  });
});

// Plugin API 2.12.0 (#162): a plugin's Indicators join the core's in the Indicator registry.
describe("pluginDisplayName (#180)", () => {
  it("names a Plugin as the Plugins page does: its package name without the scope and the el-dorado-plugin- prefix", () => {
    expect(pluginDisplayName("@crimsoncowlabs/el-dorado-plugin-tastytrade")).toBe("tastytrade");
    expect(pluginDisplayName("el-dorado-plugin-paper-broker")).toBe("paper-broker");
    expect(pluginDisplayName("@acme/charts")).toBe("charts");
    expect(pluginDisplayName("ex")).toBe("ex");
  });
});

describe("registerIndicator", () => {
  const momentum = {
    id: "momentum",
    name: "Momentum",
    placement: "pane" as const,
    parameters: [{ key: "length", label: "Length", type: "integer" as const, default: 10, min: 1 }],
    outputs: [{ key: "value", label: "Momentum", color: "#4fc3f7" }],
    lookback: (p: Readonly<Record<string, number>>) => p.length,
    calculate: ({ bars }: { bars: readonly { close: number }[] }) => ({ value: bars.map((b) => b.close) }),
  };
  const withIndicators =
    (...definitions: unknown[]): ServerPluginEntry =>
    (api) => {
      api.registerAiTool(tool(`${api.pluginId}_tool`));
      for (const d of definitions) api.registerIndicator(d as never);
    };

  afterEach(() => setSettingsStore(null));

  it("adds each one as <plugin id>:<id>, after the core's, listed only while the plugin is on", async () => {
    setSettingsStore(memorySettingsStore(new Map()));
    const indicators = createIndicatorRegistry();
    registerCoreIndicators(indicators);
    const log = vi.fn<(line: string) => void>();
    await loadServerPlugins({
      plugins: [{ name: "ex", enabled: true }],
      readPackageJson: () => manifest("ex"),
      importServerEntry: async () => ({ default: withIndicators(momentum) }),
      toolRegistry: createAiToolRegistry(),
      marketDataSources: createMarketDataSourceRegistry(),
      brokers: createBrokerRegistry(),
      indicators,
      dataDir: tempDataDir(),
      log,
    });
    expect(log).not.toHaveBeenCalled();
    expect(indicators.list().map((i) => i.key)).toEqual([...CORE_INDICATORS.map((d) => d.id), "ex:momentum"]);
    expect(indicators.get("ex:momentum")).toMatchObject({ pluginId: "ex", pluginName: "ex", definition: { name: "Momentum", placement: "pane" } });

    setPluginEnabled("ex", false);
    expect(indicators.list().map((i) => i.key)).not.toContain("ex:momentum");
    expect(indicators.get("ex:momentum")).toBeUndefined();
    setPluginEnabled("ex", true);
    expect(indicators.get("ex:momentum")).toBeDefined();
  });

  it.each([
    [{ ...momentum, id: "Bad Id" }, /an Indicator's id must be lower-case letters, digits and dashes/],
    [{ ...momentum, placement: "overlay" }, /the Indicator "momentum"'s placement must be one of price, pane/],
    [{ ...momentum, outputs: [] }, /the Indicator "momentum" needs at least one output/],
    [{ ...momentum, outputs: [{ key: "v", label: "V", color: "blue" }] }, /the output "v"'s color must be #rrggbb/],
    [{ ...momentum, parameters: [{ key: "length", label: "Length", type: "integer", default: 2.5 }] }, /"length"'s default must be a whole number/],
    [{ ...momentum, parameters: [{ key: "n", label: "N", type: "integer", default: 0, min: 1 }] }, /"n"'s default must be within its min and max/],
    [{ ...momentum, calculate: "close - close[10]" }, /calculate must be a function/],
    [{ ...momentum, lookback: () => -1 }, /lookback must answer a whole number of 0 or more/],
  ])("fails only the plugin whose Indicator is %o, with one log line saying why", async (definition, message) => {
    const indicators = createIndicatorRegistry();
    const log = vi.fn<(line: string) => void>();
    const toolRegistry = createAiToolRegistry();
    const { loaded } = await loadServerPlugins({
      plugins: [
        { name: "bad", enabled: true },
        { name: "good", enabled: true },
      ],
      readPackageJson: (name) => manifest(name),
      importServerEntry: async (name) => ({ default: name === "bad" ? withIndicators(momentum, definition) : withIndicators(momentum) }),
      toolRegistry,
      marketDataSources: createMarketDataSourceRegistry(),
      brokers: createBrokerRegistry(),
      indicators,
      dataDir: tempDataDir(),
      log,
    });
    expect(loaded.map((p) => p.name)).toEqual(["good"]);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toMatch(/^\[plugins\] Skipping plugin "bad": its server entry failed: /);
    expect(log.mock.calls[0][0]).toMatch(message);
    // None of the bad plugin's registrations land, the good one's Indicator included.
    expect(toolRegistry.get("bad_tool")).toBeUndefined();
    expect(indicators.list().map((i) => i.key)).toEqual(["good:momentum"]);
  });

  it("fails a plugin that registers one id twice", async () => {
    const indicators = createIndicatorRegistry();
    const log = vi.fn<(line: string) => void>();
    await loadServerPlugins({
      plugins: [{ name: "twice", enabled: true }],
      readPackageJson: (name) => manifest(name),
      importServerEntry: async () => ({ default: withIndicators(momentum, momentum) }),
      toolRegistry: createAiToolRegistry(),
      marketDataSources: createMarketDataSourceRegistry(),
      brokers: createBrokerRegistry(),
      indicators,
      dataDir: tempDataDir(),
      log,
    });
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toMatch(/the Indicator "momentum" is registered twice/);
    expect(indicators.list()).toEqual([]);
  });

  it("refuses a registration after the entry has returned", async () => {
    let later: (() => void) | undefined;
    const entry: ServerPluginEntry = (api) => {
      later = () => api.registerIndicator(momentum);
    };
    const { log, load } = setup({ late: { pkg: manifest("late"), entry: async () => ({ default: entry }) } });
    await load(["late"]);
    expect(log).not.toHaveBeenCalled();
    expect(later).toThrow(/registerIndicator must be called while the plugin loads/);
  });
});

// Plugin API 2.12.0 (#164): a plugin's Chart Overlays join the core's in the Chart Overlay registry.
describe("registerChartOverlay", () => {
  const splits = { id: "splits", name: "Splits", label: "S", color: "#4fc3f7", events: () => [{ date: "2026-01-02", title: "Split" }] };
  const withOverlays =
    (...definitions: unknown[]): ServerPluginEntry =>
    (api) => {
      api.registerAiTool(tool(`${api.pluginId}_tool`));
      for (const d of definitions) api.registerChartOverlay(d as never);
    };
  const load = (chartOverlays: ChartOverlayRegistry, entries: Record<string, ServerPluginEntry>, log = vi.fn<(line: string) => void>()) => {
    const toolRegistry = createAiToolRegistry();
    const result = loadServerPlugins({
      plugins: Object.keys(entries).map((name) => ({ name, enabled: true })),
      readPackageJson: (name) => manifest(name),
      importServerEntry: async (name) => ({ default: entries[name] }),
      toolRegistry,
      marketDataSources: createMarketDataSourceRegistry(),
      brokers: createBrokerRegistry(),
      chartOverlays,
      dataDir: tempDataDir(),
      log,
    });
    return { result, log, toolRegistry };
  };

  afterEach(() => setSettingsStore(null));

  it("adds each one as <plugin id>:<id>, after the core's, listed only while the plugin is on", async () => {
    setSettingsStore(memorySettingsStore(new Map()));
    const chartOverlays = createChartOverlayRegistry();
    registerCoreChartOverlays(chartOverlays, { earningsReports: async () => [], nextEarnings: async () => null, insiderTrades: async () => [], congressTrades: async () => [], optionChain: async () => { throw new Error("no chains here"); }, riskFreeRate: async () => 0.04, optionsLevelsHistory: async () => [] });
    const { result, log } = load(chartOverlays, { ex: withOverlays(splits) });
    await result;
    expect(log).not.toHaveBeenCalled();
    expect(chartOverlays.list().map((o) => o.key)).toEqual(["earnings", "insider", "congress", "options-levels", "ex:splits"]);
    expect(chartOverlays.get("ex:splits")).toMatchObject({ pluginId: "ex", definition: { name: "Splits", label: "S" } });

    setPluginEnabled("ex", false);
    expect(chartOverlays.list().map((o) => o.key)).not.toContain("ex:splits");
    expect(chartOverlays.get("ex:splits")).toBeUndefined();
    setPluginEnabled("ex", true);
    expect(chartOverlays.get("ex:splits")).toBeDefined();
  });

  it.each([
    [{ ...splits, id: "Bad Id" }, /a Chart Overlay's id must be lower-case letters, digits and dashes/],
    [{ ...splits, label: "LONG" }, /the Chart Overlay "splits"'s label must be one or two characters/],
    [{ ...splits, color: "blue" }, /the Chart Overlay "splits"'s color must be #rrggbb/],
    [{ ...splits, events: "none" }, /events must be a function/],
  ])("fails only the plugin whose Chart Overlay is %o, with one log line saying why", async (definition, message) => {
    const chartOverlays = createChartOverlayRegistry();
    const { result, log, toolRegistry } = load(chartOverlays, { bad: withOverlays(splits, definition), good: withOverlays(splits) });
    const { loaded } = await result;
    expect(loaded.map((p) => p.name)).toEqual(["good"]);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toMatch(/^\[plugins\] Skipping plugin "bad": its server entry failed: /);
    expect(log.mock.calls[0][0]).toMatch(message);
    // None of the bad plugin's registrations land, its good Chart Overlay included.
    expect(toolRegistry.get("bad_tool")).toBeUndefined();
    expect(chartOverlays.list().map((o) => o.key)).toEqual(["good:splits"]);
  });

  it("fails a plugin that registers one id twice", async () => {
    const chartOverlays = createChartOverlayRegistry();
    const { result, log } = load(chartOverlays, { twice: withOverlays(splits, splits) });
    await result;
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toMatch(/the Chart Overlay "splits" is registered twice/);
    expect(chartOverlays.list()).toEqual([]);
  });

  it("refuses a registration after the entry has returned", async () => {
    let later: (() => void) | undefined;
    const entry: ServerPluginEntry = (api) => {
      later = () => api.registerChartOverlay(splits);
    };
    const { log, load: loadLate } = setup({ late: { pkg: manifest("late"), entry: async () => ({ default: entry }) } });
    await loadLate(["late"]);
    expect(log).not.toHaveBeenCalled();
    expect(later).toThrow(/registerChartOverlay must be called while the plugin loads/);
  });
});
