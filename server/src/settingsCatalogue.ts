// The settings catalogue on the server (#219, PRD #218): the Settings board's items, from the
// catalogue the board itself renders from (packages/settings-catalogue), so the AI assistant,
// which runs here, can describe and link to the items a User sees. Each item has its id, name,
// group (Personal or Server), URL and the Settings it holds, each marked secret or not, and
// never a value: not here, and so not in any tool result or prompt built from it (ADR-0030).
//
// Broker and Plugin items come from the installed Plugins, each switched on or off as the
// Settings have it now; a Plugin Setting declared `secret` is secret. Server items are an
// Admin's alone (ADR-0021), as the board shows them.

import {
  settingsCatalogue,
  type CataloguePlugin,
  type SettingsCatalogueItem,
} from "@crimsoncowlabs/el-dorado-settings-catalogue";
import type { CurrentUser } from "./auth.js";
import { resolvePluginEnabled } from "./config.js";
import type { LoadedPlugin } from "./plugins/loader.js";

export type { CatalogueSetting, SettingsCatalogueItem } from "@crimsoncowlabs/el-dorado-settings-catalogue";

/** A loaded Plugin as the catalogue reads it, switched on or off as it is now. */
export function cataloguePlugin(plugin: LoadedPlugin): CataloguePlugin {
  return {
    id: plugin.id,
    name: plugin.name,
    enabled: resolvePluginEnabled(plugin.id, plugin.enabledByDefault).enabled,
    trades: plugin.trades,
    settings: plugin.settings.map((s) => ({ key: s.key, label: s.label, type: s.type, perUser: s.perUser, options: s.options, required: s.required })),
  };
}

/** The Settings board's items `user` sees, in board order: the Personal ones, then for an Admin
 * the Server ones, with each item's Settings and which of them are secret. */
export function settingsItemsFor(user: CurrentUser, plugins: readonly LoadedPlugin[]): SettingsCatalogueItem[] {
  return settingsCatalogue({ admin: user.role === "admin", plugins: plugins.map(cataloguePlugin) });
}

/** The Plugins the server loaded, for what reads the catalogue outside a route (the AI
 * assistant's get_settings, #220); none until index.ts has loaded them. */
let installed: readonly LoadedPlugin[] = [];

/** Sets the loaded Plugins, once index.ts has loaded them (and in tests). */
export function setInstalledPlugins(plugins: readonly LoadedPlugin[]): void {
  installed = plugins;
}

export function installedPlugins(): readonly LoadedPlugin[] {
  return installed;
}
