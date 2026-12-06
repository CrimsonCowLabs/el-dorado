// The OpenTerminal Plugin API surface (ADR-0008): what a plugin's server and web entries are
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
// balances, positions, orders and fills behind a broker-neutral contract (ADR-0011).
//
// A plugin is an npm package whose package.json declares
//   "openterminal": { "id": "<lower-case-id>", "pluginApi": 1 }
// and exports a server entry ("./server") and/or a web entry ("./web"), each with a default
// export of the matching *Entry function type below.
//
// Contains no licensing code, by design (ADR-0008).

import type { ComponentType } from "react";

/** The Plugin API version the core implements. */
export declare const PLUGIN_API_VERSION: "1.2.0";
/** The major a plugin must declare as `openterminal.pluginApi` to be loaded. */
export declare const PLUGIN_API_MAJOR: number;
/** A plugin's router is mounted at `${PLUGIN_ROUTE_PREFIX}/<plugin id>` on the API server. */
export declare const PLUGIN_ROUTE_PREFIX: "/api/plugins";
/**
 * The data kinds the core routes to a Market Data Source (Plugin API 1.2.0, ADR-0011). A source
 * that names any other kind fails its plugin. Later minor versions add kinds here.
 */
export declare const MARKET_DATA_KINDS: readonly MarketDataKind[];
/** The most Legs any Broker's order may have (Plugin API 1.2.0, ADR-0011). */
export declare const BROKER_MAX_LEGS: 4;
/** The instrument types a Broker may declare (Plugin API 1.2.0). */
export declare const BROKER_INSTRUMENT_TYPES: readonly BrokerInstrumentType[];
/** The order types a Broker may declare (Plugin API 1.2.0). */
export declare const BROKER_ORDER_TYPES: readonly BrokerOrderType[];
/** The time-in-force values a Broker may declare (Plugin API 1.2.0). */
export declare const BROKER_TIME_IN_FORCE: readonly BrokerTimeInForce[];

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
  run: (args: Record<string, unknown>) => Promise<unknown>;
}

/** Any Express-compatible router or middleware, e.g. `express.Router()`. */
export type PluginRouter = (req: any, res: any, next: (err?: any) => void) => void;

/**
 * Why a hosted-API call failed, for a widget to show as "unavailable: <reason>" (ADR-0008,
 * #146). Deliberately just these four -- no entitlement-specific reasons -- because this
 * client doesn't interpret the key or decide what it's allowed; the hosted API does, and
 * everything it can say back collapses into one of these from the caller's point of view.
 */
export type HostedApiFailureReason = "missing-key" | "invalid-key" | "rate-limited" | "unreachable";

/** The outcome of one `HostedApiClient.get` call. Never throws; every failure is one of
 * the typed `HostedApiFailureReason`s above instead. */
export type HostedApiResult<T> =
  | { ok: true; data: T; deprecated: boolean }
  | { ok: false; reason: HostedApiFailureReason; deprecated: boolean };

/**
 * A core-provided client for calling this plugin's own hosted API (ADR-0008, #146): attaches
 * `OPENTERMINAL_LICENSE_KEY` as a bearer token (read on the server, never sent to or exposed
 * in the browser), caches a successful response for a few hours, and purges this plugin's
 * whole cache the moment the hosted API answers 401 or 403, so a lapsed subscription loses
 * access immediately instead of serving stale premium data. Contains no licensing or
 * entitlement logic itself -- it's a pass-through with a cache; the hosted API decides
 * accept/reject.
 */
export interface HostedApiClient {
  get<T = unknown>(path: string): Promise<HostedApiResult<T>>;
}

/** Options for `ServerPluginApi.hostedApiClient` (Plugin API 1.1.0). */
export interface HostedApiClientOptions {
  /**
   * A path on the hosted API, starting with "/", that answers whether the License Key covers
   * this plugin: 2xx for yes, 401/403 for no. When a plugin declares one, Settings › Plugins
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
 * A Plugin Setting a server entry declares with `registerSetting` (Plugin API 1.1.0, ADR-0010).
 * Settings › Plugins draws the field itself, under the plugin's heading. Its value is stored
 * as `plugin.<id>.<key>`, and the env var `OPENTERMINAL_PLUGIN_<ID>_<KEY>` (upper-cased, other
 * characters as `_`) overrides it: env, then the stored value, then `default`.
 */
export interface PluginSettingDefinition {
  /** Lower-case letters, digits and `_`, starting with a letter. Unique within the plugin.
   * `enabled` is reserved for the plugin's on/off switch. */
  key: string;
  /** The field's label in Settings › Plugins. */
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
}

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

/** A Bar Interval the core asks a Market Data Source for: the ones it stores Price Bars at. */
export type MarketDataBarInterval = "5m" | "1h" | "1d";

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

/** What the core asks a Market Data Source's `optionChains` for (Plugin API 1.2.0). */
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
}

/**
 * A Market Data Source (Plugin API 1.2.0, ADR-0011): one function per data kind it serves,
 * keyed by that kind's name in `MARKET_DATA_KINDS`. While its plugin is switched on, the core
 * asks it first for those kinds, and the built-in sources (Yahoo, Nasdaq, Finnhub, ...) are the
 * fallback. Kinds it doesn't name never reach it. The contract is request-based: a source that
 * streams keeps the stream inside itself and answers from its latest values.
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
   * core aggregates 15m, 1wk and 1mo bars from these). They are stored like the built-in
   * sources' bars (ADR-0009), so the core asks only for the range it is missing. Resolve to
   * an empty array for a symbol it can't serve, or throw, or take longer than a few seconds,
   * and the built-in sources are asked instead. Only charts ask: bulk features never do.
   */
  priceBars?: (request: MarketDataBarsRequest) => Promise<MarketDataBar[]>;
  /**
   * One expiration's option chain for one symbol. Resolve to null for a symbol (or
   * expiration) it can't serve, or throw, or take longer than a few seconds, and the
   * built-in sources are asked instead. Only single-symbol views ask: bulk features, such as
   * the credit-spread universe scan, never do.
   */
  optionChains?: (request: MarketDataOptionChainRequest) => Promise<MarketDataOptionChain | null>;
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
  /** At least one of `BROKER_ORDER_TYPES`. */
  orderTypes: readonly BrokerOrderType[];
  /** At least one of `BROKER_TIME_IN_FORCE`. */
  timeInForce: readonly BrokerTimeInForce[];
}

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
}

/** A Broker's estimate of an order before it is sent: the Order Preview (Plugin API 1.2.0). */
export interface BrokerOrderPreview {
  /** How much buying power the order uses (negative) or frees (positive), if the Broker says. */
  buyingPowerEffect?: number | null;
  /** The Broker's estimated fees, if it says. */
  fees?: number | null;
  /** The Broker's warnings, shown to the user before the order is sent. */
  warnings: string[];
}

/** Where an order stands at its Broker (Plugin API 1.2.0). */
export type BrokerOrderStatus = "pending" | "open" | "partially_filled" | "filled" | "cancelled" | "rejected" | "expired";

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
  /** When the Broker took the order, ISO 8601. */
  submittedAt: string;
  /** Why the Broker rejected it, when `status` is `rejected`. */
  rejectReason?: string | null;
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
  /** The account's working orders (pending, open or partially filled). */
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
   * #146). See `HostedApiClient` above for what it does and doesn't do. A paid plugin may
   * pass a `statusPath` (Plugin API 1.1.0) for Settings › Plugins to show and check its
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
   */
  getSetting(key: string): string | undefined;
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
   * `BROKER_ORDER_TYPES` or `BROKER_TIME_IN_FORCE`, fails the plugin. While the plugin is
   * switched off, the core doesn't call its Broker.
   */
  registerBroker(broker: Broker): void;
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
}

/** The default export of a plugin's "./web" entry. Called once, synchronously, when the web app loads. */
export type WebPluginEntry = (api: WebPluginApi) => void;
