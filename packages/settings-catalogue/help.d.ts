// Types for the App Help catalogue (#221). The runtime is help.js.
import type { CatalogueSetting, CataloguePlugin, SettingsCatalogueItem, SettingsItemId } from "./index.js";

/** Labels the app shows, which App Help's steps name; each web component that shows one renders it from here. */
export declare const APP_LABELS: Readonly<{
  WORKSPACE: string;
  ACCOUNTS: string;
  SETTINGS: string;
  ADD_WIDGET: string;
  PORTFOLIO_WIDGET: string;
  PORTFOLIO_MENU: string;
  LINK_ACCOUNT: string;
  LINK: string;
  ACCOUNT_TYPE: string;
  LINK_INTO: string;
  LINK_INTO_NEW: string;
  BROKER_UNAVAILABLE: string;
  ACCOUNTS_LINK_ACCOUNT: string;
  IMPORT_A_STATEMENT: string;
  IMPORT: string;
  IMPORT_POSITIONS_CSV: string;
  POSITIONS_FILE: string;
  APPLY: string;
  SAVE: string;
  CHECK: string;
  LLM_PROVIDER: string;
  LLM_MODEL: string;
  FALLBACK_PROVIDER: string;
  TEST_CONNECTION: string;
  SIGN_IN_WITH_CHATGPT: string;
  PLUGIN_ON: string;
  TRADE_GRANT: string;
  TRADING_SWITCH_ON: string;
  TRADING_SWITCH_OFF: string;
  ADD_A_PASSKEY: string;
  CHANGE_PASSWORD: string;
  SIGN_OUT_OTHER_SESSIONS: string;
  MAKE_API_TOKEN: string;
  REVOKE: string;
  MAKE_AN_INVITE_LINK: string;
  RESET_PASSWORD: string;
  DELETE_USER: string;
  MAKE_ADMIN: string;
  REMOVE_ADMIN: string;
}>;

export type AppLabelId = keyof typeof APP_LABELS;

/**
 * One part of a step: plain words, or a reference filled in when the steps are asked for.
 * - `label`: a label of the app's, from APP_LABELS, in bold.
 * - `item`: a settings item by its fixed id, linked by its catalogue name.
 * - `broker`: the topic's Broker: its personal item, its Plugin's server item, or its name.
 * - `pluginSetting` / `pluginOption`: a Plugin Setting the Broker declared, or one of its options, by its label.
 * - `requiredFor`: the Broker's Plugin Settings required while its Setting `key` is `value` (`required: { when }`),
 *   by their labels and followed by "if it isn't set" or "if they aren't set"; a step with one is left out when
 *   there are none.
 * - `page`: one of the app's pages, by its TopBar tab.
 */
export type HelpPart =
  | string
  | { label: AppLabelId }
  | { item: SettingsItemId }
  | { broker: "item" | "plugin" | "name" }
  | { pluginSetting: string }
  | { pluginOption: [key: string, value: string] }
  | { requiredFor: [key: string, value: string] }
  | { page: "workspace" | "accounts" };

export interface HelpStep {
  parts: readonly HelpPart[];
  /** Only an Admin can take this step: a non-Admin is told an Admin has to. */
  admin?: boolean;
  /** Only while the Broker's Plugin is off or on, or while it has Settings of each User's own to fill in. */
  when?: "plugin-off" | "plugin-on" | "broker-settings";
}

export interface HelpTopic {
  id: string;
  title: string;
  /** For a change ADR-0030 refuses the assistant: which, in its words. */
  refused?: string;
  /** The topic is about one Broker: any, one that trades, or one with an Order Environment. */
  broker?: "any" | "trades" | "order-environment";
  /** Its own steps say what to do while the Broker's Plugin is off, so none is added to switch it on. */
  pluginOffStep?: boolean;
  /** The steps make sense without naming the Broker. */
  brokerOptional?: boolean;
  /** Where the link goes. */
  link: Exclude<HelpPart, string | { pluginSetting: string } | { pluginOption: [string, string] } | { requiredFor: [string, string] } | { label: AppLabelId }>;
  steps: readonly HelpStep[];
  note?: readonly HelpPart[];
}

/** The topics, in the order the tool lists them. */
export declare const HELP_TOPICS: readonly HelpTopic[];
/** The topics' ids, in order. */
export declare const HELP_TOPIC_IDS: readonly string[];
/** The paths of the app's pages the steps link to. */
export declare const APP_PATHS: Readonly<{ WORKSPACE: "/"; ACCOUNTS: "/accounts" }>;
export declare function helpTopic(id: string): HelpTopic | undefined;

/** Each change ADR-0030 refuses, with the topic whose steps the User follows instead. The server
 * checks a SET_SETTING against them with refusedChange (#222). */
export declare const REFUSED_CHANGES: ReadonlyArray<{ readonly change: string; readonly topic: string }>;

/** A change ADR-0030 refuses the AI assistant: in its words, and the topics with the User's own steps. */
export interface RefusedChange {
  change: string;
  topics: string[];
}

/**
 * Whether ADR-0030 refuses the AI assistant a change: to `setting`, one of `item`'s, making it
 * `to`, or to the item itself when no Setting is named. An item about signing in is refused
 * whatever the change; a Setting with a refused direction is refused anything but its `onlyTo`
 * values. Null when the change isn't refused.
 */
export declare function refusedChange(
  item: SettingsCatalogueItem,
  setting: CatalogueSetting | undefined,
  to: string | undefined
): RefusedChange | null;

export interface AppHelpRequest {
  /** A topic's id. */
  topic?: string;
  /** Or a settings item, by its id, link or name, or a Plugin's id alone. */
  item?: string;
  /** For a topic about a Broker: its Plugin's id or board name. */
  broker?: string;
  admin: boolean | undefined;
  /** The installed Plugins. */
  plugins: readonly CataloguePlugin[];
}

export interface AppHelp {
  id: string;
  title: string;
  /** In order, each in Markdown: a label in bold, a place as a link. Empty when only an Admin can make the change. */
  steps: string[];
  /** The place in the app the steps go to; null when the User can't open it. */
  link: string | null;
  /** The assistant may not make this change (ADR-0030): the User makes it with these steps. */
  refused?: true;
  /** Only an Admin can make this change, and why. */
  adminOnly?: string;
  note?: string;
  /** For a settings item: the topics with steps for a change to it, to ask for instead. */
  topics?: string[];
}

export type AppHelpResult = { ok: true; help: AppHelp } | { ok: false; error: string };

/** The steps and the link for a topic or a settings item, as a User sees them. */
export declare function appHelp(request: AppHelpRequest): AppHelpResult;
