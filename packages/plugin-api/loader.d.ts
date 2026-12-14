// Types for loader.js: the core's plugin config and version check. Plugins don't need these.

/** One `plugins` entry, normalised: a plain package name in the config means `enabled: true`. */
export interface PluginConfigEntry {
  /** The npm package name. */
  name: string;
  /** Whether the plugin starts switched on. A stored `plugin.<id>.enabled` Setting overrides it (ADR-0010). */
  enabled: boolean;
}

export interface PluginsConfig {
  /** The configured plugins, in load order. */
  plugins: PluginConfigEntry[];
}

export type ManifestCheck = { ok: true; id: string } | { ok: false; message: string };

export interface PlannedPlugin {
  /** The npm package name from the config. */
  name: string;
  /** The plugin's own id from its manifest; its routes live under /api/plugins/<id>. */
  id: string;
  /** Its package.json `description`, the Plugins page's intro for it; "" when it has none. */
  description: string;
  /** Its package.json `homepage`, only when it is an `https:` URL: the Plugins page's Docs link
   * for it (Plugin API 2.4.0, #41). */
  homepage?: string;
  hasServer: boolean;
  hasWeb: boolean;
}

export interface PluginPlan {
  accepted: PlannedPlugin[];
  /** One ready-to-print log line per skipped plugin. */
  skipped: { name: string; message: string }[];
}

export function parsePluginsConfig(text: string | undefined, source: string): PluginsConfig;
export function readPluginsConfig(path: string): PluginsConfig;
export function checkPluginManifest(name: string, packageJson: unknown): ManifestCheck;
export function planPlugins(names: readonly string[], readPackageJson: (name: string) => unknown): PluginPlan;
export function isHttpsUrl(value: unknown): value is string;
export function readInstalledPackageJson(name: string, fromDir: string): unknown;
