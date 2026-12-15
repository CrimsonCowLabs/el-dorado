// The Plugins page (eodgooch/OpenTerminal#252), at /settings/plugins/[id]: which item a URL opens, what its list
// shows, and what its switches send, kept free of React like pluginSettings.ts. The page
// replaced Settings › Plugins in the old Settings modal, and is now the Settings page's Plugins
// section (#51): the License Key, each Plugin's switch,
// Trade Grant, Plugin Settings and Check, and the order of Market Data Sources.

import type { PluginSettingView, PluginsUpdate, PluginView } from "./pluginSettings";
import type { SettingView } from "./settingsForm";

/** Where the Plugins page lives. */
export const PLUGINS_PAGE_PATH = "/settings/plugins";

/** The ids of the General group's items, which no Plugin id may take on this page. */
export const LICENSE_KEY_ITEM = "license-key";
export const MARKET_DATA_ITEM = "market-data";

/** The Plugins page, or one item on it: a Plugin's id, LICENSE_KEY_ITEM or MARKET_DATA_ITEM. */
export function pluginsPageHref(itemId?: string): string {
  return itemId ? `${PLUGINS_PAGE_PATH}/${encodeURIComponent(itemId)}` : PLUGINS_PAGE_PATH;
}

/** The item a URL names from its segments after /settings/plugins (Next's `[[...id]]`, still
 * encoded), or undefined for the page itself. */
export function pluginsPageItemId(segments: string[] | undefined): string | undefined {
  if (!segments || segments.length === 0) return undefined;
  return segments.map(decodeSegment).join("/");
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** What the detail pane shows. `none` is the page with no item named and no Plugin installed. */
export type PluginsPageItem =
  | { kind: "plugin"; plugin: PluginView }
  | { kind: "license-key" }
  | { kind: "market-data" }
  | { kind: "unknown"; id: string }
  | { kind: "none" };

/** The id of the item shown, the one its URL names, or undefined for none or an unknown one. */
export function pluginsPageItemIdOf(item: PluginsPageItem | undefined): string | undefined {
  switch (item?.kind) {
    case "plugin":
      return item.plugin.id;
    case "license-key":
      return LICENSE_KEY_ITEM;
    case "market-data":
      return MARKET_DATA_ITEM;
    default:
      return undefined;
  }
}

/** Whether the License Key is listed: when a Plugin is installed (one may be paid), or a key is
 * already set and might want clearing. Unchanged from Settings › Plugins (eodgooch/OpenTerminal#179). */
export function showsLicenseKey(plugins: PluginView[], licenseKey: SettingView | undefined): boolean {
  return !!licenseKey && licenseKey.secret && (plugins.length > 0 || licenseKey.set);
}

export type PluginsPageList = {
  general: Array<{ id: typeof LICENSE_KEY_ITEM | typeof MARKET_DATA_ITEM; label: string }>;
  /** In `plugins` config order, as the server lists them. */
  plugins: PluginView[];
};

export function pluginsPageList(plugins: PluginView[], licenseKey: SettingView | undefined): PluginsPageList {
  const general: PluginsPageList["general"] = [];
  if (showsLicenseKey(plugins, licenseKey)) general.push({ id: LICENSE_KEY_ITEM, label: "License Key" });
  general.push({ id: MARKET_DATA_ITEM, label: "Market Data Sources" });
  return { general, plugins };
}

/** The item a URL's id opens; with none, the first Plugin. */
export function resolvePluginsPageItem(
  id: string | undefined,
  plugins: PluginView[],
  licenseKey: SettingView | undefined
): PluginsPageItem {
  if (id === undefined) return plugins.length > 0 ? { kind: "plugin", plugin: plugins[0] } : { kind: "none" };
  if (id === LICENSE_KEY_ITEM && showsLicenseKey(plugins, licenseKey)) return { kind: "license-key" };
  if (id === MARKET_DATA_ITEM) return { kind: "market-data" };
  const plugin = plugins.find((p) => p.id === id);
  return plugin ? { kind: "plugin", plugin } : { kind: "unknown", id };
}

/** A Plugin's status dot, in the list and its pane. */
export type PluginStatusDot = "off" | "needs-setup" | "not-checked" | "connected" | "failed" | "nothing-to-check";

const DOT_LABELS: Record<PluginStatusDot, string> = {
  off: "off",
  "needs-setup": "needs setup",
  "not-checked": "on, not checked",
  connected: "connected",
  failed: "failed",
  "nothing-to-check": "on, nothing to check",
};

export function describePluginStatusDot(dot: PluginStatusDot): string {
  return DOT_LABELS[dot];
}

/** From its switch, whether it needs setup (Plugin API 2.4.0, #40), its connection check
 * (eodgooch/OpenTerminal#204) and its hosted-API status (eodgooch/OpenTerminal#180): needs setup
 * wins over every other on-state, then a failed answer from either, then one not given yet, then
 * connected. */
export function pluginStatusDot(plugin: PluginView): PluginStatusDot {
  if (!plugin.enabled) return "off";
  if (plugin.needsSetup) return "needs-setup";
  const answers: Array<"ok" | "failed" | "not-checked"> = [];
  if (plugin.connection) answers.push(plugin.connection.state);
  if (plugin.status) {
    answers.push(plugin.status === "active" ? "ok" : plugin.status === "not-checked" ? "not-checked" : "failed");
  }
  if (answers.length === 0) return "nothing-to-check";
  if (answers.includes("failed")) return "failed";
  if (answers.includes("not-checked")) return "not-checked";
  return "connected";
}

/** How a Setting's "required" tag shows (Plugin API 2.4.0, #40): in the needs-setup colour, or dim. */
export type PluginSettingRequiredTag = "needs-setup" | "dim";

/** A Setting's "required" tag: none unless it is required right now (always, or while its
 * `when` holds as saved); in the needs-setup colour while the Plugin is on and the value is
 * unset; else dim. */
export function pluginSettingRequiredTag(plugin: PluginView, setting: PluginSettingView): PluginSettingRequiredTag | null {
  if (!setting.required) return null;
  return plugin.enabled && setting.missing ? "needs-setup" : "dim";
}

/** A Plugin's setup guide (Plugin API 2.4.0, #42): its steps, numbered from 1, each ticked,
 * unticked or informational, and whether setup is complete: every step that can tick has, and
 * there is at least one. A complete guide shows collapsed until the user expands it. */
export type PluginSetupGuide = {
  steps: Array<{ number: number; text: string; url?: string; tick: "done" | "todo" | "info" }>;
  complete: boolean;
};

/** The guide at the top of a Plugin's pane, on or off, or null for a Plugin without steps. */
export function pluginSetupGuide(plugin: PluginView): PluginSetupGuide | null {
  if (!plugin.setupSteps?.length) return null;
  const steps = plugin.setupSteps.map((step, index) => ({
    number: index + 1,
    text: step.text,
    ...(step.url ? { url: step.url } : {}),
    tick: step.kind === "info" ? ("info" as const) : step.done ? ("done" as const) : ("todo" as const),
  }));
  const tickable = steps.filter((s) => s.tick !== "info");
  return { steps, complete: tickable.length > 0 && tickable.every((s) => s.tick === "done") };
}

/** What a Plugin's switch sends, at once, or null when it has nothing to change. */
export function pluginSwitchUpdate(plugin: PluginView, on: boolean): PluginsUpdate | null {
  if (!plugin.editable || plugin.enabled === on) return null;
  return { [plugin.id]: { enabled: on } };
}

export function tradeGrantQuestion(plugin: PluginView): string {
  return `Allow ${plugin.name} to place, replace and cancel orders?`;
}

/** What a Trade Grant's switch sends, at once (eodgooch/OpenTerminal#203). Granting asks first, and a cancelled
 * question sends nothing; revoking never asks, since it only takes a permission away. */
export function tradeGrantUpdate(
  plugin: PluginView,
  granted: boolean,
  confirm: (question: string) => boolean
): PluginsUpdate | null {
  if (plugin.tradeGrant === undefined || plugin.tradeGrant === granted) return null;
  if (granted && !confirm(tradeGrantQuestion(plugin))) return null;
  return { [plugin.id]: { tradeGrant: granted } };
}

export const UNSAVED_EDITS_QUESTION = "You have unsaved changes. Leave without saving them?";

/** Whether to go on leaving an item or the page: at once with nothing unsaved, else if the user says so. */
export function confirmLeaving(unsaved: boolean, confirm: (question: string) => boolean): boolean {
  return !unsaved || confirm(UNSAVED_EDITS_QUESTION);
}
