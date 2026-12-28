import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readInstalledPackageJson } from "@crimsoncowlabs/el-dorado-plugin-api/loader";
import { memorySettingsStore, setSettingsStore } from "../config.js";
import { createAiToolRegistry } from "../llm/toolRegistry.js";
import { createBrokerRegistry } from "./brokers.js";
import { loadServerPlugins } from "./loader.js";
import { createMarketDataSourceRegistry } from "./marketDataSources.js";
import { tempDataDir } from "./dataDir.testSupport.js";

// The tastytrade plugin (ADR-0011, eodgooch/OpenTerminal#204, eodgooch/OpenTerminal#205, eodgooch/OpenTerminal#206), loaded through the real loader from its installed
// package, the way the batteries-included image loads it: switched off, with no credentials.
// Its own tests (plugins/tastytrade) cover OAuth, DXLink, quotes, Price Bars, option chains and the
// Broker (accounts, positions, fills and the account streamer) against fixtures.
const here = dirname(fileURLToPath(import.meta.url));
const NAME = "@crimsoncowlabs/el-dorado-plugin-tastytrade";

describe("the tastytrade plugin", () => {
  afterEach(() => {
    setSettingsStore(null);
    vi.unstubAllGlobals();
  });

  it("loads switched off, with its Order Environment and secret Settings, a quote, Price Bar and option chain source, a Broker and a connection check", async () => {
    const values = new Map<string, string>();
    setSettingsStore(memorySettingsStore(values));
    const marketDataSources = createMarketDataSourceRegistry();
    const brokers = createBrokerRegistry();
    const { loaded } = await loadServerPlugins({
      plugins: [{ name: NAME, enabled: false }],
      readPackageJson: (name) => readInstalledPackageJson(name, here),
      importServerEntry: (name) => import(`${name}/server`),
      toolRegistry: createAiToolRegistry(),
      marketDataSources,
      brokers,
      dataDir: tempDataDir(),
      log: (line) => {
        throw new Error(line);
      },
    });
    const [plugin] = loaded;
    expect(plugin.id).toBe("tastytrade");
    // Its package homepage, the Plugins page's Docs link (Plugin API 2.4.0, #41).
    expect(plugin.homepage).toBe("https://github.com/CrimsonCowLabs/el-dorado#use-tastytrade-for-market-data-and-your-accounts");
    expect(plugin.settings.map((s) => [s.key, s.type])).toEqual([
      ["order_environment", "select"],
      ["production_client_secret", "secret"],
      ["production_refresh_token", "secret"],
      ["sandbox_client_secret", "secret"],
      ["sandbox_refresh_token", "secret"],
    ]);
    expect(marketDataSources.sources("quotes").sources).toEqual([expect.objectContaining({ pluginId: "tastytrade", enabled: false })]);
    expect(marketDataSources.sources("priceBars").sources).toEqual([expect.objectContaining({ pluginId: "tastytrade", enabled: false })]);
    expect(marketDataSources.sources("optionChains").sources).toEqual([expect.objectContaining({ pluginId: "tastytrade", enabled: false })]);
    // The real registry checked its Broker against the contract.
    expect(brokers.list()).toEqual([expect.objectContaining({ id: "tastytrade", name: "tastytrade", enabled: false })]);

    // With nothing set, the check says what to set and calls nobody.
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    expect(await plugin.connectionCheck!()).toMatchObject({ ok: false, message: expect.stringMatching(/client secret and refresh token/) });
    expect(fetch).not.toHaveBeenCalled();
  });
});
