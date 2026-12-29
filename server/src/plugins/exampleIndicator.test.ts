import express from "express";
import type { AddressInfo } from "node:net";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { memorySettingsStore, setPluginEnabled, setSettingsStore } from "../config.js";
import { createAiToolRegistry } from "../llm/toolRegistry.js";
import { CORE_INDICATORS, registerCoreIndicators } from "../indicators/builtins.js";
import { createIndicatorRegistry } from "../indicators/registry.js";
import { indicatorsRouter } from "../routes/indicators.js";
import { loadServerPlugins } from "./loader.js";
import { createMarketDataSourceRegistry } from "./marketDataSources.js";
import { createBrokerRegistry } from "./brokers.js";
import { tempDataDir } from "./dataDir.testSupport.js";

// Plugin API 2.12.0 (#162), end to end with the real example plugin: loaded through the real loader
// beside the core's own Indicators, its Momentum is listed for the chart's dialog and calculated by
// the server while the plugin is on, and neither while it is switched off.

const indicators = createIndicatorRegistry();
registerCoreIndicators(indicators);

beforeAll(async () => {
  const { loaded } = await loadServerPlugins({
    plugins: [{ name: "@crimsoncowlabs/el-dorado-plugin-example", enabled: true }],
    readPackageJson: () => ({ eldorado: { id: "example", pluginApi: 2 }, exports: { "./server": "./server.js" } }),
    importServerEntry: (name) => import(`${name}/server`),
    toolRegistry: createAiToolRegistry(),
    marketDataSources: createMarketDataSourceRegistry(),
    brokers: createBrokerRegistry(),
    indicators,
    dataDir: tempDataDir(),
    log: (line) => {
      throw new Error(line);
    },
  });
  expect(loaded.map((p) => p.id)).toEqual(["example"]);
});
afterEach(() => setSettingsStore(null));

async function call(path: string, body?: unknown) {
  const app = express();
  app.use("/api/indicators", express.json(), indicatorsRouter(indicators, vi.fn()));
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/indicators${path}`;
    const res = await fetch(url, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return res.json();
  } finally {
    server.close();
  }
}

const rows = [10, 11, 13, 12, 15].map((close, i) => [i * 86_400, close, close, close, close, 0]);

describe("the example plugin's Indicator", () => {
  it("is listed and calculated while the plugin is on, and neither while it is switched off", async () => {
    setSettingsStore(memorySettingsStore(new Map()));
    const listed = async () => ((await call("/")).indicators as Array<{ key: string }>).map((i) => i.key);
    const momentum = async () => (await call("/calculate", { bars: rows, indicators: [{ indicator: "example:momentum", params: { length: 2 } }] })).results[0];

    expect(await listed()).toEqual([...CORE_INDICATORS.map((d) => d.id), "example:momentum"]);
    expect(await momentum()).toEqual({ values: { momentum: [null, null, 3, 1, 2] } });

    setPluginEnabled("example", false);
    expect(await listed()).toEqual(CORE_INDICATORS.map((d) => d.id));
    expect((await momentum()).error).toMatch(/switched off/);

    setPluginEnabled("example", true);
    expect(await listed()).toContain("example:momentum");
  });
});
