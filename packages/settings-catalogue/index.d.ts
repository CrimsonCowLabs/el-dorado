// Types for the settings catalogue (#219). The runtime is index.js.

/** The board's groups: Personal, every User's own, and Server, which only an Admin sees (ADR-0021). */
export type SettingsGroupId = "personal" | "server";

/**
 * An item's id is its path under /settings: a fixed slug (`llm-provider`, `passkeys`, …),
 * `brokers/<plugin id>` for a Broker Plugin's personal item, or `plugins/<plugin id>` for a
 * Plugin's server item. The Plugin id is raw here and encoded in the item's URL.
 */
export type SettingsItemId = string;

/**
 * One Setting an item holds. Never its value: whether a secret is set, and what anything else is
 * set to, is the server's to say (and a secret's value no one's to see, ADR-0030).
 *
 * - `core`: one of the core Settings, by name, which is also its env var (server/src/config.ts's SETTINGS).
 * - `plugin`: one of a Plugin's own Settings, by its declared key; secret when declared `secret`.
 * - `plugin-enabled`: whether the Plugin is switched on.
 * - `trade-grant`: the User's Trade Grant to a Plugin that trades.
 * - `market-data-order`: one data kind's order of Market Data Sources (Plugin ids, first choice first).
 *
 * `proposable` marks a Server item's Setting an Admin's assistant may propose a change to (#223);
 * every other Server Setting is refused it (see index.js's header for each item's reason).
 */
export type CatalogueSetting =
  | { kind: "core"; name: string; secret: boolean; sendsSecret?: true; proposable?: true; refused?: SettingRefusal }
  | { kind: "plugin"; pluginId: string; key: string; label: string; secret: boolean; perUser: boolean; refused?: SettingRefusal }
  | { kind: "plugin-enabled"; pluginId: string; secret: false; proposable: true }
  | { kind: "trade-grant"; pluginId: string; secret: false; refused: SettingRefusal }
  | { kind: "market-data-order"; dataKind: string; label: string; secret: false; proposable: true };

/**
 * The direction of a change to a Setting the AI assistant may not propose (ADR-0030): it may set
 * it only to one of `onlyTo` (the safer direction: the Trading Switch off, an Order Environment
 * back to the sandbox, a Trade Grant revoked), and for anything else gives the steps of App Help's
 * `topic`. A value is as the assistant reads it: a core Setting's stored value, a Plugin Setting's,
 * or for a Trade Grant TRADE_GRANT_GIVEN or TRADE_GRANT_NOT_GIVEN.
 *
 * `sendsSecret` marks a Setting that says where a secret is sent (a provider's base URL, the ntfy
 * topic its token goes to), which the assistant treats as the secret itself: changing it would
 * send the secret somewhere else.
 */
export interface SettingRefusal {
  topic: string;
  onlyTo: readonly string[];
}

export interface SettingsCatalogueItem {
  id: SettingsItemId;
  /** Its name, as the board shows it. */
  name: string;
  group: SettingsGroupId;
  /** Its URL, /settings/<item>. */
  href: string;
  /** The Settings it holds, in the order its panel shows them; none for an item that holds no
   * Setting (passkeys, sessions, Users, …). */
  settings: readonly CatalogueSetting[];
  /** An item about signing in (passkeys, password, sessions, API Tokens, Users and Admin roles),
   * which the AI assistant may change nothing of (ADR-0030): App Help's topics with the steps. */
  refusedTopics?: readonly string[];
}

/** An item with a fixed slug. */
export type FixedSettingsItem = SettingsCatalogueItem;

/** What the catalogue needs of an installed Plugin, as the server loads it and the web's
 * GET /api/settings/plugins describes it. */
export interface CataloguePlugin {
  id: string;
  /** Its npm package name. */
  name: string;
  /** Whether it is switched on. */
  enabled: boolean;
  /** Whether it trades, so it takes a Trade Grant. */
  trades: boolean;
  /** The Plugin Settings it declared, in order, a select with its options (which App Help names, #221). */
  settings: ReadonlyArray<{
    key: string;
    label: string;
    type: string;
    perUser: boolean;
    options?: ReadonlyArray<{ value: string; label: string }>;
    /** Whether the Plugin can't work without it, as the loader normalizes `required` (`is` always a
     * list): App Help names a Broker's credentials for an Order Environment from its `when`. */
    required?: boolean | { when: { setting: string; is: readonly string[] } };
  }>;
}

export declare const SETTINGS_PATH: "/settings";
export declare const SETTINGS_GROUPS: ReadonlyArray<{ readonly id: SettingsGroupId; readonly label: string }>;
export declare const BROKER_PREFIX: "brokers/";
export declare const PLUGIN_PREFIX: "plugins/";
/** The key of a Broker's Order Environment Plugin Setting, and the value the assistant may set it to. */
export declare const ORDER_ENVIRONMENT: "order_environment";
export declare const ORDER_ENVIRONMENT_SANDBOX: "sandbox";
/** The data kinds the Market data order is kept for, with the names its panel shows. */
export declare const MARKET_DATA_ORDER_KINDS: ReadonlyArray<{ readonly dataKind: string; readonly label: string }>;
/** A Trade Grant's two values, as the AI assistant reads and proposes it. */
export declare const TRADE_GRANT_GIVEN: "given";
export declare const TRADE_GRANT_NOT_GIVEN: "not given";
export declare const PLUGIN_SWITCHED_ON: "on";
export declare const PLUGIN_SWITCHED_OFF: "off";

/** The items with a fixed slug, Personal then Server, each in board order. */
export declare const FIXED_SETTINGS_ITEMS: readonly FixedSettingsItem[];
/** The Personal items with a fixed slug, in board order. */
export declare const PERSONAL_ITEMS: readonly SettingsItemId[];
/** The Server items with a fixed slug, in board order. */
export declare const SERVER_ITEMS: readonly SettingsItemId[];

/** The item with this fixed slug, if there is one. */
export declare function fixedSettingsItem(id: SettingsItemId): FixedSettingsItem | undefined;
/** Whether `wanted`, lower-cased, names the item: its id, its link, its name, or a Broker's or
 * Plugin's item by the Plugin's id alone. */
export declare function settingsItemNamed(item: SettingsCatalogueItem, wanted: string): boolean;
/** An item's URL: /settings/<item>, a Plugin's id encoded. */
export declare function settingsItemHref(id: SettingsItemId): string;
/** Which group an item is in. */
export declare function settingsItemGroup(id: SettingsItemId): SettingsGroupId;
/**
 * A Plugin's name on the board: its npm package name (`@crimsoncowlabs/el-dorado-plugin-tastytrade`)
 * without the scope and the `el-dorado-plugin-` prefix every Plugin's carries (#87). Any other
 * name is kept as it is.
 */
export declare function pluginBoardName(packageName: string): string;
/** Whether a Plugin has something for each User to give it, per-user Settings or a Trade Grant:
 * a Broker Plugin, with a Broker item while it is on. */
export declare function isBrokerPlugin(plugin: CataloguePlugin): boolean;
/** A Broker Plugin's personal item: its per-user Settings, then its Trade Grant if it trades. */
export declare function brokerSettingsItem(plugin: CataloguePlugin): SettingsCatalogueItem;
/** A Plugin's server item: its on/off switch, then its server Settings. */
export declare function pluginSettingsItem(plugin: CataloguePlugin): SettingsCatalogueItem;
/**
 * The items a User sees, in board order: the Personal ones (a Broker item for each switched-on
 * Broker Plugin, after the Trading Switch), then, for an Admin alone, the Server ones (an item
 * for every installed Plugin, after the Market data order). `admin` undefined (not known yet)
 * counts as not an Admin.
 */
export declare function settingsCatalogue(who: {
  admin: boolean | undefined;
  plugins: readonly CataloguePlugin[];
}): SettingsCatalogueItem[];
