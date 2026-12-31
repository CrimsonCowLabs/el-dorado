// The Plugins page (ADR-0010, "Plugins: compiled in, switched on or off at runtime", eodgooch/OpenTerminal#176):
// list the installed Plugins and switch each one on or off.
//
//   GET /api/settings/plugins  -> { plugins: PluginView[] }
//   PUT /api/settings/plugins  { "<id>": { "enabled"?: true | false, "tradeGrant"?: true | false,
//                                         "<key>"?: value | null }, ... }
//                              -> { plugins: PluginView[] }
//   POST /api/settings/plugins/:id/check -> { plugins: PluginView[] }
//   POST /api/settings/plugins/:id/check-on-load -> { plugins: PluginView[] }
//   GET /api/settings/plugins/market-data-sources -> { kinds: MarketDataKindView[] }
//   PUT /api/settings/plugins/market-data-sources  { "<kind>": ["<id>", ...] | null, ... }
//                              -> { kinds: MarketDataKindView[] }
//
// The order of Market Data Sources (ADR-0011, eodgooch/OpenTerminal#195): for each data kind some Plugin serves,
// its sources first choice first, switched on or off, and whether that order was saved or is
// the `plugins` config order. A PUT saves a kind's order (Plugin ids, each one that serves the
// kind, at most once; any it leaves out keep their default order after it), or null clears it.
// The registry reads the stored order on every request.
//
// A paid Plugin that declared a `statusPath` (Plugin API 1.1.0, eodgooch/OpenTerminal#180) is listed with its
// `status`, as its hosted API last answered through the proxy (see hostedApiStatus in
// plugins/hostedApiClient.ts). Check calls that path through the proxy, bypassing the cache, and
// answers with the list.
//
// A Plugin that registered a connection check (Plugin API 1.2.0, eodgooch/OpenTerminal#204) is listed with its
// `connection`: not checked yet, or the check's last answer (ok or failed, its message, and when
// it ran). Check runs it too, whether or not the Plugin is switched on. A Plugin with neither a
// `statusPath` nor a connection check has no `status` or `connection`, and Check answers 404.
//
// Each Plugin's own Settings (Plugin API 1.1.0, eodgooch/OpenTerminal#177) are listed under it and saved beside
// `enabled`, by key: a string for a text, secret or select ("" or null clears the stored
// value), true/false for a boolean (null clears). A secret is write-only, as in
// routes/settings.ts: a read shows only whether it is set and its last 4 characters, and an
// error never repeats a value.
//
// A Plugin whose server entry declared that it trades (Plugin API 1.2.0, ADR-0011, eodgooch/OpenTerminal#203) is
// listed with the current User's `tradeGrant` (each User gives their own, #63), off until they
// grant it, and saved beside `enabled` but apart from it: switching a Plugin on never grants it,
// and the Trading Switch still overrides it. Each grant or revoke that changes it is a
// `trade_grant` Audit Log Entry, in the granting User's Audit Log. A Plugin that
// doesn't trade has no `tradeGrant`, and a PUT that sends it one is refused.
//
// Switching a Plugin on or off, its own server Settings and the order of Market Data Sources are
// the server's, so only an Admin changes them (ADR-0021, #64): a PUT from anyone else that changes
// one is refused with 403 and saves nothing. A Trade Grant is each User's own, so any User saves
// theirs. Every User reads the list, which the web app needs to know which Plugins are on, but
// only an Admin is shown a Plugin's server Settings (#65).
//
// A per-user Setting (Plugin API 2.6.0, #65), such as a Broker's credentials, is each User's own:
// listed with `perUser: true` as the User asking has it, and saved by any User, for themselves
// alone. Its env var is the first Admin's only. A Plugin with one is checked with each User's own
// Settings: any User may Check it, which runs its connection check for them, and its `connection`
// is theirs alone, never the server's. The Settings board checks such a Plugin when it loads
// (check-on-load, #88): switched on, with every required Setting of the User's set, and only when
// their last answer is "not checked yet" or more than 5 minutes old (see
// plugins/connectionChecks.ts); otherwise it answers with the list as it is. Check of any other
// Plugin, and of a paid Plugin's hosted-API status, is the server's, so only an Admin's. `needsSetup` and `setupSteps` are judged from the
// asking User's own values of the per-user Settings.
//
// A Setting a Plugin can't work without (Plugin API 2.4.0, #40) is listed `required` while it
// is required right now (always, or while its `when` holds), and `missing` while it is also
// unset from env, stored and default. A switched-on Plugin with one missing `needsSetup`.
// Both are judged from saved values, on every read, so a `when` follows its Setting once saved.
//
// A Plugin's `https:` package `homepage` and a Setting's `helpUrl` (Plugin API 2.4.0, #41) are
// served only when present, for the Plugins page to link as Docs and Learn more.
//
// A Plugin that declared setup steps (Plugin API 2.4.0, #42) is listed with its `setupSteps`,
// each with its kind and whether it is done right now, judged like `required` from saved values
// and the connection's last answer (see plugins/setupSteps.ts). An informational step is never
// done. A Plugin without steps has no `setupSteps`.
//
// A `managed` Setting (Plugin API 2.8.0, #124) is saved by its Plugin, not by a person: it is listed
// with `managed: true`, and a PUT that sends one is refused. A setup step's `action`, a button on one
// of the Plugin's own routes, is served as the Plugin declared it.
//
// Kept apart from GET/PUT /api/settings because a Plugin's Settings are named after the
// Plugin (plugin.<id>.<key>), not one of the fixed core Settings. It lives under
// /api/settings, not /api/plugins, because /api/plugins/<id> belongs to each Plugin's own
// router. A PUT body is keyed by Plugin id so that each Plugin's own Settings (eodgooch/OpenTerminal#177) can join
// `enabled` in the same object. As with PUT /api/settings, every change is checked before any
// is saved, and one set by environment can't be written. The changes are then saved as one
// (#90): a write that fails undoes the rest, so a Plugin's switch and its Settings, which its
// panel saves with one Save, apply together or not at all. A change applies to the next
// request; the web app picks it up on its next page load.
import express, { Router, type Express, type Request } from "express";
import { MARKET_DATA_KINDS, type MarketDataKind, type PluginSetupStepAction } from "@crimsoncowlabs/el-dorado-plugin-api";
import { truncateSummary, writeAuditLog } from "../audit.js";
import { ADMIN_ONLY_ERROR, currentUser, isAdmin, requireAdmin, requireApiKey, type CurrentUser } from "../auth.js";
import {
  getTradeGrant,
  inSettingsTransaction,
  resolvePluginEnabled,
  setMarketDataSourceOrder,
  setPluginEnabled,
  setStoredPluginSetting,
  setStoredUserPluginSetting,
  setTradeGrant,
  type ResolvedPluginSetting,
  type SettingSource,
} from "../config.js";
import { checkHostedApiStatus, hostedApiStatus, type HostedApiStatus } from "../plugins/hostedApiClient.js";
import {
  pluginConnectionStatus,
  runConnectionCheck,
  runOnLoadConnectionCheck,
  type PluginConnectionStatus,
} from "../plugins/connectionChecks.js";
import type { LoadedPlugin } from "../plugins/loader.js";
import { marketDataSourceRegistry, type MarketDataSourceRegistry } from "../plugins/marketDataSources.js";
import {
  acceptPluginSettingValue,
  hasPerUserSettings,
  isPluginSettingRequiredNow,
  isPluginSettingValueSet,
  missingRequiredPluginSettings,
  resolveDeclaredPluginSetting,
  type PluginSetting,
} from "../plugins/settings.js";
import { isSetupStepDone, type SetupStep } from "../plugins/setupSteps.js";
import { secretView } from "./settings.js";

interface PluginSettingViewBase {
  key: string;
  label: string;
  description: string;
  source: SettingSource;
  /** False when the source is env: the UI shows "set by environment" and won't edit it. */
  editable: boolean;
  /** Whether the Plugin can't work without it right now (Plugin API 2.4.0, #40): always, or
   * while its `when` holds, from saved values. */
  required: boolean;
  /** Required right now and unset from env, stored and default. */
  missing: boolean;
  /** Its `https:` help page (Plugin API 2.4.0, #41), only when the Plugin gave one. */
  helpUrl?: string;
  /** Whether it is each User's own (Plugin API 2.6.0, #65): its value is the asking User's. */
  perUser: boolean;
  /** The Plugin saves it itself, so nobody types it (Plugin API 2.8.0, #124); absent when not. */
  managed?: true;
}

/** One of a Plugin's own Settings as the Plugins page draws it. A secret never carries its value. */
export type PluginSettingView =
  | (PluginSettingViewBase & { type: "text"; value: string | null })
  | (PluginSettingViewBase & { type: "select"; options: Array<{ value: string; label: string }>; value: string | null })
  | (PluginSettingViewBase & { type: "boolean"; value: boolean })
  | (PluginSettingViewBase & { type: "secret"; set: boolean; last4: string | null });

/** One of a Plugin's setup steps (Plugin API 2.4.0, #42) as the Plugins page shows it. */
export interface PluginSetupStepView {
  text: string;
  /** Its `https:` page, shown as Open ↗, only when the Plugin gave one. */
  url?: string;
  /** Its button on one of the Plugin's own routes (Plugin API 2.8.0, #124), if it has one. */
  action?: PluginSetupStepAction;
  /** What ticks it: the Settings it names, the connection, or nothing (`info`). */
  kind: SetupStep["kind"];
  /** Whether it is ticked right now; never for an `info` step. */
  done: boolean;
}

export interface PluginView {
  /** The Plugin's manifest id. */
  id: string;
  /** Its npm package name. */
  name: string;
  /** Its package.json `description`, the Plugins page's intro for it (eodgooch/OpenTerminal#253); "" when it has none. */
  description: string;
  /** Its package.json `homepage`, its pane's Docs link (Plugin API 2.4.0, #41), only when it is
   * an `https:` URL. */
  homepage?: string;
  enabled: boolean;
  /** Where `enabled` came from; `default` is the plugins config entry. */
  source: SettingSource;
  /** False when the source is env: the UI shows "set by environment" and won't switch it. */
  editable: boolean;
  /** The Settings its server entry declared, in order (eodgooch/OpenTerminal#177): for an Admin all of
   * them, for anyone else only the per-user ones (#65). */
  settings: PluginSettingView[];
  /** Switched on and missing a Setting it can't work without right now (Plugin API 2.4.0, #40). */
  needsSetup: boolean;
  /** What its hosted API last said, only when it declared a `statusPath` (eodgooch/OpenTerminal#180). */
  status?: HostedApiStatus;
  /** Whether the user gave it a Trade Grant, only for a Plugin that declared it trades (eodgooch/OpenTerminal#203). */
  tradeGrant?: boolean;
  /** Its connection check's last answer, only for a Plugin that registered one (eodgooch/OpenTerminal#204):
   * the asking User's own for a Plugin with per-user Settings (#65), else the server's. */
  connection?: PluginConnectionStatus;
  /** Its setup steps, in order, only for a Plugin that declared some (Plugin API 2.4.0, #42). */
  setupSteps?: PluginSetupStepView[];
}

export type PluginSettingChange =
  | { id: string; enabled: boolean }
  | { id: string; tradeGrant: boolean }
  | { id: string; key: string; value: string; perUser: boolean };

function settingView(
  setting: PluginSetting,
  { value, source }: ResolvedPluginSetting,
  valueOf: (key: string) => string | undefined
): PluginSettingView {
  const required = isPluginSettingRequiredNow(setting, valueOf);
  const base = {
    key: setting.key,
    label: setting.label,
    description: setting.description,
    source,
    editable: source !== "env",
    required,
    missing: required && !isPluginSettingValueSet(value),
    ...(setting.helpUrl ? { helpUrl: setting.helpUrl } : {}),
    perUser: setting.perUser,
    ...(setting.managed ? { managed: true as const } : {}),
  };
  switch (setting.type) {
    case "secret":
      // One the Plugin saves itself was never typed, so there is nothing to recognise by its end.
      return { ...base, type: "secret", ...secretView(value), ...(setting.managed ? { last4: null } : {}) };
    case "boolean":
      return { ...base, type: "boolean", value: value === "true" };
    case "select":
      return { ...base, type: "select", options: setting.options, value: value ?? null };
    case "text":
      return { ...base, type: "text", value: value ?? null };
  }
}

/** A Plugin as `user` sees it: its Trade Grant (#63), per-user Settings and connection (#65) are
 * theirs, and only an Admin sees its server Settings. */
function view(plugin: LoadedPlugin, user: CurrentUser): PluginView {
  const userId = user.id;
  const { enabled, source } = resolvePluginEnabled(plugin.id, plugin.enabledByDefault);
  const resolved = new Map(plugin.settings.map((s) => [s.key, resolveDeclaredPluginSetting(plugin.id, s, userId)]));
  const valueOf = (key: string) => resolved.get(key)?.value;
  const shown = user.role === "admin" ? plugin.settings : plugin.settings.filter((s) => s.perUser);
  // A Plugin with per-user Settings is connected with each User's own, so a User sees only their own answer.
  const connectionOf = hasPerUserSettings(plugin.settings) ? userId : undefined;
  return {
    id: plugin.id,
    name: plugin.name,
    description: plugin.description,
    ...(plugin.homepage ? { homepage: plugin.homepage } : {}),
    enabled,
    source,
    editable: source !== "env",
    settings: shown.map((s) => settingView(s, resolved.get(s.key)!, valueOf)),
    needsSetup: enabled && missingRequiredPluginSettings(plugin.settings, valueOf).length > 0,
    ...(plugin.statusProbe ? { status: hostedApiStatus(plugin.id) } : {}),
    ...(plugin.trades ? { tradeGrant: getTradeGrant(userId, plugin.id) } : {}),
    ...(plugin.connectionCheck ? { connection: pluginConnectionStatus(plugin.id, connectionOf) } : {}),
    ...(plugin.setupSteps ? { setupSteps: setupStepViews(plugin, valueOf, connectionOf) } : {}),
  };
}

/** A Plugin's setup steps (#42), each with whether it is done right now, its Check step by
 * `connectionOf`'s answer: a User's own (#65), or the server's with none. */
function setupStepViews(
  plugin: LoadedPlugin,
  valueOf: (key: string) => string | undefined,
  connectionOf: number | undefined
): PluginSetupStepView[] {
  const connected = !!plugin.connectionCheck && pluginConnectionStatus(plugin.id, connectionOf).state === "ok";
  return (plugin.setupSteps ?? []).map((step) => ({
    text: step.text,
    ...(step.url ? { url: step.url } : {}),
    ...(step.action ? { action: step.action } : {}),
    kind: step.kind,
    done: isSetupStepDone(step, plugin.settings, valueOf, connected),
  }));
}

/** Turns one sent Setting value into the string to store ("" clears it), or an error message.
 * Never repeats the value. */
function parseSettingValue(where: string, setting: PluginSetting, raw: unknown): { value: string } | { error: string } {
  if (raw === null) return { value: "" };
  if (setting.type === "boolean") {
    return typeof raw === "boolean" ? { value: String(raw) } : { error: `${where} must be true or false, or null to clear it.` };
  }
  if (typeof raw !== "string") return { error: `${where} must be a string, or null to clear it.` };
  const value = raw.trim();
  if (value !== "" && acceptPluginSettingValue(setting, value) === undefined) {
    return { error: `${where} must be one of ${setting.options.map((o) => `"${o.value}"`).join(", ")}.` };
  }
  return { value };
}

type Change = PluginSettingChange;

/** Validates a PUT body from `userId` into the changes to save, or an HTTP error. */
function parseChanges(
  plugins: readonly LoadedPlugin[],
  body: unknown,
  userId: number
): { changes: Change[] } | { status: number; error: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { status: 400, error: 'Expected an object of Plugin ids to { "enabled": true | false, "<setting key>": value }.' };
  }
  const changes: Change[] = [];
  for (const [id, fields] of Object.entries(body)) {
    const plugin = plugins.find((p) => p.id === id);
    if (!plugin) return { status: 400, error: `${id} isn't an installed Plugin.` };
    if (typeof fields !== "object" || fields === null || Array.isArray(fields)) {
      return { status: 400, error: `${id} must be an object like { "enabled": false }.` };
    }
    for (const [field, raw] of Object.entries(fields)) {
      if (field === "enabled") {
        if (raw === undefined) continue;
        if (typeof raw !== "boolean") return { status: 400, error: `${id}.enabled must be true or false.` };
        if (resolvePluginEnabled(plugin.id, plugin.enabledByDefault).source === "env") {
          return { status: 409, error: `${id} is switched on or off by environment, so it can't be changed here.` };
        }
        changes.push({ id, enabled: raw });
        continue;
      }
      if (field === "tradeGrant") {
        if (raw === undefined) continue;
        if (!plugin.trades) return { status: 400, error: `${id} doesn't trade, so it can't be given a Trade Grant.` };
        if (typeof raw !== "boolean") return { status: 400, error: `${id}.tradeGrant must be true or false.` };
        changes.push({ id, tradeGrant: raw });
        continue;
      }
      const setting = plugin.settings.find((s) => s.key === field);
      if (!setting) return { status: 400, error: `${id}.${field} can't be changed here.` };
      if (setting.managed) return { status: 400, error: `${id}.${field} is saved by the plugin itself, so it can't be changed here.` };
      const parsed = parseSettingValue(`${id}.${field}`, setting, raw);
      if ("error" in parsed) return { status: 400, error: parsed.error };
      if (resolveDeclaredPluginSetting(id, setting, userId).source === "env") {
        return { status: 409, error: `${id}.${field} is set by environment, so it can't be changed here.` };
      }
      changes.push({ id, key: field, value: parsed.value, perUser: setting.perUser });
    }
  }
  return { changes };
}

/** One data kind's Market Data Sources as the Plugins page lists them (eodgooch/OpenTerminal#195). */
export interface MarketDataKindView {
  kind: MarketDataKind;
  /** `stored` when an order was saved for the kind, `default` for the plugins config order. */
  order: "stored" | "default";
  /** Every source serving the kind, first choice first; `name` is its Plugin's npm name. */
  sources: Array<{ id: string; name: string; enabled: boolean }>;
}

function marketDataKindViews(plugins: readonly LoadedPlugin[], registry: MarketDataSourceRegistry): MarketDataKindView[] {
  return MARKET_DATA_KINDS.flatMap((kind) => {
    const { order, sources } = registry.sources(kind);
    if (sources.length === 0) return [];
    return [
      {
        kind,
        order,
        sources: sources.map(({ pluginId, enabled }) => ({
          id: pluginId,
          name: plugins.find((p) => p.id === pluginId)?.name ?? pluginId,
          enabled,
        })),
      },
    ];
  });
}

/** A data kind's Market Data Source order to save, or null to go back to the plugins config order. */
export type MarketDataOrderChange = [MarketDataKind, string[] | null];

/** Validates a market-data-sources PUT body into the orders to save (null clears one), or an
 * error. The Market data order's PUT and a confirmed SET_SETTING Pending Action (#223) both save
 * through it and saveMarketDataOrderChanges, so they validate alike. */
export function parseMarketDataOrderChanges(
  registry: MarketDataSourceRegistry,
  body: unknown
): { orders: MarketDataOrderChange[] } | { error: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { error: 'Expected an object of data kinds to lists of Plugin ids, like { "quotes": ["a", "b"] }.' };
  }
  const orders: MarketDataOrderChange[] = [];
  for (const [kind, ids] of Object.entries(body)) {
    if (!(MARKET_DATA_KINDS as readonly string[]).includes(kind)) {
      return { error: `${kind} isn't a data kind (they are: ${MARKET_DATA_KINDS.join(", ")}).` };
    }
    const k = kind as MarketDataKind;
    if (ids === null) {
      orders.push([k, null]);
      continue;
    }
    if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string")) {
      return { error: `${kind} must be a list of Plugin ids, or null to go back to the plugins config order.` };
    }
    const serving = new Set(registry.sources(k).sources.map((s) => s.pluginId));
    const seen = new Set<string>();
    for (const id of ids as string[]) {
      if (seen.has(id)) return { error: `${kind} names ${id} twice.` };
      if (!serving.has(id)) return { error: `${id} doesn't serve ${kind}.` };
      seen.add(id);
    }
    orders.push([k, ids as string[]]);
  }
  return { orders };
}

/** Saves orders parseMarketDataOrderChanges accepted. They are the server's: only an Admin's. */
export function saveMarketDataOrderChanges(orders: readonly MarketDataOrderChange[]): void {
  for (const [kind, ids] of orders) setMarketDataSourceOrder(kind, ids);
}

/** Gives or revokes the User's Trade Grant to a Plugin, auditing it when that changes it. */
function saveTradeGrant(userId: number, pluginId: string, granted: boolean): void {
  if (getTradeGrant(userId, pluginId) === granted) return;
  setTradeGrant(userId, pluginId, granted);
  writeAuditLog({
    userId,
    eventType: "trade_grant",
    summary: truncateSummary(granted ? `Trade Grant given to ${pluginId}` : `Trade Grant revoked from ${pluginId}`),
    detail: { pluginId, granted },
  });
}

/**
 * Validates a PUT body from `actor` into the changes to save, or an HTTP error: 403 when it changes
 * anything of the server's and they aren't an Admin. The Plugins page's PUT and a confirmed
 * SET_SETTING Pending Action (#222) both save through it and savePluginSettingChanges, so they
 * validate, refuse an env-set value and audit a Trade Grant alike.
 */
export function parsePluginSettingChanges(
  plugins: readonly LoadedPlugin[],
  body: unknown,
  actor: { id: number; admin: boolean }
): { changes: PluginSettingChange[] } | { status: number; error: string } {
  const parsed = parseChanges(plugins, body, actor.id);
  if ("error" in parsed) return parsed;
  // A Trade Grant and a per-user Setting are the User's own; switching a Plugin and its server
  // Settings are the server's.
  const usersOwn = (change: Change) => "tradeGrant" in change || ("perUser" in change && change.perUser);
  if (!actor.admin && !parsed.changes.every(usersOwn)) return { status: 403, error: ADMIN_ONLY_ERROR };
  return parsed;
}

/** Saves changes parsePluginSettingChanges accepted, all or nothing (#90), as the header says. The
 * Audit Log shares the store's terminal.db, so a Trade Grant's entry is undone with it. */
export function savePluginSettingChanges(changes: readonly PluginSettingChange[], userId: number): void {
  inSettingsTransaction(() => {
    for (const change of changes) {
      if ("enabled" in change) setPluginEnabled(change.id, change.enabled);
      else if ("tradeGrant" in change) saveTradeGrant(userId, change.id, change.tradeGrant);
      else if (change.perUser) setStoredUserPluginSetting(userId, change.id, change.key, change.value);
      else setStoredPluginSetting(change.id, change.key, change.value);
    }
  });
}

function pluginSettingsRouter(plugins: readonly LoadedPlugin[], registry: MarketDataSourceRegistry): Router {
  const router = Router();
  const list = (req: Request) => ({ plugins: plugins.map((plugin) => view(plugin, currentUser(req))) });
  const kinds = () => ({ kinds: marketDataKindViews(plugins, registry) });
  router.get("/market-data-sources", (_req, res) => {
    res.json(kinds());
  });
  router.put("/market-data-sources", requireAdmin, (req, res) => {
    const parsed = parseMarketDataOrderChanges(registry, req.body);
    if ("error" in parsed) return res.status(400).json({ error: parsed.error });
    saveMarketDataOrderChanges(parsed.orders);
    res.json(kinds());
  });
  router.get("/", (req, res) => {
    res.json(list(req));
  });
  router.put("/", (req, res) => {
    const userId = currentUser(req).id;
    const parsed = parsePluginSettingChanges(plugins, req.body, { id: userId, admin: isAdmin(req) });
    if ("error" in parsed) return res.status(parsed.status).json({ error: parsed.error });
    savePluginSettingChanges(parsed.changes, userId);
    res.json(list(req));
  });
  router.post("/:id/check", async (req, res) => {
    const plugin = plugins.find((p) => p.id === req.params.id);
    // A Plugin with per-user Settings is checked with the asking User's own, for them (#65);
    // anything else Check updates is the server's, so only an Admin's.
    const personal = plugin !== undefined && hasPerUserSettings(plugin.settings);
    const admin = isAdmin(req);
    if (!admin && !personal) return res.status(403).json({ error: ADMIN_ONLY_ERROR });
    if (!(admin && plugin?.statusProbe) && !plugin?.connectionCheck) {
      return res.status(404).json({ error: `${req.params.id} has no status to check.` });
    }
    const { statusProbe, connectionCheck } = plugin;
    const userId = personal ? currentUser(req).id : undefined;
    await Promise.all([
      statusProbe && admin ? checkHostedApiStatus(plugin.id, statusProbe.baseUrl, statusProbe.statusPath) : undefined,
      connectionCheck ? runConnectionCheck(plugin.id, connectionCheck, { userId }) : undefined,
    ]);
    res.json(list(req));
  });
  router.post("/:id/check-on-load", async (req, res) => {
    const plugin = plugins.find((p) => p.id === req.params.id);
    // Only a Broker's, with the User's own credentials: nothing of the server's is checked on load.
    if (!plugin?.connectionCheck || !hasPerUserSettings(plugin.settings)) {
      return res.status(404).json({ error: `${req.params.id} has no connection to check on load.` });
    }
    const userId = currentUser(req).id;
    const valueOf = (key: string) => {
      const setting = plugin.settings.find((s) => s.key === key);
      return setting ? resolveDeclaredPluginSetting(plugin.id, setting, userId).value : undefined;
    };
    const ready =
      resolvePluginEnabled(plugin.id, plugin.enabledByDefault).enabled &&
      missingRequiredPluginSettings(plugin.settings, valueOf).length === 0;
    if (ready) await runOnLoadConnectionCheck(plugin.id, plugin.connectionCheck, { userId });
    res.json(list(req));
  });
  return router;

}

/** Mounts the Plugins page's API at /api/settings/plugins behind the X-Api-Key check, for
 * the Plugins the server loaded and the Market Data Sources they registered. With none, it
 * lists none. */
export function mountPluginSettingsRoutes(
  app: Express,
  plugins: readonly LoadedPlugin[],
  registry: MarketDataSourceRegistry = marketDataSourceRegistry
): void {
  app.use("/api/settings/plugins", requireApiKey, express.json(), pluginSettingsRouter(plugins, registry));
}
