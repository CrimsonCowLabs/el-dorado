// The settings catalogue (#219, PRD #218): every item of the Settings board, read by the board
// (web/lib/settingsBoard.ts) and by the server (server/src/settingsCatalogue.ts), so the AI
// assistant, which runs on the server, can describe and link to the same items the User sees.
// Types are in index.d.ts.
//
// An item is one thing you change together, not one Setting: the LLM Provider with its keys and
// model, the Trading Switch, one Broker Plugin, the passkeys. For each the catalogue holds its id
// (its path under /settings), its name as the board shows it, its group (Personal, every User's
// own, or Server, which only an Admin sees: ADR-0021), its URL, and the Settings it holds, each
// marked secret or not. It never holds a value: what a Setting is set to is the server's to
// say, and a secret's value is never anyone's to see (ADR-0010, ADR-0030).
//
// Most items have a fixed slug. A Broker Plugin's personal item (`brokers/<id>`) and every
// Plugin's server item (`plugins/<id>`) come from the installed Plugins, their Settings from the
// Plugin Settings each declared, a `secret` one marked secret.
//
// Each Setting and item also says what the AI assistant may not propose of it (ADR-0030): a
// Setting with `refused` may be proposed only to one of its `onlyTo` values (the safer direction:
// the Trading Switch off, an Order Environment back to the sandbox, a Trade Grant revoked), and an
// item with `refusedTopics` (passkeys, password, sessions, API Tokens, Users) not at all. Each names
// the App Help topic whose steps the User follows instead. A Setting that says where a secret is
// sent (`sendsSecret`: a provider's base URL, the ntfy topic a token goes to, the Telegram chat
// the bot's alerts go to) is treated as the
// secret is, since changing it would send the secret somewhere else. A new trading or sign-in
// Setting must be given its refusal here when it is added (ADR-0030).
//
// A Server item's Settings are the server's, every User's, so only an Admin's assistant proposes a
// change to one (#223), and only to a Setting marked `proposable` here; any other is refused, so a
// new Server Setting stays refused until it is classified. Each Server item, classified
// conservatively:
// - Finnhub key, License Key, Bargo key: a secret, never a target.
// - Market data order: proposable, each data kind's order of Market Data Sources. It only picks
//   which installed Plugin answers first; it trades nothing and touches no sign-in.
// - Sign-up (SIGN_UP_MODE, MAX_USERS): not proposable. Who can make an account is about Users,
//   which ADR-0030 refuses.
// - Users: about Users and Admin roles (refusedTopics), refused whatever the change.
// - Shared AI: proposable. It lends the server's LLM Provider to Users without their own; it trades
//   nothing, touches no sign-in, and no secret is sent anywhere new.
// - A Plugin's item (`plugins/<id>`): switching it on or off is proposable (#225). Switching one on
//   gives it no trading power by itself: an order still needs a Linked Portfolio, the Trading
//   Switch and the User's confirmation, and a Plugin placing its own needs a Trade Grant, which
//   switching it on never gives (ADR-0030). Its own server Settings are not proposable, since the
//   core can't tell what a Plugin's Setting does (a URL may say where its secret is sent).

export const SETTINGS_PATH = "/settings";

/** The board's two groups, in order, with the names the board shows. */
export const SETTINGS_GROUPS = Object.freeze([
  Object.freeze({ id: "personal", label: "Personal" }),
  Object.freeze({ id: "server", label: "Server" }),
]);

export const BROKER_PREFIX = "brokers/";
export const PLUGIN_PREFIX = "plugins/";

/** The key of a Broker's Order Environment Plugin Setting (tastytrade's), and the value the AI
 * assistant may switch it to (ADR-0030). */
export const ORDER_ENVIRONMENT = "order_environment";
export const ORDER_ENVIRONMENT_SANDBOX = "sandbox";

/** A Trade Grant's value, as the AI assistant reads and proposes it. */
export const TRADE_GRANT_GIVEN = "given";
export const TRADE_GRANT_NOT_GIVEN = "not given";

/** A Plugin's switch, as the AI assistant reads and proposes it (#225). */
export const PLUGIN_SWITCHED_ON = "on";
export const PLUGIN_SWITCHED_OFF = "off";

/** @param {string} topic @param {readonly string[]} onlyTo */
const refused = (topic, onlyTo) => Object.freeze({ topic, onlyTo: Object.freeze([...onlyTo]) });

/**
 * @param {string} name @param {boolean} [secret]
 * @param {{ sendsSecret?: true, proposable?: true, refused?: { topic: string, onlyTo: readonly string[] } }} [more]
 */
const core = (name, secret = false, more = {}) => Object.freeze({ kind: "core", name, secret, ...more });
/** A URL a secret is sent to. @param {string} name */
const sendsSecret = (name) => core(name, false, { sendsSecret: true });
/** A Server Setting an Admin's assistant may propose a change to (#223). @param {string} name */
const proposable = (name) => core(name, false, { proposable: true });

/** The data kinds the Market data order is kept for, with the names its panel shows: the Plugin
 * API's MARKET_DATA_KINDS (the server's tests check they match). */
export const MARKET_DATA_ORDER_KINDS = Object.freeze([
  Object.freeze({ dataKind: "quotes", label: "Quotes" }),
  Object.freeze({ dataKind: "priceBars", label: "Price Bars" }),
  Object.freeze({ dataKind: "optionChains", label: "Option chains" }),
]);

/**
 * The items with a fixed slug, each group's in board order. Broker items go after the Trading
 * Switch, and Plugin items after the Market data order (see settingsCatalogue).
 * @type {readonly import("./index.js").FixedSettingsItem[]}
 */
export const FIXED_SETTINGS_ITEMS = Object.freeze(
  [
    {
      id: "llm-provider",
      name: "LLM Provider",
      group: "personal",
      // Every LLM Provider's key or base URL: the panel shows the chosen one's.
      settings: [
        core("LLM_PROVIDER"),
        core("ANTHROPIC_API_KEY", true),
        core("OLLAMA_API_KEY", true),
        sendsSecret("OLLAMA_BASE_URL"),
        core("GROQ_API_KEY", true),
        core("LLM_MODEL"),
      ],
    },
    {
      id: "llm-advanced",
      name: "LLM Provider advanced",
      group: "personal",
      settings: [
        core("FALLBACK_LLM_PROVIDER"),
        core("OLLAMA_MODEL"),
        core("OLLAMA_VISION_MODEL"),
        core("GROQ_VISION_MODEL"),
        sendsSecret("ANTHROPIC_BASE_URL"),
      ],
    },
    { id: "trading-switch", name: "Trading Switch", group: "personal", settings: [core("TRADING_ENABLED", false, { refused: refused("trading-switch-on", ["false"]) })] },
    {
      id: "alert-delivery",
      name: "Alert delivery",
      group: "personal",
      settings: [
        sendsSecret("NTFY_TOPIC_URL"),
        core("NTFY_ACCESS_TOKEN", true),
        core("TELEGRAM_BOT_TOKEN", true),
        sendsSecret("TELEGRAM_CHAT_ID"),
      ],
    },
    { id: "passkeys", name: "Passkeys", group: "personal", settings: [], refusedTopics: ["passkeys"] },
    { id: "password", name: "Password", group: "personal", settings: [], refusedTopics: ["password"] },
    { id: "sessions", name: "Sessions", group: "personal", settings: [], refusedTopics: ["sessions"] },
    { id: "api-tokens", name: "API Tokens", group: "personal", settings: [], refusedTopics: ["api-tokens"] },
    { id: "finnhub", name: "Finnhub key", group: "server", settings: [core("FINNHUB_API_KEY", true)] },
    {
      id: "market-data-order",
      name: "Market data order",
      group: "server",
      settings: MARKET_DATA_ORDER_KINDS.map(({ dataKind, label }) =>
        Object.freeze({ kind: "market-data-order", dataKind, label, secret: false, proposable: true })
      ),
    },
    { id: "license-key", name: "License Key", group: "server", settings: [core("ELDORADO_LICENSE_KEY", true)] },
    { id: "sign-up", name: "Sign-up", group: "server", settings: [core("SIGN_UP_MODE"), core("MAX_USERS")] },
    { id: "users", name: "Users", group: "server", settings: [], refusedTopics: ["users", "admin-role"] },
    { id: "shared-ai", name: "Shared AI", group: "server", settings: [proposable("SHARED_AI")] },
    { id: "bargo", name: "Bargo key", group: "server", settings: [core("BARGO_API_KEY", true)] },
  ].map((item) =>
    Object.freeze({
      ...item,
      href: settingsItemHref(item.id),
      settings: Object.freeze(item.settings),
      ...("refusedTopics" in item ? { refusedTopics: Object.freeze(item.refusedTopics) } : {}),
    })
  )
);

/** @param {"personal" | "server"} group */
const fixedIds = (group) => Object.freeze(FIXED_SETTINGS_ITEMS.filter((i) => i.group === group).map((i) => i.id));

/** The Personal items with a fixed slug, in board order. */
export const PERSONAL_ITEMS = fixedIds("personal");
/** The Server items with a fixed slug, in board order. */
export const SERVER_ITEMS = fixedIds("server");

/** @param {string} id */
export function fixedSettingsItem(id) {
  return FIXED_SETTINGS_ITEMS.find((i) => i.id === id);
}

/**
 * Whether `wanted` (lower-cased) names the item: its id, its link (with or without its leading
 * slash), its name, or for a Broker's or a Plugin's item the Plugin's id alone.
 * @param {import("./index.js").SettingsCatalogueItem} item @param {string} wanted
 */
export function settingsItemNamed(item, wanted) {
  const pluginId = [BROKER_PREFIX, PLUGIN_PREFIX].reduce((id, prefix) => (id.startsWith(prefix) ? id.slice(prefix.length) : id), item.id);
  return [item.id, item.href, item.href.replace(/^\/+/, ""), item.name, pluginId].some((n) => n.toLowerCase() === wanted);
}

/** @param {string} id */
export function settingsItemHref(id) {
  for (const prefix of [BROKER_PREFIX, PLUGIN_PREFIX]) {
    if (id.startsWith(prefix)) return `${SETTINGS_PATH}/${prefix}${encodeURIComponent(id.slice(prefix.length))}`;
  }
  return `${SETTINGS_PATH}/${id}`;
}

/** @param {string} id @returns {"personal" | "server"} */
export function settingsItemGroup(id) {
  return id.startsWith(PLUGIN_PREFIX) || SERVER_ITEMS.includes(id) ? "server" : "personal";
}

/** @param {string} packageName */
export function pluginBoardName(packageName) {
  const short = packageName.replace(/^@[^/]+\//, "").replace(/^el-dorado-plugin-/, "");
  return short || packageName;
}

/** @param {import("./index.js").CataloguePlugin} plugin */
export function isBrokerPlugin(plugin) {
  return plugin.trades || plugin.settings.some((s) => s.perUser);
}

/** @param {import("./index.js").CataloguePlugin} plugin @param {import("./index.js").CataloguePlugin["settings"]} settings */
const pluginSettings = (plugin, settings) =>
  settings.map((s) =>
    Object.freeze({
      kind: "plugin",
      pluginId: plugin.id,
      key: s.key,
      label: s.label,
      secret: s.type === "secret",
      perUser: s.perUser,
      // Production is real money (ADR-0030): only back to the sandbox.
      ...(s.key === ORDER_ENVIRONMENT ? { refused: refused("order-environment-production", [ORDER_ENVIRONMENT_SANDBOX]) } : {}),
    })
  );

/** @param {import("./index.js").CataloguePlugin} plugin @returns {import("./index.js").SettingsCatalogueItem} */
export function brokerSettingsItem(plugin) {
  const id = `${BROKER_PREFIX}${plugin.id}`;
  return Object.freeze({
    id,
    name: pluginBoardName(plugin.name),
    group: "personal",
    href: settingsItemHref(id),
    settings: Object.freeze([
      ...pluginSettings(
        plugin,
        plugin.settings.filter((s) => s.perUser)
      ),
      ...(plugin.trades
        ? [Object.freeze({ kind: "trade-grant", pluginId: plugin.id, secret: false, refused: refused("trade-grant-give", [TRADE_GRANT_NOT_GIVEN]) })]
        : []),
    ]),
  });
}

/** @param {import("./index.js").CataloguePlugin} plugin @returns {import("./index.js").SettingsCatalogueItem} */
export function pluginSettingsItem(plugin) {
  const id = `${PLUGIN_PREFIX}${plugin.id}`;
  const name = pluginBoardName(plugin.name);
  return Object.freeze({
    id,
    // A Broker Plugin's Broker item keeps the short name; this one says it is the Plugin (#92),
    // so no two items share a name.
    name: isBrokerPlugin(plugin) ? `${name} Plugin` : name,
    group: "server",
    href: settingsItemHref(id),
    settings: Object.freeze([
      Object.freeze({ kind: "plugin-enabled", pluginId: plugin.id, secret: false, proposable: true }),
      ...pluginSettings(
        plugin,
        plugin.settings.filter((s) => !s.perUser)
      ),
    ]),
  });
}

/** The fixed item the Broker items follow, and the one the Plugin items follow. */
const BROKERS_AFTER = "trading-switch";
const PLUGINS_AFTER = "market-data-order";

/** @param {{ admin: boolean | undefined, plugins: readonly import("./index.js").CataloguePlugin[] }} who */
export function settingsCatalogue({ admin, plugins }) {
  const brokers = plugins.filter((p) => p.enabled && isBrokerPlugin(p)).map(brokerSettingsItem);
  const pluginItems = plugins.map(pluginSettingsItem);
  /** @type {import("./index.js").SettingsCatalogueItem[]} */
  const items = [];
  for (const item of FIXED_SETTINGS_ITEMS) {
    if (item.group === "server" && admin !== true) continue;
    items.push(item);
    if (item.id === BROKERS_AFTER) items.push(...brokers);
    if (item.id === PLUGINS_AFTER) items.push(...pluginItems);
  }
  return items;
}

