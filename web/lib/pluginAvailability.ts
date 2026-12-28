"use client";

// Which Plugins are switched off, as far as the workspace is concerned (ADR-0010, "Plugins:
// compiled in, switched on or off at runtime", eodgooch/OpenTerminal#176). Every listed Plugin's web entry is in
// the build; a switched-off one's widgets leave the add-widget menu, and any already in the
// workspace show a "this add-on is disabled" placeholder. Read once per page load, so a
// change made on the Plugins page shows in the workspace on the next load.

import { create } from "zustand";
import { PLUGINS_PATH, disabledPluginIds, type PluginsResponse } from "./pluginSettings";
import type { WidgetDefinition } from "./widgetRegistry";

/** The ids of the switched-off Plugins, or undefined until the page has loaded them. */
export type DisabledPlugins = ReadonlySet<string> | undefined;

export const useDisabledPlugins = create<{ disabled: DisabledPlugins; setDisabled: (ids: ReadonlySet<string>) => void }>(
  (set) => ({
    disabled: undefined,
    setDisabled: (ids) => set({ disabled: ids }),
  })
);

/** `pending` while the page doesn't yet know whether the widget's Plugin is switched on. */
export type WidgetAvailability = "available" | "disabled" | "pending";

export function pluginWidgetState(def: WidgetDefinition, disabled: DisabledPlugins): WidgetAvailability {
  if (!def.pluginId) return "available";
  if (!disabled) return "pending";
  return disabled.has(def.pluginId) ? "disabled" : "available";
}

/** The widgets the add-widget menu (and its ⌥ shortcuts) offer. */
export function offeredWidgets(defs: readonly WidgetDefinition[], disabled: DisabledPlugins): WidgetDefinition[] {
  return defs.filter((def) => pluginWidgetState(def, disabled) === "available");
}

/**
 * Loads which Plugins are switched off. With no Plugin widgets or pages (ADR-0027, #146)
 * registered there is nothing to ask, so the server isn't called. If the server can't say, every
 * Plugin counts as on, which is how the workspace behaved before Plugins could be switched off.
 */
export async function loadDisabledPlugins(
  defs: readonly { pluginId?: string }[],
  get: (path: string) => Promise<PluginsResponse>
): Promise<Set<string>> {
  if (!defs.some((def) => def.pluginId)) return new Set();
  try {
    return disabledPluginIds((await get(PLUGINS_PATH)).plugins);
  } catch (err) {
    console.warn("Couldn't load which plugins are switched off; showing them all:", err);
    return new Set();
  }
}
