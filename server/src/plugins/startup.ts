// Wires loadServerPlugins to the real world: the `plugins` config on disk, installed npm
// packages and the server's shared AI tool registry. Kept apart from loader.ts so the loader
// stays testable with in-memory fakes.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readInstalledPackageJson, readPluginsConfig } from "@crimsoncowlabs/el-dorado-plugin-api/loader";
import { aiToolRegistry } from "../llm/aiTools.js";
import { envString } from "../env.js";
import { dataDir } from "../db.js";
import { loadServerPlugins, type LoadServerPluginsResult } from "./loader.js";
import { brokerRegistry } from "./brokers.js";
import { marketDataSourceRegistry } from "./marketDataSources.js";
import { indicatorRegistry } from "../indicators/indicators.js";
import { chartOverlayRegistry } from "../chartOverlays/overlays.js";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * The repo-root eldorado.config.json, the same file the web app's build reads.
 * src/plugins (or dist/plugins once compiled) sits three levels below the repo root. In the
 * Docker image that resolves to /eldorado.config.json, which doesn't exist unless the
 * image copies one there, so a stock image runs with no plugins
 * (unless eldorado.extra.json listed some for the build, #144). ELDORADO_CONFIG
 * overrides the path; set but empty, it keeps the default.
 */
export function pluginsConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  return envString("ELDORADO_CONFIG", env) ?? join(here, "..", "..", "..", "eldorado.config.json");
}

/** Loads every configured plugin's server entry. Must run after the built-in AI tools are registered. */
export async function loadConfiguredServerPlugins(): Promise<LoadServerPluginsResult> {
  const { plugins } = readPluginsConfig(pluginsConfigPath());
  const result = await loadServerPlugins({
    plugins,
    readPackageJson: (name) => readInstalledPackageJson(name, here),
    importServerEntry: (name) => import(`${name}/server`),
    // Importing aiTools.js registers the built-ins first, so plugin tools always come after them.
    toolRegistry: aiToolRegistry,
    // The registry routes/market.ts asks for quotes before the built-in sources.
    marketDataSources: marketDataSourceRegistry,
    // The registry the Linked Portfolio routes reach Brokers through (eodgooch/OpenTerminal#196).
    brokers: brokerRegistry,
    // The Indicators the chart lists and the server calculates (#162), after the core's own.
    indicators: indicatorRegistry,
    // The Chart Overlays the chart lists and marks (#164), after the core's own.
    chartOverlays: chartOverlayRegistry,
    // Each plugin's Plugin data directory is DATA_DIR/plugins/<id> (#150).
    dataDir,
    log: (line) => console.warn(line),
  });
  if (result.loaded.length > 0) console.log(`[plugins] Loaded ${result.loaded.map((p) => p.name).join(", ")}`);
  return result;
}
