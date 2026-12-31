// The El Dorado Plugin API surface (ADR-0008): what a plugin's server and web entries are
// given and what they may register. Deliberately structural (no imports from the core and
// no express dependency) so plugins, the API server and the web app can all depend on this
// package without any import cycle.
//
// Plugin API 1.1.0 adds Plugin Settings (registerSetting/getSetting) to the server entry and
// Tour steps (registerTourStep) to the web entry, and an optional `statusPath` to the server
// entry's hosted-API client.
//
// Plugin API 1.2.0 adds Market Data Sources (registerMarketDataSource) to the server entry,
// serving quotes, Price Bars and option chains (ADR-0011), and Brokers (registerBroker): accounts,
// balances, positions, orders and fills behind a broker-neutral contract (ADR-0011). It also adds
// Trade Grants (eodgooch/OpenTerminal#203): a plugin declares that it trades (declareTrading), and while the user has
// given it a Trade Grant on the Plugins page it previews, places, replaces and cancels orders
// through the core's order path, never by reaching a Broker itself. And it adds connection
// checks (registerConnectionCheck, eodgooch/OpenTerminal#204): a plugin that talks to an outside service says whether
// it can reach it, and the Plugins page shows the answer with a Check button. A Broker's
// positions may carry the optional `markPrice` (eodgooch/OpenTerminal#206). All of these are additive.
//
// Plugin API 1.3.0 adds extended-hours Price Bars (eodgooch/OpenTerminal#215): a Market Data Source may declare
// `priceBarSessions: "all"`, and is then asked for every Market Session's 5m and 1h bars with
// `sessions: "all"` on its MarketDataBarsRequest. A source that doesn't declare it is asked
// as before and treated as answering `core` only. Both fields are optional, so a plugin built
// for 1.2.0 loads and behaves unchanged.
//
// Plugin API 1.4.0 adds order sessions (ADR-0013, eodgooch/OpenTerminal#219): an order may name the Market Sessions
// it works in (`sessions` on BrokerOrderRequest, BrokerOrder and so PluginOrderDraft), and a
// Broker may declare the session sets it takes (`limits.sessions`). Left out, an order works in
// `core` only and a Broker takes only that, as before, so the core never sends an order outside
// `core` to a Broker built for an earlier version. Both fields are optional.
//
// Plugin API 2.0.0 renames the package to @crimsoncowlabs/el-dorado-plugin-api and the
// package.json manifest field to `eldorado` (ADR-0015, #12). The surface
// is otherwise 1.4.0's, but every plugin must change its import and manifest, so it is a new
// major: the core refuses a plugin that declares pluginApi 1.
//
// Plugin API 2.1.0 adds the trading refusal `preview_warnings` (#26, ADR-0011): an order whose
// Order Preview has warnings is sent only once a person has read and acknowledged them, so a
// Plugin's place or replace of one is always refused. The trading API takes no acknowledgement.
// A refusal reason is additive (callers already handle reasons they don't know), so a plugin
// built for 2.0.0 loads unchanged.
//
// Plugin API 2.2.0 adds `reportConnectionStatus` to the server entry (#33): a plugin that
// registered a connection check reports its connection by itself at any time, and the Plugins
// page shows the report in place of the check's last answer. A new method on the API the core
// hands in is additive, so a plugin built for 2.0.0 or 2.1.0 loads unchanged.
//
// Plugin API 2.3.0 adds `HostedApiClient.send` (#39): a plugin writes to its own hosted API
// (POST/PUT/PATCH/DELETE) through the same License Key proxy, never cached, and every write
// clears the plugin's cached reads. A failure the hosted API answered also carries its HTTP
// `status`. A new method and a new optional field are additive, so a plugin built for an
// earlier 2.x loads unchanged.
//
// Plugin API 2.4.0 adds `required` to a Plugin Setting (#40): a Setting the plugin can't work
// without, always (`true`) or only while an earlier select or boolean Setting has one of some
// values (`{ when }`). The Plugins page shows a switched-on plugin missing one as needs setup.
// The loader fails a plugin whose `when` it can't check. An older core ignores the field, so a
// plugin using it still loads on 2.3.
// 2.4.0 also adds `helpUrl` to a Plugin Setting (#41): an `https:` page about it, which the
// Plugins page links as **Learn more ↗** in the Setting's ⓘ popover; the loader fails a plugin
// whose helpUrl isn't an `https:` URL, and an older core ignores it. The pane header links the
// package.json's standard `homepage` as **Docs ↗** when it is an `https:` URL (no new field).
// A `description` stays plain text: the core renders both links itself, never markup from it.
// 2.4.0 also adds `registerSetupSteps` to the server entry (#42): a short numbered checklist the
// Plugins page shows at the top of the plugin's pane, each step ticking itself off once the
// Settings it names are saved or the connection check passes, collapsed to "Setup complete"
// once every step that can tick has. The loader fails a plugin whose steps it can't check. A
// plugin feature-detects the method (`api.registerSetupSteps?.(...)`), so it still loads on 2.3.
//
// Plugin API 2.5.0 adds the optional `accountType` to a Broker's account (ADR-0019, #54): what
// kind of real-world account it is, one of `ACCOUNT_TYPES`. A Broker that knows says; linking
// the account then takes it as the Linked Portfolio's Account Type, where otherwise the link
// picker guesses one from the account's label. An optional field, so a Broker built for an
// earlier 2.x loads and links unchanged.
//
// Plugin API 2.6.0 adds per-user Plugin Settings (ADR-0021, #65): a Setting declared `perUser`
// is each User's own, set by each User in the plugin's own row of their Settings board (named for
// the plugin, at `/settings/brokers/<plugin id>`), rather than the server's, set by an Admin on
// the Plugins page. A Broker's credentials are per-user, so each User signs in to their
// own brokerage. The core calls a plugin's Broker, connection check, AI tools and router for one
// User at a time, and `getSetting` reads that User's value; `actingUserId()` says who it is,
// `getSetting(key, { userId })` reads a given User's (for work a plugin does later on its own,
// say from a timer), and `getSetting(key, { server: true })` the first Admin's, for the server's
// own use (a Market Data Source, say). A plugin's AI tool's `run` is also told which User the
// Tool Call is for. All are additive: an older core ignores `perUser` (the Setting is then the
// server's) and has no `actingUserId`, so a plugin feature-detects it with
// `api.actingUserId?.()`.
//
// Plugin API 2.7.0 adds `onUserRemoved` (ADR-0021, #67): an Admin can now delete a User, and a
// plugin that keeps something for each User (a Broker session, its timers and sockets) is told
// their id, so it can close and forget it. Additive: an older core has no such method, so a
// plugin feature-detects it with `api.onUserRemoved?.(listener)`.
//
// Plugin API 2.8.0 adds what a plugin needs to run an OAuth sign-in through its own routes
// (ADR-0026, #124), and nothing about OAuth itself: a `managed` Plugin Setting, which the plugin
// saves with the new `setSetting` and nobody types (a sign-in's refresh token, say); an `action` on
// a setup step, a button that POSTs to one of the plugin's own routes and opens the page it
// answers with; and the web app's `/callback`, which hands a sign-in page's redirect to the
// plugin its `state` names (see `PluginSetupStepAction`). All are additive: an older core ignores
// `managed` and `action` and has no `setSetting`, so a plugin feature-detects that.
//
// Plugin API 2.9.0 lets a Broker's `limits.orderTypes` be empty (#125): a Broker that shows accounts
// and takes no orders. The core then refuses every order for it, and the order ticket leaves its
// Linked Portfolios out. An older core fails a plugin whose Broker declares none.
//
// Plugin API 2.10.0 lets `reportConnectionStatus` name whose connection it is (#127), with the same
// options as `getSetting`: a Market Data Source that finds the first Admin's sign-in refused reports
// it as theirs. An older core ignores the second argument.
//
// Plugin API 2.11.0 lets a Broker say more about an order (#130): that it waits for the user's
// approval (the order status `awaiting_approval`, with `BrokerOrder.approval`), which earlier order
// a later one or a fill was while it waited (`approvalId`), what to know before sending it that
// isn't a warning (`BrokerOrderPreview.notes`), and that the Broker can't replace orders
// (`limits.replace: false`). All are additive; a plugin that reads an order's status may meet the new one.
//
// Plugin API 2.12.0 lets a web entry add a page (ADR-0027, #146) with `registerPage`: the core
// serves it at `/p/<plugin id>` and every path below it, behind the sign-in gate, with a TopBar
// tab and a Command Palette command, and gives it the rest of the path, the query and a way to
// move between its own views. One page per Plugin. An older core has no `registerPage`, so a
// plugin calls it as `api.registerPage?.(...)`.
// 2.12.0 also gives a web entry `dailyPriceBars` (#147): a symbol's daily Price Bars for its whole
// history, or from a date, out of the core's durable Price Bar store, on one price scale across
// stock splits, paced so many symbols' requests don't crowd out the quotes on screen. Its
// answer says apart "this symbol has no price data" from "the providers failed". An older core
// has none, so a plugin calls it as `api.dailyPriceBars?.(...)`.
// 2.12.0 also gives a server entry `dataDir()` (#150): the absolute path of its own Plugin data
// directory, `DATA_DIR/plugins/<plugin id>`, made on the first call, where it keeps its own files
// or SQLite between restarts. It is per Plugin, not per User, and the core never deletes it.
// 2.12.0 also asks a Market Data Source for 1m Price Bars (#159): `"1m"` joins
// MarketDataBarInterval, for the chart's 1m Bar Interval, kept 30 days. A source that can't serve
// them answers an empty array, as for any interval it doesn't serve, and the next source is asked.
// 2.12.0 also adds `registerIndicator` to the server entry (#162, ADR-0028): an Indicator, its
// parameters, outputs and placement (over the price or in its own pane) and its calculation over
// Price Bars, which the core runs on the server for the chart and for itself alike. The core's own
// Indicators are registered the same way. It is a required member: the Plugin API has no users
// yet, so a plugin calls it as `api.registerIndicator(...)`.
// 2.12.0 also lets an Indicator draw more than lines and histograms (#163), for the rest of the
// core's built-in set: an output of `dots` (Parabolic SAR), `fills` that shade the area between
// two outputs (Ichimoku's cloud, a channel's band), and `ahead`, the bars past the last bar its
// values reach (Ichimoku's cloud, drawn ahead of the price).
// 2.12.0 also lets an Indicator's parameter name another it must be less than (`lessThan`, #174),
// as MACD's fast length does its slow one: the dialog won't save, and the core won't calculate
// with, a value equal to or above it.
// 2.12.0 also adds `registerChartOverlay` to the server entry (#164, ADR-0028): a Chart Overlay,
// events from a source other than Price Bars (earnings dates, insider or Congress trades) that
// the chart marks at their time, with details on hover or tap. The core's own (earnings, insider
// and Congress trades) are registered the same way. A required member, like `registerIndicator`.
// 2.12.0 also lets a Chart Overlay draw price levels instead of marking events (`levels`, #192,
// ADR-0029): lines at a price and bands about the last close, in parts the User switches on and
// off, with one setting picked from a list the answer gives (the Options Levels' expiry), and the
// source the levels came from and whether it is delayed. A note on the levels may name several
// parts (#193), shown while any of them is on, as the Options Levels' gamma exposure notes do.
// Levels may also answer histograms (#194): bars out from the price pane's right edge, a row at
// each price with a value per series, such as the Options Levels' open interest by strike, calls
// and puts apart. Levels may also answer their past days (`history`, #195): step lines behind the
// live levels, a price per trading day, with a gap for a day that has none, as the Options Levels'
// snapshots after each close are drawn.
// 2.12.0 also makes a Market Data Source's `optionChains` a required member (#189, ADR-0029): every
// source answers option chains, the core reads a symbol's chain for an expiry through the Market
// Data Source order like any other market data, and Nasdaq and Yahoo are the free fallbacks after
// the Plugins' sources. A source that serves none answers null, so the next is asked. A chain may
// say it is real-time (`delayed: false`); left out, the core labels it delayed, as it does Nasdaq's
// and Yahoo's. No older Plugin is detected or tolerated: the Plugin API has no users yet.
//
// A plugin is an npm package whose package.json declares
//   "eldorado": { "id": "<lower-case-id>", "pluginApi": 2 }
// and exports a server entry ("./server") and/or a web entry ("./web"), each with a default
// export of the matching *Entry function type below.
//
// Contains no licensing code, by design (ADR-0008).

import type { ComponentType, ReactNode } from "react";

/** The Plugin API version the core implements. */
export declare const PLUGIN_API_VERSION: "2.12.0";
/** The major a plugin must declare as `eldorado.pluginApi` to be loaded. */
export declare const PLUGIN_API_MAJOR: number;
/** A plugin's router is mounted at `${PLUGIN_ROUTE_PREFIX}/<plugin id>` on the API server. */
export declare const PLUGIN_ROUTE_PREFIX: "/api/plugins";
/** A plugin's page is served at `${PLUGIN_PAGE_PREFIX}/<plugin id>` and every path below it (Plugin API 2.12.0, ADR-0027). */
export declare const PLUGIN_PAGE_PREFIX: "/p";
/**
 * The data kinds the core routes to a Market Data Source (Plugin API 1.2.0, ADR-0011). A source
 * that names any other kind fails its plugin. Later minor versions add kinds here.
 */
export declare const MARKET_DATA_KINDS: readonly MarketDataKind[];
/** The Market Sessions a Price Bar request or `priceBarSessions` can name (Plugin API 1.3.0, eodgooch/OpenTerminal#215). */
export declare const MARKET_DATA_BAR_SESSIONS: readonly MarketDataBarSessions[];
/** The Market Sessions an order may work in, in trading-day order (Plugin API 1.4.0, ADR-0013). */
export declare const BROKER_SESSIONS: readonly BrokerSession[];
/** The most Legs any Broker's order may have (Plugin API 1.2.0, ADR-0011). */
export declare const BROKER_MAX_LEGS: 4;
/** The instrument types a Broker may declare (Plugin API 1.2.0). */
export declare const BROKER_INSTRUMENT_TYPES: readonly BrokerInstrumentType[];
/** The order types a Broker may declare (Plugin API 1.2.0). */
export declare const BROKER_ORDER_TYPES: readonly BrokerOrderType[];
/** The time-in-force values a Broker may declare (Plugin API 1.2.0). */
export declare const BROKER_TIME_IN_FORCE: readonly BrokerTimeInForce[];
/** Every Account Type (Plugin API 2.5.0, ADR-0019), in the order the app lists them. */
export declare const ACCOUNT_TYPES: readonly AccountType[];
/** Where an Indicator is drawn (Plugin API 2.12.0, #162): over the price, or in a pane of its own. */
export declare const INDICATOR_PLACEMENTS: readonly IndicatorPlacement[];
/** The kinds of value an Indicator's parameter can take (Plugin API 2.12.0, #162). */
export declare const INDICATOR_PARAMETER_TYPES: readonly IndicatorParameterType[];
/** How an Indicator's output is drawn (Plugin API 2.12.0, #162). */
export declare const INDICATOR_OUTPUT_KINDS: readonly IndicatorOutputKind[];

// ---------------------------------------------------------------------------------------
// Server entry
// ---------------------------------------------------------------------------------------

/** A JSON-schema-shaped parameter list, the same shape the core's built-in tools use. */
export interface PluginToolParameterSchema {
  type: "object";
  properties: Record<string, { type: string; description?: string; enum?: string[] }>;
  required?: string[];
  [key: string]: unknown;
}

/** What the LLM Provider is told about a tool. `name` must be unique across all tools. */
export interface PluginToolDef {
  name: string;
  description: string;
  parameters: PluginToolParameterSchema;
}

/**
 * An AI tool: its definition and the runner a Tool Call with that name executes. The result
 * is handed back to the model, and the call is recorded in the Audit Log like any other.
 */
export interface PluginAiTool {
  def: PluginToolDef;
  /** `context` (Plugin API 2.6.0, #65) names the User whose chat turn made the Tool Call; the
   * tool runs for them, so `getSetting` reads their per-user Settings. An older core passes none. */
  run: (args: Record<string, unknown>, context?: PluginCallContext) => Promise<unknown>;
}

/** Who the core is calling a plugin for (Plugin API 2.6.0, #65). */
export interface PluginCallContext {
  /** The User's id. */
  userId: number;
}

/** Any Express-compatible router or middleware, e.g. `express.Router()`. */
export type PluginRouter = (req: any, res: any, next: (err?: any) => void) => void;

/**
 * Why a hosted-API call failed, for a widget to show as "unavailable: <reason>" (ADR-0008,
 * eodgooch/OpenTerminal#146). Deliberately just these four -- no entitlement-specific reasons -- because this
 * client doesn't interpret the key or decide what it's allowed; the hosted API does, and
 * everything it can say back collapses into one of these from the caller's point of view.
 */
export type HostedApiFailureReason = "missing-key" | "invalid-key" | "rate-limited" | "unreachable";

/** The outcome of one `HostedApiClient.get` or `send` call. Never throws; every failure is one
 * of the typed `HostedApiFailureReason`s above instead. `status` (Plugin API 2.3.0) is the HTTP
 * status when the hosted API did answer (absent for `missing-key` and when nothing answered),
 * so a plugin can tell, say, a 409 or 422 it asked its hosted API to send from an outage: both
 * are `unreachable`, since the reasons stay generic. */
export type HostedApiResult<T> =
  | { ok: true; data: T; deprecated: boolean }
  | { ok: false; reason: HostedApiFailureReason; deprecated: boolean; status?: number };

/** The methods `HostedApiClient.send` writes with (Plugin API 2.3.0). */
export type HostedApiWriteMethod = "POST" | "PUT" | "PATCH" | "DELETE";

/**
 * A core-provided client for calling this plugin's own hosted API (ADR-0008, eodgooch/OpenTerminal#146): attaches
 * `ELDORADO_LICENSE_KEY` as a bearer token (read on the server, never sent to or exposed
 * in the browser), caches a successful response for a few hours, and purges this plugin's
 * whole cache the moment the hosted API answers 401 or 403, so a lapsed subscription loses
 * access immediately instead of serving stale premium data. Contains no licensing or
 * entitlement logic itself -- it's a pass-through with a cache; the hosted API decides
 * accept/reject.
 */
export interface HostedApiClient {
  get<T = unknown>(path: string): Promise<HostedApiResult<T>>;
  /**
   * Writes to the plugin's hosted API (Plugin API 2.3.0, #39): `method` on `path`, with `body`
   * sent as JSON when given. Same key handling and failure reasons as `get`, but never cached
   * or served from the cache. Every write, whatever it answers, clears this plugin's cached
   * reads, so a `get` right after it asks the hosted API again. A 2xx with no body (a 204,
   * say) is `data: null`. Never throws: a body JSON can't carry is `unreachable`, unsent.
   */
  send<T = unknown>(method: HostedApiWriteMethod, path: string, body?: unknown): Promise<HostedApiResult<T>>;
}

/** Options for `ServerPluginApi.hostedApiClient` (Plugin API 1.1.0). */
export interface HostedApiClientOptions {
  /**
   * A path on the hosted API, starting with "/", that answers whether the License Key covers
   * this plugin: 2xx for yes, 401/403 for no. When a plugin declares one, the Plugins page
   * shows its status: active (2xx), not included in your license (401/403), unreachable (no
   * answer, a timeout or another error), rate limited (429), not checked yet, or no License Key
   * set. Every answer the hosted API gives this client updates it (an answer from the cache
   * doesn't), and a **Check** button calls this path through the proxy, bypassing the cache.
   * The core only displays the hosted API's answer. At most one per plugin.
   */
  statusPath?: string;
}

/** The kinds of field a Plugin Setting can be (Plugin API 1.1.0). */
export type PluginSettingType = "text" | "secret" | "select" | "boolean";

/** One choice of a `select` Plugin Setting. A plain string is its own label. */
export type PluginSettingOption = string | { value: string; label: string };

/**
 * Whether a plugin can't work without a Setting (Plugin API 2.4.0, #40). `true`: always.
 * `{ when }`: only while the Setting `when.setting` of the same plugin has one of the values in
 * `is`. That Setting must be a `select` (`is` naming its option values) or a `boolean` (`is` as
 * `"true"` or `"false"`), declared before this one; the loader fails the plugin otherwise.
 *
 * A Setting is set when it has a value from env, stored or its `default` (the order `getSetting`
 * reads); a `secret` has no default, so only env or stored. A switched-on plugin missing a
 * Setting required right now shows **needs setup** on the Plugins page, judged from saved values.
 */
export type PluginSettingRequirement = true | { when: { setting: string; is: string | readonly string[] } };

/**
 * A Plugin Setting a server entry declares with `registerSetting` (Plugin API 1.1.0, ADR-0010).
 * The Plugins page draws the field itself, under the plugin's heading. Its value is stored
 * as `plugin.<id>.<key>`, and the env var `ELDORADO_PLUGIN_<ID>_<KEY>` (upper-cased, other
 * characters as `_`) overrides it: env, then the stored value, then `default`.
 */
export interface PluginSettingDefinition {
  /** Lower-case letters, digits and `_`, starting with a letter. Unique within the plugin.
   * `enabled` is reserved for the plugin's on/off switch. */
  key: string;
  /** The field's label on the Plugins page. */
  label: string;
  /** A line of help shown under the field. */
  description?: string;
  /**
   * `text` is free text; `secret` is write-only, like the core's API keys (the browser only
   * ever sees whether it is set and its last 4 characters); `select` is one of `options`;
   * `boolean` is a checkbox.
   */
  type: PluginSettingType;
  /** The choices of a `select` (required for one, not allowed otherwise). */
  options?: readonly PluginSettingOption[];
  /** Used when neither env nor a stored value is set: a string (one of `options` for a
   * `select`), or true/false for a `boolean`. A `secret` can't have one. A `boolean` without
   * one defaults to false. Saving an empty value in Settings clears the stored one, so the
   * default applies again. */
  default?: string | boolean;
  /** Whether the plugin can't work without it (Plugin API 2.4.0, #40); see
   * PluginSettingRequirement. Left out, it is optional. */
  required?: PluginSettingRequirement;
  /** An `https:` page about this Setting, such as where its credential comes from (Plugin API
   * 2.4.0, #41). The Plugins page shows it as **Learn more ↗** at the bottom of the Setting's ⓘ
   * popover, opening in a new tab. The loader fails the plugin if it isn't an `https:` URL. */
  helpUrl?: string;
  /**
   * Whether each User has their own value (Plugin API 2.6.0, ADR-0021, #65), such as a Broker's
   * credentials: each User sets theirs in the plugin's own row of their Settings board (named
   * for the plugin, at `/settings/brokers/<plugin id>`) and sees only their own, and
   * `getSetting` reads the value of the User the core is calling the plugin for. Left out, the
   * Setting is the server's, which only an Admin sets, on the Plugins page. Its env var, when
   * set, is the first Admin's value only, never every User's. `required` and setup steps judge
   * a per-user Setting by each User's own value. An older core ignores it.
   */
  perUser?: boolean;
  /**
   * Whether the plugin saves it itself, with `setSetting` (Plugin API 2.8.0, #124), such as the
   * refresh token a sign-in through the plugin's own routes ends with. Nobody types it: its panel
   * shows only whether it is set, and the Settings API refuses to change it. An older core ignores
   * it, and has no `setSetting`.
   */
  managed?: boolean;
}

/** Whose value `getSetting` reads of a per-user Setting (Plugin API 2.6.0, #65). A server
 * Setting ignores it. */
export type PluginSettingReadOptions =
  /** That User's value, say for a stream a plugin keeps open for them. */
  | { userId: number; server?: never }
  /** The first Admin's value, for the server's own use, such as a Market Data Source every User
   * shares. */
  | { server: true; userId?: never };

/**
 * A setup step's button (Plugin API 2.8.0, #124), shown after its sentence. Pressing it POSTs
 * `{ "origin": "<scheme, host and port the browser has El Dorado open at>" }` as JSON to `path` on
 * the plugin's own router, as the signed-in User. The route answers JSON: `{ "url": "https://..." }`
 * to open that page in the same tab (an OAuth authorize page, say), `{}` when there is nothing to
 * open, or an error status with `{ "error": "..." }`, which the step shows.
 *
 * An OAuth sign-in comes back to the web app's `/callback`, as `<origin>/callback`: some services
 * take only that short path. The web app hands the request, query and all, to the plugin whose id
 * the `state` parameter starts with, as `GET /callback` on that plugin's router, for the User
 * signed in in that browser. So make `state` `"<plugin id>.<your random value>"`, and tie it to
 * the User who started. Answer an HTML page: a redirect isn't passed on to the browser.
 */
export interface PluginSetupStepAction {
  /** The button's words, e.g. "Sign in with Acme". */
  label: string;
  /** A path on the plugin's own router, starting with "/", e.g. "/sign-in". */
  path: string;
}

/**
 * One of a plugin's setup steps (Plugin API 2.4.0, #42), declared with `registerSetupSteps`. The
 * Plugins page numbers the steps, in no forced order, and ticks one off by itself, from saved
 * values; nobody ticks a step by hand:
 * - `settings`: done when every Setting it names is set (env, stored or default), skipping any
 *   whose `required.when` is false right now. Name both environments' credentials, say, and
 *   only the current environment's count.
 * - `connected: true`: done while the plugin's last connection status (its check's answer, or
 *   what it last reported with `reportConnectionStatus`) is connected. Needs a connection check.
 * - neither: informational, never ticked.
 * Once every step that can tick has ticked, the guide collapses to "Setup complete".
 */
export type PluginSetupStep = {
  /** One plain sentence, shown as it is: never markup, and a URL in it isn't made a link. */
  text: string;
  /** An `https:` page for this step, shown as **Open ↗** after the sentence, in a new tab. */
  url?: string;
  /** A button on one of the plugin's own routes (Plugin API 2.8.0, #124). Needs a router. An older
   * core ignores it, so say in `text` what it does. */
  action?: PluginSetupStepAction;
} & ({ settings: readonly string[]; connected?: never } | { connected: true; settings?: never } | { settings?: never; connected?: never });

/**
 * What a plugin's connection check answers (Plugin API 1.2.0, eodgooch/OpenTerminal#204): whether the plugin can
 * reach the outside service it depends on with the credentials in its Settings, and one or two
 * readable sentences saying so (or why not), which the Plugins page shows as they are. The
 * message must never contain a secret.
 */
export type PluginConnectionCheckResult = { ok: true; message?: string } | { ok: false; message: string };

/**
 * A plugin's connection check (Plugin API 1.2.0, eodgooch/OpenTerminal#204), run on the API server when the user
 * clicks Check under the plugin on the Plugins page, whether or not the plugin is switched on
 * (so credentials can be checked before switching it on). A check that throws, or takes longer
 * than 15 seconds, is shown as failed.
 *
 * A connection check must be read-only. It may sign in or read the account, but it must never
 * place, change or cancel anything, nor do anything that costs the user money or usage. The core
 * runs it without anyone pressing Check: the Settings board checks a plugin with a `perUser`
 * Setting (a Broker) with each User's own credentials when the page loads, if that User's last
 * answer is "not checked yet" or more than 5 minutes old (#88).
 */
export type PluginConnectionCheck = () => Promise<PluginConnectionCheckResult>;

/** A data kind a Market Data Source can serve (Plugin API 1.2.0): quotes, Price Bars, option chains. */
export type MarketDataKind = "quotes" | "priceBars" | "optionChains";

/**
 * One quote a Market Data Source answers with (Plugin API 1.2.0). `symbol` must be one the
 * core asked for and `price` a finite number; any other entry is ignored, so that symbol goes
 * on to the built-in sources. Every other field is optional and shows as unknown when left out,
 * except that a quote with an `exchange` and no `pe` may get its missing fundamentals (open, P/E,
 * EPS, dividend yield, beta, shares outstanding) filled in by the core, as built-in quotes do.
 * Once the plugin is switched off, quotes it served are never served from the cache.
 */
export interface MarketDataQuote {
  symbol: string;
  price: number;
  name?: string | null;
  change?: number | null;
  changePercent?: number | null;
  open?: number | null;
  high?: number | null;
  low?: number | null;
  previousClose?: number | null;
  bid?: number | null;
  ask?: number | null;
  volume?: number | null;
  avgVolume?: number | null;
  marketCap?: number | null;
  pe?: number | null;
  eps?: number | null;
  dividendYield?: number | null;
  week52High?: number | null;
  week52Low?: number | null;
  beta?: number | null;
  sharesOutstanding?: number | null;
  currency?: string | null;
  exchange?: string | null;
  marketState?: string | null;
  /** When the quote was last updated, in epoch milliseconds. */
  time?: number | null;
}

/** A Bar Interval the core asks a Market Data Source for: the ones it stores Price Bars at (1m from
 * Plugin API 2.12.0, #159). */
export type MarketDataBarInterval = "1m" | "5m" | "1h" | "1d";

/**
 * Which Market Sessions' Price Bars a request covers (Plugin API 1.3.0, eodgooch/OpenTerminal#215): `core` is
 * regular hours only (09:30-16:00 ET); `all` is every session the source has bars for (early,
 * core, late and, where it has them, overnight).
 */
export type MarketDataBarSessions = "core" | "all";

/**
 * What the core asks a Market Data Source's `priceBars` for (Plugin API 1.2.0): one symbol's
 * bars at one Bar Interval whose start time is `from` <= time < `to`, in UTC epoch seconds.
 * Without `to` the range runs through now, the still-forming bar included. A 1d bar's time is
 * the UTC midnight of its trading day.
 */
export interface MarketDataBarsRequest {
  symbol: string;
  interval: MarketDataBarInterval;
  from: number;
  to?: number;
  /**
   * Optional (Plugin API 1.3.0, eodgooch/OpenTerminal#215): the Market Sessions to answer with. Left out, it is
   * `core`. Only a source that declares `priceBarSessions: "all"` is ever asked for `all`, and
   * only for 1m, 5m and 1h bars: 1d bars are always `core`.
   */
  sessions?: MarketDataBarSessions;
}

/**
 * One Price Bar a Market Data Source answers with (Plugin API 1.2.0): `time` is the bar's
 * start in UTC epoch seconds, and every price a finite number. A bar that isn't is ignored.
 */
export interface MarketDataBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number | null;
}

/** What the core asks a Market Data Source's `optionChains` for (Plugin API 1.2.0; required from 2.12.0, #189). */
export interface MarketDataOptionChainRequest {
  symbol: string;
  /** The expiration wanted (YYYY-MM-DD); without one, the source's nearest. */
  expiry?: string;
}

/**
 * One option contract in a Market Data Source's chain (Plugin API 1.2.0). `strike` must be a
 * finite number; every other field is optional and shows as unknown when left out. The
 * greeks are optional too: the option chain widget shows them when they are present, and
 * when `delta` is left out the core works it out from the price (Black-Scholes), as it does
 * for the built-in sources. `impliedVolatility` is a fraction (0.25 for 25%).
 */
export interface MarketDataOptionContract {
  strike: number;
  lastPrice?: number | null;
  bid?: number | null;
  ask?: number | null;
  volume?: number | null;
  openInterest?: number | null;
  inTheMoney?: boolean;
  delta?: number | null;
  gamma?: number | null;
  theta?: number | null;
  vega?: number | null;
  impliedVolatility?: number | null;
}

/**
 * One expiration's option chain a Market Data Source answers with (Plugin API 1.2.0).
 * `expiration` (YYYY-MM-DD) is the one served; it must be the one asked for when the core
 * named one. `expirationDates` lists every expiration the source can serve.
 */
export interface MarketDataOptionChain {
  symbol: string;
  underlyingPrice?: number | null;
  expirationDates: string[];
  expiration: string;
  calls: MarketDataOptionContract[];
  puts: MarketDataOptionContract[];
  /**
   * Optional (Plugin API 2.12.0, #189): whether the chain's prices lag the market. Only an
   * answer of `false` is shown as real-time; left out, the core labels the chain delayed, as it
   * does the free fallbacks' (Nasdaq and Yahoo), so a source never claims real-time by omission.
   */
  delayed?: boolean;
}

/**
 * A Market Data Source (Plugin API 1.2.0, ADR-0011): one function per data kind it serves,
 * keyed by that kind's name in `MARKET_DATA_KINDS`. While its plugin is switched on, the core
 * asks it first for those kinds, and the built-in sources (Yahoo, Nasdaq, Finnhub, ...) are the
 * fallback. Kinds it doesn't name never reach it, except option chains, which every source has
 * (Plugin API 2.12.0, #189). The contract is request-based: a source that streams keeps the
 * stream inside itself and answers from its latest values.
 */
export interface MarketDataSource {
  /**
   * Quotes for the symbols the core asks for (only those with no fresh cached quote). Leave
   * out a symbol it can't serve and the built-in sources are asked for it; throw, or take
   * longer than a few seconds, and they are asked for every symbol. A throw is recorded in
   * the provider health stats under `plugin:<id>`, like any other source's failure.
   */
  quotes?: (symbols: readonly string[]) => Promise<MarketDataQuote[]>;
  /**
   * Price Bars for one symbol, Bar Interval and range, for charts at any Chart Window (the
   * core aggregates 15m, 30m, 4h, 1wk and 1mo bars from these). They are stored like the built-in
   * sources' bars (ADR-0009), so the core asks only for the range it is missing. Resolve to
   * an empty array for a symbol it can't serve, or throw, or take longer than a few seconds,
   * and the built-in sources are asked instead. Only charts ask: bulk features never do.
   */
  priceBars?: (request: MarketDataBarsRequest) => Promise<MarketDataBar[]>;
  /**
   * Optional (Plugin API 1.3.0, eodgooch/OpenTerminal#215): the Market Sessions `priceBars` can serve. Declare
   * `"all"` to be asked for every session's 1m, 5m and 1h bars (`sessions: "all"`); the answer then
   * replaces the stored bars of every session in the range asked. Left out, it is `"core"`:
   * the source is never asked for all sessions, and its answer replaces only the stored `core`
   * bars, so extended-hours bars another source stored are kept (and any extended-hours bars
   * in its answer are ignored).
   */
  priceBarSessions?: MarketDataBarSessions;
  /**
   * One expiration's option chain for one symbol. Required (Plugin API 2.12.0, #189, ADR-0029):
   * every source has it, and one that serves no chains answers null for every request. Resolve
   * to null for a symbol (or expiration) it can't serve, or throw, or take longer than a few
   * seconds, and the next source in the Market Data Source order is asked, then the free
   * fallbacks, Nasdaq and Yahoo, whose chains are labelled delayed. The Options widget names the
   * source a chain came from and whether it is delayed (see `MarketDataOptionChain.delayed`).
   * Only single-symbol views ask: bulk features, such as the credit-spread universe scan, never do.
   */
  optionChains: (request: MarketDataOptionChainRequest) => Promise<MarketDataOptionChain | null>;
}

// ---------------------------------------------------------------------------------------
// Indicators (Plugin API 2.12.0, #162, ADR-0028)
// ---------------------------------------------------------------------------------------

/** Where an Indicator is drawn: `price` over the price, on its scale (SMA, Bollinger Bands);
 * `pane` in a pane of its own under the price, which the User can resize (RSI, MACD). */
export type IndicatorPlacement = "price" | "pane";

/** The kind of value a parameter takes: `integer` (a length in bars) or any `number`. */
export type IndicatorParameterType = "integer" | "number";

/** How an output is drawn: a `line`, a `histogram` of bars up from zero, or `dots`, one at each
 * value with no line between them (Parabolic SAR). A line breaks where it has no value. */
export type IndicatorOutputKind = "line" | "histogram" | "dots";

/**
 * One parameter the User can edit in the chart's Indicators dialog, such as a length. Its
 * `default` is what a new copy of the Indicator starts with. `key` is lower-case letters, digits
 * and underscores, starting with a letter, and unique among the Indicator's parameters. `min` and
 * `max` bound what the dialog takes and what the core calculates with; an `integer` parameter's
 * default and bounds must be whole numbers.
 */
export interface IndicatorParameter {
  key: string;
  label: string;
  type: IndicatorParameterType;
  default: number;
  min?: number;
  max?: number;
  /** How far the dialog's arrows move it; left out, 1 for an `integer` and 0.1 for a `number`. */
  step?: number;
  /** The key of another of the Indicator's parameters this one must be less than, as MACD's fast
   * length is its slow one's (#174). The dialog won't save, and the core won't calculate with, a
   * value equal to or above it. The default must keep to it. */
  lessThan?: string;
}

/**
 * One series an Indicator gives a value of at each bar, such as Bollinger Bands' upper band. `key`
 * is as a parameter's, unique among the Indicator's outputs, and names its values in what
 * `calculate` returns. `color` (`#rrggbb`) is how a new copy draws it; the User can change it. A
 * `histogram` draws its bars below zero in `negativeColor`, when given.
 */
export interface IndicatorOutput {
  key: string;
  label: string;
  /** Left out, a `line`. */
  kind?: IndicatorOutputKind;
  color: string;
  negativeColor?: string;
}

/**
 * An area shaded between two of an Indicator's outputs (Plugin API 2.12.0, #163), such as
 * Ichimoku's cloud between its two leading spans: in `color` where `from` is at or above `to`,
 * and in `negativeColor`, when given, where it is below, so the shade changes where the two
 * cross. It is drawn faintly, under the lines, wherever both have a value. `key` is as an
 * output's, unique among the Indicator's outputs and fills, and `label` names it in the dialog,
 * where the User can change its colours.
 */
export interface IndicatorFill {
  key: string;
  label: string;
  /** Two of the Indicator's own outputs' keys, not the same one, each a `line` or `dots`. */
  from: string;
  to: string;
  color: string;
  negativeColor?: string;
}

/** One Price Bar an Indicator is calculated over: its start in UTC epoch seconds and finite prices. */
export interface IndicatorBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  /** 0 when the source gave none. */
  volume: number;
}

/** What `calculate` is given. */
export interface IndicatorCalculationInput {
  /** The bars, oldest first, all at one Bar Interval: the ones the chart draws and the warmup
   * bars it loaded before them. When the User calculates the Indicator from another Indicator's
   * output (#209, an SMA of an RSI), each is instead a bar where that output has a value, its
   * open, high, low and close all that value and its volume the bar's own; the core leaves out
   * the bars where it has none and gives this Indicator no value there. */
  bars: readonly IndicatorBar[];
  /** Every parameter's value, by key: the User's, within its bounds, or its default. */
  params: Readonly<Record<string, number>>;
  /**
   * The index in `bars` of the first bar of the Chart Window the chart shows; 0 when there is
   * none, as for the server's own calculations. An anchored Indicator, such as VWAP, starts there
   * and gives null before it. Every other Indicator ignores it.
   */
  anchor: number;
}

/**
 * What `calculate` returns: for each output's key, one value per bar, in the bars' order, or null
 * where it has none (before it is warmed up). A value must be a finite number or null. An
 * Indicator with an `ahead` answers that many more for each output, after the last bar's: the
 * values it draws past the last bar, one Bar Interval apart.
 */
export type IndicatorValues = Readonly<Record<string, readonly (number | null)[]>>;

/**
 * An Indicator (Plugin API 2.12.0, #162): a series calculated from a symbol's Price Bars and drawn
 * on a chart. The chart's Indicators dialog lists it while its Plugin is switched on, and the User
 * can add any number of copies with their own parameters and colours. The core calculates it on
 * the server, both for the chart and for its own use (a Price Alert, say), so both see the same
 * values, the still-forming bar's included.
 *
 * `id` is lower-case letters, digits and dashes, unique among the Plugin's Indicators; the core
 * knows it as `<plugin id>:<id>`. `calculate` may be async, say to ask the Plugin's hosted API,
 * and is called again whenever the bars change: each live tick of a chart that ticks live, too.
 */
export interface IndicatorDefinition {
  id: string;
  /** Its full name, as the dialog lists it: "Simple Moving Average". */
  name: string;
  /** What the chart's legend calls a copy, before its parameters: "SMA" for "SMA 20". Left out, `name`. */
  shortName?: string;
  /** One plain-text line for the dialog. */
  description?: string;
  placement: IndicatorPlacement;
  /** In the order the dialog shows them; may be empty. */
  parameters: readonly IndicatorParameter[];
  /** At least one. */
  outputs: readonly IndicatorOutput[];
  /** Areas shaded between two of its outputs; left out, none. */
  fills?: readonly IndicatorFill[];
  /**
   * How many bars before a bar its value depends on, for the given parameters, so its first
   * drawn value is warmed up: a 20-bar SMA's is 20. The chart loads as many bars before the ones
   * it draws as the longest lookback among its Indicators needs, up to 200. Must answer a whole
   * number of 0 or more.
   */
  lookback(params: Readonly<Record<string, number>>): number;
  /**
   * How many bars past the last bar its values reach, for the given parameters: Ichimoku's
   * leading spans, drawn 25 bars ahead at its defaults. `calculate` then answers that many more
   * values for each output, after the last bar's. Must answer a whole number from 0 to 500. Left
   * out, 0: its values end at the last bar.
   */
  ahead?(params: Readonly<Record<string, number>>): number;
  calculate(input: IndicatorCalculationInput): IndicatorValues | Promise<IndicatorValues>;
}

// ---------------------------------------------------------------------------------------
// Chart Overlays (Plugin API 2.12.0, #164, ADR-0028)
// ---------------------------------------------------------------------------------------

/** What a Chart Overlay's `events` is asked for: one symbol's events. */
export interface ChartOverlayRequest {
  /** Upper-case, as the chart shows it: "AAPL". */
  symbol: string;
}

/**
 * One event a Chart Overlay marks on a chart. It has exactly one of `date` and `time`:
 *
 * - `date`, a trading day as `YYYY-MM-DD` (an earnings date, a trade's date): marked at that day's
 *   bar, at an intraday Bar Interval its first bar (in New York's time), at 1W or 1M the bar
 *   holding the day. A day with no bar of its own (a weekend) is marked at the bar before it.
 * - `time`, a moment in UTC epoch seconds: marked at the bar it falls in.
 *
 * An event before the chart's first loaded bar isn't marked; one still to come is marked past the
 * last bar, at the bars' usual spacing. The chart shows `title` and `details`, as plain text, when
 * the User hovers over or taps its marker; events of one Overlay at the same bar share a marker.
 */
export interface ChartOverlayEvent {
  date?: string;
  time?: number;
  /** One line: "Q3 2026 earnings". At most 200 characters. */
  title: string;
  /** Lines under the title: "EPS 1.52 vs 1.50 forecast". At most 10, of 200 characters each. */
  details?: readonly string[];
  /** One or two characters in its marker in place of the Overlay's own `label`: "B", "S". */
  label?: string;
  /** Its marker's colour (`#rrggbb`) in place of the Overlay's own `color`: green for a buy, say. */
  color?: string;
}

/**
 * A Chart Overlay (Plugin API 2.12.0, #164, ADR-0028): events from a source other than Price Bars,
 * marked on a chart at their time, such as Congress trades, insider buys and sells, or earnings
 * dates. It differs from an Indicator, which is calculated from Price Bars. The chart lists it, to
 * be turned on and off per chart widget, while its Plugin is switched on, and asks the server for
 * a symbol's events when it is on.
 *
 * `id` is lower-case letters, digits and dashes, unique among the Plugin's Chart Overlays; the
 * core knows it as `<plugin id>:<id>`. `events` may be async, say to ask the Plugin's hosted API;
 * it runs for the User whose chart asked (`actingUserId()`), and answers at most 1000 events, in
 * any order. One that throws, or answers anything but a list of events, is an error the chart
 * shows beside the Overlay's name, never a failed chart.
 */
export interface ChartOverlayDefinition {
  id: string;
  /** As the chart's Overlays menu lists it: "Earnings". */
  name: string;
  /** One plain-text line for the menu. */
  description?: string;
  /** One or two characters drawn in its markers, and beside its name in the menu: "E". */
  label: string;
  /** Its markers' colour, and its levels' unless they name their own, `#rrggbb`. */
  color: string;
  /** Its events for a symbol. A Chart Overlay has exactly one of `events` and `levels`. */
  events?(request: ChartOverlayRequest): readonly ChartOverlayEvent[] | Promise<readonly ChartOverlayEvent[]>;
  /**
   * Its price levels for a symbol (Plugin API 2.12.0, #192, ADR-0029), drawn across the price pane
   * in place of event markers, as the core's Options Levels are. It may be async, runs for the User
   * whose chart asked, and one that throws or answers anything but the shape is an error beside the
   * Overlay's name in the menu. A Chart Overlay with `levels` must declare its `parts`.
   */
  levels?(request: ChartOverlayLevelsRequest): ChartOverlayLevels | Promise<ChartOverlayLevels>;
  /**
   * With `levels`: the parts the User can switch on and off, each on to start with, in the
   * order the menu lists them. At least one, at most 20, each `id` lower-case letters, digits and
   * dashes, unique here. Every line, band and histogram names the part it belongs to.
   */
  parts?: readonly ChartOverlayPart[];
  /**
   * With `levels`: the name of the one setting the User picks from the list each answer gives
   * (`ChartOverlayLevels.choices`), such as "Expiry". Left out, the Overlay has no such setting.
   */
  choiceName?: string;
}

/** One part of a Chart Overlay's levels the User can switch on and off: { id: "max-pain", name: "Max pain" }. */
export interface ChartOverlayPart {
  id: string;
  name: string;
}

/** What a Chart Overlay's `levels` is asked for: one symbol's levels, at the setting picked. */
export interface ChartOverlayLevelsRequest {
  /** Upper-case, as the chart shows it: "AAPL". */
  symbol: string;
  /**
   * The value the User picked for the Overlay's `choiceName` setting (an expiry, `2027-01-15`),
   * or none for its default. It may be one an earlier answer listed that is no longer offered
   * (an expiry that has passed): answer for the default then, and say which in `choice`.
   */
  choice?: string;
}

/** A line across the price pane at one price, such as max pain. */
export interface ChartOverlayLine {
  /** The id of the part it belongs to. */
  part: string;
  price: number;
  /** Drawn beside the line: "Max pain 185". At most 200 characters. */
  title: string;
  /** `#rrggbb`, in place of the Overlay's `color`. */
  color?: string;
}

/**
 * A band across the price pane `halfWidth` above and below the last close the chart shows, such as
 * the implied move: it follows the chart's last bar, so it is drawn about the price the User sees.
 */
export interface ChartOverlayBand {
  part: string;
  /** How far the band reaches above and below the last close, a positive price difference. */
  halfWidth: number;
  /** Drawn beside the band: "Implied move ±5.50". At most 200 characters. */
  title: string;
  color?: string;
}

/**
 * A histogram out from the price pane's right edge (#194), as the Volume Profile is drawn, such as
 * open interest by strike: a row at each price, its bars one per series, side by side down the
 * row, each as long as its value against the largest of the histogram's. It follows the price
 * scale, so it stays at its prices as the chart is zoomed.
 */
export interface ChartOverlayHistogram {
  part: string;
  /** Beside the Overlay's name in the legend: "Open interest 2027-01-15". At most 200 characters. */
  title: string;
  /** What each row has a value of, 1 to 4, in the order drawn down a row: [{ name: "Calls", color: "#ffb020" }, ...]. */
  series: readonly ChartOverlayHistogramSeries[];
  /**
   * At most 1,000, each at its own price, with one value per series: zero or more, or null where it
   * isn't known (drawn as no bar, never as none). A row with no value known is better left out.
   */
  rows: readonly ChartOverlayHistogramRow[];
}

/** One series of a histogram: its name, at most 200 characters, and its colour, `#rrggbb`. */
export interface ChartOverlayHistogramSeries {
  name: string;
  color: string;
}

/** One row of a histogram: { price: 185, values: [1200, 860] }. */
export interface ChartOverlayHistogramRow {
  price: number;
  values: readonly (number | null)[];
}

/**
 * A level's past days (#195), drawn as a step line behind the live levels: each day's price held
 * across that day's bars, stepping to the next day's, with a gap for a day that has no point. It
 * switches on and off with its part. Such as the Options Levels' max pain on each day it was
 * snapshotted after the close.
 */
export interface ChartOverlayHistoryLine {
  part: string;
  /** `#rrggbb`, in place of the Overlay's `color`. */
  color?: string;
  /** At most 1,000, each day (YYYY-MM-DD, a New York trading day) once, in any order. */
  points: readonly ChartOverlayHistoryPoint[];
}

/** One day of a history line: { date: "2026-12-29", price: 185 }. */
export interface ChartOverlayHistoryPoint {
  date: string;
  price: number;
}

/**
 * A note on a Chart Overlay's levels: { part: "max-pain", text: "Max pain unavailable: no open interest." }.
 * It shows while its part is on; one about several parts names them all (`part: ["call-wall", "put-wall"]`,
 * #193) and shows once while any of them is on. One naming no part always shows.
 */
export interface ChartOverlayNote {
  part?: string | readonly string[];
  text: string;
}

/** A Chart Overlay's levels for a symbol. */
export interface ChartOverlayLevels {
  /** At most 100. */
  lines: readonly ChartOverlayLine[];
  /** At most 20. */
  bands?: readonly ChartOverlayBand[];
  /** At most 5 (#194). */
  histograms?: readonly ChartOverlayHistogram[];
  /** At most 20 (#195): past days, drawn as step lines behind the lines and bands. */
  history?: readonly ChartOverlayHistoryLine[];
  /** With `choiceName`: the values the User can pick for this symbol, at most 200, and the one answered for. */
  choices?: readonly string[];
  choice?: string;
  /**
   * Where the levels came from, as an option chain names its source: `plugin:<id>` for a Plugin's
   * Market Data Source, `nasdaq` or `yahoo` for a free fallback. The chart labels the levels with it.
   */
  source?: string;
  /** Whether what they were worked out from lags the market. Only `false` is labelled real-time. */
  delayed?: boolean;
  /**
   * Plain-text notes, such as why a part has nothing to draw ("Max pain unavailable: no open
   * interest"), each naming the part it is about, or the parts (#193), shown only while it, or one
   * of them, is on, or none for one about the whole Overlay. At most 10, of 200 characters each.
   */
  notes?: readonly ChartOverlayNote[];
}

// ---------------------------------------------------------------------------------------
// Brokers (Plugin API 1.2.0, ADR-0011)
// ---------------------------------------------------------------------------------------

/** An instrument type a Broker can hold and trade (Plugin API 1.2.0). Later minor versions may add some. */
export type BrokerInstrumentType = "EQUITY" | "OPTION";

/** An order type a Broker can take (Plugin API 1.2.0). */
export type BrokerOrderType = "market" | "limit" | "stop" | "stop_limit";

/** How long an order stays working (Plugin API 1.2.0): the trading day, or until cancelled. */
export type BrokerTimeInForce = "day" | "gtc";

/**
 * A Market Session an order may work in (Plugin API 1.4.0, ADR-0013): NYSE Arca's names
 * (ADR-0012), `overnight` 21:00-04:00, `early` 04:00-09:30, `core` 09:30-16:00 and `late`
 * 16:00-20:00 ET. A Broker's own hours may be narrower (tastytrade's `early` session opens at 07:00);
 * the contract doesn't carry them, and the Broker's Order Preview says what it accepts.
 */
export type BrokerSession = "overnight" | "early" | "core" | "late";

/**
 * Which of a Broker's environments an account lives in (the Order Environment, ADR-0011):
 * `sandbox` is paper trading against simulated fills, `production` is real money.
 */
export type OrderEnvironment = "sandbox" | "production";

/**
 * What a Broker can carry (Plugin API 1.2.0). The core refuses an order outside these before
 * sending it, so a Broker is never asked for something it declared it can't do.
 */
export interface BrokerLimits {
  /** The most Legs one order may have: a whole number from 1 to `BROKER_MAX_LEGS` (4). */
  maxLegs: number;
  /** At least one of `BROKER_INSTRUMENT_TYPES`. */
  instrumentTypes: readonly BrokerInstrumentType[];
  /**
   * Some of `BROKER_ORDER_TYPES`. Empty (Plugin API 2.9.0, #125) for a Broker that takes no orders:
   * the core refuses every one, and the order ticket doesn't offer its Linked Portfolios.
   */
  orderTypes: readonly BrokerOrderType[];
  /** At least one of `BROKER_TIME_IN_FORCE`. */
  timeInForce: readonly BrokerTimeInForce[];
  /**
   * Optional (Plugin API 1.4.0, ADR-0013): the exact session sets an order may name, each a set
   * of `BROKER_SESSIONS`, one of them `["core"]`, e.g.
   * `[["core"], ["early", "core", "late"], ["overnight", "early", "core", "late"]]`. Left out,
   * `[["core"]]`: the core refuses this Broker any order whose sessions go beyond `core`. The core
   * also refuses one that isn't a single-leg EQUITY limit order. Which symbols may trade in a
   * session is the Broker's to say, in its Order Preview.
   */
  sessions?: readonly (readonly BrokerSession[])[];
  /**
   * Optional (Plugin API 2.11.0, #130): `false` for a Broker that can't replace a working order.
   * The core then refuses every replacement before the Broker sees it, and the open orders don't
   * offer one. `replaceOrder` is still required, and should throw.
   */
  replace?: boolean;
}

/**
 * What kind of real-world account a Portfolio is (its Account Type, Plugin API 2.5.0, ADR-0019):
 * a taxable brokerage, a Traditional IRA, a Roth IRA, a 401(k), a Roth 401(k), an HSA, a 529
 * plan, or other.
 */
export type AccountType = "taxable" | "traditional_ira" | "roth_ira" | "401k" | "roth_401k" | "hsa" | "529" | "other";

/** One account at a Broker (Plugin API 1.2.0). Linking one makes a Linked Portfolio. */
export interface BrokerAccount {
  /**
   * The Broker's own id for the account, stable across restarts. What a Linked Portfolio stores,
   * and what every other method is called with. It must be unique across all of the Broker's
   * environments: a Broker that serves both `sandbox` and `production` lists both environments'
   * accounts, and routes each call by the account id alone (prefixing ids, e.g. "sandbox:5WT01",
   * if its own ids could collide).
   */
  id: string;
  /** A label for the account picker, e.g. "Individual margin" or "Roth IRA". */
  name: string;
  /** The Order Environment the account is in. Left out, it is taken as `sandbox`. */
  environment?: OrderEnvironment;
  /**
   * Optional (Plugin API 2.5.0, ADR-0019): the account's Account Type, one of `ACCOUNT_TYPES`,
   * for a Broker that knows it. Linking the account makes it the Linked Portfolio's type, which
   * the user can still change. Left out, or not one of `ACCOUNT_TYPES`, the link picker guesses
   * one from `name` ("Roth IRA" is `roth_ira`, "IRA" `traditional_ira`, else `taxable`, ...) for
   * the user to confirm.
   */
  accountType?: AccountType;
}

/** An account's balances as its Broker reports them (Plugin API 1.2.0). The Broker's numbers are the truth. */
export interface BrokerBalances {
  /** Cash, in `currency`. */
  cash: number;
  buyingPower?: number | null;
  /** The account's whole value: cash plus positions at market. */
  netLiquidation?: number | null;
  /** ISO 4217 code; left out, USD. */
  currency?: string | null;
}

/**
 * One position as its Broker reports it (Plugin API 1.2.0). A Linked Portfolio shows these
 * instead of working Positions out from its Transactions. An OPTION position has `optionType`,
 * `strike` and `expiration` (YYYY-MM-DD) set.
 */
export interface BrokerPosition {
  symbol: string;
  instrumentType: BrokerInstrumentType;
  optionType?: "CALL" | "PUT" | null;
  strike?: number | null;
  expiration?: string | null;
  /** Shares or contracts, negative for a short position. */
  quantity: number;
  /** The Broker's average open price per share or contract (not multiplied). */
  averagePrice?: number | null;
  /** The contract multiplier; left out, 100 for an OPTION and 1 otherwise. */
  multiplier?: number | null;
  /** Realized profit or loss the Broker reports for the position, if it does. */
  realizedPnl?: number | null;
  /**
   * Optional (an additive 1.2.0 field, eodgooch/OpenTerminal#206): the Broker's current mark per share or contract
   * (not multiplied), if it reports one. The Portfolio widget values the position at a live
   * quote first and falls back to this mark, then to `averagePrice`.
   */
  markPrice?: number | null;
}

/** One Leg of an order (Plugin API 1.2.0). An OPTION Leg has `optionType`, `strike` and `expiration` set. */
export interface BrokerOrderLeg {
  instrumentType: BrokerInstrumentType;
  symbol: string;
  optionType?: "CALL" | "PUT" | null;
  strike?: number | null;
  expiration?: string | null;
  side: "BUY" | "SELL";
  /** Shares or contracts, more than 0. */
  quantity: number;
  /** Whether the Leg opens or closes a position, for a Broker that needs to know. */
  positionEffect?: "open" | "close" | null;
}

/**
 * An order as the core sends it to a Broker (Plugin API 1.2.0): 1 to `maxLegs` Legs. The core
 * checks it against the Broker's `limits` first. For a multi-leg options order, `limitPrice`
 * is the net price and `priceEffect` says whether it is a debit or a credit.
 */
export interface BrokerOrderRequest {
  /**
   * The Client Order ID the core gave the order. A Broker must treat a repeat of an id it has
   * already seen as the same order, never a second one, so a timed-out send can be retried.
   */
  clientOrderId: string;
  legs: BrokerOrderLeg[];
  type: BrokerOrderType;
  timeInForce: BrokerTimeInForce;
  /** Required for `limit` and `stop_limit`. */
  limitPrice?: number | null;
  /** Required for `stop` and `stop_limit`. */
  stopPrice?: number | null;
  priceEffect?: "debit" | "credit" | null;
  /**
   * Optional (Plugin API 1.4.0, ADR-0013): the Market Sessions the order works in, an exact set
   * the Broker declared in `limits.sessions`, in `BROKER_SESSIONS` order. Left out, `core` only.
   * The core sends it only when it goes beyond `core`, and then only for a single-leg EQUITY
   * limit order.
   */
  sessions?: BrokerSession[];
}

/** A Broker's estimate of an order before it is sent: the Order Preview (Plugin API 1.2.0). */
export interface BrokerOrderPreview {
  /** How much buying power the order uses (negative) or frees (positive), if the Broker says. */
  buyingPowerEffect?: number | null;
  /** The Broker's estimated fees, if it says. */
  fees?: number | null;
  /**
   * The Broker's warnings, shown to the user before the order is sent. Any warning stops the
   * order until a person has read and acknowledged it (Plugin API 2.1.0, #26), since some mean
   * the order would be refused if sent; a Plugin's order with warnings is never sent. Report
   * every warning the Broker gives, and none when it gives none.
   */
  warnings: string[];
  /**
   * Optional (Plugin API 2.11.0, #130): what the user should know before sending the order that is
   * no reason to stop it, e.g. that they will have to approve it at the Broker. Shown with the
   * preview; it needs no acknowledgement.
   */
  notes?: string[];
}

/**
 * Where an order stands at its Broker (Plugin API 1.2.0). `awaiting_approval` (Plugin API 2.11.0,
 * #130) is an order the Broker holds until the user approves it there: it isn't placed, can't
 * fill, and may never be placed. `pending`, by contrast, is an order the Broker has taken.
 */
export type BrokerOrderStatus = "awaiting_approval" | "pending" | "open" | "partially_filled" | "filled" | "cancelled" | "rejected" | "expired";

/** Where the user approves an order that is `awaiting_approval` (Plugin API 2.11.0, #130). */
export interface BrokerOrderApproval {
  /** Where, to follow "approve it in", e.g. "the Robinhood app". */
  where: string;
  /** An `https:` page that opens it, if there is one. */
  url?: string | null;
  /** When it lapses if they don't, ISO 8601, if the Broker says. */
  expiresAt?: string | null;
}

/** An order as its Broker reports it (Plugin API 1.2.0). */
export interface BrokerOrder {
  /** The Broker's own id for the order. */
  id: string;
  /** The Client Order ID the core sent it with. */
  clientOrderId: string;
  status: BrokerOrderStatus;
  legs: BrokerOrderLeg[];
  type: BrokerOrderType;
  timeInForce: BrokerTimeInForce;
  limitPrice?: number | null;
  stopPrice?: number | null;
  priceEffect?: "debit" | "credit" | null;
  /** Optional (Plugin API 1.4.0, ADR-0013): the Market Sessions it works in. Left out, `core` only. */
  sessions?: BrokerSession[];
  /** When the Broker took the order, ISO 8601, or `""` when the Broker's answer didn't say. */
  submittedAt: string;
  /** Why the Broker rejected it, when `status` is `rejected`, or why it was cancelled or expired, if it says. */
  rejectReason?: string | null;
  /** Optional (Plugin API 2.11.0, #130): with `awaiting_approval`, where the user approves it. */
  approval?: BrokerOrderApproval | null;
  /**
   * Optional (Plugin API 2.11.0, #130): the `id` this order had while it was `awaiting_approval`,
   * when the Broker gave it a new one once approved. The core then knows it for the order it sent.
   * A Broker that can't tell an approved order from any other may give the id it would have had:
   * the core ignores one that isn't an order it knows to be waiting.
   */
  approvalId?: string | null;
}

/**
 * One fill as its Broker reports it (Plugin API 1.2.0): it becomes one imported Transaction in
 * the Linked Portfolio. Fills of one multi-leg order share an `orderId`, which the core turns
 * into a shared `spread_id`.
 */
export interface BrokerFill {
  /** The Broker's own id for the fill, stable, so a fill is imported once. */
  id: string;
  orderId?: string | null;
  symbol: string;
  instrumentType: BrokerInstrumentType;
  optionType?: "CALL" | "PUT" | null;
  strike?: number | null;
  expiration?: string | null;
  side: "BUY" | "SELL";
  quantity: number;
  /** Per share or contract, not multiplied. */
  price: number;
  /** ISO 8601. */
  executedAt: string;
  /** The fees the Broker charged for the fill, if it says. */
  fees?: number | null;
  /** Optional (Plugin API 2.11.0, #130): its order's `BrokerOrder.approvalId`. */
  approvalId?: string | null;
}

/** Which fills the core asks a Broker for (Plugin API 1.2.0): executed at `since` <= time < `until`, ISO 8601. */
export interface BrokerFillsRequest {
  since?: string;
  until?: string;
}

/** Stops a Broker's stream of live fills for one account (see `Broker.subscribeFills`). */
export type BrokerUnsubscribe = () => void;

/**
 * A Broker (Plugin API 1.2.0, ADR-0011): accounts, balances, positions, orders and fills, behind
 * a broker-neutral contract. The core's own UI and every other Plugin reach it only through
 * the core, which keeps order safety (Order Preview, Client Order ID, the Trading Switch) in
 * one place. Every method takes the Broker's own account id. A method that throws is a failed
 * call; the core never resends an order except with the same Client Order ID.
 *
 * Every method below is required except `subscribeFills`. Later 1.x versions add only optional
 * methods and fields, so a Broker built for 1.2.0 keeps loading.
 */
export interface Broker {
  /** The Broker's name in the account picker, e.g. "tastytrade" or "Paper broker". */
  name: string;
  /** What it can carry; see `BrokerLimits`. */
  limits: BrokerLimits;
  /** The accounts the user's login can reach. */
  accounts(): Promise<BrokerAccount[]>;
  balances(accountId: string): Promise<BrokerBalances>;
  positions(accountId: string): Promise<BrokerPosition[]>;
  /** The account's fills in the requested range, oldest first. */
  fills(accountId: string, request: BrokerFillsRequest): Promise<BrokerFill[]>;
  /** The account's working orders (pending, open or partially filled), and those awaiting the user's approval. */
  orders(accountId: string): Promise<BrokerOrder[]>;
  /** The Order Preview for an order, without sending it. */
  previewOrder(accountId: string, order: BrokerOrderRequest): Promise<BrokerOrderPreview>;
  /** Sends an order. A repeated `clientOrderId` answers the order already placed with it. */
  placeOrder(accountId: string, order: BrokerOrderRequest): Promise<BrokerOrder>;
  /**
   * Replaces a working order with `order`, which carries its own new Client Order ID. As with
   * `placeOrder`, a repeated `clientOrderId` answers the replacement already made with it, so
   * the core can retry a replace whose answer was lost.
   */
  replaceOrder(accountId: string, orderId: string, order: BrokerOrderRequest): Promise<BrokerOrder>;
  /** Cancels a working order; answers the order as it stands afterwards. */
  cancelOrder(accountId: string, orderId: string): Promise<BrokerOrder>;
  /**
   * Optional: the account's new fills as they happen, from the Broker's update stream. The core
   * calls `onFill` once per fill (a repeat is harmless: fills are imported by `id`) and calls
   * the returned function to stop. Without it, the core asks `fills` every so often instead.
   * Either way, the core also asks `fills` at start-up for the fills it missed while it was down.
   */
  subscribeFills?(accountId: string, onFill: (fill: BrokerFill) => void): BrokerUnsubscribe;
}

// ---------------------------------------------------------------------------------------
// Trading through the core (Plugin API 1.2.0, ADR-0011, Trade Grants, eodgooch/OpenTerminal#203)
// ---------------------------------------------------------------------------------------

/** An order as a Plugin asks for it: a `BrokerOrderRequest` before the core gives it its Client Order ID. */
export type PluginOrderDraft = Omit<BrokerOrderRequest, "clientOrderId">;

/**
 * Why the core refused a Plugin's trading call, or why it failed (Plugin API 1.2.0):
 * - `no_trade_grant`: the User whose Portfolio it is hasn't given the plugin a Trade Grant (or
 *   revoked it), no User has (for `linkedPortfolios`), or the plugin hasn't finished loading;
 * - `plugin_off`: the plugin is switched off;
 * - `trading_off`: the Trading Switch of the User whose Portfolio it is is off;
 * - `not_linked`: the Portfolio isn't a Linked Portfolio;
 * - `broker_unavailable`: the Linked Portfolio's Broker can't be reached (its plugin is off);
 * - `invalid` / `outside_limits`: the order isn't well formed, or the Broker can't carry it;
 * - `no_preview` / `stale_preview` / `changed_since_preview`: an order is sent only within 2
 *   minutes of an Order Preview of exactly that order, under its Client Order ID;
 * - `preview_warnings`: the order's Order Preview has warnings, and only a person who has read
 *   them can send it, never a plugin (Plugin API 2.1.0, #26);
 * - `already_placed` / `resend_expired`: that Client Order ID can't be sent again;
 * - `broker_failed`: the Broker didn't answer, or failed.
 * Later minor versions may add reasons.
 */
export type PluginTradingRefusalReason =
  | "no_trade_grant"
  | "plugin_off"
  | "trading_off"
  | "not_linked"
  | "broker_unavailable"
  | "invalid"
  | "outside_limits"
  | "no_preview"
  | "stale_preview"
  | "changed_since_preview"
  | "preview_warnings"
  | "already_placed"
  | "resend_expired"
  | "broker_failed";

/** A trading call the core refused, or that failed. The trading API never throws for these. */
export interface PluginTradingRefusal {
  ok: false;
  reason: PluginTradingRefusalReason;
  /** One line saying why, for the plugin's own log or UI. */
  error: string;
}

/** Who placed an order through the core: the user, a confirmed Pending Order or a Plugin (by id). */
export type PluginOrderCause =
  | { kind: "user" }
  | { kind: "pending_order"; pendingOrderId: number }
  | { kind: "plugin"; pluginId: string };

/** A Linked Portfolio a Plugin can trade against (Plugin API 1.2.0). */
export interface PluginLinkedPortfolio {
  /** The Portfolio's id, which every other trading call takes. */
  id: number;
  name: string;
  /** The id of the plugin whose Broker it is linked to. */
  brokerId: string;
  accountId: string;
  accountName: string;
  /** Where its orders go: `sandbox` (paper) or `production` (real money). */
  environment: OrderEnvironment;
  /** Whether its Broker can be reached now; while it can't, it takes no orders. */
  brokerAvailable: boolean;
}

/** An Order Preview, or why there is none (Plugin API 1.2.0). */
export type PluginTradingPreviewResult =
  | {
      ok: true;
      /** The Client Order ID to place (or replace) the order under, within 2 minutes. */
      clientOrderId: string;
      environment: OrderEnvironment;
      preview: BrokerOrderPreview;
      /** Until when the order may first be sent on this preview, ISO 8601. */
      expiresAt: string;
    }
  | PluginTradingRefusal;

/** An order as its Broker answered a place, replace or cancel, or why there is none (Plugin API 1.2.0). */
export type PluginTradingOrderResult = { ok: true; environment: OrderEnvironment; order: BrokerOrder } | PluginTradingRefusal;

/** A Linked Portfolio's working orders, or why they couldn't be read (Plugin API 1.2.0). */
export type PluginOpenOrdersResult =
  | { ok: true; environment: OrderEnvironment; orders: Array<BrokerOrder & { placedBy: PluginOrderCause | null }> }
  | PluginTradingRefusal;

/**
 * The core's trading API for a plugin that declared it trades (Plugin API 1.2.0, ADR-0011, eodgooch/OpenTerminal#203).
 * A plugin never gets a Broker itself: every call goes through the core's order path, as the
 * user's own orders do (the Trading Switch, the Broker's availability and limits, an Order
 * Preview and its Client Order ID, a retried send), and every order event is an Audit Log Entry
 * naming the plugin's id as its cause. Every call is checked first against whether the plugin
 * is switched on and holds a Trade Grant, read fresh each time, so a grant revoked on the
 * Plugins page takes effect on the very next call. A Trade Grant and the Trading Switch are each
 * User's own (#63): a call on a Portfolio is let in only with a grant from the User whose
 * Portfolio it is, under that User's Trading Switch. A refusal resolves; it never throws.
 */
export interface PluginTradingApi {
  /** The Linked Portfolios there are to trade against: those of every User who has given the
   * plugin a Trade Grant (#63). */
  linkedPortfolios(): Promise<{ ok: true; portfolios: PluginLinkedPortfolio[] } | PluginTradingRefusal>;
  /** A Linked Portfolio's working orders as its Broker reports them, each with who placed it through the core. */
  openOrders(portfolioId: number): Promise<PluginOpenOrdersResult>;
  /**
   * The Broker's Order Preview of an order, which gives it its Client Order ID. With `replaces`
   * (the Broker's id of a working order), it previews a replacement only `replaceOrder` sends.
   */
  previewOrder(request: { portfolioId: number; order: PluginOrderDraft; replaces?: string }): Promise<PluginTradingPreviewResult>;
  /**
   * Sends exactly the order previewed under `clientOrderId`, within 2 minutes of its preview.
   * Refused with `preview_warnings` when that preview has warnings (2.1.0): only a person sends those.
   */
  placeOrder(request: { portfolioId: number; clientOrderId: string; order: PluginOrderDraft }): Promise<PluginTradingOrderResult>;
  /** Replaces the working order `orderId` with the replacement previewed for it under `clientOrderId`. */
  replaceOrder(request: {
    portfolioId: number;
    orderId: string;
    clientOrderId: string;
    order: PluginOrderDraft;
  }): Promise<PluginTradingOrderResult>;
  /** Cancels the working order `orderId`. Sent once. */
  cancelOrder(request: { portfolioId: number; orderId: string }): Promise<PluginTradingOrderResult>;
}

export interface ServerPluginApi {
  /** The plugin's id from its package.json manifest. */
  readonly pluginId: string;
  /** Where the plugin's router is mounted on the API server, e.g. "/api/plugins/example". */
  readonly routePrefix: string;
  /** Adds an AI tool after the built-ins. A name that's already taken fails the plugin. */
  registerAiTool(tool: PluginAiTool): void;
  /**
   * Mounts the plugin's router at `routePrefix`, behind the same API-key check as the
   * core's other non-public routes. At most one router per plugin.
   */
  registerRouter(router: PluginRouter): void;
  /**
   * Builds a `HostedApiClient` for calling this plugin's hosted API at `baseUrl` (ADR-0008,
   * eodgooch/OpenTerminal#146). See `HostedApiClient` above for what it does and doesn't do. A paid plugin may
   * pass a `statusPath` (Plugin API 1.1.0) for the Plugins page to show and check its
   * status; call it while the entry runs. A second `statusPath` fails the plugin.
   */
  hostedApiClient(baseUrl: string, options?: HostedApiClientOptions): HostedApiClient;
  /**
   * Declares a Plugin Setting (Plugin API 1.1.0). Call it while the entry runs, before it
   * returns. A bad definition, a repeated key or the reserved key `enabled` fails the plugin.
   */
  registerSetting(setting: PluginSettingDefinition): void;
  /**
   * The current value of one of this plugin's declared Settings, read fresh on every call
   * (env, else stored, else default), so a change in Settings applies with no restart.
   * Always a string: a `boolean` is "true" or "false", a `select` one of its option values.
   * Undefined when nothing is set and there is no default. Throws for an undeclared key.
   *
   * A `perUser` Setting (Plugin API 2.6.0, #65) is the value of the User the core is calling the
   * plugin for (see `actingUserId`), or of the User `options` names; with neither, its default.
   */
  getSetting(key: string, options?: PluginSettingReadOptions): string | undefined;
  /**
   * Saves one of this plugin's `managed` Settings (Plugin API 2.8.0, #124), or clears it with "".
   * The next `getSetting` reads it. A `perUser` one is saved for the User the core is calling the
   * plugin for, or the one `options` names (`{ server: true }` is the first Admin), as `getSetting`
   * reads it. Throws for a Setting that isn't declared `managed`, a per-user one with no User, a
   * value its type can't have, or one set by environment, which a stored value couldn't change; the
   * message never holds the value. A core older than 2.8.0 has no such method.
   */
  setSetting(key: string, value: string, options?: PluginSettingReadOptions): void;
  /**
   * The id of the User the core is calling the plugin for right now (Plugin API 2.6.0, #65): it
   * calls a Broker's methods for the User whose account it is, a connection check for the User
   * who pressed Check, an AI tool for the User whose chat it is, and a router for the User who
   * made the request. The id stays with the work those calls start (their promises and timers).
   * Undefined outside any of them, such as in a Market Data Source, which is the server's. Keep
   * each User's own state (a session, a token) apart by it. A core older than 2.6.0 has no such
   * method: call it as `api.actingUserId?.()`.
   */
  actingUserId(): number | undefined;
  /**
   * Registers this plugin's Market Data Source (Plugin API 1.2.0, ADR-0011). Call it while the
   * entry runs. At most one per plugin; when several plugins serve the same kind, the order of
   * the `plugins` config decides which is asked first. A source that names no kind, names a
   * kind the core doesn't route (see `MARKET_DATA_KINDS`) or gives a kind something other
   * than a function fails the plugin.
   */
  registerMarketDataSource(source: MarketDataSource): void;
  /**
   * Registers this plugin's Broker (Plugin API 1.2.0, ADR-0011), under the plugin's id. Call it
   * while the entry runs. At most one per plugin. A Broker missing one of the contract's
   * methods, or with `limits` outside `BROKER_MAX_LEGS`, `BROKER_INSTRUMENT_TYPES`,
   * `BROKER_ORDER_TYPES`, `BROKER_TIME_IN_FORCE` or (Plugin API 1.4.0) `BROKER_SESSIONS`, fails
   * the plugin. While the plugin is switched off, the core doesn't call its Broker.
   */
  registerBroker(broker: Broker): void;
  /**
   * Declares that this plugin trades (Plugin API 1.2.0, ADR-0011, eodgooch/OpenTerminal#203) and returns its trading
   * API (see `PluginTradingApi`). Call it while the entry runs; keep the API and use it at any
   * time after. Declaring is what puts a Trade Grant switch beside the plugin on the
   * Plugins page; the grant is off until the user turns it on, and is separate from switching the
   * plugin on. Until then every trading call is refused with `no_trade_grant`. At most once per
   * plugin.
   */
  declareTrading(): PluginTradingApi;
  /**
   * Registers this plugin's connection check (Plugin API 1.2.0, eodgooch/OpenTerminal#204; see `PluginConnectionCheck`).
   * Call it while the entry runs. At most one per plugin. The Plugins page then shows the
   * plugin's connection (not checked yet, connected, or failed, with the check's message and when
   * it ran) and a Check button that runs it. The core keeps only the last answer, in memory.
   * The check must be read-only, since the core also runs it unasked (see `PluginConnectionCheck`).
   *
   * A plugin with a `perUser` Setting (Plugin API 2.6.0, #65) is checked with each User's own:
   * any User may press Check, in the plugin's own row of their Settings board, and the check
   * runs for them (see
   * `actingUserId`), its answer theirs alone. A report (below) made while the core calls the
   * plugin for a User is likewise that User's, unless it names another; one made outside any
   * User's call that names nobody is the server's, which no User is shown, since it wasn't made
   * with their credentials.
   */
  registerConnectionCheck(check: PluginConnectionCheck): void;
  /**
   * Reports this plugin's connection by itself (Plugin API 2.2.0, #33), say the moment it finds
   * its credentials refused or locks itself, so the Plugins page shows it within a few seconds
   * without anyone pressing Check. Takes the same `{ ok, message }` a connection check answers.
   * The report replaces the check's last answer, with the time it was reported, and is kept in
   * memory only; the next Check overwrites it in turn (a report made while a Check runs stays,
   * being newer than that Check's answer). Call it at any time after the entry has
   * returned (and only from a plugin that registered a connection check); it never throws. It is
   * ignored while the plugin is switched off, before the plugin has loaded, and from a plugin
   * with no connection check. A malformed report (no `ok` boolean, or `ok: false` with no
   * message) is ignored, and logged once. With `options` (Plugin API 2.10.0, #127), it is the
   * connection of the User they name, as in `getSetting`: `{ server: true }` for the first Admin,
   * whose credentials a Market Data Source uses. They mean nothing for a plugin with no `perUser`
   * Setting.
   */
  reportConnectionStatus(status: PluginConnectionCheckResult, options?: PluginSettingReadOptions): void;
  /**
   * Declares this plugin's setup steps (Plugin API 2.4.0, #42; see `PluginSetupStep`): a short
   * numbered checklist the Plugins page shows at the top of the plugin's pane, switched on or
   * off, ticking each step off by itself from saved values. Call it while the entry runs, at
   * most once; the steps may name Settings registered before or after the call. The loader fails
   * the plugin on a second call, a step with both `settings` and `connected`, a `settings` key
   * the plugin didn't register, `connected` without a connection check, a `url` that isn't an
   * `https:` URL, a malformed `action` or one with no router to take it, or empty `text`. A core older than 2.4.0 has no such method, so call it as
   * `api.registerSetupSteps?.(steps)` to still load there.
   */
  registerSetupSteps(steps: readonly PluginSetupStep[]): void;
  /**
   * Asks to be told when an Admin deletes a User (Plugin API 2.7.0, ADR-0021, #67), with their id,
   * once their data and per-user Settings are gone: close and forget whatever the plugin keeps for
   * them (a session, its timers and sockets). Call it while the entry runs. A core older than 2.7.0
   * has no such method: call it as `api.onUserRemoved?.(listener)`.
   */
  onUserRemoved(listener: (userId: number) => void): void;
  /**
   * The absolute path of this plugin's own Plugin data directory (Plugin API 2.12.0, #150),
   * `DATA_DIR/plugins/<plugin id>`, where it keeps files between restarts: its own files or a
   * SQLite database of its own. The first call makes the directory, with its parents; later calls
   * return the same path. A plugin that never calls it gets no directory. The path comes from the
   * plugin's own id, so a plugin sees only its own.
   *
   * It is per Plugin, not per User (ADR-0021): a plugin that keeps a User's own data there keeps
   * each User's apart itself, for example by `actingUserId()`. The core never deletes or clears
   * it: it lasts through restarts, upgrades of the core or the plugin, switching the plugin off and
   * on, and removing it from the `plugins` config. Backing up DATA_DIR backs it up.
   */
  dataDir(): string;
  /**
   * Registers one of this plugin's Indicators (Plugin API 2.12.0, #162, ADR-0028; see
   * `IndicatorDefinition`). Call it while the entry runs, once for each. The core's own Indicators
   * are registered the same way. A definition that isn't the shape, or an `id` the plugin already
   * registered, fails the plugin, with one log line saying why. While the plugin is switched off
   * the dialog doesn't list its Indicators and the core doesn't calculate them.
   */
  registerIndicator(definition: IndicatorDefinition): void;
  /**
   * Registers one of this plugin's Chart Overlays (Plugin API 2.12.0, #164, ADR-0028; see
   * `ChartOverlayDefinition`). Call it while the entry runs, once for each. The core's own (earnings,
   * insider and Congress trades) are registered the same way. A definition that isn't the shape, or
   * an `id` the plugin already registered, fails the plugin, with one log line saying why. While
   * the plugin is switched off the chart doesn't list its Overlays or mark their events.
   */
  registerChartOverlay(definition: ChartOverlayDefinition): void;
}

/** The default export of a plugin's "./server" entry. Called once at API server start-up. */
export type ServerPluginEntry = (api: ServerPluginApi) => void | Promise<void>;

// ---------------------------------------------------------------------------------------
// Web entry
// ---------------------------------------------------------------------------------------

/** The persisted widget instance a widget component is rendered with. */
export interface PluginWidgetInstance {
  id: string;
  type: string;
  symbol?: string;
  /** True when the widget follows the globally active symbol. */
  linked: boolean;
}

/** Same shape as the core's own widget definitions; see web/lib/widgetRegistry.ts. */
export interface PluginWidgetDefinition {
  /** Stored in persisted workspaces, so never rename one. Must be unique across all widgets. */
  type: string;
  /** Panel title bar text. */
  title: string;
  /** Add-widget menu text. */
  menuLabel: string;
  component: ComponentType<{ widget: PluginWidgetInstance }>;
  /** Shows the ticker tag and the link-to-active-symbol toggle in the title bar. */
  symbolAware: boolean;
  /** Grid size (12 columns, 30px rows) a freshly added widget starts at. */
  defaultSize: { w: number; h: number };
  /** Key that adds this widget together with Alt. */
  shortcut?: string;
}

/**
 * A step a web entry adds to the Tour with `registerTourStep` (Plugin API 1.1.0, ADR-0010).
 * Plugin steps run after the built-in AI chat step and before the closing TopBar step, in
 * the order plugins and their steps were registered. A switched-off plugin's steps are skipped.
 */
export interface PluginTourStep {
  /** Unique within the plugin. */
  id: string;
  /** A `data-tour="…"` id inside one of the plugin's own widgets, which the step points at.
   * When it isn't on screen, the step shows as a centered card; if the plugin has exactly one
   * widget, that card offers **Add it now**, which adds the widget and then points at it. */
  target: string;
  title: string;
  body: string;
}

/**
 * What a plugin's page component is rendered with (Plugin API 2.12.0, ADR-0027). The page owns
 * every URL under `/p/<plugin id>`; `to` below is a path within it, such as `""` (the page's
 * root), `"/topic/risk"` or `"/topic/risk?sort=new"`, which the core puts under that prefix.
 */
export interface PluginPageProps {
  /** The path below `/p/<plugin id>`, split at `/` and decoded: `[]` at the page's root,
   * `["topic", "risk"]` at `/p/<plugin id>/topic/risk`. */
  path: readonly string[];
  /** The URL's query. A copy, so changing it changes nothing: move with `navigate` or `Link`. */
  query: URLSearchParams;
  /** The full URL of one of the page's own views, for an `<a href>`, a copied link or `navigate`. */
  href(to: string): string;
  /** Moves to one of the page's own views without reloading. The back button returns to the view
   * before, unless `replace` is set, which replaces the current entry in the history instead. */
  navigate(to: string, options?: { replace?: boolean }): void;
  /** A link to one of the page's own views. It moves without reloading, and opens in a new tab
   * like any link. Its other props are an `<a>`'s. */
  Link: ComponentType<{ to: string; children?: ReactNode; className?: string; title?: string }>;
}

/** A page a web entry adds with `registerPage` (Plugin API 2.12.0, ADR-0027). */
export interface PluginPageDefinition {
  /** Its TopBar tab's and Command Palette command's text, e.g. "Congressional Data". */
  label: string;
  component: ComponentType<PluginPageProps>;
}

/**
 * One daily Price Bar `dailyPriceBars` answers with (Plugin API 2.12.0, #147): `time` is the UTC
 * midnight of its trading day in epoch seconds. Prices are split-adjusted: every bar of a series
 * is on the scale of the latest one.
 */
export interface DailyPriceBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/** What `dailyPriceBars` is asked for (Plugin API 2.12.0, #147). */
export interface DailyPriceBarsOptions {
  /** The first day: a date (`"2016-03-15"`) or UTC epoch seconds. Left out, the symbol's whole history. */
  from?: string | number;
}

/**
 * `dailyPriceBars`'s answer (Plugin API 2.12.0, #147). It never rejects:
 * - `ok`: the bars, oldest first (empty if none fall on or after `from`), with when they were
 *   last fetched from a provider (`asOf`, epoch ms) and whether they are older than usual
 *   because a refresh failed and stored bars were served (`stale`).
 * - `no_price_data`: the symbol has no Price Bars at all, such as a symbol that doesn't exist.
 *   Asking again soon gives the same answer.
 * - `unavailable`: the providers failed and nothing is stored, or the request didn't reach the
 *   core; `message` says which. Worth asking again later.
 */
export type DailyPriceBarsResult =
  | { status: "ok"; symbol: string; bars: DailyPriceBar[]; asOf: number | null; stale: boolean }
  | { status: "no_price_data"; symbol: string }
  | { status: "unavailable"; symbol: string; message: string };

export interface WebPluginApi {
  /** The plugin's id from its package.json manifest. */
  readonly pluginId: string;
  /**
   * The browser-side URL of one of the plugin's own server routes, e.g.
   * routePath("/proverb") === "/api/plugins/example/proverb". The web app proxies it to the
   * API server with the API key attached, like every other /api call.
   */
  routePath(path: string): string;
  /** Adds a widget after the built-ins. A type that's already taken fails the plugin. */
  registerWidget(def: PluginWidgetDefinition): void;
  /**
   * Adds a step to the Tour (Plugin API 1.1.0). The plugin must register a widget of its
   * own for the step to point into. A missing field or a repeated id fails the plugin.
   * Enabling a plugin doesn't start the Tour; the TopBar's ? shows a dot for new steps.
   */
  registerTourStep(step: PluginTourStep): void;
  /**
   * Adds the plugin's page (Plugin API 2.12.0, ADR-0027), served at `/p/<plugin id>` and every path
   * below it, after the built-in pages in the TopBar and the Command Palette. A plugin has at most
   * one page: a second call, an empty label or a missing component fails the plugin. While the
   * plugin is switched off, its tab and command are gone and its URL says the plugin is off. An
   * older core has none, so call it as `api.registerPage?.(...)`.
   */
  registerPage(def: PluginPageDefinition): void;
  /**
   * A symbol's daily Price Bars (Plugin API 2.12.0, #147): its whole history, or from
   * `options.from` on, one bar per trading day, never aggregated into weeks or months as the
   * 5Y and MAX Chart Windows are. Read from the core's durable Price Bar store, filled once
   * from the providers the first time a symbol's history is asked for. Calls are queued and
   * sent a few at a time, so asking for many symbols at once is fine: they arrive in turn,
   * without crowding out the quotes on screen. A crypto symbol has only its last year. Never
   * rejects; see DailyPriceBarsResult. An
   * older core has none, so call it as `api.dailyPriceBars?.(...)`.
   */
  dailyPriceBars(symbol: string, options?: DailyPriceBarsOptions): Promise<DailyPriceBarsResult>;
}

/** The default export of a plugin's "./web" entry. Called once, synchronously, when the web app loads. */
export type WebPluginEntry = (api: WebPluginApi) => void;
