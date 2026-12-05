// @ts-check
// Installs a plugin set into a Docker image (#181). Used by the batteries-included build:
// both Dockerfiles run it with openterminal.batteries.json, which lists every first-party
// plugin in plugins/, and copy the result into the image's node_modules. A real copy, not an
// npm file: link, so the plugin resolves express and react from the image's own node_modules
// (a symlink would resolve them from plugins/, where neither the API nor Next.js finds them).
//
// Each config entry is matched by package name to a folder in plugins/. The plugin's
// manifest and pluginApi check are left to the loaders, which run at start-up and at build
// time as for any plugin. A listed name with no folder fails the build.
//
// Usage: node scripts/install-plugin-set.mjs <config> <plugins dir> <node_modules dir>

import { cpSync, existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readPluginsConfig } from "../packages/plugin-api/loader.js";

/** @param {string} pluginsDir @returns {Map<string, string>} package name -> folder */
function firstPartyPlugins(pluginsDir) {
  const byName = new Map();
  if (!existsSync(pluginsDir)) return byName;
  for (const entry of readdirSync(pluginsDir, { withFileTypes: true })) {
    const manifest = join(pluginsDir, entry.name, "package.json");
    if (entry.isDirectory() && existsSync(manifest)) {
      byName.set(JSON.parse(readFileSync(manifest, "utf8")).name, join(pluginsDir, entry.name));
    }
  }
  return byName;
}

/** Leaves out a plugin's own node_modules and its tests. */
function shipped(/** @type {string} */ path) {
  const name = basename(path);
  return name !== "node_modules" && !/\.test\.[cm]?[jt]sx?$/.test(name);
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
    const from = available.get(name);
    if (!from) throw new Error(`${configPath} lists "${name}", which isn't a plugin in ${pluginsDir}`);
    cpSync(from, join(nodeModulesDir, name), { recursive: true, filter: shipped });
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
