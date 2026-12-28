import express, { type Router } from "express";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join, relative, resolve, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ServerPluginApi } from "@crimsoncowlabs/el-dorado-plugin-api";
import type { PluginConfigEntry } from "@crimsoncowlabs/el-dorado-plugin-api/loader";
import { actAs } from "../auth.js";
import { memorySettingsStore, setPluginEnabled, setSettingsStore } from "../config.js";
import { createAiToolRegistry } from "../llm/toolRegistry.js";
import { createBrokerRegistry } from "./brokers.js";
import { pluginDataDirPath } from "./dataDir.js";
import { tempDataDir } from "./dataDir.testSupport.js";
import { loadServerPlugins } from "./loader.js";
import { createMarketDataSourceRegistry } from "./marketDataSources.js";

// A Plugin data directory (Plugin API 2.12.0, #150): DATA_DIR/plugins/<plugin id>, given to a
// plugin's server entry by `dataDir()`, made on the first call, never deleted by the core.

const EXAMPLE = "@crimsoncowlabs/el-dorado-plugin-example";

function manifest(id: string) {
  return { name: id, eldorado: { id, pluginApi: 2 }, exports: { "./server": "./server.js" } };
}

/** Loads plugins over `dataDir` as one start of the server, failing the test on any log line. */
function loadOver(dataDir: string, plugins: PluginConfigEntry[], readPackageJson: (name: string) => unknown, importServerEntry: (name: string) => Promise<unknown>) {
  return loadServerPlugins({
    plugins,
    readPackageJson,
    importServerEntry,
    toolRegistry: createAiToolRegistry(),
    marketDataSources: createMarketDataSourceRegistry(),
    brokers: createBrokerRegistry(),
    dataDir,
    log: (line) => {
      throw new Error(line);
    },
  });
}

/** Loads `entries` (package name to server entry) over `dataDir`. */
function load(dataDir: string, entries: Record<string, (api: ServerPluginApi) => void>) {
  return loadOver(
    dataDir,
    Object.keys(entries).map((name) => ({ name, enabled: true })),
    (name) => (name in entries ? manifest(name) : null),
    async (name) => ({ default: entries[name] })
  );
}

/** Loads the real example plugin over `dataDir`. */
function loadExample(dataDir: string, plugins: PluginConfigEntry[] = [{ name: EXAMPLE, enabled: true }]) {
  return loadOver(
    dataDir,
    plugins,
    () => ({ eldorado: { id: "example", pluginApi: 2 }, exports: { "./server": "./server.js" } }),
    (name) => import(`${name}/server`)
  );
}

/** Mounts `router` as index.ts does, as the first Admin, and GETs `path`. */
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

describe("pluginDataDirPath", () => {
  it("is <DATA_DIR>/plugins/<plugin id>, absolute", () => {
    expect(pluginDataDirPath("/data", "example")).toBe(join("/data", "plugins", "example"));
    expect(pluginDataDirPath("relative/data", "example")).toBe(resolve("relative/data", "plugins", "example"));
  });

  it("refuses an id that would resolve anywhere but straight inside <DATA_DIR>/plugins", () => {
    for (const id of ["", ".", "..", "../images", "../../etc", "a/b", "a/../../x", "/etc", `..${sep}images`]) {
      expect(() => pluginDataDirPath("/data", id), id).toThrow(/doesn't name a directory inside/);
    }
  });
});

describe("a plugin's dataDir()", () => {
  let dataDir: string;
  beforeEach(() => {
    dataDir = tempDataDir();
  });

  it("is <DATA_DIR>/plugins/<plugin id>, made on the first call, the same path on later calls", async () => {
    const paths: string[] = [];
    let madeBeforeCall = true;
    await load(dataDir, {
      foo: (api) => {
        madeBeforeCall = existsSync(join(dataDir, "plugins", "foo"));
        paths.push(api.dataDir(), api.dataDir());
      },
    });
    expect(madeBeforeCall).toBe(false);
    expect(paths).toEqual([join(dataDir, "plugins", "foo"), join(dataDir, "plugins", "foo")]);
    expect(existsSync(paths[0])).toBe(true);
  });

  it("makes no directory for a plugin that never calls it", async () => {
    await load(dataDir, { foo: () => {} });
    expect(existsSync(join(dataDir, "plugins"))).toBe(false);
  });

  it("gives each plugin its own, neither inside the other, even when one id is a prefix of the other", async () => {
    const paths: Record<string, string> = {};
    await load(dataDir, {
      foo: (api) => void (paths.foo = api.dataDir()),
      "foo-bar": (api) => void (paths["foo-bar"] = api.dataDir()),
    });
    expect(paths.foo).toBe(join(dataDir, "plugins", "foo"));
    expect(paths["foo-bar"]).toBe(join(dataDir, "plugins", "foo-bar"));
    const inside = (dir: string, parent: string) => !relative(parent, dir).startsWith("..");
    expect(inside(paths.foo, paths["foo-bar"])).toBe(false);
    expect(inside(paths["foo-bar"], paths.foo)).toBe(false);
    expect(readdirSync(join(dataDir, "plugins")).sort()).toEqual(["foo", "foo-bar"]);
  });

  it("can be called at any time after the entry has returned", async () => {
    let api: ServerPluginApi | undefined;
    await load(dataDir, { foo: (a) => void (api = a) });
    expect(api?.dataDir()).toBe(join(dataDir, "plugins", "foo"));
  });
});

describe("the example plugin's start-up count, kept in its data directory", () => {
  const values = new Map<string, string>();
  beforeEach(() => setSettingsStore(memorySettingsStore(values)));
  afterEach(() => {
    setSettingsStore(null);
    values.clear();
  });

  it("outlasts a restart, switching the plugin off and on, and removing it from the plugins config", async () => {
    const dataDir = tempDataDir();
    const startsFile = join(dataDir, "plugins", "example", "starts.json");

    const first = await loadExample(dataDir);
    const once = await get(first.router!, "/api/plugins/example/starts");
    expect(once).toMatchObject({ status: 200, body: { count: 1, firstStartedAt: expect.any(String) } });
    const { firstStartedAt } = once.body as { firstStartedAt: string };

    // A restart: the same DATA_DIR, loaded again.
    const second = await loadExample(dataDir);
    expect(await get(second.router!, "/api/plugins/example/starts")).toEqual({ status: 200, body: { count: 2, firstStartedAt } });
    const kept = readFileSync(startsFile, "utf8");

    // Switched off, its route is gone but its file is as it was; switched on, the page shows it again.
    setPluginEnabled("example", false);
    expect((await get(second.router!, "/api/plugins/example/starts")).status).toBe(404);
    expect(readFileSync(startsFile, "utf8")).toBe(kept);
    setPluginEnabled("example", true);
    expect(await get(second.router!, "/api/plugins/example/starts")).toEqual({ status: 200, body: { count: 2, firstStartedAt } });

    // A start while it is switched off still runs its entry, so it counts; the file stays.
    setPluginEnabled("example", false);
    const off = await loadExample(dataDir);
    expect(readFileSync(startsFile, "utf8")).toContain('"count":3');
    setPluginEnabled("example", true);
    expect(await get(off.router!, "/api/plugins/example/starts")).toEqual({ status: 200, body: { count: 3, firstStartedAt } });

    // Removed from the plugins config: nothing loads it, and its directory is left as it was.
    writeFileSync(join(dataDir, "plugins", "example", "notes.txt"), "mine");
    const removed = await loadExample(dataDir, []);
    expect(removed.loaded).toEqual([]);
    expect(readdirSync(join(dataDir, "plugins", "example")).sort()).toEqual(["notes.txt", "starts.json"]);
    expect(readFileSync(startsFile, "utf8")).toContain('"count":3');
  });
});
