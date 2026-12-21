// @ts-check
// Installs extra Plugins from npm into a Docker image (#144), on top of its plugin set. Both
// Dockerfiles run it on eldorado.extra.json, which lists them like the plugins config does, each
// with an optional npm `version`. It adds each one to the image's node_modules and config.
//
// - A Plugin's own dependencies are nested inside it, never beside the app's, so they can't
//   replace a version the app uses.
// - Peer dependencies aren't installed: express, react and the Plugin API come from the image.
//   Any other copy of the Plugin API is replaced by the core's too. So a Plugin for another
//   pluginApi major installs like any other, and the loaders refuse it with their usual line.
//
// Usage: node scripts/install-npm-plugins.mjs <extra list> <config> <node_modules dir> <plugin-api dir>

import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parsePluginsConfig, readPluginsConfig } from "../packages/plugin-api/loader.js";

const PLUGIN_API = "@crimsoncowlabs/el-dorado-plugin-api";

/** @typedef {{ name: string; enabled: boolean; version: string }} ExtraPlugin */

/**
 * The extra list: the plugins config's format, checked by its own parser, plus each entry's
 * `version` (anything npm accepts in `dependencies`; the latest release when left out).
 *
 * @param {string} path
 * @returns {ExtraPlugin[]}
 */
function readExtraPlugins(path) {
  const text = readFileSync(path, "utf8");
  /** @type {any} */
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new Error(`${path} is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  /** @type {unknown[]} */
  const versions = [];
  if (Array.isArray(raw?.plugins)) {
    raw.plugins = raw.plugins.map((/** @type {any} */ item, /** @type {number} */ i) => {
      if (typeof item !== "object" || item === null || Array.isArray(item)) return item;
      const { version, ...entry } = item;
      const unknown = Object.keys(entry).find((key) => key !== "name" && key !== "enabled");
      if (unknown) throw new Error(`${path}: "plugins[${i}]" has an unknown key "${unknown}" (expected "name", "version" and "enabled")`);
      versions[i] = version;
      return entry;
    });
  }
  return parsePluginsConfig(JSON.stringify(raw), path).plugins.map((plugin, i) => {
    const version = versions[i] ?? "latest";
    if (typeof version !== "string" || version.trim() === "") {
      throw new Error(`${path}: "plugins[${i}].version" must be an npm version, range or tag, got ${JSON.stringify(version)}`);
    }
    return { ...plugin, version };
  });
}

/**
 * Installs the plugins listed in `extraPath` into `nodeModulesDir`, and adds them to the config
 * at `configPath` (created if the plugin set has none). An empty list changes nothing.
 *
 * @param {{ extraPath: string; configPath: string; nodeModulesDir: string; pluginApiDir: string }} paths
 * @returns {string[]} what was installed, as name@version
 */
export function installNpmPlugins({ extraPath, configPath, nodeModulesDir, pluginApiDir }) {
  const extra = readExtraPlugins(extraPath);
  if (extra.length === 0) return [];
  const included = readPluginsConfig(configPath).plugins;
  for (const { name } of extra) {
    if (included.some((p) => p.name === name)) throw new Error(`${extraPath} lists "${name}", which this image already includes`);
  }

  // Installed in a throwaway project, so only the plugins themselves reach the image.
  const project = mkdtempSync(join(tmpdir(), "npm-plugins-"));
  try {
    writeFileSync(
      join(project, "package.json"),
      JSON.stringify({
        private: true,
        dependencies: Object.fromEntries(extra.map((p) => [p.name, p.version])),
        overrides: { [PLUGIN_API]: `file:${pluginApiDir}` },
      })
    );
    const args = ["install", "--legacy-peer-deps", "--install-strategy=nested", "--no-audit", "--no-fund"];
    execFileSync("npm", args, { cwd: project, stdio: "inherit" });

    const installed = extra.map(({ name }) => {
      const from = join(project, "node_modules", name);
      cpSync(from, join(nodeModulesDir, name), {
        recursive: true,
        verbatimSymlinks: true,
        // Without a copy inside it, the plugin finds the core's.
        filter: (path) => !path.endsWith(join("node_modules", PLUGIN_API)),
      });
      return `${name}@${JSON.parse(readFileSync(join(from, "package.json"), "utf8")).version}`;
    });

    const plugins = [...included, ...extra.map(({ name, enabled }) => ({ name, enabled }))];
    mkdirSync(dirname(configPath), { recursive: true });
    writeFileSync(configPath, JSON.stringify({ plugins }, null, 2) + "\n");
    return installed;
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [extraPath, configPath, nodeModulesDir, pluginApiDir] = process.argv.slice(2);
  if (!extraPath || !configPath || !nodeModulesDir || !pluginApiDir) {
    console.error("Usage: node install-npm-plugins.mjs <extra list> <config> <node_modules dir> <plugin-api dir>");
    process.exit(2);
  }
  const installed = installNpmPlugins({ extraPath, configPath, nodeModulesDir, pluginApiDir });
  if (installed.length > 0) console.log(`[plugins] Installed from npm: ${installed.join(", ")}`);
}
