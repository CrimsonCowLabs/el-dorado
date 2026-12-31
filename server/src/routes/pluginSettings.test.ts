import Database from "better-sqlite3";
import express from "express";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { firstAdminHeaders, firstAdminSession } from "../auth.testSupport.js";
import { openSettingsStore, SETTINGS, SETTINGS_TABLE_SQL, setSettingsStore } from "../config.js";
import type { LoadedPlugin } from "../plugins/loader.js";
import { definePluginSetting } from "../plugins/settings.js";
import { defineSetupSteps } from "../plugins/setupSteps.js";
import { createMarketDataSourceRegistry } from "../plugins/marketDataSources.js";
import { createBrokerRegistry } from "../plugins/brokers.js";
import { tempDataDir } from "../plugins/dataDir.testSupport.js";

// the Plugins page's API (ADR-0010, eodgooch/OpenTerminal#176), over real HTTP with the real requireApiKey. As in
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
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-plugin-settings-test-"));
  process.env.DATA_DIR = tmpDir;
  process.env.API_KEY = API_KEY;
  // As the first Admin, through a Web Session as the web proxy sends one: API_KEY alone names no User (#72).
  (await import("../auth.js")).setSessionUserLookup(firstAdminSession);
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
  delete process.env.ELDORADO_PLUGIN_EXAMPLE_ENABLED;
  for (const name of Object.keys(process.env)) {
    if (name.startsWith("ELDORADO_PLUGIN_")) delete process.env[name];
  }
});

// Kept before any test stubs global fetch, so calls to the app under test still go out.
const realFetch = globalThis.fetch;

async function call(path: string, method = "GET", body?: unknown, headers: Record<string, string> = firstAdminHeaders(API_KEY)) {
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

const EXAMPLE: LoadedPlugin = { name: "@crimsoncowlabs/el-dorado-plugin-example", id: "example", description: "Example plugin.", enabledByDefault: true, settings: [], trades: false };
const OFF_BY_DEFAULT: LoadedPlugin = { name: "@acme/plugin-off", id: "off", description: "", enabledByDefault: false, settings: [], trades: false };

describe("GET /api/settings/plugins", () => {
  it("needs the API key", async () => {
    appWith([EXAMPLE]);
    expect((await call("/api/settings/plugins", "GET", undefined, {})).status).toBe(401);
  });

  it("lists no plugins when none is installed", async () => {
    appWith([]);
    expect(await call("/api/settings/plugins")).toEqual({ status: 200, body: { plugins: [] } });
  });

  it("lists every installed plugin, with its package description, on or off as its config entry says", async () => {
    appWith([EXAMPLE, OFF_BY_DEFAULT]);
    expect((await call("/api/settings/plugins")).body).toEqual({
      plugins: [
        { id: "example", name: "@crimsoncowlabs/el-dorado-plugin-example", description: "Example plugin.", enabled: true, source: "default", editable: true, settings: [], needsSetup: false },
        { id: "off", name: "@acme/plugin-off", description: "", enabled: false, source: "default", editable: true, settings: [], needsSetup: false },
      ],
    });
  });

  it("reports one switched by environment as not editable", async () => {
    appWith([EXAMPLE]);
    process.env.ELDORADO_PLUGIN_EXAMPLE_ENABLED = "false";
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
    process.env.ELDORADO_PLUGIN_EXAMPLE_ENABLED = "true";
    const res = await call("/api/settings/plugins", "PUT", { example: { enabled: false } });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/set|environment/);
  });
});

// Plugin Settings (Plugin API 1.1.0, eodgooch/OpenTerminal#177): each plugin's declared Settings, served beside its
// on/off switch and saved in the same PUT, keyed by plugin id.
describe("Plugin Settings in /api/settings/plugins", () => {
  const ALL_TYPES: LoadedPlugin = {
    name: "@acme/plugin-all",
    id: "all",
    description: "",
    enabledByDefault: true,
    trades: false,
    settings: [
      definePluginSetting({ key: "name", label: "Name", description: "Who you are.", type: "text", default: "anon" }),
      definePluginSetting({ key: "token", label: "Token", type: "secret" }),
      definePluginSetting({ key: "topic", label: "Topic", type: "select", options: ["any", { value: "risk", label: "Risk" }], default: "any" }),
      definePluginSetting({ key: "loud", label: "Loud", type: "boolean" }),
    ],
  };
  const OTHER: LoadedPlugin = {
    name: "@acme/plugin-other",
    id: "other",
    description: "",
    enabledByDefault: true,
    trades: false,
    settings: [definePluginSetting({ key: "name", label: "Name", type: "text" })],
  };
  const settingsOf = (body: any, id: string) => body.plugins.find((p: { id: string }) => p.id === id).settings;

  it("lists each declared Setting with its value and source, in declaration order", async () => {
    appWith([ALL_TYPES]);
    expect(settingsOf((await call("/api/settings/plugins")).body, "all")).toEqual([
      { key: "name", label: "Name", description: "Who you are.", type: "text", value: "anon", source: "default", editable: true, required: false, missing: false, perUser: false },
      { key: "token", label: "Token", description: "", type: "secret", set: false, last4: null, source: "default", editable: true, required: false, missing: false, perUser: false },
      {
        key: "topic",
        label: "Topic",
        description: "",
        type: "select",
        options: [{ value: "any", label: "any" }, { value: "risk", label: "Risk" }],
        value: "any",
        source: "default",
        editable: true,
        required: false,
        missing: false,
        perUser: false,
      },
      { key: "loud", label: "Loud", description: "", type: "boolean", value: false, source: "default", editable: true, required: false, missing: false, perUser: false },
    ]);
  });

  it("saves Settings beside enabled, and reads them back as stored", async () => {
    appWith([ALL_TYPES]);
    const res = await call("/api/settings/plugins", "PUT", {
      all: { enabled: false, name: "  Ada  ", topic: "risk", loud: true, token: "tok_abcdefgh1234" },
    });
    expect(res.status).toBe(200);
    expect(res.body.plugins[0]).toMatchObject({ enabled: false, source: "stored" });
    expect(settingsOf(res.body, "all")).toEqual([
      expect.objectContaining({ key: "name", value: "Ada", source: "stored" }),
      expect.objectContaining({ key: "token", set: true, last4: "1234", source: "stored" }),
      expect.objectContaining({ key: "topic", value: "risk", source: "stored" }),
      expect.objectContaining({ key: "loud", value: true, source: "stored" }),
    ]);
    expect(sqlite.prepare("SELECT value FROM settings WHERE name = ?").get("plugin.all.topic")).toEqual({ value: "risk" });
  });

  // #90: a Plugin's panel saves its switch and its server Settings with one Save, all or nothing.
  describe("one Save of the switch and the Settings together (#90)", () => {
    const storedNames = () => sqlite.prepare("SELECT name FROM settings ORDER BY name").all();

    it("applies the switch and the Settings as one change", async () => {
      appWith([ALL_TYPES]);
      const res = await call("/api/settings/plugins", "PUT", { all: { enabled: false, topic: "risk" } });
      expect(res.status).toBe(200);
      expect(res.body.plugins[0]).toMatchObject({ enabled: false, source: "stored" });
      expect(settingsOf(res.body, "all")[2]).toMatchObject({ key: "topic", value: "risk", source: "stored" });
    });

    it("applies neither when a Setting is refused, before anything is written", async () => {
      appWith([ALL_TYPES]);
      process.env.ELDORADO_PLUGIN_ALL_NAME = "env name";
      const envSet = await call("/api/settings/plugins", "PUT", { all: { enabled: false, name: "again" } });
      expect(envSet.status).toBe(409);
      const bad = await call("/api/settings/plugins", "PUT", { all: { enabled: false, topic: "nope" } });
      expect(bad.status).toBe(400);
      expect(storedNames()).toEqual([]);
      expect((await call("/api/settings/plugins")).body.plugins[0]).toMatchObject({ enabled: true, source: "default" });
    });

    it("applies neither when the switch is refused", async () => {
      appWith([ALL_TYPES]);
      process.env.ELDORADO_PLUGIN_ALL_ENABLED = "true";
      const res = await call("/api/settings/plugins", "PUT", { all: { topic: "risk", enabled: false } });
      expect(res.status).toBe(409);
      expect(storedNames()).toEqual([]);
    });

    it("undoes the switch when writing a Setting fails part way", async () => {
      appWith([ALL_TYPES]);
      sqlite.exec(`CREATE TRIGGER refuse_topic BEFORE INSERT ON settings WHEN NEW.name = 'plugin.all.topic'
        BEGIN SELECT RAISE(ABORT, 'disk full'); END`);
      const res = await call("/api/settings/plugins", "PUT", { all: { enabled: false, name: "Ada", topic: "risk" } });
      expect(res.status).toBe(500);
      expect(storedNames()).toEqual([]);
      expect((await call("/api/settings/plugins")).body.plugins[0]).toMatchObject({ enabled: true, source: "default" });
    });
  });

  it("never returns a secret, and shows no characters of a short one", async () => {
    appWith([ALL_TYPES]);
    const res = await call("/api/settings/plugins", "PUT", { all: { token: "short1" } });
    expect(JSON.stringify(res.body)).not.toContain("short1");
    expect(settingsOf(res.body, "all")[1]).toMatchObject({ set: true, last4: null });
    await call("/api/settings/plugins", "PUT", { all: { token: "sk-very-secret-value-9876" } });
    const read = await call("/api/settings/plugins");
    expect(JSON.stringify(read.body)).not.toContain("sk-very-secret");
    expect(settingsOf(read.body, "all")[1]).toMatchObject({ set: true, last4: "9876" });
  });

  it("clears a stored value with null or an empty string, falling back to the default", async () => {
    appWith([ALL_TYPES]);
    await call("/api/settings/plugins", "PUT", { all: { name: "Ada", topic: "risk", loud: true, token: "abcdefghij" } });
    const res = await call("/api/settings/plugins", "PUT", { all: { name: "", topic: null, loud: null, token: null } });
    expect(res.status).toBe(200);
    expect(settingsOf(res.body, "all")).toEqual([
      expect.objectContaining({ value: "anon", source: "default" }),
      expect.objectContaining({ set: false, source: "default" }),
      expect.objectContaining({ value: "any", source: "default" }),
      expect.objectContaining({ value: false, source: "default" }),
    ]);
  });

  it("shows one set by environment as such, winning over the stored value, and refuses to write it", async () => {
    appWith([ALL_TYPES]);
    await call("/api/settings/plugins", "PUT", { all: { name: "stored name", token: "stored-token-0000" } });
    process.env.ELDORADO_PLUGIN_ALL_NAME = "env name";
    process.env.ELDORADO_PLUGIN_ALL_TOKEN = "env-token-secret-4321";
    const read = await call("/api/settings/plugins");
    expect(settingsOf(read.body, "all")[0]).toMatchObject({ value: "env name", source: "env", editable: false });
    expect(settingsOf(read.body, "all")[1]).toMatchObject({ set: true, last4: "4321", source: "env", editable: false });
    expect(JSON.stringify(read.body)).not.toContain("env-token-secret");

    const res = await call("/api/settings/plugins", "PUT", { all: { name: "again" } });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/all\.name is set by environment/);
  });

  it("keeps two plugins' Settings with the same key apart", async () => {
    appWith([ALL_TYPES, OTHER]);
    const res = await call("/api/settings/plugins", "PUT", { all: { name: "for all" }, other: { name: "for other" } });
    expect(settingsOf(res.body, "all")[0].value).toBe("for all");
    expect(settingsOf(res.body, "other")[0].value).toBe("for other");
    process.env.ELDORADO_PLUGIN_OTHER_NAME = "env for other";
    const read = await call("/api/settings/plugins");
    expect(settingsOf(read.body, "all")[0]).toMatchObject({ value: "for all", source: "stored" });
    expect(settingsOf(read.body, "other")[0]).toMatchObject({ value: "env for other", source: "env" });
  });

  it("rejects a bad value, saving nothing and never echoing it", async () => {
    appWith([ALL_TYPES, OTHER]);
    const cases: Array<[unknown, RegExp]> = [
      [{ all: { name: 42 } }, /all\.name must be a string, or null to clear it/],
      [{ all: { token: { value: "secret-in-object" } } }, /all\.token must be a string, or null to clear it/],
      [{ all: { topic: "secret-topic-value" } }, /all\.topic must be one of "any", "risk"/],
      [{ all: { loud: "yes" } }, /all\.loud must be true or false, or null to clear it/],
      [{ all: { nope: "x" } }, /all\.nope can't be changed here/],
      [{ other: { topic: "risk" } }, /other\.topic can't be changed here/],
    ];
    for (const [body, error] of cases) {
      const res = await call("/api/settings/plugins", "PUT", { other: { name: "would be saved" }, ...(body as object) });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(error);
      expect(res.body.error).not.toMatch(/secret-in-object|secret-topic-value/);
    }
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM settings").get()).toEqual({ n: 0 });
  });
});

// Required Settings and needs setup (Plugin API 2.4.0, #40): judged from saved values, on every read.
describe("needs setup in /api/settings/plugins (Plugin API 2.4.0, #40)", () => {
  const BROKER: LoadedPlugin = {
    name: "@acme/plugin-broker",
    id: "broker",
    description: "",
    enabledByDefault: true,
    trades: false,
    settings: [
      definePluginSetting({ key: "env", label: "Env", type: "select", options: ["sandbox", "production"], default: "sandbox" }),
      definePluginSetting({ key: "region", label: "Region", type: "text", default: "us", required: true }),
      definePluginSetting({ key: "sandbox_token", label: "Sandbox token", type: "secret", required: { when: { setting: "env", is: "sandbox" } } }),
      definePluginSetting({ key: "production_token", label: "Production token", type: "secret", required: { when: { setting: "env", is: ["production"] } } }),
      definePluginSetting({ key: "note", label: "Note", type: "text" }),
    ],
  };
  const read = async () => (await call("/api/settings/plugins")).body.plugins[0];
  const tags = (plugin: any) =>
    Object.fromEntries(plugin.settings.map((s: any) => [s.key, s.required ? (s.missing ? "missing" : "set") : "-"]));

  it("says a switched-on plugin missing a currently required value needs setup, and which values are required and missing", async () => {
    appWith([BROKER]);
    const plugin = await read();
    expect(plugin.needsSetup).toBe(true);
    expect(tags(plugin)).toEqual({ env: "-", region: "set", sandbox_token: "missing", production_token: "-", note: "-" });
  });

  it("follows a when condition once its setting is saved, and clears once the value is saved", async () => {
    appWith([BROKER]);
    await call("/api/settings/plugins", "PUT", { broker: { sandbox_token: "sandbox-secret" } });
    expect((await read()).needsSetup).toBe(false);
    const switched = await call("/api/settings/plugins", "PUT", { broker: { env: "production" } });
    expect(switched.body.plugins[0].needsSetup).toBe(true);
    expect(tags(switched.body.plugins[0])).toMatchObject({ sandbox_token: "-", production_token: "missing" });
    const saved = await call("/api/settings/plugins", "PUT", { broker: { production_token: "production-secret" } });
    expect(saved.body.plugins[0].needsSetup).toBe(false);
    expect(tags(saved.body.plugins[0])).toMatchObject({ production_token: "set" });
  });

  it("counts a value from env as set, and an env value deciding a when", async () => {
    appWith([BROKER]);
    process.env.ELDORADO_PLUGIN_BROKER_ENV = "production";
    process.env.ELDORADO_PLUGIN_BROKER_PRODUCTION_TOKEN = "from-env";
    expect((await read()).needsSetup).toBe(false);
  });

  it("counts a default as set, but not a cleared one with no default", async () => {
    appWith([BROKER]);
    await call("/api/settings/plugins", "PUT", { broker: { sandbox_token: "s", region: null } });
    expect((await read()).needsSetup).toBe(false);
    const noDefault: LoadedPlugin = {
      ...BROKER,
      settings: [definePluginSetting({ key: "region", label: "Region", type: "text", required: true })],
    };
    appWith([noDefault]);
    expect((await read()).needsSetup).toBe(true);
  });

  it("doesn't require a when's Setting while the Setting deciding it is unset", async () => {
    const undecided: LoadedPlugin = {
      ...BROKER,
      settings: [
        definePluginSetting({ key: "env", label: "Env", type: "select", options: ["sandbox", "production"] }),
        definePluginSetting({ key: "token", label: "Token", type: "secret", required: { when: { setting: "env", is: ["sandbox", "production"] } } }),
      ],
    };
    appWith([undecided]);
    expect(await read()).toMatchObject({ needsSetup: false, settings: [{ required: false }, { required: false, missing: false }] });
    expect((await call("/api/settings/plugins", "PUT", { broker: { env: "sandbox" } })).body.plugins[0].needsSetup).toBe(true);
  });

  it("never says a switched-off plugin needs setup, though its tags still show what is missing", async () => {
    appWith([{ ...BROKER, enabledByDefault: false }]);
    const plugin = await read();
    expect(plugin.needsSetup).toBe(false);
    expect(tags(plugin)).toMatchObject({ sandbox_token: "missing" });
  });
});

describe("docs links in /api/settings/plugins (Plugin API 2.4.0, #41)", () => {
  const DOCUMENTED: LoadedPlugin = {
    name: "@acme/plugin-documented",
    id: "documented",
    description: "",
    homepage: "https://example.com/docs",
    enabledByDefault: true,
    trades: false,
    settings: [
      definePluginSetting({ key: "token", label: "Token", type: "secret", helpUrl: "https://example.com/tokens" }),
      definePluginSetting({ key: "note", label: "Note", type: "text" }),
    ],
  };

  it("serves a plugin's https: homepage and each setting's helpUrl, and none where it has none", async () => {
    appWith([DOCUMENTED, EXAMPLE]);
    const [documented, example] = (await call("/api/settings/plugins")).body.plugins;
    expect(documented.homepage).toBe("https://example.com/docs");
    expect(documented.settings[0].helpUrl).toBe("https://example.com/tokens");
    expect(documented.settings[1]).not.toHaveProperty("helpUrl");
    expect(example).not.toHaveProperty("homepage");
  });
});

// The acceptance test for #40 on the real tastytrade plugin: each Order Environment's secret
// pair is required only while it is the one chosen.
describe("the tastytrade plugin's required secrets (#40)", () => {
  it("needs setup for the chosen Order Environment's pair, sandbox or production, until it is saved", async () => {
    const { loaded } = await loadServerPlugins({
      plugins: [{ name: "@crimsoncowlabs/el-dorado-plugin-tastytrade", enabled: true }],
      readPackageJson: () => ({ eldorado: { id: "tastytrade", pluginApi: 2 }, exports: { "./server": "./server.js" } }),
      importServerEntry: (name) => import(`${name}/server`),
      toolRegistry: (await import("../llm/toolRegistry.js")).createAiToolRegistry(),
      marketDataSources: createMarketDataSourceRegistry(),
      brokers: createBrokerRegistry(),
      dataDir: tempDataDir(),
      log: (line) => {
        throw new Error(line);
      },
    });
    appWith(loaded);
    const put = async (fields: Record<string, string>) => (await call("/api/settings/plugins", "PUT", { tastytrade: fields })).body.plugins[0];
    const requiredKeys = (plugin: any) => plugin.settings.filter((s: any) => s.required).map((s: any) => s.key);

    const sandbox = (await call("/api/settings/plugins")).body.plugins[0];
    expect(sandbox.needsSetup).toBe(true);
    expect(requiredKeys(sandbox)).toEqual(["sandbox_client_secret", "sandbox_refresh_token"]);
    expect((await put({ sandbox_client_secret: "sb-secret" })).needsSetup).toBe(true);
    expect((await put({ sandbox_refresh_token: "sb-refresh" })).needsSetup).toBe(false);

    const production = await put({ order_environment: "production" });
    expect(production.needsSetup).toBe(true);
    expect(requiredKeys(production)).toEqual(["production_client_secret", "production_refresh_token"]);
    expect((await put({ production_client_secret: "prod-secret", production_refresh_token: "prod-refresh" })).needsSetup).toBe(false);
  });
});

describe("setup steps in /api/settings/plugins (Plugin API 2.4.0, #42)", () => {
  afterEach(async () => {
    const { resetPluginConnections } = await import("../plugins/connectionChecks.js");
    resetPluginConnections();
  });

  const GUIDED: LoadedPlugin = {
    name: "@acme/plugin-guided",
    id: "guided",
    description: "",
    enabledByDefault: false,
    trades: false,
    settings: [
      definePluginSetting({ key: "env", label: "Env", type: "select", options: ["sandbox", "production"], default: "sandbox" }),
      definePluginSetting({ key: "sandbox_token", label: "Sandbox token", type: "secret", required: { when: { setting: "env", is: "sandbox" } } }),
      definePluginSetting({ key: "production_token", label: "Production token", type: "secret", required: { when: { setting: "env", is: "production" } } }),
    ],
    connectionCheck: async () => ({ ok: true }),
    setupSteps: defineSetupSteps([
      { text: "Make an account.", url: "https://example.com/sign-up" },
      { text: "Paste your token.", settings: ["sandbox_token", "production_token"] },
      { text: "Press Check.", connected: true },
    ]),
  };
  const steps = async () => (await call("/api/settings/plugins")).body.plugins[0].setupSteps;

  it("lists each step with its kind, url and whether it is done, switched off or not; a plugin without steps has none", async () => {
    appWith([GUIDED, EXAMPLE]);
    const { plugins } = (await call("/api/settings/plugins")).body;
    expect(plugins[0].setupSteps).toEqual([
      { text: "Make an account.", url: "https://example.com/sign-up", kind: "info", done: false },
      { text: "Paste your token.", kind: "settings", done: false },
      { text: "Press Check.", kind: "connected", done: false },
    ]);
    expect(plugins[1]).not.toHaveProperty("setupSteps");
  });

  it("ticks a settings step from saved values, counting only the Settings whose when holds", async () => {
    appWith([GUIDED]);
    await call("/api/settings/plugins", "PUT", { guided: { sandbox_token: "s" } });
    expect((await steps())[1].done).toBe(true);
    await call("/api/settings/plugins", "PUT", { guided: { env: "production" } });
    expect((await steps())[1].done).toBe(false);
    process.env.ELDORADO_PLUGIN_GUIDED_PRODUCTION_TOKEN = "from-env";
    expect((await steps())[1].done).toBe(true);
  });

  it("ticks a connected step while the connection is connected, from Check or the plugin's own report", async () => {
    const { recordConnectionReport } = await import("../plugins/connectionChecks.js");
    appWith([GUIDED]);
    expect((await call("/api/settings/plugins/guided/check", "POST", {})).body.plugins[0].setupSteps[2].done).toBe(true);
    recordConnectionReport("guided", { ok: false, message: "Locked out." });
    expect((await steps())[2].done).toBe(false);
    recordConnectionReport("guided", { ok: true });
    expect((await steps())[2].done).toBe(true);
    expect((await steps())[0].done).toBe(false);
  });
});

// The acceptance test for #42 on the real tastytrade plugin: its five steps tick through a
// sandbox setup, simulated with saved values and a reported connection (no live credentials).
describe("a Setting its plugin saves itself, and a step's action (Plugin API 2.8.0, #124)", () => {
  const managed: LoadedPlugin = {
    ...EXAMPLE,
    id: "acme",
    settings: [definePluginSetting({ key: "sign_in", label: "Acme sign-in", type: "secret", perUser: true, managed: true })],
    setupSteps: defineSetupSteps([{ text: "Sign in.", settings: ["sign_in"], action: { label: "Sign in with Acme", path: "/sign-in" } }]),
  };

  it("lists both, and refuses a PUT of the Setting without repeating the value", async () => {
    appWith([managed]);
    const [plugin] = (await call("/api/settings/plugins")).body.plugins;
    expect(plugin.settings).toEqual([expect.objectContaining({ key: "sign_in", managed: true, set: false })]);
    expect(plugin.setupSteps).toEqual([
      { text: "Sign in.", kind: "settings", done: false, action: { label: "Sign in with Acme", path: "/sign-in" } },
    ]);
    for (const value of ["pasted-value", null]) {
      const refused = await call("/api/settings/plugins", "PUT", { acme: { sign_in: value } });
      expect(refused).toEqual({ status: 400, body: { error: "acme.sign_in is saved by the plugin itself, so it can't be changed here." } });
    }
  });
});

describe("the tastytrade plugin's setup steps (#42)", () => {
  afterEach(async () => {
    const { resetPluginConnections } = await import("../plugins/connectionChecks.js");
    resetPluginConnections();
  });

  it("declares five steps, which tick as the chosen environment's pair is saved and the connection passes", async () => {
    const { recordConnectionReport } = await import("../plugins/connectionChecks.js");
    const { loaded } = await loadServerPlugins({
      plugins: [{ name: "@crimsoncowlabs/el-dorado-plugin-tastytrade", enabled: true }],
      readPackageJson: () => ({ eldorado: { id: "tastytrade", pluginApi: 2 }, exports: { "./server": "./server.js" } }),
      importServerEntry: (name) => import(`${name}/server`),
      toolRegistry: (await import("../llm/toolRegistry.js")).createAiToolRegistry(),
      marketDataSources: createMarketDataSourceRegistry(),
      brokers: createBrokerRegistry(),
      dataDir: tempDataDir(),
      log: (line) => {
        throw new Error(line);
      },
    });
    appWith(loaded);
    const done = async () => ((await call("/api/settings/plugins")).body.plugins[0].setupSteps as any[]).map((s) => s.done);
    const put = (fields: Record<string, string>) => call("/api/settings/plugins", "PUT", { tastytrade: fields });

    const steps = (await call("/api/settings/plugins")).body.plugins[0].setupSteps;
    expect(steps.map((s: any) => s.kind)).toEqual(["info", "info", "info", "settings", "connected"]);
    expect(steps.slice(0, 2).map((s: any) => s.url)).toEqual(["https://developer.tastytrade.com/docs/authentication/oauth2", "https://developer.tastytrade.com/docs/sandbox"]);
    expect(await done()).toEqual([false, false, false, false, false]);

    await put({ sandbox_client_secret: "sb-secret" });
    expect((await done())[3]).toBe(false);
    await put({ sandbox_refresh_token: "sb-refresh" });
    expect((await done())[3]).toBe(true);
    // tastytrade connects with each User's own credentials (#65): the report is the first Admin's, who asks here.
    recordConnectionReport("tastytrade", { ok: true, message: "Sandbox: connected, 1 account." }, 1);
    expect(await done()).toEqual([false, false, false, true, true]);

    // Production's pair counts only once production is the Order Environment.
    await put({ order_environment: "production" });
    expect((await done())[3]).toBe(false);
  });
});

// The acceptance test for eodgooch/OpenTerminal#176: the real example plugin, loaded as index.ts loads it, is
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
    mountPluginSettingsRoutes(app, loaded);
    mountPluginRoutes(app, router);
    app.use("/api/ai", (await import("../auth.js")).actAs(), express.json(), aiRouter);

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

// The acceptance test for eodgooch/OpenTerminal#177: the real example plugin's "Proverb topic" Setting shows under
// it on the Plugins page, and changing it changes what the plugin does, with no restart; an
// env var overrides it and shows as set by environment.
describe("the example plugin's Proverb topic Setting", () => {
  it("is listed under the plugin, and saving it changes the proverb tool's topic with no restart", async () => {
    const { createAiToolRegistry } = await import("../llm/toolRegistry.js");
    const toolRegistry = createAiToolRegistry();
    const { loaded } = await loadServerPlugins({
      plugins: [{ name: "@crimsoncowlabs/el-dorado-plugin-example", enabled: true }],
      readPackageJson: () => ({ eldorado: { id: "example", pluginApi: 2 }, exports: { "./server": "./server.js" } }),
      importServerEntry: (name) => import(`${name}/server`),
      toolRegistry,
      marketDataSources: createMarketDataSourceRegistry(),
      brokers: createBrokerRegistry(),
      dataDir: tempDataDir(),
      log: (line) => {
        throw new Error(line);
      },
    });
    appWith(loaded);
    const proverbTopic = async () => ((await toolRegistry.get("example_market_proverb")!.run({}, { userId: 1 })) as { topic: string }).topic;

    const listed = (await call("/api/settings/plugins")).body.plugins[0].settings;
    expect(listed).toEqual([
      expect.objectContaining({ key: "topic", label: "Proverb topic", type: "select", value: "any", source: "default", editable: true, required: true, missing: false }),
      expect.objectContaining({ key: "sign_proverbs", type: "boolean", value: false, required: false }),
      expect.objectContaining({ key: "signature", type: "text", value: null, required: false }),
    ]);

    expect((await call("/api/settings/plugins", "PUT", { example: { topic: "crowd" } })).status).toBe(200);
    expect(await proverbTopic()).toBe("crowd");
    expect((await call("/api/settings/plugins", "PUT", { example: { topic: "patience" } })).status).toBe(200);
    expect(await proverbTopic()).toBe("patience");

    // Its signature is required only while signing is on (Plugin API 2.4.0, #40).
    expect((await call("/api/settings/plugins")).body.plugins[0].needsSetup).toBe(false);
    const signing = (await call("/api/settings/plugins", "PUT", { example: { sign_proverbs: true } })).body.plugins[0];
    expect(signing.needsSetup).toBe(true);
    expect(signing.settings[2]).toMatchObject({ key: "signature", required: true, missing: true });
    expect((await call("/api/settings/plugins", "PUT", { example: { signature: "Ada" } })).body.plugins[0].needsSetup).toBe(false);

    process.env.ELDORADO_PLUGIN_EXAMPLE_TOPIC = "risk";
    expect(await proverbTopic()).toBe("risk");
    expect((await call("/api/settings/plugins")).body.plugins[0].settings[0]).toMatchObject({
      value: "risk",
      source: "env",
      editable: false,
    });
  });
});

// The order of Market Data Sources (ADR-0011, eodgooch/OpenTerminal#195): the Plugins page lists, for each data
// kind, the sources that serve it, and saves the order the user sets as a stored Setting the
// registry reads on the next request.
describe("/api/settings/plugins/market-data-sources", () => {
  const ORDER_PATH = "/api/settings/plugins/market-data-sources";
  const plugin = (id: string): LoadedPlugin => ({ name: `@acme/plugin-${id}`, id, description: "", enabledByDefault: true, settings: [], trades: false });
  const quotes = async () => [];
  const priceBars = async () => [];
  /** Every source has option chains (Plugin API 2.12.0, #189); these serve none. */
  const optionChains = async () => null;

  /** Plugins a, b and c in plugins config order: all three serve quotes and option chains, b and c Price Bars; c is off. */
  function appWithSources() {
    const registry = createMarketDataSourceRegistry();
    registry.register({ pluginId: "a", enabled: () => true, source: { quotes, optionChains } });
    registry.register({ pluginId: "b", enabled: () => true, source: { quotes, priceBars, optionChains } });
    registry.register({ pluginId: "c", enabled: () => false, source: { quotes, priceBars, optionChains } });
    app = express();
    mountPluginSettingsRoutes(app, [plugin("a"), plugin("b"), plugin("c")], registry);
    return registry;
  }

  const source = (id: string, enabled = true) => ({ id, name: `@acme/plugin-${id}`, enabled });

  it("needs the API key", async () => {
    appWithSources();
    expect((await call(ORDER_PATH, "GET", undefined, {})).status).toBe(401);
  });

  it("lists each served kind's sources in the plugins config order by default", async () => {
    appWithSources();
    expect(await call(ORDER_PATH)).toEqual({
      status: 200,
      body: {
        kinds: [
          { kind: "quotes", order: "default", sources: [source("a"), source("b"), source("c", false)] },
          { kind: "priceBars", order: "default", sources: [source("b"), source("c", false)] },
          { kind: "optionChains", order: "default", sources: [source("a"), source("b"), source("c", false)] },
        ],
      },
    });
  });

  it("lists no kinds when no Plugin serves market data", async () => {
    app = express();
    mountPluginSettingsRoutes(app, [EXAMPLE], createMarketDataSourceRegistry());
    expect((await call(ORDER_PATH)).body).toEqual({ kinds: [] });
  });

  it("saves an order, which routing follows on the next request, and null puts the default back", async () => {
    const registry = appWithSources();
    const saved = await call(ORDER_PATH, "PUT", { quotes: ["c", "b", "a"] });
    expect(saved.status).toBe(200);
    expect(saved.body.kinds[0]).toEqual({ kind: "quotes", order: "stored", sources: [source("c", false), source("b"), source("a")] });
    expect(registry.quoteSources().map((s) => s.name)).toEqual(["plugin:b", "plugin:a"]);
    expect((await call(ORDER_PATH)).body).toEqual(saved.body);

    const reset = await call(ORDER_PATH, "PUT", { quotes: null });
    expect(reset.body.kinds[0]).toMatchObject({ kind: "quotes", order: "default" });
    expect(registry.quoteSources().map((s) => s.name)).toEqual(["plugin:a", "plugin:b"]);
  });

  it("skips a Plugin a saved order names that has since been removed", async () => {
    const registry = appWithSources();
    // As if saved while a Plugin "gone", since removed from the plugins config, was installed.
    sqlite.prepare("INSERT INTO settings (name, value) VALUES (?, ?)").run("marketData.quotes.order", JSON.stringify(["gone", "b", "a"]));
    expect((await call(ORDER_PATH)).body.kinds[0]).toEqual({
      kind: "quotes",
      order: "stored",
      sources: [source("b"), source("a"), source("c", false)],
    });
    expect(registry.quoteSources().map((s) => s.name)).toEqual(["plugin:b", "plugin:a"]);
  });

  it.each([
    [["quotes"], /Expected an object/],
    [{ priceBars: ["c", "b"], news: ["a"] }, /news isn't a data kind/],
    [{ priceBars: ["c", "b"], quotes: "a,b" }, /quotes must be a list of Plugin ids, or null/],
    [{ priceBars: ["c", "b"], quotes: ["a", "a"] }, /quotes names a twice/],
    [{ priceBars: ["c", "b", "a"] }, /a doesn't serve priceBars/],
  ])("refuses %j and saves nothing", async (body, error) => {
    appWithSources();
    const res = await call(ORDER_PATH, "PUT", body);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(error);
    expect((await call(ORDER_PATH)).body.kinds.map((k: { order: string }) => k.order)).toEqual(["default", "default", "default"]);
  });
});

// Trade Grants (ADR-0011, eodgooch/OpenTerminal#203): a Plugin that declared it trades is listed with its Trade Grant,
// off by default and apart from its on/off switch, and the user grants or revokes it in the same
// PUT. Each grant or revoke is an Audit Log Entry of type trade_grant.
describe("Trade Grants in /api/settings/plugins", () => {
  const BOT: LoadedPlugin = { name: "@acme/plugin-bot", id: "bot", description: "", enabledByDefault: true, settings: [], trades: true };

  async function tradeGrantAudits(from: number) {
    const { db } = await import("../db.js");
    return (
      db.prepare("SELECT summary, detail FROM audit_log WHERE event_type = 'trade_grant' AND id > ? ORDER BY id").all(from) as Array<{
        summary: string;
        detail: string;
      }>
    ).map((r) => ({ summary: r.summary, detail: JSON.parse(r.detail) }));
  }

  async function lastAuditId() {
    const { db } = await import("../db.js");
    return (db.prepare("SELECT IFNULL(MAX(id), 0) AS id FROM audit_log").get() as { id: number }).id;
  }

  it("lists a trading Plugin's grant, off by default, and none for a Plugin that doesn't trade", async () => {
    appWith([EXAMPLE, BOT]);
    const { plugins } = (await call("/api/settings/plugins")).body;
    expect(plugins[0]).not.toHaveProperty("tradeGrant");
    expect(plugins[1]).toEqual({ id: "bot", name: "@acme/plugin-bot", description: "", enabled: true, source: "default", editable: true, settings: [], needsSetup: false, tradeGrant: false });
  });

  it("grants and revokes it apart from switching the Plugin, auditing each change once", async () => {
    appWith([BOT]);
    const from = await lastAuditId();
    const granted = await call("/api/settings/plugins", "PUT", { bot: { tradeGrant: true } });
    expect(granted.status).toBe(200);
    expect(granted.body.plugins[0]).toMatchObject({ enabled: true, source: "default", tradeGrant: true });
    // Saving the same value again changes nothing, so it isn't audited again.
    await call("/api/settings/plugins", "PUT", { bot: { tradeGrant: true } });
    const revoked = await call("/api/settings/plugins", "PUT", { bot: { tradeGrant: false, enabled: false } });
    expect(revoked.body.plugins[0]).toMatchObject({ enabled: false, tradeGrant: false });
    expect(await tradeGrantAudits(from)).toEqual([
      { summary: "Trade Grant given to bot", detail: { pluginId: "bot", granted: true } },
      { summary: "Trade Grant revoked from bot", detail: { pluginId: "bot", granted: false } },
    ]);
  });

  it("refuses a grant for a Plugin that doesn't trade, or a value that isn't true or false, saving nothing", async () => {
    appWith([EXAMPLE, BOT]);
    const notTrading = await call("/api/settings/plugins", "PUT", { bot: { tradeGrant: true }, example: { tradeGrant: true } });
    expect(notTrading).toMatchObject({ status: 400, body: { error: expect.stringMatching(/example doesn't trade/) } });
    const bad = await call("/api/settings/plugins", "PUT", { bot: { tradeGrant: "yes" } });
    expect(bad).toMatchObject({ status: 400, body: { error: expect.stringMatching(/bot\.tradeGrant must be true or false/) } });
    expect((await call("/api/settings/plugins")).body.plugins[1].tradeGrant).toBe(false);
  });
});

describe("connection checks in /api/settings/plugins (Plugin API 1.2.0, eodgooch/OpenTerminal#204)", () => {
  afterEach(async () => {
    const { resetPluginConnections } = await import("../plugins/connectionChecks.js");
    resetPluginConnections();
  });

  function checked(id: string, connectionCheck: LoadedPlugin["connectionCheck"]): LoadedPlugin {
    return { name: `@acme/plugin-${id}`, id, description: "", enabledByDefault: false, settings: [], trades: false, connectionCheck };
  }

  it("lists a checked Plugin's connection as not checked yet, and none for a Plugin without a check", async () => {
    appWith([EXAMPLE, checked("broker", async () => ({ ok: true }))]);
    const { plugins } = (await call("/api/settings/plugins")).body;
    expect(plugins[0]).not.toHaveProperty("connection");
    expect(plugins[1].connection).toEqual({ state: "not-checked" });
  });

  it("runs the check on Check, even with the Plugin switched off, and keeps its answer", async () => {
    const check = vi.fn(async () => ({ ok: true as const, message: "Production: connected, 2 accounts." }));
    appWith([checked("broker", check)]);
    const res = await call("/api/settings/plugins/broker/check", "POST", {});
    expect(res.status).toBe(200);
    expect(res.body.plugins[0].connection).toEqual({
      state: "ok",
      message: "Production: connected, 2 accounts.",
      checkedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
    });
    expect((await call("/api/settings/plugins")).body.plugins[0].connection.state).toBe("ok");
    expect(check).toHaveBeenCalledTimes(1);
  });

  it("shows a failed check's reason, and a check that throws or answers nonsense as failed", async () => {
    for (const [check, message] of [
      [async () => ({ ok: false as const, message: "Bad credentials." }), "Bad credentials."],
      [async () => Promise.reject(new Error("socket hang up")), "The check failed: socket hang up"],
      [async () => "yes" as never, "The check gave no answer."],
    ] as const) {
      appWith([checked("broker", check)]);
      const res = await call("/api/settings/plugins/broker/check", "POST", {});
      expect(res.body.plugins[0].connection).toMatchObject({ state: "failed", message });
    }
  });

  it("answers 404 for a Plugin with neither a status nor a connection check", async () => {
    appWith([EXAMPLE]);
    expect((await call("/api/settings/plugins/example/check", "POST", {})).status).toBe(404);
  });
});

describe("a Broker's check when the Settings board loads (#88)", () => {
  afterEach(async () => {
    vi.useRealTimers();
    const { resetPluginConnections } = await import("../plugins/connectionChecks.js");
    resetPluginConnections();
  });

  /** A Broker Plugin: per-user credentials, switched on, with a connection check. */
  function broker(connectionCheck: LoadedPlugin["connectionCheck"], { enabled = true, required = false } = {}): LoadedPlugin {
    return {
      name: "@acme/plugin-broker",
      id: "broker",
      description: "",
      enabledByDefault: enabled,
      trades: false,
      settings: [definePluginSetting({ key: "token", label: "Token", type: "secret", perUser: true, required })],
      connectionCheck,
    };
  }
  const onLoad = () => call("/api/settings/plugins/broker/check-on-load", "POST", {});

  it("checks a Broker not checked yet, and shows a refused check as failed with its message", async () => {
    const check = vi.fn(async () => ({ ok: false as const, message: "tastytrade refused the credentials." }));
    appWith([broker(check)]);
    const res = await onLoad();
    expect(res.status).toBe(200);
    expect(res.body.plugins[0].connection).toMatchObject({ state: "failed", message: "tastytrade refused the credentials." });
    expect(check).toHaveBeenCalledTimes(1);
  });

  it("doesn't check again within 5 minutes, but does after, and Check always does", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const check = vi.fn(async () => ({ ok: true as const }));
    appWith([broker(check)]);
    await onLoad();
    vi.setSystemTime(Date.now() + 4 * 60_000);
    expect((await onLoad()).body.plugins[0].connection.state).toBe("ok");
    expect(check).toHaveBeenCalledTimes(1);
    await call("/api/settings/plugins/broker/check", "POST", {});
    expect(check).toHaveBeenCalledTimes(2);
    vi.setSystemTime(Date.now() + 5 * 60_000);
    await onLoad();
    expect(check).toHaveBeenCalledTimes(3);
  });

  it("runs one check for two loads at once", async () => {
    const { runOnLoadConnectionCheck } = await import("../plugins/connectionChecks.js");
    let answer!: (value: { ok: true }) => void;
    const check = vi.fn(() => new Promise<{ ok: true }>((resolve) => (answer = resolve)));
    const both = Promise.all([runOnLoadConnectionCheck("broker", check, { userId: 1 }), runOnLoadConnectionCheck("broker", check, { userId: 1 })]);
    await vi.waitFor(() => expect(check).toHaveBeenCalled());
    answer({ ok: true });
    const [first, second] = await both;
    expect(check).toHaveBeenCalledTimes(1);
    expect([first.state, second.state]).toEqual(["ok", "ok"]);
  });

  it("shows a check that gives no answer in time as unreachable", async () => {
    const { runConnectionCheck } = await import("../plugins/connectionChecks.js");
    const status = await runConnectionCheck("broker", () => new Promise(() => {}), { userId: 1, timeoutMs: 10 });
    expect(status).toMatchObject({ state: "failed", reason: "unreachable" });
  });

  it("checks nothing while the Broker is off or the User's credentials are missing", async () => {
    const check = vi.fn(async () => ({ ok: true as const }));
    for (const plugin of [broker(check, { enabled: false }), broker(check, { required: true })]) {
      appWith([plugin]);
      const res = await onLoad();
      expect(res.status).toBe(200);
      expect(res.body.plugins[0].connection).toEqual({ state: "not-checked" });
    }
    expect(check).not.toHaveBeenCalled();
  });

  it("answers 404 for a Plugin that isn't a Broker with a check: nothing of the server's is checked on load", async () => {
    const check = vi.fn(async () => ({ ok: true as const }));
    appWith([{ ...broker(check), settings: [] }, EXAMPLE]);
    expect((await onLoad()).status).toBe(404);
    expect((await call("/api/settings/plugins/example/check-on-load", "POST", {})).status).toBe(404);
    expect(check).not.toHaveBeenCalled();
  });
});
