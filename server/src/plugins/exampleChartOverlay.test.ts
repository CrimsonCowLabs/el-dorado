import express from "express";
import type { AddressInfo } from "node:net";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { actAs } from "../auth.js";
import { memorySettingsStore, setPluginEnabled, setSettingsStore } from "../config.js";
import { createAiToolRegistry } from "../llm/toolRegistry.js";
import { registerCoreChartOverlays } from "../chartOverlays/builtins.js";
import { createChartOverlayRegistry } from "../chartOverlays/registry.js";
import { chartOverlaysRouter } from "../routes/chartOverlays.js";
import { loadServerPlugins } from "./loader.js";
import { createMarketDataSourceRegistry } from "./marketDataSources.js";
import { createBrokerRegistry } from "./brokers.js";
import { tempDataDir } from "./dataDir.testSupport.js";

// Plugin API 2.12.0 (#164), end to end with the real example plugin: loaded through the real loader
// beside the core's own Chart Overlays, its Proverbs are listed for the chart's Overlays menu and
// answered by the server while the plugin is on, and neither while it is switched off.

const chartOverlays = createChartOverlayRegistry();
registerCoreChartOverlays(chartOverlays, {
  earningsReports: async () => [],
  nextEarnings: async () => null,
  insiderTrades: async () => [],
  congressTrades: async () => [],
  optionChain: async () => { throw new Error("no chains here"); },
  riskFreeRate: async () => 0.04,
  optionsLevelsHistory: async () => [],
});

const app = express();
app.use("/api/chart-overlays", actAs(), chartOverlaysRouter(chartOverlays));

beforeAll(async () => {
  const { loaded } = await loadServerPlugins({
    plugins: [{ name: "@crimsoncowlabs/el-dorado-plugin-example", enabled: true }],
    readPackageJson: () => ({ eldorado: { id: "example", pluginApi: 2 }, exports: { "./server": "./server.js" } }),
    importServerEntry: (name) => import(`${name}/server`),
    toolRegistry: createAiToolRegistry(),
    marketDataSources: createMarketDataSourceRegistry(),
    brokers: createBrokerRegistry(),
    chartOverlays,
    dataDir: tempDataDir(),
    log: (line) => {
      throw new Error(line);
    },
  });
  expect(loaded.map((p) => p.id)).toEqual(["example"]);
});
afterEach(() => setSettingsStore(null));

async function call(path: string) {
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/chart-overlays${path}`);
    return { status: res.status, body: await res.json() };
  } finally {
    server.close();
  }
}

describe("the example plugin's Chart Overlay", () => {
  it("is listed and answered while the plugin is on, and neither while it is switched off", async () => {
    setSettingsStore(memorySettingsStore(new Map()));
    const listed = async () => ((await call("/")).body.overlays as Array<{ key: string }>).map((o) => o.key);
    const proverbs = () => call("/example:proverbs/events?symbol=AAPL");

    expect(await listed()).toEqual(["earnings", "insider", "congress", "options-levels", "example:proverbs"]);
    const on = await proverbs();
    expect(on.status).toBe(200);
    expect(on.body.events).toHaveLength(12);
    expect(on.body.events[0]).toMatchObject({ date: expect.stringMatching(/^\d{4}-\d{2}-01$/), title: expect.stringMatching(/proverb$/) });

    setPluginEnabled("example", false);
    expect(await listed()).toEqual(["earnings", "insider", "congress", "options-levels"]);
    expect((await proverbs()).status).toBe(404);

    setPluginEnabled("example", true);
    expect(await listed()).toContain("example:proverbs");
  });
});
