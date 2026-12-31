import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readInstalledPackageJson } from "@crimsoncowlabs/el-dorado-plugin-api/loader";
import { memorySettingsStore, setPluginEnabled, setSettingsStore } from "../config.js";
import type { LoadedPlugin } from "../plugins/loader.js";
import { definePluginSetting } from "../plugins/settings.js";
import { createAiToolRegistry } from "./toolRegistry.js";

// The AI assistant's get_app_help (#221): steps in the app's own labels with a link, from the App
// Help catalogue, for each User as their role allows. The tastytrade Plugin is loaded through the
// real loader, so a renamed Order Environment or option label shows up here. db.ts opens DATA_DIR
// on import, so the tool is imported once a throwaway one is set.

const here = dirname(fileURLToPath(import.meta.url));
let tmpDir: string;
let tools: typeof import("./helpTools.js");
let catalogue: typeof import("../settingsCatalogue.js");
let db: (typeof import("../db.js"))["db"];
let tastytrade: LoadedPlugin;

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "el-dorado-help-tools-test-"));
  process.env.DATA_DIR = tmpDir;
  ({ db } = await import("../db.js"));
  tools = await import("./helpTools.js");
  catalogue = await import("../settingsCatalogue.js");
  const { loadServerPlugins } = await import("../plugins/loader.js");
  const { createBrokerRegistry } = await import("../plugins/brokers.js");
  const { createMarketDataSourceRegistry } = await import("../plugins/marketDataSources.js");
  setSettingsStore(memorySettingsStore());
  const { loaded } = await loadServerPlugins({
    plugins: [{ name: "@crimsoncowlabs/el-dorado-plugin-tastytrade", enabled: false }],
    readPackageJson: (name) => readInstalledPackageJson(name, here),
    importServerEntry: (name) => import(`${name}/server`),
    toolRegistry: createAiToolRegistry(),
    marketDataSources: createMarketDataSourceRegistry(),
    brokers: createBrokerRegistry(),
    dataDir: join(tmpDir, "plugins"),
    log: (line) => {
      throw new Error(line);
    },
  });
  [tastytrade] = loaded;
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
  catalogue.setInstalledPlugins([tastytrade]);
});

afterEach(() => {
  setSettingsStore(null);
  catalogue.setInstalledPlugins([]);
});

// A Broker with an Order Environment but credentials of its own, not tastytrade's (and one with none).
const orderEnvironment = (defaultValue: string) => ({
  key: "order_environment",
  label: "Order Environment",
  type: "select",
  options: [
    { value: "sandbox", label: "Sandbox" },
    { value: "production", label: "Production" },
  ],
  default: defaultValue,
  perUser: true,
});
const fakeBroker = (id: string, settings: unknown[]): LoadedPlugin => ({
  name: `@crimsoncowlabs/el-dorado-plugin-${id}`,
  id,
  description: "",
  enabledByDefault: true,
  trades: true,
  settings: settings.map(definePluginSetting),
});
const acme = fakeBroker("acme", [
  orderEnvironment("production"),
  { key: "live_api_key", label: "Live API key", type: "secret", perUser: true, required: { when: { setting: "order_environment", is: "production" } } },
  { key: "paper_api_key", label: "Paper API key", type: "secret", perUser: true, required: { when: { setting: "order_environment", is: "sandbox" } } },
]);
const bare = fakeBroker("bare", [orderEnvironment("production")]);

const ANN = { userId: 1 };
const BEA = { userId: 2 };

describe("get_app_help", () => {
  it("gives the steps and link to switch tastytrade to production, in the labels its Plugin declares", async () => {
    setPluginEnabled("tastytrade", true);
    const result = await tools.runGetAppHelpTool({ topic: "order-environment-production" }, BEA);
    expect(result).toEqual({
      ok: true,
      help: expect.objectContaining({
        refused: true,
        link: "/settings/brokers/tastytrade",
        steps: [
          "Open [Settings › tastytrade](/settings/brokers/tastytrade).",
          "Set **Order Environment** to **Production (real money)**.",
          "Fill in **Production client secret** and **Production refresh token** if they aren't set.",
          "Press **Save**, then **Check**.",
          "Link a production account with **LINK ACCOUNT** in a **Portfolio** widget on the [Workspace](/).",
        ],
      }),
    });
  });

  it("names another Broker's own credentials for its Order Environment, and none when it declares none", async () => {
    catalogue.setInstalledPlugins([tastytrade, acme, bare]);
    const steps = async (topic: string, broker: string) => {
      const result = await tools.runGetAppHelpTool({ topic, broker }, BEA);
      if (!result.ok) throw new Error(result.error);
      return result.help.steps;
    };
    expect((await steps("order-environment-production", "acme"))[2]).toBe("Fill in **Live API key** if it isn't set.");
    expect((await steps("order-environment-sandbox", "acme"))[2]).toBe("Fill in **Paper API key** if it isn't set.");
    for (const topic of ["order-environment-production", "order-environment-sandbox"]) {
      for (const step of [...(await steps(topic, "acme")), ...(await steps(topic, "bare"))]) {
        expect(step).not.toMatch(/client secret|refresh token|Fill in .*Paper.*Live|Fill in .*Live.*Paper/);
      }
      expect((await steps(topic, "bare")).some((s) => s.startsWith("Fill in"))).toBe(false);
    }
  });

  it("has an Admin switch a Broker's Plugin on first, and tells a non-Admin only an Admin can", async () => {
    // Switched off, as it loaded.
    const ann = await tools.runGetAppHelpTool({ topic: "link-account", broker: "tastytrade" }, ANN);
    expect(ann.ok && ann.help.steps[0]).toBe(
      "Switch its Plugin on: open [Settings › tastytrade Plugin](/settings/plugins/tastytrade), tick **On** and press **Save**."
    );
    const bea = await tools.runGetAppHelpTool({ topic: "link-account", broker: "tastytrade" }, BEA);
    expect(bea).toMatchObject({ ok: true, help: { steps: [], link: null, adminOnly: expect.stringContaining("only an Admin") } });
  });

  it("gives a settings item's steps, a Server item's to an Admin alone", async () => {
    expect(await tools.runGetAppHelpTool({ item: "sign-up" }, ANN)).toMatchObject({ ok: true, help: { link: "/settings/sign-up" } });
    expect(await tools.runGetAppHelpTool({ item: "sign-up" }, BEA)).toMatchObject({ ok: true, help: { steps: [], link: null } });
  });

  it("asks for a topic or an item, and knows no other User", async () => {
    expect(await tools.runGetAppHelpTool({}, BEA)).toMatchObject({ ok: false, error: expect.stringMatching(/^pass topic or item/) });
    expect(await tools.runGetAppHelpTool({ topic: "import-statement" }, { userId: 99 })).toEqual({ ok: false, error: "no such User" });
  });

  it("offers each topic by its id", () => {
    const topic = (tools.GET_APP_HELP_TOOL.parameters as unknown as { properties: { topic: { enum: string[] } } }).properties.topic.enum;
    expect(topic).toContain("broker-unavailable");
    expect(topic).toContain("trading-switch-on");
  });
});
