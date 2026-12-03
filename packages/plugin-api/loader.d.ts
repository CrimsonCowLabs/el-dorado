// Types for loader.js: the core's plugin config and version check. Plugins don't need these.

export interface PluginsConfig {
  /** npm package names, in load order. */
  plugins: string[];
}

export type ManifestCheck = { ok: true; id: string } | { ok: false; message: string };

export interface PlannedPlugin {
  /** The npm package name from the config. */
  name: string;
  /** The plugin's own id from its manifest; its routes live under /api/plugins/<id>. */
  id: string;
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
export function readInstalledPackageJson(name: string, fromDir: string): unknown;
