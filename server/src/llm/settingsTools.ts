// The AI assistant's read of the User's settings (#220, PRD #218): get_settings, read-only and
// with nothing to confirm, like get_quote. It answers with the Settings board's items the User
// sees, from the shared settings catalogue (server/src/settingsCatalogue.ts), so a non-Admin's
// assistant never gets a Server item (ADR-0021), each with its link to /settings/<item>.
//
// For each Setting an item holds it gives the value and whose it is, as the board's Source column
// says (Own, Env or Server; Env when its Setting Source is env, naming the env var, since such a
// value can't be changed in the app). For the item it gives the last check where there is one (an LLM Provider's on-load
// check, a Broker's connection check, a paid Plugin's hosted-API status), as kept: the tool never
// runs a check itself, so it reaches no LLM Provider or Broker.
//
// A secret (an API key, a broker credential, the ChatGPT Provider Sign-in) is only set or not set,
// and passed or failed (ADR-0030): its value, and its last 4 characters that the board may show,
// never reach the tool result, and so never the prompt or the Audit Log, which are built from it.
// As a further net, any secret value of the User's that a check's words happen to repeat is blanked.
//
// The values are read with the readers the Settings API serves the board from (config.ts's
// resolveSetting, plugins/settings.ts's resolveDeclaredPluginSetting, the kept checks), never
// resolved a second way.
import {
  SETTINGS_GROUPS,
  settingsItemNamed,
  PLUGIN_SWITCHED_OFF,
  PLUGIN_SWITCHED_ON,
  TRADE_GRANT_GIVEN,
  TRADE_GRANT_NOT_GIVEN,
  type CatalogueSetting, type SettingsCatalogueItem } from "@crimsoncowlabs/el-dorado-settings-catalogue";
import type { MarketDataKind } from "@crimsoncowlabs/el-dorado-plugin-api";
import type { CurrentUser } from "../auth.js";
import {
  getSetting,
  getTradeGrant,
  isPerUser,
  isSettingName,
  pluginSettingEnvVar,
  resolvePluginEnabled,
  resolveSetting,
  type SettingSource,
} from "../config.js";
import { db } from "../db.js";
import { hostedApiStatus } from "../plugins/hostedApiClient.js";
import { marketDataSourceRegistry } from "../plugins/marketDataSources.js";
import { pluginConnectionStatus, type PluginConnectionStatus } from "../plugins/connectionChecks.js";
import type { LoadedPlugin } from "../plugins/loader.js";
import { hasPerUserSettings, missingRequiredPluginSettings, resolveDeclaredPluginSetting } from "../plugins/settings.js";
import { installedPlugins, settingsItemsFor } from "../settingsCatalogue.js";
import { FIRST_ADMIN_ID } from "../users.js";
import { aiSourceFor } from "./index.js";
import { lastLlmOnLoadCheck, type LlmOnLoadCheck } from "./onLoadCheck.js";
import { providerSignInStatus } from "./providerSignIn.js";
import type { AiToolContext } from "./toolRegistry.js";
import type { ToolDef } from "./types.js";

export const GET_SETTINGS_TOOL: ToolDef = {
  name: "get_settings",
  description:
    "Read the User's settings, as the Settings board shows them: for each settings item they can see (the LLM " +
    "Provider, the Trading Switch, each Broker, alert delivery, and for an Admin the server's), each Setting's value " +
    'and its source ("Own", "Env" or "Server"; an Env value names its env var and can only be changed there, not ' +
    "in the app), the item's last check where there is one (passed or failed, and why), and its link. Use it to " +
    'answer "is trading on?", "which provider am I using?" or "why does my Broker say failed?". Pass item to read ' +
    "one item by its id, link or name; omit it for every item. A secret is only set or not set: you never see its " +
    "value, so never ask the User for one or accept one typed in chat; they enter it on its settings item. Always " +
    "give the item's link as a Markdown link, e.g. [Trading Switch](/settings/trading-switch), which the chat " +
    "shows as a link to it. The User may change a setting themselves between messages, so read it again here " +
    "each time it matters rather than going by an earlier answer. This only reads: it changes nothing; to change " +
    "one, use propose_setting_change.",
  parameters: {
    type: "object",
    properties: {
      item: {
        type: "string",
        description: 'Optional: one item\'s id ("trading-switch", "brokers/tastytrade"), link or name. Omit for every item.',
      },
    },
    required: [],
  },
};

/** Whose value a Setting is, as the Settings board's Source column says it: Env when its Setting
 * Source is env, else the User's own or the server's. */
export type SourceColumn = "Own" | "Env" | "Server";

/** One Setting of an item, as the assistant reads it. A secret has `set`, never a value. */
export type SettingRead = {
  /** Its name: a core Setting's (also its env var), a Plugin Setting's key, `enabled` or `tradeGrant`. */
  name: string;
  label?: string;
  source: SourceColumn;
  /** Only when the source is Env: the env var that sets it, which the app can't change. */
  envVar?: string;
  /** Not set by anyone: the built-in default applies. */
  isDefault?: true;
} & ({ secret: true; set: boolean } | { value: string | null });

/** An item's last check: passed, failed (with why), or not checked yet. */
export type CheckRead = {
  state: "passed" | "failed" | "not checked yet";
  reason?: string;
  message?: string;
  checkedAt?: string;
};

export type SettingsItemRead = {
  id: string;
  name: string;
  group: string;
  /** Its URL in the app, /settings/<item>. */
  link: string;
  settings: SettingRead[];
  check?: CheckRead;
  /** The LLM Provider item: whose LLM Provider answers the User's assistant (#69). */
  answeredBy?: string;
  /** The LLM Provider item, while it is openai-codex: its Provider Sign-in, signed in or not. */
  signIn?: "signed in" | "expired" | "not signed in";
  /** A paid Plugin's item: what its hosted API last said of the License Key. */
  licenseStatus?: string;
  /** Required Settings that are unset, by label, so the item needs setup. */
  missing?: string[];
};

export type GetSettingsResult = { ok: true; items: SettingsItemRead[] } | { ok: false; error: string };

const GROUP_LABEL = new Map(SETTINGS_GROUPS.map((g) => [g.id, g.label]));

const SECRET_MARK = "[secret]";
/** A secret shorter than this isn't blanked out of a check's words: it would blank ordinary text. */
const MIN_BLANKED_SECRET = 4;

/** The items `user` sees, read, or only those `item` names (see names). */
export function readSettings(user: CurrentUser, plugins: readonly LoadedPlugin[], item?: string): GetSettingsResult {
  const items = settingsItemsFor(user, plugins);
  // Every item is read, so the secrets blanked are all of the User's, whichever items are asked for.
  const secrets = new Set<string>();
  const read = items.map((i) => readItem(user, plugins, i, secrets));
  const wanted = item?.trim().toLowerCase();
  const chosen = wanted ? read.filter((_, n) => settingsItemNamed(items[n], wanted)) : read;
  // Naming only the ids the User sees, and not what was asked, a Server item is refused to a
  // non-Admin just as one that doesn't exist is.
  if (chosen.length === 0) return { ok: false, error: `no such settings item; the items are: ${items.map((i) => i.id).join(", ")}` };
  return { ok: true, items: chosen.map((r) => blankSecrets(r, secrets)) };
}

/** Executes the get_settings Tool Call for the User whose chat turn made it, with their role as
 * the users table has it, so nothing but an Admin's account gets an Admin's items. */
export async function runGetSettingsTool(args: Record<string, unknown>, context: AiToolContext): Promise<GetSettingsResult> {
  const row = db.prepare("SELECT role FROM users WHERE id = ?").get(context.userId) as { role: CurrentUser["role"] } | undefined;
  if (!row) return { ok: false, error: "no such User" };
  const item = typeof args.item === "string" ? args.item : undefined;
  return readSettings({ id: context.userId, role: row.role }, installedPlugins(), item);
}

function readItem(user: CurrentUser, plugins: readonly LoadedPlugin[], item: SettingsCatalogueItem, secrets: Set<string>): SettingsItemRead {
  const userId = user.id;
  const pluginOf = (id: string) => plugins.find((p) => p.id === id);
  // The board shows a Personal item as the server's when it is: Shared AI lending the server's LLM
  // Provider, or the first Admin's own LLM Provider, which is the server's (#92).
  const ai = item.id === "llm-provider" ? aiSourceFor(userId)?.source ?? null : undefined;
  const asServer = item.group === "server" || (item.id === "llm-provider" && (userId === FIRST_ADMIN_ID || ai === "shared"));
  const notEnv: SourceColumn = asServer ? "Server" : "Own";
  const labelOf = (source: SettingSource): SourceColumn => (source === "env" ? "Env" : notEnv);

  const settings = item.settings.flatMap((s): SettingRead[] => readSetting(s, userId, pluginOf, labelOf, secrets));
  const result: SettingsItemRead = {
    id: item.id,
    name: item.name,
    group: GROUP_LABEL.get(item.group) ?? item.group,
    link: item.href,
    settings,
  };

  if (item.id === "llm-provider") {
    result.answeredBy =
      ai === "own"
        ? "the User's own LLM Provider"
        : ai === "shared"
          ? "the server's LLM Provider, through Shared AI"
          : "none: the User has no LLM Provider set up";
    const check = lastLlmOnLoadCheck(userId, "provider");
    if (check.state !== "none") result.check = checkRead(check);
    if (getSetting("LLM_PROVIDER", userId) === "openai-codex") {
      const state = providerSignInStatus(userId, "openai-codex").state;
      result.signIn = state === "signed-in" ? "signed in" : state === "expired" ? "expired" : "not signed in";
    }
  }
  if (item.id === "llm-advanced") {
    const check = lastLlmOnLoadCheck(userId, "fallback");
    if (check.state !== "none") result.check = checkRead(check);
  }

  const pluginId = item.settings.find((s) => "pluginId" in s)?.pluginId;
  const plugin = pluginId === undefined ? undefined : pluginOf(pluginId);
  if (plugin) {
    // A Plugin with per-user Settings is connected with each User's own (#65): its check is theirs,
    // shown on their Broker item. Any other Plugin's check is the server's, on its Plugin item.
    const checkedPerUser = hasPerUserSettings(plugin.settings);
    const brokerItem = item.group === "personal";
    if (plugin.connectionCheck && checkedPerUser === brokerItem) {
      result.check = checkRead(pluginConnectionStatus(plugin.id, checkedPerUser ? userId : undefined));
    }
    if (!brokerItem && plugin.statusProbe) result.licenseStatus = hostedApiStatus(plugin.id);
    const shown = new Set(item.settings.flatMap((s) => (s.kind === "plugin" ? [s.key] : [])));
    const valueOf = (key: string) => {
      const setting = plugin.settings.find((s) => s.key === key);
      return setting ? resolveDeclaredPluginSetting(plugin.id, setting, userId).value : undefined;
    };
    const missing = missingRequiredPluginSettings(plugin.settings, valueOf).filter((s) => shown.has(s.key));
    if (missing.length > 0) result.missing = missing.map((s) => s.label);
  }
  return result;
}

function readSetting(
  setting: CatalogueSetting,
  userId: number,
  pluginOf: (id: string) => LoadedPlugin | undefined,
  labelOf: (source: SettingSource) => SourceColumn,
  secrets: Set<string>
): SettingRead[] {
  const sourced = (name: string, source: SettingSource, envVar: string) => ({
    name,
    source: labelOf(source),
    ...(source === "env" ? { envVar } : {}),
    ...(source === "default" ? { isDefault: true as const } : {}),
  });
  const valued = (value: string | undefined, secret: boolean) => {
    if (!secret) return { value: value ?? null };
    if (value) secrets.add(value);
    return { secret: true as const, set: Boolean(value) };
  };
  switch (setting.kind) {
    case "core": {
      if (!isSettingName(setting.name)) return [];
      // A server Setting is resolved with no User; a per-User one as this User has it.
      const { value, source } = resolveSetting(setting.name, isPerUser(setting.name) ? userId : undefined);
      return [{ ...sourced(setting.name, source, setting.name), ...valued(value, setting.secret) }];
    }
    case "plugin": {
      const plugin = pluginOf(setting.pluginId);
      const declared = plugin?.settings.find((s) => s.key === setting.key);
      if (!plugin || !declared) return [];
      const { value, source } = resolveDeclaredPluginSetting(plugin.id, declared, userId);
      return [
        {
          ...sourced(setting.key, source, pluginSettingEnvVar(plugin.id, setting.key)),
          label: setting.label,
          ...valued(value, setting.secret),
        },
      ];
    }
    case "plugin-enabled": {
      const plugin = pluginOf(setting.pluginId);
      if (!plugin) return [];
      const { enabled, source } = resolvePluginEnabled(plugin.id, plugin.enabledByDefault);
      return [{ ...sourced("enabled", source, pluginSettingEnvVar(plugin.id, "enabled")), label: "Switched on", value: enabled ? PLUGIN_SWITCHED_ON : PLUGIN_SWITCHED_OFF }];
    }
    case "trade-grant":
      // Each User's own, with no env var.
      return [
        { name: "tradeGrant", label: "Trade Grant", source: "Own", value: getTradeGrant(userId, setting.pluginId) ? TRADE_GRANT_GIVEN : TRADE_GRANT_NOT_GIVEN },
      ];
    case "market-data-order": {
      // The order the registry asks the kind's sources in, as the Market data order's panel lists
      // them: the server's, stored only (no env var), the plugins config order when none is saved.
      // A kind no installed Plugin serves isn't on the panel, so it isn't read.
      const { order, sources } = marketDataSourceRegistry.sources(setting.dataKind as MarketDataKind);
      if (sources.length === 0) return [];
      return [
        {
          name: setting.dataKind,
          label: setting.label,
          source: "Server",
          ...(order === "default" ? { isDefault: true as const } : {}),
          value: sources.map((s) => s.pluginId).join(", "),
        },
      ];
    }
  }
}

/** A kept check's answer: an LLM Provider's on-load check or a Plugin's connection check. */
function checkRead(check: Exclude<LlmOnLoadCheck, { state: "none" }> | PluginConnectionStatus): CheckRead {
  switch (check.state) {
    case "not-checked":
      return { state: "not checked yet" };
    case "ok":
      return { state: "passed", message: check.message, checkedAt: check.checkedAt };
    case "failed":
      return { state: "failed", ...(check.reason ? { reason: check.reason } : {}), message: check.message, checkedAt: check.checkedAt };
  }
}

/** The item with any secret value its check's words or its other notes repeat blanked out. */
function blankSecrets(item: SettingsItemRead, secrets: ReadonlySet<string>): SettingsItemRead {
  const blanked = [...secrets].filter((secret) => secret.length >= MIN_BLANKED_SECRET);
  if (blanked.length === 0) return item;
  const blank = (text: string) => blanked.reduce((t, secret) => t.split(secret).join(SECRET_MARK), text);
  const check = item.check && {
    ...item.check,
    ...(item.check.message !== undefined ? { message: blank(item.check.message) } : {}),
    ...(item.check.reason !== undefined ? { reason: blank(item.check.reason) } : {}),
  };
  return {
    ...item,
    ...(check ? { check } : {}),
    ...(item.licenseStatus !== undefined ? { licenseStatus: blank(item.licenseStatus) } : {}),
    ...(item.missing ? { missing: item.missing.map(blank) } : {}),
  };
}
