// Types for testing.js: a fake ServerPluginApi for a plugin's own tests (Plugin API 2.12.0, #152).

import type {
  Broker,
  ChartOverlayDefinition,
  HostedApiClientOptions,
  HostedApiResult,
  HostedApiWriteMethod,
  IndicatorDefinition,
  MarketDataSource,
  PluginAiTool,
  PluginConnectionCheck,
  PluginConnectionCheckResult,
  PluginRouter,
  PluginSettingDefinition,
  PluginSetupStep,
  PluginTradingApi,
  ServerPluginApi,
} from "./index.js";

/** One call a plugin made through a `hostedApiClient`: `get` is a `GET`, `send` its method. */
export interface FakeHostedApiCall {
  /** The `baseUrl` the client was made for. */
  baseUrl: string;
  method: "GET" | HostedApiWriteMethod;
  path: string;
  /** What `send` was given to write, when it was given one. */
  body?: unknown;
}

/** One `reportConnectionStatus` call. */
export interface FakeConnectionReport {
  status: PluginConnectionCheckResult;
  /** Whose connection it is, as the core reads it: the first Admin for `{ server: true }`, the
   * User its options name, else the acting User. Undefined for the server's own. */
  userId: number | undefined;
}

export interface FakeServerPluginApiOptions {
  /** The plugin's id, which `routePrefix` and the data directory's name follow. Defaults to "fake". */
  pluginId?: string;
  /**
   * The server's Settings' values, by key: what env or a stored value would give. Read live, so a
   * test can change them between calls. A Setting with no value here has its default. A `perUser`
   * Setting's values are in `userSettings` instead, unless the test deletes `api.actingUserId` to
   * play a core before Plugin API 2.6.0, which ignored `perUser`.
   */
  settings?: Record<string, string>;
  /** Each User's own values of `perUser` Settings, by User id then key. Read live too. As in the
   * core, a User with no value of their own, or a read for no User, has the default: one User's
   * value never becomes another's. */
  userSettings?: Record<number, Record<string, string>>;
  /** The id `{ server: true }` reads and reports for. Defaults to 1. */
  firstAdminId?: number;
  /** The User `actingUserId()` answers outside any `runAs`, until `actAs` changes it. Defaults to none. */
  actingUserId?: number;
  /**
   * The directory `dataDir()` gives, made if it doesn't exist, and never removed by the fake: for
   * a test that starts a plugin again over the same data. Left out, `dataDir()` makes a new
   * temporary directory of its own, which `cleanup()` removes.
   */
  dataDir?: string;
  /** Answers every call through a `hostedApiClient`. Left out, each answers `missing-key`, as with no License Key set. */
  hostedApi?: (call: FakeHostedApiCall) => HostedApiResult<unknown> | Promise<HostedApiResult<unknown>>;
  /** Methods for the trading API `declareTrading()` returns. Each one left out refuses with `no_trade_grant`. */
  trading?: Partial<PluginTradingApi>;
}

/**
 * A fake `ServerPluginApi` and what the plugin did with it. Every registration is kept, in order,
 * in the arrays below; the fake doesn't refuse a second router or a bad definition as the core's
 * loader would.
 */
export interface FakeServerPluginApi {
  /** What to pass the plugin's server entry. A plain object: a test may delete or replace a member to play an older core. */
  readonly api: ServerPluginApi;
  readonly routers: PluginRouter[];
  readonly aiTools: PluginAiTool[];
  /** What `registerSetting` declared. */
  readonly settingDefinitions: PluginSettingDefinition[];
  readonly marketDataSources: MarketDataSource[];
  readonly brokers: Broker[];
  readonly connectionChecks: PluginConnectionCheck[];
  readonly connectionReports: FakeConnectionReport[];
  /** Each `registerSetupSteps` call's steps. */
  readonly setupSteps: (readonly PluginSetupStep[])[];
  readonly userRemovedListeners: ((userId: number) => void)[];
  /** What `registerIndicator` registered (Plugin API 2.12.0, #162). */
  readonly indicators: IndicatorDefinition[];
  /** What `registerChartOverlay` registered (Plugin API 2.12.0, #164). */
  readonly chartOverlays: ChartOverlayDefinition[];
  /** Each `hostedApiClient` call. */
  readonly hostedApiClients: { baseUrl: string; options: HostedApiClientOptions | undefined }[];
  readonly hostedApiCalls: FakeHostedApiCall[];
  /** The trading API each `declareTrading` call returned. */
  readonly tradingApis: PluginTradingApi[];
  /** The `settings` option's object (or a new one), which `setSetting` also writes to. */
  readonly settings: Record<string, string>;
  /** The `userSettings` option's object (or a new one), which `setSetting` also writes to. */
  readonly userSettings: Record<number, Record<string, string>>;
  /** Sets the User `actingUserId()` answers outside any `runAs`; undefined for none. */
  actAs(userId: number | undefined): void;
  /**
   * Runs `run` as the core runs a call for a User: `actingUserId()` answers `userId` in it and in
   * the work it starts (its promises and timers), as with the core. Returns what `run` returns.
   */
  runAs<T>(userId: number | undefined, run: () => T): T;
  /** Deletes a User as an Admin would: their `userSettings` go, then every `onUserRemoved` listener is told. */
  removeUser(userId: number): void;
  /** Removes the temporary directory `dataDir()` made, if it made one. Safe to call more than once. */
  cleanup(): void;
}

/**
 * A fake `ServerPluginApi` that implements the whole interface, for a plugin's tests: pass its
 * `api` to the server entry, then read back what the entry registered. Node-only. Call `cleanup()`
 * when the test is done, or `cleanupFakeServerPluginApis()` once for every fake, say in an
 * `afterEach`; any left are removed when the process exits.
 */
export function fakeServerPluginApi(options?: FakeServerPluginApiOptions): FakeServerPluginApi;

/** Runs `cleanup()` on every fake not cleaned up yet. */
export function cleanupFakeServerPluginApis(): void;
