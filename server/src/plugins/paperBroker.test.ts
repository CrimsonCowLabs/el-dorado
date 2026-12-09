import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { readInstalledPackageJson } from "@crimsoncowlabs/el-dorado-plugin-api/loader";
import { setPluginEnabled, setSettingsStore } from "../config.js";
import { createAiToolRegistry } from "../llm/toolRegistry.js";
import { createBrokerRegistry } from "./brokers.js";
import { loadServerPlugins } from "./loader.js";
import { createMarketDataSourceRegistry } from "./marketDataSources.js";

// The paper-broker plugin (ADR-0011, #196), the reference Broker, loaded through the real
// loader from its installed package, the way the batteries-included image loads it.
const here = dirname(fileURLToPath(import.meta.url));
const NAME = "@crimsoncowlabs/el-dorado-plugin-paper-broker";

async function load(enabled: boolean) {
  const brokers = createBrokerRegistry();
  const { loaded } = await loadServerPlugins({
    plugins: [{ name: NAME, enabled }],
    readPackageJson: (name) => readInstalledPackageJson(name, here),
    importServerEntry: (name) => import(`${name}/server`),
    toolRegistry: createAiToolRegistry(),
    marketDataSources: createMarketDataSourceRegistry(),
    brokers,
    log: (line) => {
      throw new Error(line);
    },
  });
  return { brokers, loaded };
}

describe("the paper-broker plugin", () => {
  afterEach(() => setSettingsStore(null));

  it("loads and registers the Paper broker under its id, with its seeded accounts", async () => {
    const { brokers, loaded } = await load(true);
    expect(loaded.map((p) => p.id)).toEqual(["paper-broker"]);
    expect(brokers.list()).toMatchObject([{ id: "paper-broker", name: "Paper broker", enabled: true, limits: { maxLegs: 4 } }]);
    const accounts = await brokers.get("paper-broker")!.accounts();
    expect(accounts.map((a) => a.id)).toEqual(["PAPER-MARGIN", "PAPER-IRA"]);
    expect((await brokers.get("paper-broker")!.positions("PAPER-MARGIN")).length).toBeGreaterThan(0);
  });

  it("starts switched off when its config entry says so, as in the batteries-included image", async () => {
    const values = new Map<string, string>();
    setSettingsStore({ get: (n) => values.get(n), set: (n, v) => void values.set(n, v), delete: (n) => void values.delete(n) });
    const { brokers } = await load(false);
    expect(brokers.list()).toMatchObject([{ id: "paper-broker", enabled: false }]);
    expect(brokers.get("paper-broker")).toBeUndefined();
    setPluginEnabled("paper-broker", true);
    expect(brokers.get("paper-broker")).toBeDefined();
  });
});
