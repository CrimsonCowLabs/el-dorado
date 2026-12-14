// @ts-check
// The core's half of the Plugin API (ADR-0008): reading the `plugins` config and deciding,
// from each plugin's package.json alone, which plugins to load. Shared by the API server's
// start-up loader and the web app's build-time generator so both apply exactly the same
// rules and print exactly the same skip line. Node-only (reads files); plugins don't need it.
//
// Contains no licensing code, by design (ADR-0008).

import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { PLUGIN_API_MAJOR, PLUGIN_API_VERSION } from "./index.js";

/** @typedef {import("./loader.js").PluginsConfig} PluginsConfig */
/** @typedef {import("./loader.js").PluginConfigEntry} PluginConfigEntry */
/** @typedef {import("./loader.js").ManifestCheck} ManifestCheck */
/** @typedef {import("./loader.js").PluginPlan} PluginPlan */

// npm's own rules for a (possibly scoped) package name, minus the legacy upper-case names.
const PACKAGE_NAME = /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;
// The id becomes a URL path segment (/api/plugins/<id>), so keep it boring.
const PLUGIN_ID = /^[a-z0-9][a-z0-9-]*$/;
const KNOWN_KEYS = new Set(["plugins"]);

/**
 * Parses the `plugins` config. `undefined` (no config file) means no plugins.
 * Malformed config throws, naming `source`: a broken config should stop the build or the
 * server loudly, rather than silently run without the plugins the user asked for.
 *
 * @param {string | undefined} text
 * @param {string} source
 * @returns {PluginsConfig}
 */
export function parsePluginsConfig(text, source) {
  if (text === undefined) return { plugins: [] };
  /** @type {unknown} */
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new Error(`${source} is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error(`${source} must be a JSON object like { "plugins": [] }`);
  }
  for (const key of Object.keys(raw)) {
    if (!KNOWN_KEYS.has(key)) throw new Error(`${source} has an unknown key "${key}" (expected only "plugins")`);
  }
  const list = /** @type {{ plugins?: unknown }} */ (raw).plugins;
  if (list === undefined) return { plugins: [] };
  if (!Array.isArray(list)) throw new Error(`${source}: "plugins" must be an array of npm package names`);
  /** @type {PluginConfigEntry[]} */
  const plugins = [];
  list.forEach((item, i) => {
    const entry = parsePluginEntry(item, (field) => `${source}: "plugins[${i}]${field}"`);
    if (plugins.some((p) => p.name === entry.name)) {
      throw new Error(`${source}: "${entry.name}" is listed more than once in "plugins"`);
    }
    plugins.push(entry);
  });
  return { plugins };
}

const KNOWN_ENTRY_KEYS = new Set(["name", "enabled"]);

/**
 * One `plugins` entry: a plain package name, enabled by default (how a listed plugin has
 * always behaved), or `{ "name": "...", "enabled": false }` to start it switched off
 * (ADR-0010). A stored `plugin.<id>.enabled` Setting overrides this default at runtime.
 *
 * @param {unknown} item
 * @param {(field: string) => string} where names the entry, or one of its fields
 * @returns {PluginConfigEntry}
 */
function parsePluginEntry(item, where) {
  if (typeof item === "string") {
    if (!PACKAGE_NAME.test(item)) throw new Error(`${where("")} must be an npm package name, got ${JSON.stringify(item)}`);
    return { name: item, enabled: true };
  }
  if (typeof item !== "object" || item === null || Array.isArray(item)) {
    throw new Error(`${where("")} must be an npm package name or { "name": ..., "enabled": ... }, got ${JSON.stringify(item)}`);
  }
  for (const key of Object.keys(item)) {
    if (!KNOWN_ENTRY_KEYS.has(key)) throw new Error(`${where("")} has an unknown key "${key}" (expected "name" and "enabled")`);
  }
  const { name, enabled } = /** @type {{ name?: unknown; enabled?: unknown }} */ (item);
  if (typeof name !== "string" || !PACKAGE_NAME.test(name)) {
    throw new Error(`${where(".name")} must be an npm package name, got ${JSON.stringify(name)}`);
  }
  if (enabled !== undefined && typeof enabled !== "boolean") {
    throw new Error(`${where(".enabled")} must be true or false, got ${JSON.stringify(enabled)}`);
  }
  return { name, enabled: enabled ?? true };
}

/**
 * Reads and parses the config file at `path`; a missing file means no plugins.
 *
 * @param {string} path
 * @returns {PluginsConfig}
 */
export function readPluginsConfig(path) {
  return parsePluginsConfig(existsSync(path) ? readFileSync(path, "utf8") : undefined, path);
}

/** @param {string} name @param {string} reason */
function skipLine(name, reason) {
  return `[plugins] Skipping plugin "${name}": ${reason}`;
}

/**
 * Checks a plugin's package.json `eldorado` manifest: `{ "id": "...", "pluginApi": <major> }`.
 * The declaration lives in package.json, not in the plugin's code, so the core can refuse an
 * incompatible plugin without ever importing it (on the web side, without it ever entering
 * the bundle, where incompatible code could break the whole build).
 *
 * @param {string} name
 * @param {unknown} packageJson
 * @returns {ManifestCheck}
 */
export function checkPluginManifest(name, packageJson) {
  const manifest =
    typeof packageJson === "object" && packageJson !== null
      ? /** @type {{ eldorado?: unknown }} */ (packageJson).eldorado
      : undefined;
  const m = typeof manifest === "object" && manifest !== null ? /** @type {Record<string, unknown>} */ (manifest) : {};
  const wanted = m.pluginApi;
  if (typeof wanted !== "number" || !Number.isInteger(wanted) || wanted < 0) {
    return {
      ok: false,
      message: skipLine(
        name,
        `it does not declare the pluginApi major it targets ("eldorado.pluginApi" in its package.json, e.g. ${PLUGIN_API_MAJOR}); this El Dorado provides pluginApi ${PLUGIN_API_VERSION}`
      ),
    };
  }
  if (wanted !== PLUGIN_API_MAJOR) {
    return {
      ok: false,
      message: skipLine(name, `it targets pluginApi ${wanted}.x, but this El Dorado provides pluginApi ${PLUGIN_API_VERSION}`),
    };
  }
  if (typeof m.id !== "string" || !PLUGIN_ID.test(m.id)) {
    return {
      ok: false,
      message: skipLine(name, `"eldorado.id" in its package.json must be lower-case letters, digits and dashes, got ${JSON.stringify(m.id)}`),
    };
  }
  return { ok: true, id: m.id };
}

/** @param {unknown} packageJson @param {string} subpath */
function hasExport(packageJson, subpath) {
  const exports = /** @type {{ exports?: unknown }} */ (packageJson).exports;
  return typeof exports === "object" && exports !== null && subpath in exports;
}

/** Its package.json `description`, or "" when it has none. @param {unknown} packageJson */
function packageDescription(packageJson) {
  const description = /** @type {{ description?: unknown }} */ (packageJson).description;
  return typeof description === "string" ? description.trim() : "";
}

/**
 * Whether `value` is an absolute `https:` URL with a host: the only kind of link the core
 * renders for a plugin (its package `homepage`, a Setting's `helpUrl`, #41).
 *
 * @param {unknown} value
 * @returns {value is string}
 */
export function isHttpsUrl(value) {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname !== "";
  } catch {
    return false;
  }
}

/** Its package.json `homepage` when that is an `https:` URL, else undefined. @param {unknown} packageJson */
function packageHomepage(packageJson) {
  const homepage = /** @type {{ homepage?: unknown }} */ (packageJson).homepage;
  const trimmed = typeof homepage === "string" ? homepage.trim() : undefined;
  return isHttpsUrl(trimmed) ? trimmed : undefined;
}

/**
 * Decides which configured plugins to load, in config order. A plugin is skipped (with one
 * log line in `skipped`) if it isn't installed, fails the manifest check, or reuses an id.
 * Whether it has a server and/or web entry is read from its package.json `exports`
 * (`./server`, `./web`); its `description` is the Plugins page's intro for it, and its
 * `homepage`, when an `https:` URL, the pane's Docs link (#41).
 *
 * @param {readonly string[]} names
 * @param {(name: string) => unknown} readPackageJson returns null when the package isn't installed
 * @returns {PluginPlan}
 */
export function planPlugins(names, readPackageJson) {
  /** @type {PluginPlan} */
  const plan = { accepted: [], skipped: [] };
  /** @type {Map<string, string>} */
  const ids = new Map();
  for (const name of names) {
    const pkg = readPackageJson(name);
    if (pkg === null || pkg === undefined) {
      plan.skipped.push({ name, message: skipLine(name, "it is listed in the plugins config but not installed (run npm install)") });
      continue;
    }
    const check = checkPluginManifest(name, pkg);
    if (!check.ok) {
      plan.skipped.push({ name, message: check.message });
      continue;
    }
    const owner = ids.get(check.id);
    if (owner !== undefined) {
      plan.skipped.push({ name, message: skipLine(name, `its id "${check.id}" is already used by "${owner}"`) });
      continue;
    }
    ids.set(check.id, name);
    const homepage = packageHomepage(pkg);
    plan.accepted.push({
      name,
      id: check.id,
      description: packageDescription(pkg),
      ...(homepage ? { homepage } : {}),
      hasServer: hasExport(pkg, "./server"),
      hasWeb: hasExport(pkg, "./web"),
    });
  }
  return plan;
}

/**
 * Finds and parses an installed package's package.json the way Node would resolve the
 * package from `fromDir`, without needing the package to export its package.json.
 * Returns null if it isn't installed.
 *
 * @param {string} name
 * @param {string} fromDir
 * @returns {unknown}
 */
export function readInstalledPackageJson(name, fromDir) {
  const require = createRequire(join(fromDir, "noop.js"));
  for (const dir of require.resolve.paths(name) ?? []) {
    const file = join(dir, name, "package.json");
    if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8"));
  }
  return null;
}
