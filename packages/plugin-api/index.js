// @ts-check
// The El Dorado Plugin API (ADR-0008). This file is the runtime half: the types a plugin
// builds against are in index.d.ts. Plain JavaScript with hand-written types, so the core
// server, the Next.js web app and plugins can all import it with no build step.
//
// Contains no licensing code, by design (ADR-0008).

/**
 * The Plugin API version this package describes and the core implements. Bump the major
 * for any breaking change to the surface in index.d.ts, or to this package's name or the
 * package.json manifest a plugin declares (as 2.0.0 did, #12); the core refuses plugins
 * that declare a different major (see loader.js).
 */
export const PLUGIN_API_VERSION = "2.12.0";

/** The major part of PLUGIN_API_VERSION, which is what a plugin declares and is checked against. */
export const PLUGIN_API_MAJOR = Number(PLUGIN_API_VERSION.split(".")[0]);

/** Every plugin's router is mounted at `${PLUGIN_ROUTE_PREFIX}/<plugin id>` on the API server. */
export const PLUGIN_ROUTE_PREFIX = "/api/plugins";

/** A plugin's page is served at `${PLUGIN_PAGE_PREFIX}/<plugin id>` and every path below it (Plugin API 2.12.0, ADR-0027). */
export const PLUGIN_PAGE_PREFIX = "/p";

/**
 * The data kinds the core routes to a plugin's Market Data Source (Plugin API 1.2.0, ADR-0011).
 * A source naming any other kind fails its plugin. Later minor versions add kinds here.
 * @satisfies {readonly import("./index.js").MarketDataKind[]}
 */
export const MARKET_DATA_KINDS = Object.freeze(/** @type {const} */ (["quotes", "priceBars", "optionChains"]));

/**
 * The Market Sessions a Price Bar request or a source's `priceBarSessions` can name (Plugin API
 * 1.3.0, eodgooch/OpenTerminal#215): `core` (regular hours) or `all`.
 * @satisfies {readonly import("./index.js").MarketDataBarSessions[]}
 */
export const MARKET_DATA_BAR_SESSIONS = Object.freeze(/** @type {const} */ (["core", "all"]));

/**
 * The Market Sessions an order may work in (Plugin API 1.4.0, ADR-0013, eodgooch/OpenTerminal#219), in the order they
 * run in one trading day: NYSE Arca's `overnight`, `early`, `core` and `late` (ADR-0012). An
 * order's `sessions` and a Broker's `limits.sessions` are sets of these. It is separate from
 * MARKET_DATA_BAR_SESSIONS, whose `core` or `all` is a Price Bar request's scope, not a session.
 * @satisfies {readonly import("./index.js").BrokerSession[]}
 */
export const BROKER_SESSIONS = Object.freeze(/** @type {const} */ (["overnight", "early", "core", "late"]));

/** The most Legs any Broker's order may have (Plugin API 1.2.0, ADR-0011). */
export const BROKER_MAX_LEGS = 4;

/**
 * The instrument types a Broker may declare it carries (Plugin API 1.2.0, ADR-0011).
 * @satisfies {readonly import("./index.js").BrokerInstrumentType[]}
 */
export const BROKER_INSTRUMENT_TYPES = Object.freeze(/** @type {const} */ (["EQUITY", "OPTION"]));

/**
 * The order types a Broker may declare it takes (Plugin API 1.2.0, ADR-0011).
 * @satisfies {readonly import("./index.js").BrokerOrderType[]}
 */
export const BROKER_ORDER_TYPES = Object.freeze(/** @type {const} */ (["market", "limit", "stop", "stop_limit"]));

/**
 * The time-in-force values a Broker may declare it takes (Plugin API 1.2.0, ADR-0011).
 * @satisfies {readonly import("./index.js").BrokerTimeInForce[]}
 */
export const BROKER_TIME_IN_FORCE = Object.freeze(/** @type {const} */ (["day", "gtc"]));

/**
 * Every Account Type (Plugin API 2.5.0, ADR-0019), in the order the app lists them: what a
 * Portfolio is, and what a Broker's account may say it is (`BrokerAccount.accountType`).
 * @satisfies {readonly import("./index.js").AccountType[]}
 */
export const ACCOUNT_TYPES = Object.freeze(
  /** @type {const} */ (["taxable", "traditional_ira", "roth_ira", "401k", "roth_401k", "hsa", "529", "other"])
);

/**
 * Where an Indicator is drawn (Plugin API 2.12.0, #162): over the price, or in a pane of its own.
 * @satisfies {readonly import("./index.js").IndicatorPlacement[]}
 */
export const INDICATOR_PLACEMENTS = Object.freeze(/** @type {const} */ (["price", "pane"]));

/**
 * The kinds of value an Indicator's parameter can take (Plugin API 2.12.0, #162).
 * @satisfies {readonly import("./index.js").IndicatorParameterType[]}
 */
export const INDICATOR_PARAMETER_TYPES = Object.freeze(/** @type {const} */ (["integer", "number"]));

/**
 * How an Indicator's output is drawn (Plugin API 2.12.0, #162, #163): a line, a histogram from
 * zero, or dots.
 * @satisfies {readonly import("./index.js").IndicatorOutputKind[]}
 */
export const INDICATOR_OUTPUT_KINDS = Object.freeze(/** @type {const} */ (["line", "histogram", "dots"]));
