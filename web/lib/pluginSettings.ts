// The Plugins page's form logic (ADR-0010, "Plugins: compiled in, switched on or off at
// runtime", eodgooch/OpenTerminal#176), kept free of React like settingsForm.ts. Mirrors the server's
// GET/PUT /api/settings/plugins (server/src/routes/pluginSettings.ts). Each Plugin's own
// Settings (Plugin API 1.1.0, eodgooch/OpenTerminal#177) are drawn from what the server declares, never from the
// Plugin's own UI, and saved beside its `enabled` in the same PUT.

import { isBrokerPlugin as catalogueIsBroker, type CataloguePlugin } from "@crimsoncowlabs/el-dorado-settings-catalogue";
import type { SettingFieldMeta, SettingSource, SettingView } from "./settingsForm";

/** Where the Plugins page reads and switches the installed Plugins. */
export const PLUGINS_PATH = "/api/settings/plugins";

/** The react-query key the Plugins page caches GET /api/settings/plugins under. */
export const PLUGIN_SETTINGS_QUERY_KEY = ["settings", "plugins"];

type PluginSettingViewBase = {
  key: string;
  label: string;
  /** "" when the Plugin gave none. */
  description: string;
  source: SettingSource;
  /** False when set by environment: shown as such, and not editable. */
  editable: boolean;
  /** Whether the Plugin can't work without it right now (Plugin API 2.4.0, #40): always, or
   * while the Setting its `when` names has one of its values, as saved. */
  required: boolean;
  /** Required right now and unset from env, stored and default. */
  missing: boolean;
  /** Its `https:` help page (Plugin API 2.4.0, #41), linked as Learn more in its ⓘ popover;
   * absent when the Plugin gave none. */
  helpUrl?: string;
  /** Whether it is each User's own (Plugin API 2.6.0, #65), such as a Broker's credentials: its
   * value is the signed-in User's, and they save it in Settings › Brokers. Else the server's. */
  perUser?: boolean;
  /** The Plugin saves it itself, such as a sign-in's token (Plugin API 2.8.0, #124): shown as set
   * or not, and never typed. */
  managed?: boolean;
};

/** One of a Plugin's own Settings as the server reports it. A secret never carries its value. */
export type PluginSettingView =
  | (PluginSettingViewBase & { type: "text"; value: string | null })
  | (PluginSettingViewBase & { type: "select"; options: Array<{ value: string; label: string }>; value: string | null })
  | (PluginSettingViewBase & { type: "boolean"; value: boolean })
  | (PluginSettingViewBase & { type: "secret"; set: boolean; last4: string | null });

/** One installed Plugin as the server reports it. */
export type PluginView = {
  /** Its manifest id. */
  id: string;
  /** Its npm package name. */
  name: string;
  /** Its package `description`, its pane's intro on the Plugins page (eodgooch/OpenTerminal#253); "" when it has none. */
  description: string;
  /** Its package `homepage`, linked as Docs in its pane header (Plugin API 2.4.0, #41); only
   * when it is an `https:` URL. */
  homepage?: string;
  enabled: boolean;
  /** Where `enabled` comes from; `default` is its entry in eldorado.config.json. */
  source: SettingSource;
  /** False when set by environment: shown as such, and the switch is disabled. */
  editable: boolean;
  /** The Settings it declared, in order (eodgooch/OpenTerminal#177): an Admin is sent all of them, anyone else
   * only the per-user ones (#65). */
  settings: PluginSettingView[];
  /** Switched on and missing a Setting it can't work without right now (Plugin API 2.4.0, #40). */
  needsSetup: boolean;
  /** What its hosted API last said about the License Key, only for a Plugin that declared a
   * `statusPath` (Plugin API 1.1.0, eodgooch/OpenTerminal#180). */
  status?: PluginStatus;
  /** Whether the signed-in User gave it a Trade Grant (ADR-0011, eodgooch/OpenTerminal#203), only for a Plugin that
   * declared it trades. Separate from `enabled`: switching a Plugin on never grants it. */
  tradeGrant?: boolean;
  /** Its connection check's last answer, only for a Plugin that registered one (Plugin API
   * 1.2.0, eodgooch/OpenTerminal#204): for a Plugin with per-user Settings, the signed-in User's own (#65). */
  connection?: PluginConnection;
  /** Its setup steps, in order, only for a Plugin that declared some (Plugin API 2.4.0, #42). */
  setupSteps?: PluginSetupStepView[];
};

/** One of a Plugin's setup steps as the server reports it (Plugin API 2.4.0, #42): ticked from
 * saved values (`settings`) or the connection (`connected`); an `info` step never is. */
export type PluginSetupStepView = {
  /** One plain sentence. */
  text: string;
  /** Its `https:` page, linked as Open ↗; absent when the Plugin gave none. */
  url?: string;
  /** Its button on one of the Plugin's own routes (Plugin API 2.8.0, #124); absent without one. */
  action?: PluginSetupStepAction;
  kind: "settings" | "connected" | "info";
  done: boolean;
};

/** A setup step's button: its words, and the Plugin's own route it POSTs to. */
export type PluginSetupStepAction = { label: string; path: string };

/** Where a setup step's button POSTs to: the Plugin's own router. */
export function pluginStepActionPath(pluginId: string, action: PluginSetupStepAction): string {
  return `/api/plugins/${encodeURIComponent(pluginId)}${action.path}`;
}

/** The page a setup step's button opens, from its route's answer: an `https:` URL, or null for
 * none. Anything else is refused, so a Plugin's answer can't run a `javascript:` URL. */
export function pluginStepActionUrl(answer: unknown): string | null {
  const url = (answer as { url?: unknown } | null)?.url;
  if (url === undefined || url === null) return null;
  if (typeof url !== "string" || !URL.canParse(url) || new URL(url).protocol !== "https:") {
    throw new Error("The plugin answered with a page that can't be opened.");
  }
  return url;
}

/** A Plugin's connection as its own check last reported it (see connectionChecks.ts on the
 * server). A failed check that gave no answer in time has `reason: "unreachable"` (#88). */
export type PluginConnection =
  | { state: "not-checked" }
  | { state: "ok"; message: string; checkedAt: string }
  | { state: "failed"; message: string; checkedAt: string; reason?: "unreachable" };

/** How old a Broker's last answer may be before the Settings board checks it again on load (#88);
 * the server keeps to the same rule (ON_LOAD_CHECK_MAX_AGE_MS in connectionChecks.ts). */
export const BROKER_ON_LOAD_CHECK_MAX_AGE_MS = 5 * 60_000;

/**
 * Whether the Settings board, as it loads, asks the server to check a Broker Plugin with the
 * User's own credentials (#88): one with per-user Settings and a connection check, switched on,
 * with no required Setting missing, whose last answer is "not checked yet" or older than
 * BROKER_ON_LOAD_CHECK_MAX_AGE_MS at `now`.
 */
export function brokerNeedsOnLoadCheck(plugin: PluginView, now: number): boolean {
  const { connection } = plugin;
  if (!plugin.enabled || !connection || !plugin.settings.some((s) => s.perUser)) return false;
  if (plugin.settings.some((s) => s.perUser && s.required && s.missing)) return false;
  if (connection.state === "not-checked") return true;
  const checkedAt = Date.parse(connection.checkedAt);
  return Number.isNaN(checkedAt) || now - checkedAt >= BROKER_ON_LOAD_CHECK_MAX_AGE_MS;
}

/** Where the Settings board asks for a Broker's on-load check (#88). */
export function pluginCheckOnLoadPath(id: string): string {
  return `${PLUGINS_PATH}/${encodeURIComponent(id)}/check-on-load`;
}

/** The connection's state in words; the check's own message is shown beside it. */
export function describePluginConnection(connection: PluginConnection): string {
  return { "not-checked": "not checked yet", ok: "connected", failed: "failed" }[connection.state];
}

/** A paid Plugin's status as its hosted API reported it (see hostedApiStatus on the server). */
export type PluginStatus = "active" | "not-included" | "unreachable" | "rate-limited" | "missing-key" | "not-checked";

const PLUGIN_STATUS_LABELS: Record<PluginStatus, string> = {
  active: "active",
  "not-included": "not included in your license",
  unreachable: "unreachable",
  "rate-limited": "rate limited, try again later",
  "missing-key": "no License Key set",
  "not-checked": "not checked yet",
};

/** A Plugin's status in words. The core only repeats the hosted API's answer. */
export function describePluginStatus(status: PluginStatus): string {
  return PLUGIN_STATUS_LABELS[status];
}

/** Where the Check button asks a Plugin's hosted API for its status, and runs its connection check, again. */
export function pluginCheckPath(id: string): string {
  return `${PLUGINS_PATH}/${encodeURIComponent(id)}/check`;
}

/** Whether any listed Plugin shows a status or a connection, which the Plugins page then keeps
 * fresh: both change without anyone pressing Check (eodgooch/OpenTerminal#180), a connection when its Plugin
 * reports it by itself (Plugin API 2.2.0, #33), which only a switched-on Plugin can. */
export function pluginsNeedRefresh(plugins: PluginView[]): boolean {
  return plugins.some((p) => p.status !== undefined || (p.enabled && p.connection !== undefined));
}

export type PluginsResponse = { plugins: PluginView[] };

/** Unsaved on/off switches, by Plugin id. */
export type PluginsDraft = Record<string, boolean>;

/** An unsaved edit of one Plugin Setting: a string for a text, select or secret (for a secret,
 * "" leaves it alone and null clears it), or true/false for a boolean. */
export type PluginSettingEdit = string | boolean | null | undefined;

/** Unsaved Plugin Setting edits, by Plugin id, then Setting key. */
export type PluginSettingsDraft = Record<string, Record<string, PluginSettingEdit>>;

/** What PUT /api/settings/plugins takes, by Plugin id: `enabled` and any of its Settings by
 * key, each a value to store or null to clear the stored one. */
export type PluginsUpdate = Record<string, { enabled?: boolean } & Record<string, string | boolean | null>>;

/** Whether the form shows a Plugin switched on: the draft's choice, else the saved state. */
export function isPluginOnInForm(plugin: PluginView, draft: PluginsDraft): boolean {
  return draft[plugin.id] ?? plugin.enabled;
}

/** Unsaved Trade Grant choices (eodgooch/OpenTerminal#203), by Plugin id. */
export type TradeGrantsDraft = Record<string, boolean>;

/** Whether the form shows a Plugin's Trade Grant given: the draft's choice, else the saved state.
 * Always false for a Plugin that doesn't trade. */
export function isTradeGrantedInForm(plugin: PluginView, draft: TradeGrantsDraft): boolean {
  if (plugin.tradeGrant === undefined) return false;
  return draft[plugin.id] ?? plugin.tradeGrant;
}

/** What a save sends for one Plugin Setting's edit, or undefined when there's nothing to send. */
function settingChange(setting: PluginSettingView, edit: PluginSettingEdit): string | boolean | null | undefined {
  if (edit === undefined || !setting.editable) return undefined;
  if (setting.type === "boolean") return typeof edit === "boolean" && edit !== setting.value ? edit : undefined;
  if (typeof edit === "boolean") return undefined;
  if (setting.type === "secret") {
    if (edit === null) return setting.set ? null : undefined;
    return edit.trim() === "" ? undefined : edit.trim();
  }
  const next = (edit ?? "").trim();
  if (next === (setting.value ?? "")) return undefined;
  return next === "" ? null : next;
}

/** The changes a save sends: each editable Plugin the draft switches away from its state, each
 * trading Plugin's Trade Grant the draft changes (eodgooch/OpenTerminal#203), and each editable Plugin Setting the
 * draft changes. */
export function buildPluginsUpdate(
  plugins: PluginView[],
  draft: PluginsDraft,
  settingsDraft: PluginSettingsDraft = {},
  tradeGrantsDraft: TradeGrantsDraft = {}
): PluginsUpdate {
  const update: PluginsUpdate = {};
  for (const plugin of plugins) {
    const changes: PluginsUpdate[string] = {};
    const on = isPluginOnInForm(plugin, draft);
    if (plugin.editable && on !== plugin.enabled) changes.enabled = on;
    const granted = isTradeGrantedInForm(plugin, tradeGrantsDraft);
    if (plugin.tradeGrant !== undefined && granted !== plugin.tradeGrant) changes.tradeGrant = granted;
    const edits = settingsDraft[plugin.id] ?? {};
    for (const setting of plugin.settings) {
      const change = settingChange(setting, edits[setting.key]);
      if (change !== undefined) changes[setting.key] = change;
    }
    if (Object.keys(changes).length > 0) update[plugin.id] = changes;
  }
  return update;
}

/**
 * A text, select or secret Plugin Setting as a core Setting, so SettingField draws it the
 * same way (and a secret stays write-only the same way). It is named after where it's
 * stored, `plugin.<id>.<key>`. A boolean is drawn as a checkbox instead.
 */
export function pluginSettingAsSettingView(pluginId: string, setting: PluginSettingView): SettingView {
  const base = { name: `plugin.${pluginId}.${setting.key}`, tier: "plugins" as const, source: setting.source, editable: setting.editable };
  if (setting.type === "secret") return { ...base, secret: true, set: setting.set, last4: setting.last4 };
  const value = setting.type === "boolean" ? String(setting.value) : setting.value;
  return { ...base, secret: false, value };
}

/** A Plugin Setting's label, help (its `description`, shown in the ⓘ popover, eodgooch/OpenTerminal#253, and its
 * `helpUrl`, linked there, #41) and (for a select) choices, as SettingField takes them. */
export function pluginSettingFieldMeta(setting: PluginSettingView): SettingFieldMeta {
  const meta: SettingFieldMeta = { label: setting.label };
  if (setting.description) meta.hint = setting.description;
  if (setting.helpUrl) meta.helpUrl = setting.helpUrl;
  if (setting.type === "select") meta.choices = setting.options.map((o) => ({ id: o.value, label: o.label }));
  return meta;
}

/** One line on where a Plugin's on/off state, or one of its boolean Settings, comes from. */
export function describePluginSource(plugin: Pick<PluginView, "source">): string {
  if (plugin.source === "env") return "set by environment";
  return plugin.source === "stored" ? "saved" : "default";
}

/** A Plugin's per-user Settings (Plugin API 2.6.0, #65), which each User saves in Settings › Brokers. */
export function personalPluginSettings(plugin: PluginView): PluginSettingView[] {
  return plugin.settings.filter((s) => s.perUser === true);
}

/** A Plugin's server Settings, which an Admin saves on the Plugins page. */
export function serverPluginSettings(plugin: PluginView): PluginSettingView[] {
  return plugin.settings.filter((s) => s.perUser !== true);
}

/** The Plugins listed in Settings › Brokers (#65): each switched-on one with per-user Settings
 * (a Broker's credentials) or a Trade Grant to give, in `plugins` config order. */
export function brokersPagePlugins(plugins: PluginView[]): PluginView[] {
  return plugins.filter((p) => p.enabled && isBrokerPlugin(p));
}

/** Whether a Plugin has something for each User to give it: per-user Settings or a Trade Grant.
 * Such a Plugin is a Broker Plugin, with a Broker row while it is on (the settings catalogue's). */
export function isBrokerPlugin(plugin: PluginView): boolean {
  return catalogueIsBroker(cataloguePlugin(plugin));
}

/** A Plugin as the settings catalogue (#219) reads it: it trades when the server reports a Trade
 * Grant for it. */
export function cataloguePlugin(plugin: PluginView): CataloguePlugin {
  return {
    id: plugin.id,
    name: plugin.name,
    enabled: plugin.enabled,
    trades: plugin.tradeGrant !== undefined,
    settings: plugin.settings.map((s) => ({ key: s.key, label: s.label, type: s.type, perUser: s.perUser === true })),
  };
}

/** What a Broker Plugin's panel finds for its id (#93); see brokerPanelLookup. */
export type BrokerPanelLookup = { state: "on"; plugin: PluginView } | { state: "off" } | { state: "missing" };

/**
 * What a Broker Plugin's panel (`/settings/brokers/<id>`) shows (#93): the Plugin while it is
 * switched on, even when it has no row on the board (the paper broker, with no per-user Settings
 * and no Trade Grant); `off` while it is installed and switched off; `missing` when no Plugin
 * with that id registered a Broker (`brokers`, GET /api/brokers, lists every one, on or off) or
 * has per-user Settings or a Trade Grant to give.
 */
export function brokerPanelLookup(plugins: PluginView[], brokers: readonly { id: string }[], pluginId: string): BrokerPanelLookup {
  const plugin = plugins.find((p) => p.id === pluginId);
  if (!plugin || !(brokers.some((b) => b.id === pluginId) || isBrokerPlugin(plugin))) return { state: "missing" };
  return plugin.enabled ? { state: "on", plugin } : { state: "off" };
}

/** What a save of one Plugin's per-user Settings in Settings › Brokers sends: only those. */
export function buildPersonalPluginUpdate(plugin: PluginView, edits: Record<string, PluginSettingEdit>): PluginsUpdate {
  return buildPluginsUpdate([{ ...plugin, settings: personalPluginSettings(plugin) }], {}, { [plugin.id]: edits });
}

/** The ids of the Plugins switched off. */

export function disabledPluginIds(plugins: PluginView[]): Set<string> {
  return new Set(plugins.filter((p) => !p.enabled).map((p) => p.id));
}
