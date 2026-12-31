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
 */
export type CatalogueSetting =
  | { kind: "core"; name: string; secret: boolean }
  | { kind: "plugin"; pluginId: string; key: string; label: string; secret: boolean; perUser: boolean }
  | { kind: "plugin-enabled"; pluginId: string; secret: false }
  | { kind: "trade-grant"; pluginId: string; secret: false };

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
  settings: ReadonlyArray<{ key: string; label: string; type: string; perUser: boolean; options?: ReadonlyArray<{ value: string; label: string }> }>;
}

export declare const SETTINGS_PATH: "/settings";
export declare const SETTINGS_GROUPS: ReadonlyArray<{ readonly id: SettingsGroupId; readonly label: string }>;
export declare const BROKER_PREFIX: "brokers/";
export declare const PLUGIN_PREFIX: "plugins/";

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
