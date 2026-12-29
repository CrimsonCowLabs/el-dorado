// @ts-check
// A fake ServerPluginApi for a plugin's own tests (Plugin API 2.12.0, #152): what the core hands a
// server entry, with every registration kept for the test to read back, Settings served from
// values the test gives, the acting User set by the test, and a throwaway Plugin data directory.
// Typed against ServerPluginApi, so typecheck fails here the moment the interface gains a member
// this fake lacks. Node-only, and tied to no test runner: call `cleanup()` (or
// `cleanupFakeServerPluginApis()`) when a test is done to remove its directory.
//
// It records what a plugin registers and doesn't check it as the core's loader does (a second
// router, a bad Setting definition): it is a stand-in, not the loader.

import { AsyncLocalStorage } from "node:async_hooks";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PLUGIN_ROUTE_PREFIX } from "./index.js";

/** @typedef {import("./index.js").ServerPluginApi} ServerPluginApi */
/** @typedef {import("./index.js").PluginSettingDefinition} PluginSettingDefinition */
/** @typedef {import("./index.js").PluginSettingReadOptions} PluginSettingReadOptions */
/** @typedef {import("./index.js").PluginTradingApi} PluginTradingApi */
/** @typedef {import("./index.js").HostedApiResult<unknown>} HostedApiResult */
/** @typedef {import("./testing.js").FakeServerPluginApi} FakeServerPluginApi */
/** @typedef {import("./testing.js").FakeServerPluginApiOptions} FakeServerPluginApiOptions */
/** @typedef {import("./testing.js").FakeHostedApiCall} FakeHostedApiCall */

/** Every fake's cleanup not yet run, for `cleanupFakeServerPluginApis`. @type {Set<() => void>} */
const pending = new Set();

/** Runs every fake's cleanup, at the latest when the process exits. */
export function cleanupFakeServerPluginApis() {
  for (const cleanup of [...pending]) cleanup();
}

let exitHookAdded = false;

/** @type {HostedApiResult} */
const NO_LICENSE_KEY = { ok: false, reason: "missing-key", deprecated: false };

/**
 * @param {FakeServerPluginApiOptions} [options]
 * @returns {FakeServerPluginApi}
 */
export function fakeServerPluginApi(options = {}) {
  const pluginId = options.pluginId ?? "fake";
  const settings = options.settings ?? {};
  const userSettings = options.userSettings ?? {};
  const firstAdminId = options.firstAdminId ?? 1;
  const answerHosted = options.hostedApi ?? (() => NO_LICENSE_KEY);

  /** The User outside any `runAs`. */
  let actingOutside = options.actingUserId;
  /** @type {AsyncLocalStorage<{ userId: number | undefined }>} */
  const acting = new AsyncLocalStorage();
  const actingUserId = () => {
    const store = acting.getStore();
    return store ? store.userId : actingOutside;
  };

  /**
   * The User a read, write or report is for: the first Admin for `{ server: true }`, the User
   * `options` names, else the acting User.
   * @param {PluginSettingReadOptions | undefined} readOptions
   */
  const whose = (readOptions) => (readOptions?.server ? firstAdminId : (readOptions?.userId ?? actingUserId()));

  /** @param {string} key */
  const declared = (key) => {
    const definition = fake.settingDefinitions.find((s) => s.key === key);
    if (!definition) throw new Error(`The ${pluginId} plugin declared no Setting ${key}.`);
    return definition;
  };

  /** The directory `dataDir()` made, once it has; removed by cleanup unless the test gave it. */
  /** @type {string | undefined} */
  let dataDir;
  let ownsDataDir = false;
  const cleanup = () => {
    pending.delete(cleanup);
    if (ownsDataDir && dataDir) rmSync(dataDir, { recursive: true, force: true });
    ownsDataDir = false;
    dataDir = undefined;
  };

  /** @type {PluginTradingApi} */
  const refusingTrading = {
    linkedPortfolios: async () => refusal(),
    openOrders: async () => refusal(),
    previewOrder: async () => refusal(),
    placeOrder: async () => refusal(),
    replaceOrder: async () => refusal(),
    cancelOrder: async () => refusal(),
  };

  /** @type {ServerPluginApi} */
  const api = {
    pluginId,
    routePrefix: `${PLUGIN_ROUTE_PREFIX}/${pluginId}`,
    registerAiTool: (tool) => void fake.aiTools.push(tool),
    registerRouter: (router) => void fake.routers.push(router),
    hostedApiClient: (baseUrl, clientOptions) => {
      fake.hostedApiClients.push({ baseUrl, options: clientOptions });
      /** @param {FakeHostedApiCall} call */
      const answer = async (call) => {
        fake.hostedApiCalls.push(call);
        return answerHosted(call);
      };
      return {
        get: (path) => /** @type {Promise<any>} */ (answer({ baseUrl, method: "GET", path })),
        send: (method, path, body) =>
          /** @type {Promise<any>} */ (answer(body === undefined ? { baseUrl, method, path } : { baseUrl, method, path, body })),
      };
    },
    registerSetting: (setting) => void fake.settingDefinitions.push(setting),
    getSetting: (key, readOptions) => {
      const definition = declared(key);
      // As the core reads a per-user Setting: that User's own value, else the default, also with
      // no User. A core before 2.6.0, which a test plays by deleting `actingUserId`, ignored perUser.
      if (definition.perUser && typeof api.actingUserId === "function") {
        const userId = whose(readOptions);
        return (userId === undefined ? undefined : userSettings[userId]?.[key]) ?? defaultOf(definition);
      }
      return settings[key] ?? defaultOf(definition);
    },
    setSetting: (key, value, readOptions) => {
      const definition = declared(key);
      if (!definition.managed) throw new Error(`The ${pluginId} plugin's Setting ${key} isn't managed, so it can't save it.`);
      if (value !== "" && !allowed(definition, value)) throw new Error(`The ${pluginId} plugin's Setting ${key} can't have that value.`);
      /** @type {Record<string, string>} */
      let values = settings;
      if (definition.perUser && typeof api.actingUserId === "function") {
        const userId = whose(readOptions);
        if (userId === undefined) throw new Error(`The ${pluginId} plugin's Setting ${key} is per-user, and no User was named.`);
        values = userSettings[userId] ??= {};
      }
      if (value === "") delete values[key];
      else values[key] = value;
    },
    actingUserId,
    registerMarketDataSource: (source) => void fake.marketDataSources.push(source),
    registerBroker: (broker) => void fake.brokers.push(broker),
    declareTrading: () => {
      const trading = { ...refusingTrading, ...options.trading };
      fake.tradingApis.push(trading);
      return trading;
    },
    registerConnectionCheck: (check) => void fake.connectionChecks.push(check),
    reportConnectionStatus: (status, reportOptions) => void fake.connectionReports.push({ status, userId: whose(reportOptions) }),
    registerSetupSteps: (steps) => void fake.setupSteps.push(steps),
    onUserRemoved: (listener) => void fake.userRemovedListeners.push(listener),
    registerIndicator: (definition) => void fake.indicators.push(definition),
    registerChartOverlay: (definition) => void fake.chartOverlays.push(definition),
    dataDir: () => {
      if (dataDir) return dataDir;
      if (options.dataDir) {
        mkdirSync(options.dataDir, { recursive: true });
        dataDir = options.dataDir;
      } else {
        dataDir = mkdtempSync(join(tmpdir(), `el-dorado-plugin-${pluginId}-`));
        ownsDataDir = true;
        pending.add(cleanup);
        if (!exitHookAdded) {
          exitHookAdded = true;
          process.once("exit", cleanupFakeServerPluginApis);
        }
      }
      return dataDir;
    },
  };

  /** @type {FakeServerPluginApi} */
  const fake = {
    api,
    routers: [],
    aiTools: [],
    settingDefinitions: [],
    marketDataSources: [],
    brokers: [],
    connectionChecks: [],
    connectionReports: [],
    setupSteps: [],
    userRemovedListeners: [],
    indicators: [],
    chartOverlays: [],
    hostedApiClients: [],
    hostedApiCalls: [],
    tradingApis: [],
    settings,
    userSettings,
    actAs: (userId) => void (actingOutside = userId),
    runAs: (userId, run) => acting.run({ userId }, run),
    removeUser: (userId) => {
      delete userSettings[userId];
      for (const listener of fake.userRemovedListeners) listener(userId);
    },
    cleanup,
  };
  return fake;
}

/** @returns {import("./index.js").PluginTradingRefusal} */
function refusal() {
  return { ok: false, reason: "no_trade_grant", error: "The fake ServerPluginApi has no Trade Grant." };
}

/**
 * A Setting's default as `getSetting` reads it: always a string, and "false" for a `boolean` with none.
 * Kept in step with the core's own, in server/src/plugins/settings.ts, which this package can't import.
 * @param {PluginSettingDefinition} definition
 */
function defaultOf(definition) {
  if (typeof definition.default === "boolean") return String(definition.default);
  return definition.default ?? (definition.type === "boolean" ? "false" : undefined);
}

/**
 * Whether `value` is one a Setting of its type can have.
 * @param {PluginSettingDefinition} definition
 * @param {string} value
 */
function allowed(definition, value) {
  if (definition.type === "boolean") return value === "true" || value === "false";
  if (definition.type === "select") return (definition.options ?? []).some((o) => (typeof o === "string" ? o : o.value) === value);
  return true;
}
