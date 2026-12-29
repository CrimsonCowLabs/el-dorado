// The Settings board (#81, #83): every row of the Settings page, kept free of React like
// settingsPage.ts, which it is to replace. A row is one thing you change together, not one
// Setting: the LLM Provider with its key and model, the Trading Switch, one Broker Plugin, the
// passkeys. This module says which rows a User sees, in which groups, what each shows (its
// value, Setting Source and lamp), which rows a filter keeps, and each row's URL.
//
// Rows fall in the same two groups as the sections did (ADR-0021, #64): Personal, every User's
// own, and Server, which only an Admin sees.

import type { AiAvailability } from "./aiAvailability";
import { isExpired, type ApiToken } from "./apiTokens";
import type { ConnectionTestResult } from "./connectionTest";
import { llmFailureText, NOT_CHECKED_ON_LOAD, type LlmOnLoadChecks } from "./llmChecks";
import { describeMarketDataKind, type MarketDataKindView } from "./marketDataSourceOrder";
import type { PasskeySummary } from "./passkeys";
import {
  brokersPagePlugins,
  isBrokerPlugin,
  personalPluginSettings,
  serverPluginSettings,
  type PluginSettingView,
  type PluginView,
} from "./pluginSettings";
import { describePluginStatusDot, pluginsPageItemId, pluginStatusDot } from "./pluginsPage";
import type { ProviderSignInStatus } from "./providerSignIn";
import {
  AI_ADVANCED_FIELDS,
  ALERT_DELIVERY_FIELDS,
  LICENSE_KEY_SETTING,
  LLM_PROVIDER_CHOICES,
  SETTING_FIELDS,
  type SettingView,
} from "./settingsForm";
import { SETTINGS_GROUPS, SETTINGS_PATH, type SettingsGroupId } from "./settingsPage";
import { SIGN_UP_MODES, type UsersList } from "./users";

/**
 * An item's id is its path under /settings: a fixed slug (`llm-provider`, `passkeys`, …),
 * `brokers/<plugin id>` for a Broker Plugin's personal row, or `plugins/<plugin id>` for a
 * Plugin's server row. The Plugin id is raw here and encoded in its URL.
 */
export type SettingsItemId = string;

/** The item /settings itself opens: the first Personal row, which every User sees. */
export const FIRST_SETTINGS_ITEM: SettingsItemId = "llm-provider";

export const BROKER_PREFIX = "brokers/";
const PLUGIN_PREFIX = "plugins/";

/** Today's section URLs (#51), each sent to its first item. `plugins` depends on what is
 * installed (see settingsItemOf); `users` is also the Users item's own URL, so it isn't here. */
const SECTION_FIRST_ITEMS: Record<string, SettingsItemId> = {
  ai: "llm-provider",
  profile: "passkeys",
  brokers: "trading-switch",
  "market-data": "finnhub",
  advanced: "shared-ai",
};

/** The Plugins page's General items (pluginsPage.ts), now items of their own. */
const PLUGINS_PAGE_ITEMS: Record<string, SettingsItemId> = {
  "license-key": "license-key",
  "market-data": "market-data-order",
};

/** The items with a fixed slug, each group's in board order. Broker Plugins go after the Trading
 * Switch, and Plugins after the Market data order (see settingsBoard). */
export const PERSONAL_ITEMS: readonly SettingsItemId[] = [
  "llm-provider",
  "llm-advanced",
  "trading-switch",
  "alert-delivery",
  "passkeys",
  "password",
  "sessions",
  "api-tokens",
];
export const SERVER_ITEMS: readonly SettingsItemId[] = [
  "finnhub",
  "market-data-order",
  "license-key",
  "sign-up",
  "users",
  "shared-ai",
  "bargo",
];

/** The Alert delivery row's name (#165), which the Price Alerts widget's link to it says too. */
export const ALERT_DELIVERY_LABEL = "Alert delivery";

/** The Trading Switch row's name, which the order widgets' links to it say too (#94). */
export const TRADING_SWITCH_LABEL = "Trading Switch";

/** An item's URL. */
export function settingsItemHref(id: SettingsItemId): string {
  for (const prefix of [BROKER_PREFIX, PLUGIN_PREFIX]) {
    if (id.startsWith(prefix)) return `${SETTINGS_PATH}/${prefix}${encodeURIComponent(id.slice(prefix.length))}`;
  }
  return `${SETTINGS_PATH}/${id}`;
}

/** Which group an item is in. */
export function settingsItemGroup(id: SettingsItemId): SettingsGroupId {
  return id.startsWith(PLUGIN_PREFIX) || SERVER_ITEMS.includes(id) ? "server" : "personal";
}

/**
 * The item a path opens, and where to send the browser when the path isn't that item's own URL
 * (one of today's section URLs, or a Plugins page General item). `/settings` opens the first
 * item without a redirect. `/settings/plugins` goes to the first Plugin among `itemIds` (the
 * board's, in order), else the License Key. A Plugin or Broker URL names its item whether or not
 * that Plugin is installed, so the page can say it isn't. Undefined for any other path.
 */
export function settingsItemOf(
  pathname: string,
  itemIds: readonly SettingsItemId[] = []
): { id: SettingsItemId; redirect?: string } | undefined {
  const path = pathname.replace(/\/+$/, "");
  if (path === SETTINGS_PATH) return { id: FIRST_SETTINGS_ITEM };
  if (!path.startsWith(`${SETTINGS_PATH}/`)) return undefined;
  const [first, ...rest] = path.slice(SETTINGS_PATH.length + 1).split("/");
  const redirectTo = (id: SettingsItemId) => ({ id, redirect: settingsItemHref(id) });

  if (rest.length > 0) {
    if (first !== "plugins" && first !== "brokers") return undefined;
    const pluginId = pluginsPageItemId(rest) ?? "";
    if (first === "plugins" && PLUGINS_PAGE_ITEMS[pluginId]) return redirectTo(PLUGINS_PAGE_ITEMS[pluginId]);
    return { id: `${first}/${pluginId}` };
  }
  if (first === "plugins") return redirectTo(itemIds.find((id) => id.startsWith(PLUGIN_PREFIX)) ?? "license-key");
  if (SECTION_FIRST_ITEMS[first]) return redirectTo(SECTION_FIRST_ITEMS[first]);
  if (PERSONAL_ITEMS.includes(first) || SERVER_ITEMS.includes(first)) return { id: first };
  return undefined;
}

// ---- The board ----

/**
 * A row's lamp (DESIGN.md's Two Lamps rule): `lit` amber, set, and no check has failed (a row set
 * but not checked yet stays lit, its value reading "not checked yet"); `unlit`, not set or off;
 * `failing` red, a failed check, a refused key or an expired sign-in; `checking`, a check is
 * running; `saving`, its panel is saving it, the lamp dimmed to glass until it relights (#87);
 * `locked`, set by environment, so it can't be changed here; `unknown`, what it shows couldn't be
 * loaded, so the lamp claims nothing, held dim in glass (#91). A save under way wins, then a
 * running check, then unknown, then a failure, then the environment.
 */
export type SettingsLamp = "lit" | "unlit" | "failing" | "checking" | "saving" | "locked" | "unknown";

/** What an unknown row's value cell reads (#91). */
export const COULDNT_LOAD = "couldn't load";

/** The answers the board is drawn from that can fail to load (each a field of SettingsBoardInput). */
export type SettingsBoardFeed =
  | "settings"
  | "plugins"
  | "ai"
  | "providerSignIn"
  | "passkeys"
  | "apiTokens"
  | "users"
  | "marketData";

/** Whose value a row shows: the User's own, the environment's, or the server's. */
export type SettingsRowSource = "own" | "env" | "server";

export type SettingsBoardRow = {
  id: SettingsItemId;
  group: SettingsGroupId;
  label: string;
  /** Its current value as one short string ("Anthropic · claude-…", "connected", "set", "2
   * passkeys"), "" while what it shows hasn't loaded. Never a secret's value. */
  value: string;
  source: SettingsRowSource;
  lamp: SettingsLamp;
  href: string;
  /** The labels of the Settings inside it, and a Plugin's package name, which a filter matches too. */
  settingLabels: string[];
};

export type SettingsBoardGroup = { id: SettingsGroupId; label: string; rows: SettingsBoardRow[] };

/**
 * What the board is drawn from, each as its API answers (undefined while it loads). Only `admin`
 * is required: the board shows Server rows only when it is true (ADR-0021).
 */
export type SettingsBoardInput = {
  admin: boolean | undefined;
  /** GET /api/settings. */
  settings?: SettingView[];
  /** GET /api/settings/plugins. */
  plugins?: PluginView[];
  /** GET /api/settings/ai: whether Shared AI lends the server's LLM Provider. */
  ai?: AiAvailability;
  /** The OpenAI Codex Provider Sign-in's status. */
  providerSignIn?: ProviderSignInStatus;
  /** The last Test connection of the User's LLM Provider, if one ran. It wins over `llmOnLoad`. */
  llmCheck?: ConnectionTestResult | null;
  /** GET /api/settings/llm-checks: the on-load check of the LLM Provider and the Fallback Provider (#88). */
  llmOnLoad?: LlmOnLoadChecks;
  /** Whether that check is still running, so each row it checks shows the `checking` lamp. */
  llmOnLoadChecking?: boolean;
  /** The User's passkeys; null when they can't be loaded, as if `failed` named them. */
  passkeys?: PasskeySummary[] | null;
  apiTokens?: ApiToken[];
  /** GET /api/users, an Admin's. */
  users?: UsersList;
  /** GET /api/settings/plugins/market-data-sources. */
  marketData?: MarketDataKindView[];
  /** The items with a check running (Test connection, a Plugin's Check). */
  checking?: readonly SettingsItemId[];
  /** The items whose panel is saving them (#87). */
  saving?: readonly SettingsItemId[];
  /** The answers whose last load failed (#91), even over an earlier answer still held: each row
   * they feed is `unknown` rather than shown from data that may no longer be so. */
  failed?: readonly SettingsBoardFeed[];
  /** Now, for whether an API Token has expired. */
  now?: number;
};

/** A row before its group, URL and the running checks are known. */
type RowState = {
  label: string;
  value: string;
  /** Its base lamp: whether it is set (lit unless a check has failed). */
  on: boolean;
  failing?: boolean;
  /** What it shows couldn't be loaded (#91). */
  unknown?: boolean;
  /** A check of it is running (the on-load check, #88). */
  checking?: boolean;
  /** Whether each Setting in it can be changed here (not set by environment). */
  sources?: Array<{ editable: boolean }>;
  /** Shown as the server's even in the Personal group (Shared AI lending one, or a User whose own
   * LLM Provider is the server's). */
  showAsServer?: boolean;
  settingLabels?: string[];
};

/** The board: Personal rows for every User, then Server rows for an Admin, each in order. */
export function settingsBoard(input: SettingsBoardInput): SettingsBoardGroup[] {
  const settings = input.settings ?? [];
  const plugins = input.plugins ?? [];
  const find = (name: string) => settings.find((s) => s.name === name);
  const loaded = input.settings !== undefined;
  const failed = new Set<SettingsBoardFeed>(input.failed ?? []);
  if (input.passkeys === null) failed.add("passkeys");
  // A row fed by an answer that couldn't load shows only that (#91), whatever was there before.
  const from = (source: SettingsBoardFeed, state: RowState): RowState => (failed.has(source) ? unknownRow(state) : state);
  const fromSettings = (state: RowState) => from("settings", state);

  const personal: Array<[SettingsItemId, RowState]> = [
    ["llm-provider", fromSettings(llmProviderRow(input, find, loaded, failed))],
    ["llm-advanced", fromSettings(llmAdvancedRow(input, find, loaded))],
    ["trading-switch", fromSettings(switchRow(TRADING_SWITCH_LABEL, find("TRADING_ENABLED"), loaded))],
    ...brokersPagePlugins(plugins).map((p): [SettingsItemId, RowState] => [`${BROKER_PREFIX}${p.id}`, from("plugins", brokerRow(p))]),
    ["alert-delivery", fromSettings(alertDeliveryRow(find, loaded))],
    ["passkeys", from("passkeys", countRow("Passkeys", input.passkeys ?? undefined, "passkey"))],
    ["password", { label: "Password", value: "set", on: true }],
    ["sessions", { label: "Sessions", value: "signed in", on: true, settingLabels: ["Sign out other sessions"] }],
    ["api-tokens", from("apiTokens", countRow("API Tokens", input.apiTokens?.filter((t) => !isExpired(t, input.now)), "token"))],
  ];
  const server: Array<[SettingsItemId, RowState]> = [
    ["finnhub", fromSettings(keyRow("Finnhub key", find("FINNHUB_API_KEY"), loaded))],
    ["market-data-order", from("marketData", marketDataRow(input.marketData))],
    ...plugins.map((p): [SettingsItemId, RowState] => [`${PLUGIN_PREFIX}${p.id}`, from("plugins", pluginRow(p))]),
    ["license-key", fromSettings(licenseKeyRow(find(LICENSE_KEY_SETTING), loaded))],
    ["sign-up", signUpRow(find("SIGN_UP_MODE"), find("MAX_USERS"), input.users, failed)],
    ["users", from("users", countRow("Users", input.users?.users, "User"))],
    ["shared-ai", fromSettings(switchRow("Shared AI", find("SHARED_AI"), loaded))],
    ["bargo", fromSettings(keyRow("Bargo key", find("BARGO_API_KEY"), loaded))],
  ];

  const checking = new Set(input.checking ?? []);
  const saving = new Set(input.saving ?? []);
  const toRow =
    (group: SettingsGroupId) =>
    ([id, state]: [SettingsItemId, RowState]): SettingsBoardRow => {
      // Set by environment only when nothing in it can be changed here, so the source column and
      // the lamp always agree: a row with one env Setting and others to edit is still the User's.
      const sources = state.sources ?? [];
      const locked = sources.length > 0 && sources.every((s) => !s.editable);
      let lamp: SettingsLamp = state.on ? "lit" : "unlit";
      if (locked) lamp = "locked";
      if (state.failing) lamp = "failing";
      if (state.unknown) lamp = "unknown";
      if (checking.has(id) || state.checking) lamp = "checking";
      if (saving.has(id)) lamp = "saving";
      const source: SettingsRowSource = locked ? "env" : group === "server" || state.showAsServer ? "server" : "own";
      return {
        id,
        group,
        label: state.label,
        value: state.value,
        source,
        lamp,
        href: settingsItemHref(id),
        settingLabels: state.settingLabels ?? [],
      };
    };

  return SETTINGS_GROUPS.filter((g) => g.id === "personal" || input.admin === true).map((g) => ({
    ...g,
    rows: (g.id === "personal" ? personal : server).map(toRow(g.id)),
  }));
}

/** The board with only the rows a filter matches: by label, the labels of the Settings inside,
 * or value, ignoring case. Groups keep their order, and an empty one drops out. */
export function filterSettingsBoard(groups: SettingsBoardGroup[], query: string): SettingsBoardGroup[] {
  const q = query.trim().toLowerCase();
  if (!q) return groups;
  const matches = (row: SettingsBoardRow) =>
    [row.label, row.value, ...row.settingLabels].some((text) => text.toLowerCase().includes(q));
  return groups.map((g) => ({ ...g, rows: g.rows.filter(matches) })).filter((g) => g.rows.length > 0);
}

// ---- Each item ----

type Find = (name: string) => SettingView | undefined;

const fieldLabel = (name: string) => SETTING_FIELDS[name]?.label ?? name;

const editableOf = (s: { editable: boolean }) => ({ editable: s.editable });

/** A row whose data couldn't load (#91): its name and what a filter finds it by, and nothing else. */
function unknownRow(state: Pick<RowState, "label" | "settingLabels">): RowState {
  return { label: state.label, settingLabels: state.settingLabels, value: COULDNT_LOAD, on: false, unknown: true };
}

function isSet(setting: SettingView | undefined): boolean {
  if (!setting) return false;
  return setting.secret ? setting.set : !!setting.value;
}

/** An LLM Provider's short name ("Anthropic", "Ollama", "OpenAI Codex"): its choice's label without the parenthesis. */
function shortProviderLabel(id: string): string {
  const label = LLM_PROVIDER_CHOICES.find((c) => c.id === id)?.label ?? id;
  return label.replace(/\s*\(.*\)$/, "");
}

/** The LLM Provider's Settings: every LLM Provider's key or base URL, so a filter for one finds the row. */
const LLM_PROVIDER_LABELS = [
  ...["LLM_PROVIDER", ...LLM_PROVIDER_CHOICES.flatMap((c) => (c.connectionSetting ? [c.connectionSetting] : [])), "LLM_MODEL"].map(
    fieldLabel
  ),
  "Sign in with ChatGPT",
];

function llmProviderRow(
  input: SettingsBoardInput,
  find: Find,
  loaded: boolean,
  failed: ReadonlySet<SettingsBoardFeed>
): RowState {
  // The first Admin's own LLM Provider is the server's (#92), as the panel says: its Source too.
  const base = { label: "LLM Provider", settingLabels: LLM_PROVIDER_LABELS, showAsServer: input.ai?.ownIsServers === true };
  if (!loaded) return { ...base, value: "", on: false };
  const providerSetting = find("LLM_PROVIDER");
  // The server always reports LLM_PROVIDER, with its default; see chosenProvider.
  const provider = (providerSetting && !providerSetting.secret && providerSetting.value) || "anthropic";
  const choice = LLM_PROVIDER_CHOICES.find((c) => c.id === provider);
  const connection = choice?.connectionSetting ? find(choice.connectionSetting) : undefined;
  const model = find("LLM_MODEL");
  const sources = [providerSetting, connection, model].filter((s): s is SettingView => !!s).map(editableOf);

  let missing: string | null = null;
  if (provider === "none") missing = "AI off";
  else if (choice?.signIn) {
    // Until the sign-in's status loads, it counts as not signed in; if it couldn't, it isn't known.
    if (failed.has("providerSignIn")) return unknownRow(base);
    const signIn = input.providerSignIn?.state;
    if (signIn !== "signed-in" && signIn !== "expired") missing = "not signed in";
  } else if (choice?.connectionSetting && !isSet(connection)) {
    missing = choice.connectionSetting.endsWith("_BASE_URL") ? "no base URL" : "no key";
  }

  if (missing) {
    // Whether Shared AI lends one couldn't be loaded, so neither is known, even from a held answer.
    if (failed.has("ai")) return unknownRow(base);
    // Shared AI lends the server's LLM Provider to a User without one of their own (#69).
    if (input.ai?.source === "shared") return { ...base, value: "Server's, through Shared AI", on: true, showAsServer: true };
    return { ...base, value: provider === "none" ? missing : `${shortProviderLabel(provider)} · ${missing}`, on: false, sources };
  }
  const name = shortProviderLabel(provider);
  const modelName = model && !model.secret ? model.value : null;
  const working = { ...base, value: modelName ? `${name} · ${modelName}` : name, on: true, sources };
  const expired = input.providerSignIn?.state === "expired";
  // A Test connection run in this visit is the latest word; else the on-load check's (#88).
  const tested = input.llmCheck;
  if (tested) {
    return tested.ok
      ? { ...working, failing: expired }
      : { ...working, value: `${name} · ${llmFailureText(tested.reason)}`, failing: true };
  }
  // Its probe costs tokens, so it waits for Test connection.
  if (NOT_CHECKED_ON_LOAD.includes(provider)) return { ...working, value: `${name} · not checked yet`, failing: expired };
  const onLoad = input.llmOnLoad?.provider;
  if (onLoad?.state === "failed") return { ...working, value: `${name} · ${llmFailureText(onLoad.reason)}`, failing: true };
  return { ...working, failing: expired, checking: !!input.llmOnLoadChecking };
}

function llmAdvancedRow(input: SettingsBoardInput, find: Find, loaded: boolean): RowState {
  const base = { label: "LLM Provider advanced", settingLabels: AI_ADVANCED_FIELDS.map(fieldLabel) };
  if (!loaded) return { ...base, value: "", on: false };
  const present = AI_ADVANCED_FIELDS.flatMap((name) => find(name) ?? []);
  const set = present.filter(isSet);
  const fallback = set.find((s) => s.name === "FALLBACK_LLM_PROVIDER");
  let value = set.length > 0 ? `${set.length} set` : "defaults";
  const state = { ...base, on: set.length > 0, sources: present.map(editableOf) };
  if (!fallback || fallback.secret || !fallback.value) return { ...state, value };
  const others = set.length - 1;
  const name = shortProviderLabel(fallback.value);
  value = others > 0 ? `Fallback ${name} · ${others} more` : `Fallback ${name}`;
  // The Fallback Provider's on-load check (#88): red with its reason when it fails.
  const onLoad = input.llmOnLoad?.fallback;
  if (onLoad?.state === "failed") return { ...state, value: `Fallback ${name} · ${llmFailureText(onLoad.reason)}`, failing: true };
  // Its probe costs tokens, so it is never checked on load.
  if (NOT_CHECKED_ON_LOAD.includes(fallback.value)) return { ...state, value: `Fallback ${name} · not checked yet` };
  return { ...state, value, checking: !!input.llmOnLoadChecking };
}

/** A Price Alert's delivery channels (#165): which of ntfy and Telegram are set up. Telegram needs
 * both its bot token and its chat. */
function alertDeliveryRow(find: Find, loaded: boolean): RowState {
  const base = { label: ALERT_DELIVERY_LABEL, settingLabels: [...ALERT_DELIVERY_FIELDS.map(fieldLabel), "ntfy", "Telegram", "Price Alerts"] };
  if (!loaded) return { ...base, value: "", on: false };
  const present = ALERT_DELIVERY_FIELDS.flatMap((name) => find(name) ?? []);
  const channels = [
    ...(isSet(find("NTFY_TOPIC_URL")) ? ["ntfy"] : []),
    ...(isSet(find("TELEGRAM_BOT_TOKEN")) && isSet(find("TELEGRAM_CHAT_ID")) ? ["Telegram"] : []),
  ];
  return { ...base, value: channels.length > 0 ? channels.join(" · ") : "in the app only", on: channels.length > 0, sources: present.map(editableOf) };
}

/** A "true"/"false" Setting, on or off. */
function switchRow(label: string, setting: SettingView | undefined, loaded: boolean): RowState {
  const base = { label, settingLabels: [label] };
  if (!loaded || !setting || setting.secret) return { ...base, value: "", on: false };
  const on = setting.value === "true";
  return { ...base, value: on ? "on" : "off", on, sources: [editableOf(setting)] };
}

/** A secret Setting, set or not. */
function keyRow(label: string, setting: SettingView | undefined, loaded: boolean): RowState {
  const settingLabels = setting ? [fieldLabel(setting.name)] : [];
  if (!loaded || !setting) return { label, value: "", on: false, settingLabels };
  const set = isSet(setting);
  return { label, value: set ? "set" : "not set", on: set, sources: [editableOf(setting)], settingLabels };
}

/** The account-wide License Key (ADR-0010): set or not. A missing or refused key shows only on
 * the paid Plugins it unlocks, whose hosted API answers `missing-key` or `not-included` and
 * whose rows go red (pluginRow); this row never does (ADR-0008, ADR-0015, #86). */
function licenseKeyRow(setting: SettingView | undefined, loaded: boolean): RowState {
  return keyRow("License Key", setting, loaded);
}

/** A list the User or Admin keeps, counted: lit with any, unlit with none, blank until it loads. */
function countRow(label: string, items: unknown[] | undefined, noun: string): RowState {
  if (!items) return { label, value: "", on: false };
  const n = items.length;
  return { label, value: n === 0 ? "none" : `${n} ${noun}${n === 1 ? "" : "s"}`, on: n > 0 };
}

/**
 * A Plugin's name on the board: its npm package name (`@crimsoncowlabs/el-dorado-plugin-tastytrade`)
 * without the scope and the `el-dorado-plugin-` prefix every Plugin's carries, which would cut
 * every row short to the same few letters (#87). Any other name is kept as it is.
 */
export function pluginBoardName(packageName: string): string {
  const short = packageName.replace(/^@[^/]+\//, "").replace(/^el-dorado-plugin-/, "");
  return short || packageName;
}

/** A Plugin's row: named shortly, and found by a filter by its package name too. */
const pluginRowNames = (plugin: PluginView, settingLabels: string[]) => ({
  label: pluginBoardName(plugin.name),
  settingLabels: [plugin.name, ...settingLabels],
});

const pluginSettingSet = (s: PluginSettingView) => (s.type === "secret" ? s.set : s.type === "boolean" ? true : !!s.value);

/** A Broker Plugin's personal row: the User's own credentials, connection and Trade Grant (#65). */
function brokerRow(plugin: PluginView): RowState {
  const personal = personalPluginSettings(plugin);
  const settingLabels = [...personal.map((s) => s.label), ...(plugin.tradeGrant !== undefined ? ["Trade Grant"] : [])];
  // A Trade Grant has no env var: a Broker with one always has something to change here.
  const sources = [
    ...personal.map(editableOf),
    ...(plugin.tradeGrant !== undefined ? [{ editable: true }] : []),
  ];
  const base = { ...pluginRowNames(plugin, settingLabels), sources };
  if (personal.some((s) => s.required && s.missing)) return { ...base, value: "not set", on: false };
  switch (plugin.connection?.state) {
    case "ok":
      return { ...base, value: "connected", on: true };
    case "failed":
      // Its reason (#88): "unreachable" for a check that gave no answer in time, else the check's own words.
      return { ...base, value: plugin.connection.reason ?? (plugin.connection.message || "failed"), on: true, failing: true };
    case "not-checked":
      return { ...base, value: "not checked yet", on: true };
  }
  const set = personal.length > 0 ? personal.some(pluginSettingSet) : plugin.tradeGrant === true;
  return { ...base, value: set ? "set" : "not set", on: set };
}

/** A Plugin's server row: its switch, its server Settings and its status dot (pluginsPage.ts). */
function pluginRow(plugin: PluginView): RowState {
  const serverSettings = serverPluginSettings(plugin);
  const dot = pluginStatusDot(plugin);
  const names = pluginRowNames(
    plugin,
    serverSettings.map((s) => s.label)
  );
  return {
    ...names,
    // A Broker Plugin's Broker row keeps the short name; this one says it is the Plugin (#92), on
    // or off, so no two rows share a name.
    label: isBrokerPlugin(plugin) ? `${names.label} Plugin` : names.label,
    value: dot === "nothing-to-check" ? "on" : describePluginStatusDot(dot),
    on: dot !== "off" && dot !== "needs-setup",
    failing: dot === "failed",
    sources: [editableOf(plugin), ...serverSettings.map(editableOf)],
  };
}

function marketDataRow(kinds: MarketDataKindView[] | undefined): RowState {
  const label = "Market data order";
  if (!kinds) return { label, value: "", on: false };
  const settingLabels = [
    ...kinds.map((k) => describeMarketDataKind(k.kind)),
    ...new Set(kinds.flatMap((k) => k.sources.map((s) => s.name))),
  ];
  if (kinds.length === 0) return { label, value: "no sources", on: false, settingLabels };
  return { label, value: kinds.some((k) => k.order === "stored") ? "custom" : "default", on: true, settingLabels };
}

/** Sign-up mode: lit while people can sign up (Invite or Open), unlit while Closed. */
function signUpRow(
  mode: SettingView | undefined,
  maxUsers: SettingView | undefined,
  users: UsersList | undefined,
  failed: ReadonlySet<SettingsBoardFeed>
): RowState {
  const label = "Sign-up";
  const settingLabels = ["Sign-up mode", "Maximum Users", "Invite links"];
  // The mode comes with the Settings and with the Users: either answer will do.
  const id = (!failed.has("settings") && mode && !mode.secret && mode.value) || (!failed.has("users") && users?.signUpMode);
  if (!id) {
    const state = { label, value: "", on: false, settingLabels };
    return failed.has("settings") || failed.has("users") ? unknownRow(state) : state;
  }
  return {
    label,
    value: SIGN_UP_MODES.find((m) => m.id === id)?.label ?? id,
    on: id !== "closed",
    sources: failed.has("settings") ? [] : [mode, maxUsers].filter((s): s is SettingView => !!s).map(editableOf),
    settingLabels,
  };
}
