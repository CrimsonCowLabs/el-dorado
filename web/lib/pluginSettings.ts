// Settings › Plugins' form logic (ADR-0010, "Plugins: compiled in, switched on or off at
// runtime", #176), kept free of React like settingsForm.ts. Mirrors the server's
// GET/PUT /api/settings/plugins (server/src/routes/pluginSettings.ts).

import type { SettingSource } from "./settingsForm";

/** Where Settings › Plugins reads and switches the installed Plugins. */
export const PLUGINS_PATH = "/api/settings/plugins";

/** The react-query key the Settings modal caches GET /api/settings/plugins under. */
export const PLUGIN_SETTINGS_QUERY_KEY = ["settings", "plugins"];

/** One installed Plugin as the server reports it. */
export type PluginView = {
  /** Its manifest id. */
  id: string;
  /** Its npm package name. */
  name: string;
  enabled: boolean;
  /** Where `enabled` comes from; `default` is its entry in openterminal.config.json. */
  source: SettingSource;
  /** False when set by environment: shown as such, and the switch is disabled. */
  editable: boolean;
};

export type PluginsResponse = { plugins: PluginView[] };

/** Unsaved on/off switches, by Plugin id. */
export type PluginsDraft = Record<string, boolean>;

/** What PUT /api/settings/plugins takes, by Plugin id. Plugin Settings (#177) join `enabled`
 * in each Plugin's object. */
export type PluginsUpdate = Record<string, { enabled: boolean }>;

/** Whether the form shows a Plugin switched on: the draft's choice, else the saved state. */
export function isPluginOnInForm(plugin: PluginView, draft: PluginsDraft): boolean {
  return draft[plugin.id] ?? plugin.enabled;
}

/** The changes a save sends: each editable Plugin the draft switches away from its state. */
export function buildPluginsUpdate(plugins: PluginView[], draft: PluginsDraft): PluginsUpdate {
  const update: PluginsUpdate = {};
  for (const plugin of plugins) {
    if (!plugin.editable) continue;
    const on = isPluginOnInForm(plugin, draft);
    if (on !== plugin.enabled) update[plugin.id] = { enabled: on };
  }
  return update;
}

/** One line on where a Plugin's on/off state comes from. */
export function describePluginSource(plugin: PluginView): string {
  if (plugin.source === "env") return "set by environment";
  return plugin.source === "stored" ? "saved" : "default";
}

/** The ids of the Plugins switched off. */
export function disabledPluginIds(plugins: PluginView[]): Set<string> {
  return new Set(plugins.filter((p) => !p.enabled).map((p) => p.id));
}
