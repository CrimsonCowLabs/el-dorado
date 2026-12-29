// @ts-check
// Installs a plugin set into a Docker image (eodgooch/OpenTerminal#181). Used by the batteries-included build:
// both Dockerfiles run it with eldorado.batteries.json, which lists every first-party
// plugin in plugins/ but the example (#151), and copy the result into the image's node_modules. A real copy, not an
// npm file: link, so the plugin resolves express and react from the image's own node_modules
// (a symlink would resolve them from plugins/, where neither the API nor Next.js finds them).
//
// Each config entry is matched by package name to a folder in plugins/. The plugin's
// manifest and pluginApi check are left to the loaders, which run at start-up and at build
// time as for any plugin. A listed name with no folder fails the build. So does a plugin
// with npm dependencies other than the Plugin API and the market calendar: only its folder
// is copied, so they wouldn't be in the image. (express and react, as peer dependencies,
// already are.)
//
// Usage: node scripts/install-plugin-set.mjs <config> <plugins dir> <node_modules dir>

import { cpSync, existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readPluginsConfig } from "../packages/plugin-api/loader.js";

/**
 * The only dependencies a plugin may have: both images already install them. The market
 * calendar (ADR-0012) is an internal package, not part of the Plugin API; the paper broker
 * uses it to know the Market Session (ADR-0013).
 */
const PROVIDED_DEPENDENCIES = new Set(["@crimsoncowlabs/el-dorado-plugin-api", "@crimsoncowlabs/el-dorado-market-calendar"]);

/**
 * The plugins in `pluginsDir`, one per folder with a package.json, keyed by package name.
 *
 * @param {string} pluginsDir
 * @returns {Map<string, { dir: string; dependencies: string[] }>}
 */
export function firstPartyPlugins(pluginsDir) {
  const byName = new Map();
  if (!existsSync(pluginsDir)) return byName;
  for (const entry of readdirSync(pluginsDir, { withFileTypes: true })) {
    const manifest = join(pluginsDir, entry.name, "package.json");
    if (entry.isDirectory() && existsSync(manifest)) {
      const pkg = JSON.parse(readFileSync(manifest, "utf8"));
      byName.set(pkg.name, { dir: join(pluginsDir, entry.name), dependencies: Object.keys(pkg.dependencies ?? {}) });
    }
  }
  return byName;
}

/**
 * What is never shipped: a plugin's own node_modules, its maintainers' check scripts (`probe`, one
 * of which can place a real order), and the fakes its tests use (`testing`).
 */
const LEFT_OUT = new Set(["node_modules", "probe", "testing"]);

/** Leaves those out, and a plugin's tests. */
function shipped(/** @type {string} */ path) {
  const name = basename(path);
  return !LEFT_OUT.has(name) && !/\.test\.[cm]?[jt]sx?$/.test(name);
}

/**
 * Copies every plugin listed in the config at `configPath` from `pluginsDir` into
 * `nodeModulesDir`. A missing config installs nothing.
 *
 * @param {{ configPath: string; pluginsDir: string; nodeModulesDir: string }} paths
 * @returns {string[]} the package names installed
 */
export function installPluginSet({ configPath, pluginsDir, nodeModulesDir }) {
  const { plugins } = readPluginsConfig(configPath);
  const available = firstPartyPlugins(pluginsDir);
  for (const { name } of plugins) {
    const plugin = available.get(name);
    if (!plugin) throw new Error(`${configPath} lists "${name}", which isn't a plugin in ${pluginsDir}`);
    const missing = plugin.dependencies.filter((dep) => !PROVIDED_DEPENDENCIES.has(dep));
    if (missing.length > 0) {
      throw new Error(`"${name}" depends on ${missing.join(", ")}, which the image doesn't install`);
    }
    cpSync(plugin.dir, join(nodeModulesDir, name), { recursive: true, filter: shipped });
  }
  return plugins.map((p) => p.name);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [configPath, pluginsDir, nodeModulesDir] = process.argv.slice(2);
  if (!configPath || !pluginsDir || !nodeModulesDir) {
    console.error("Usage: node install-plugin-set.mjs <config> <plugins dir> <node_modules dir>");
    process.exit(2);
  }
  const installed = installPluginSet({ configPath, pluginsDir, nodeModulesDir });
  console.log(`[plugins] Installed ${installed.length > 0 ? installed.join(", ") : "no plugins"}`);
}
