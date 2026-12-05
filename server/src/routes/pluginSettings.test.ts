import Database from "better-sqlite3";
import express from "express";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openSettingsStore, SETTINGS, SETTINGS_TABLE_SQL, setSettingsStore } from "../config.js";
import type { LoadedPlugin } from "../plugins/loader.js";

// Settings › Plugins' API (ADR-0010, #176), over real HTTP with the real requireApiKey. As in
// settings.test.ts, auth.ts and db.ts read API_KEY and DATA_DIR at import time, so the
// modules under test are imported only once both are set.

const API_KEY = "test-api-key";
const ORIGINAL_ENV = { ...process.env };
let tmpDir: string;
let mountPluginSettingsRoutes: (typeof import("./pluginSettings.js"))["mountPluginSettingsRoutes"];
let mountPluginRoutes: (typeof import("../plugins/mount.js"))["mountPluginRoutes"];
let loadServerPlugins: (typeof import("../plugins/loader.js"))["loadServerPlugins"];
let aiRouter: (typeof import("./ai.js"))["aiRouter"];
let aiToolRegistry: (typeof import("../llm/aiTools.js"))["aiToolRegistry"];
let sqlite: Database.Database;
let app: express.Express;

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "openterminal-plugin-settings-test-"));
  process.env.DATA_DIR = tmpDir;
  process.env.API_KEY = API_KEY;
  ({ mountPluginSettingsRoutes } = await import("./pluginSettings.js"));
  ({ mountPluginRoutes } = await import("../plugins/mount.js"));
  ({ loadServerPlugins } = await import("../plugins/loader.js"));
  ({ aiRouter } = await import("./ai.js"));
  ({ aiToolRegistry } = await import("../llm/aiTools.js"));
});

afterAll(() => {
  rmSync(tmpDir, { recursive: true, force: true });
  process.env = { ...ORIGINAL_ENV };
});

beforeEach(() => {
  sqlite = new Database(":memory:");
  sqlite.exec(SETTINGS_TABLE_SQL);
  setSettingsStore(openSettingsStore(sqlite));
});

afterEach(() => {
  vi.unstubAllGlobals();
  setSettingsStore(null);
  sqlite.close();
  delete process.env.OPENTERMINAL_PLUGIN_EXAMPLE_ENABLED;
});

// Kept before any test stubs global fetch, so calls to the app under test still go out.
const realFetch = globalThis.fetch;

async function call(path: string, method = "GET", body?: unknown, headers: Record<string, string> = { "x-api-key": API_KEY }) {
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  try {
    const res = await realFetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
      method,
      headers: { ...headers, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : undefined;
    } catch {
      parsed = text;
    }
    return { status: res.status, body: parsed as any };
  } finally {
    server.close();
  }
}

function appWith(plugins: LoadedPlugin[]) {
  app = express();
  mountPluginSettingsRoutes(app, plugins);
}

const EXAMPLE: LoadedPlugin = { name: "@openterminal/plugin-example", id: "example", enabledByDefault: true };
const OFF_BY_DEFAULT: LoadedPlugin = { name: "@acme/plugin-off", id: "off", enabledByDefault: false };

describe("GET /api/settings/plugins", () => {
  it("needs the API key", async () => {
    appWith([EXAMPLE]);
    expect((await call("/api/settings/plugins", "GET", undefined, {})).status).toBe(401);
  });

  it("lists no plugins when none is installed", async () => {
    appWith([]);
    expect(await call("/api/settings/plugins")).toEqual({ status: 200, body: { plugins: [] } });
  });

  it("lists every installed plugin, on or off as its config entry says", async () => {
    appWith([EXAMPLE, OFF_BY_DEFAULT]);
    expect((await call("/api/settings/plugins")).body).toEqual({
      plugins: [
        { id: "example", name: "@openterminal/plugin-example", enabled: true, source: "default", editable: true },
        { id: "off", name: "@acme/plugin-off", enabled: false, source: "default", editable: true },
      ],
    });
  });

  it("reports one switched by environment as not editable", async () => {
    appWith([EXAMPLE]);
    process.env.OPENTERMINAL_PLUGIN_EXAMPLE_ENABLED = "false";
    expect((await call("/api/settings/plugins")).body.plugins[0]).toMatchObject({ enabled: false, source: "env", editable: false });
  });
});

describe("PUT /api/settings/plugins", () => {
  it("switches a plugin off and on, stored over the config default", async () => {
    appWith([EXAMPLE, OFF_BY_DEFAULT]);
    const off = await call("/api/settings/plugins", "PUT", { example: { enabled: false }, off: { enabled: true } });
    expect(off.status).toBe(200);
    expect(off.body.plugins).toEqual([
      expect.objectContaining({ id: "example", enabled: false, source: "stored" }),
      expect.objectContaining({ id: "off", enabled: true, source: "stored" }),
    ]);
    expect((await call("/api/settings/plugins")).body).toEqual(off.body);
  });

  it("rejects the whole request, saving nothing, when any part is bad", async () => {
    appWith([EXAMPLE, OFF_BY_DEFAULT]);
    const cases: Array<[unknown, number, RegExp]> = [
      [[], 400, /Expected an object/],
      [{ off: { enabled: true }, nope: { enabled: false } }, 400, /nope isn't an installed Plugin/],
      [{ off: { enabled: true }, example: false }, 400, /example must be an object/],
      [{ off: { enabled: true }, example: { enabled: "no" } }, 400, /example\.enabled must be true or false/],
      [{ off: { enabled: true }, example: { colour: "red" } }, 400, /example\.colour can't be changed here/],
    ];
    for (const [body, status, error] of cases) {
      const res = await call("/api/settings/plugins", "PUT", body);
      expect(res.status).toBe(status);
      expect(res.body.error).toMatch(error);
    }
    expect((await call("/api/settings/plugins")).body.plugins.every((p: { source: string }) => p.source === "default")).toBe(true);
  });

  it("refuses to switch a plugin set by environment", async () => {
    appWith([EXAMPLE]);
    process.env.OPENTERMINAL_PLUGIN_EXAMPLE_ENABLED = "true";
    const res = await call("/api/settings/plugins", "PUT", { example: { enabled: false } });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/set|environment/);
  });
});

// The acceptance test for #176: the real example plugin, loaded as index.ts loads it, is
// switched off through Settings, and with no restart its route answers 404 and the AI is no
// longer offered its tool.
describe("switching the example plugin off in Settings, with no restart", () => {
  function anthropicReply(body: unknown) {
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  }

  /** The tool names the AI route sends the LLM Provider for one chat turn. */
  async function toolsOfferedToTheAi(): Promise<string[]> {
    const sent: string[][] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL, init?: RequestInit) => {
        if (!String(url).startsWith("https://api.anthropic.com")) return realFetch(url, init);
        sent.push(JSON.parse(String(init?.body)).tools.map((t: { name: string }) => t.name));
        return anthropicReply({ stop_reason: "end_turn", content: [{ type: "text", text: "ok" }] });
      })
    );
    try {
      const res = await call("/api/ai/chat", "POST", { messages: [{ role: "user", content: "hi" }] });
      expect(res.status).toBe(200);
    } finally {
      vi.unstubAllGlobals();
    }
    return sent[0];
  }

  it("makes its route answer 404 and drops its AI tool, and switching it on brings both back", async () => {
    for (const name of Object.keys(SETTINGS)) delete process.env[name]; // incl. the License Key
    process.env.ANTHROPIC_API_KEY = "test-key";
    const { router, loaded } = await loadServerPlugins({
      plugins: [{ name: "@openterminal/plugin-example", enabled: true }],
      readPackageJson: () => ({ openterminal: { id: "example", pluginApi: 1 }, exports: { "./server": "./server.js" } }),
      importServerEntry: (name) => import(`${name}/server`),
      toolRegistry: aiToolRegistry,
      log: (line) => {
        throw new Error(line);
      },
    });
    app = express();
    mountPluginSettingsRoutes(app, loaded);
    mountPluginRoutes(app, router);
    app.use("/api/ai", express.json(), aiRouter);

    // Enabled, it works as today: with no License Key set, its hosted-API route answers with
    // its classified "missing-key" state rather than a 404.
    expect((await call("/api/plugins/example/proverb")).body).toEqual({ status: "missing-key", deprecated: false });
    expect(await toolsOfferedToTheAi()).toContain("example_market_proverb");

    expect((await call("/api/settings/plugins", "PUT", { example: { enabled: false } })).status).toBe(200);
    expect((await call("/api/plugins/example/proverb")).status).toBe(404);
    expect(await toolsOfferedToTheAi()).not.toContain("example_market_proverb");

    expect((await call("/api/settings/plugins", "PUT", { example: { enabled: true } })).status).toBe(200);
    expect((await call("/api/plugins/example/proverb")).body).toEqual({ status: "missing-key", deprecated: false });
    expect(await toolsOfferedToTheAi()).toContain("example_market_proverb");
  });
});
