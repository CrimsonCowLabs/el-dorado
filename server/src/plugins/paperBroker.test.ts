import express from "express";
import type { AddressInfo } from "node:net";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readInstalledPackageJson } from "@crimsoncowlabs/el-dorado-plugin-api/loader";
import { actAs } from "../auth.js";
import { setPluginEnabled, memorySettingsStore, setSettingsStore } from "../config.js";
import { createAiToolRegistry } from "../llm/toolRegistry.js";
import { createBrokerRegistry } from "./brokers.js";
import { loadServerPlugins } from "./loader.js";
import { pluginConnectionStatus, resetPluginConnections, runConnectionCheck } from "./connectionChecks.js";
import { createMarketDataSourceRegistry } from "./marketDataSources.js";
import { tempDataDir } from "./dataDir.testSupport.js";

// The paper-broker plugin (ADR-0011, eodgooch/OpenTerminal#196), the reference Broker, loaded through the real
// loader from its installed package, the way the batteries-included image loads it.
const here = dirname(fileURLToPath(import.meta.url));
const NAME = "@crimsoncowlabs/el-dorado-plugin-paper-broker";

/** Loading must log nothing; `log` takes the lines after that (an ignored connection report's). */
async function load(enabled: boolean, log: (line: string) => void = () => {}) {
  const brokers = createBrokerRegistry();
  let loading = true;
  const { loaded, router } = await loadServerPlugins({
    plugins: [{ name: NAME, enabled }],
    readPackageJson: (name) => readInstalledPackageJson(name, here),
    importServerEntry: (name) => import(`${name}/server`),
    toolRegistry: createAiToolRegistry(),
    marketDataSources: createMarketDataSourceRegistry(),
    brokers,
    dataDir: tempDataDir(),
    log: (line) => {
      if (loading) throw new Error(line);
      log(line);
    },
  });
  loading = false;
  return { brokers, loaded, router };
}

describe("the paper-broker plugin", () => {
  afterEach(() => setSettingsStore(null));

  it("loads and registers the Paper broker under its id, with its seeded accounts", async () => {
    const { brokers, loaded } = await load(true);
    expect(loaded.map((p) => p.id)).toEqual(["paper-broker"]);
    expect(brokers.list()).toMatchObject([{ id: "paper-broker", name: "Paper broker", enabled: true, limits: { maxLegs: 4 } }]);
    const accounts = await brokers.get("paper-broker", 1)!.accounts();
    expect(accounts.map((a) => a.id)).toEqual(["PAPER-MARGIN", "PAPER-IRA"]);
    expect((await brokers.get("paper-broker", 1)!.positions("PAPER-MARGIN")).length).toBeGreaterThan(0);
  });

  it("starts switched off when its config entry says so, as in the batteries-included image", async () => {
    const values = new Map<string, string>();
    setSettingsStore(memorySettingsStore(values));
    const { brokers } = await load(false);
    expect(brokers.list()).toMatchObject([{ id: "paper-broker", enabled: false }]);
    expect(brokers.get("paper-broker", 1)).toBeUndefined();
    setPluginEnabled("paper-broker", true);
    expect(brokers.get("paper-broker", 1)).toBeDefined();
  });

  // Plugin API 2.2.0 (#33): its POST /connection reports a connection, so the flow can be tried
  // with no broker credentials; the next Check overwrites the report.
  it("reports the connection POSTed to it, which the next Check overwrites", async () => {
    resetPluginConnections();
    const values = new Map<string, string>();
    setSettingsStore(memorySettingsStore(values));
    const log = vi.fn<(line: string) => void>();
    const { loaded, router } = await load(true, log);
    const app = express();
    app.use("/api/plugins", actAs(), router!);
    const server = app.listen(0);
    await new Promise((r) => server.once("listening", r));
    const post = (body: unknown) =>
      fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/plugins/paper-broker/connection`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    try {
      expect((await post({ ok: false, message: "Simulated lost connection." })).status).toBe(202);
      expect(pluginConnectionStatus("paper-broker")).toMatchObject({ state: "failed", message: "Simulated lost connection." });
      expect((await post({ ok: false })).status).toBe(202);
      expect(log).toHaveBeenCalledOnce();
      expect(pluginConnectionStatus("paper-broker")).toMatchObject({ state: "failed", message: "Simulated lost connection." });
      await post({ ok: true, message: "Back." });
      expect(pluginConnectionStatus("paper-broker")).toMatchObject({ state: "ok", message: "Back." });
      await post({ ok: false, message: "Lost again." });
      await runConnectionCheck("paper-broker", loaded[0].connectionCheck!);
      expect(pluginConnectionStatus("paper-broker")).toMatchObject({ state: "ok", message: expect.stringMatching(/simulated/) });
    } finally {
      server.close();
    }
  });
});
