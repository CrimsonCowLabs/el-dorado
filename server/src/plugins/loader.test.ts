import express, { Router } from "express";
import type { AddressInfo } from "node:net";
import { describe, expect, it, vi } from "vitest";
import type { ServerPluginEntry } from "@openterminal/plugin-api";
import { createAiToolRegistry } from "../llm/toolRegistry.js";
import type { ToolDef } from "../llm/types.js";
import { loadServerPlugins } from "./loader.js";

const BUILTIN: ToolDef = { name: "get_quote", description: "built-in", parameters: { type: "object", properties: {} } };
const builtinRun = async () => ({ builtin: true });

function tool(name: string) {
  return { def: { name, description: name, parameters: { type: "object" as const, properties: {} } }, run: async () => ({ from: name }) };
}

function manifest(id: string, pluginApi: unknown = 1) {
  return { name: id, openterminal: { id, pluginApi }, exports: { "./server": "./server.js" } };
}

/**
 * Builds the loader's injected dependencies from an in-memory table of fake plugin packages,
 * keyed by package name, each with its package.json and its server entry module.
 */
function setup(packages: Record<string, { pkg: unknown; entry?: () => Promise<unknown> }>) {
  const toolRegistry = createAiToolRegistry();
  toolRegistry.register({ def: BUILTIN, run: builtinRun });
  const log = vi.fn<(line: string) => void>();
  const importServerEntry = vi.fn(async (name: string) => {
    const entry = packages[name]?.entry;
    if (!entry) throw new Error(`no entry for ${name}`);
    return entry();
  });
  const load = (names: string[]) =>
    loadServerPlugins({
      pluginNames: names,
      readPackageJson: (name) => packages[name]?.pkg ?? null,
      importServerEntry,
      toolRegistry,
      log,
    });
  return { toolRegistry, log, importServerEntry, load };
}

/** Mounts `router` the way index.ts does (minus the API key, covered in mount.test.ts) and GETs `path`. */
async function get(router: Router, path: string): Promise<{ status: number; body: unknown }> {
  const app = express();
  app.use("/api/plugins", router);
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

    expect(result.loaded).toEqual(["@acme/hello"]);
    expect(toolRegistry.definitions().map((d) => d.name)).toEqual(["get_quote", "hello_tool"]);
    expect(await toolRegistry.get("hello_tool")!.run({})).toEqual({ from: "hello_tool" });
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

  it("skips a plugin built for another pluginApi major with exactly one log line, without importing it, and loads the rest", async () => {
    const { toolRegistry, log, importServerEntry, load } = setup({
      future: { pkg: manifest("future", 2), entry: async () => ({ default: helloPlugin }) },
      ok: { pkg: manifest("ok"), entry: async () => ({ default: (api: any) => api.registerAiTool(tool("ok_tool")) }) },
    });
    const result = await load(["future", "ok"]);

    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(
      '[plugins] Skipping plugin "future": it targets pluginApi 2.x, but this OpenTerminal provides pluginApi 1.0.0'
    );
    expect(importServerEntry).not.toHaveBeenCalledWith("future");
    expect(result.loaded).toEqual(["ok"]);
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
    expect(result.loaded).toEqual(["a"]);
    expect(await toolRegistry.get("shared")!.run({})).toEqual({ from: "shared" });
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toMatch(/"b": .*AI tool "shared" is already registered/);
  });

  it("fails a plugin that tries to register two routers", async () => {
    const twice: ServerPluginEntry = (api) => {
      api.registerRouter(Router());
      api.registerRouter(Router());
    };
    const { log, load } = setup({ twice: { pkg: manifest("twice"), entry: async () => ({ default: twice }) } });
    expect((await load(["twice"])).loaded).toEqual([]);
    expect(log.mock.calls[0][0]).toMatch(/only one router/);
  });

  it("counts a web-only plugin as loaded without importing a server entry", async () => {
    const { importServerEntry, log, load } = setup({
      webby: { pkg: { openterminal: { id: "webby", pluginApi: 1 }, exports: { "./web": "./web.js" } } },
    });
    expect((await load(["webby"])).loaded).toEqual(["webby"]);
    expect(importServerEntry).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });

  it("gives each plugin's entry a working hostedApiClient scoped to its own plugin id (ADR-0008, #146)", async () => {
    const seen: unknown[] = [];
    const usesHostedClient: ServerPluginEntry = async (api) => {
      delete process.env.OPENTERMINAL_LICENSE_KEY;
      seen.push(await api.hostedApiClient("https://hosted.example.invalid").get("/thing"));
    };
    const { load } = setup({ licensed: { pkg: manifest("licensed"), entry: async () => ({ default: usesHostedClient }) } });
    const result = await load(["licensed"]);
    expect(result.loaded).toEqual(["licensed"]);
    // No real licensing decision happens here (ADR-0008: the loader/registry stays generic) --
    // this only proves the real hosted-API client (server/src/plugins/hostedApiClient.ts,
    // tested on its own in hostedApiClient.test.ts) is actually reachable through the api
    // object a plugin's entry is handed, not a stub.
    expect(seen).toEqual([{ ok: false, reason: "missing-key", deprecated: false }]);
  });
});
