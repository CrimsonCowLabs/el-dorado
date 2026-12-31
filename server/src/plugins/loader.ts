// The API server's plugin loader (ADR-0008, eodgooch/OpenTerminal#145). At start-up, after the built-in AI tools
// are registered, it loads each configured plugin's server entry and hands it a small
// ServerPluginApi to register AI tools (into the shared AI tool registry) and one Express
// router (mounted at /api/plugins/<id>, behind requireApiKey; see mount.ts).
//
// A bad plugin never takes the server down: one that isn't installed, targets another
// pluginApi major, throws while loading or registering, or collides with an existing tool
// name is skipped with exactly one log line, and none of its registrations land.
//
// Every listed plugin is loaded, switched on or off (ADR-0010, eodgooch/OpenTerminal#176), and gated on its
// plugin.<id>.enabled Setting on every request: a switched-off plugin's router answers 404
// and its AI tools are left out of the tool list, so switching it needs no restart.
//
// Plugin API 1.1.0 (eodgooch/OpenTerminal#177) adds registerSetting/getSetting: a plugin declares its own Settings
// while its entry runs (see settings.ts), and the Plugins page draws and saves them. It also
// lets a hosted-API client declare a statusPath (eodgooch/OpenTerminal#180), which the Plugins page shows and checks.
//
// Plugin API 1.2.0 (ADR-0011, eodgooch/OpenTerminal#193) adds registerMarketDataSource: a plugin's source goes into the
// Market Data Source registry (see marketDataSources.ts), asked only while the plugin is on. It
// also adds registerBroker (eodgooch/OpenTerminal#196): a plugin's Broker goes into the Broker registry (brokers.ts),
// reachable only while the plugin is on. And it adds declareTrading (eodgooch/OpenTerminal#203): a plugin that trades
// gets a trading API (trading.ts) that reaches Brokers only through the core order path, and
// only while the plugin is on and holds a Trade Grant, which the Plugins page offers it. And it
// adds registerConnectionCheck (eodgooch/OpenTerminal#204): the Plugins page shows the check's last answer and runs
// it again on Check (see connectionChecks.ts).
//
// Plugin API 2.2.0 (#33) adds reportConnectionStatus: a plugin with a connection check reports its
// connection by itself at any time, and the Plugins page shows the report like a check's answer.
//
// Plugin API 2.4.0 (#40) adds `required` to a Setting: the loader fails a plugin whose `when`
// names a Setting it didn't declare earlier, one that isn't a select or a boolean, or a value
// that Setting can't have.
//
// Plugin API 2.4.0 (#41) also adds `helpUrl` to a Setting: the loader fails a plugin whose
// helpUrl isn't an `https:` URL. A plugin's package `homepage`, when `https:`, is its Docs link.
//
// Plugin API 2.4.0 (#42) also adds registerSetupSteps: a plugin's setup steps, declared once
// while its entry runs, checked against its Settings and connection check once the entry has
// run (see setupSteps.ts), so they may name Settings registered after them.
//
// Plugin API 2.6.0 (#65) adds per-user Settings (`perUser`), each User's own, such as a Broker's
// credentials. The core calls a plugin for one User at a time (actingUser.ts): its router for the
// User who made the request, its AI tools for the User whose chat it is (and passes them as the
// tool's context), and its Broker and connection check through brokers.ts and connectionChecks.ts.
// `getSetting` reads a per-user Setting as that User has it, and `actingUserId()` says who they
// are. Once a plugin has loaded, each per-user Setting's old server-wide value is given to the
// first Admin, once (config.ts, movePluginSettingToFirstAdmin).
//
// Plugin API 2.8.0 (#124) adds setSetting, with which a plugin saves its own `managed` Settings (a
// sign-in's refresh token), and a setup step's `action`, a button on one of its own routes.
//
// Plugin API 2.12.0 (#150) adds dataDir: a plugin's own Plugin data directory,
// DATA_DIR/plugins/<id>, made on its first call (see dataDir.ts).
//
// Plugin API 2.12.0 (#162) also adds registerIndicator: a plugin's Indicators, each checked as it
// is registered (indicators/registry.ts), go into the Indicator registry as `<id>:<indicator id>`,
// listed and calculated only while the plugin is on.
//
// Plugin API 2.12.0 (#164) also adds registerChartOverlay: a plugin's Chart Overlays, each checked
// as it is registered (chartOverlays/registry.ts), go into the Chart Overlay registry as
// `<id>:<overlay id>`, listed and asked only while the plugin is on.
import { Router, type RequestHandler } from "express";
import {
  PLUGIN_ROUTE_PREFIX,
  type Broker,
  type ChartOverlayDefinition,
  type HostedApiClientOptions,
  type IndicatorDefinition,
  type MarketDataSource,
  type PluginAiTool,
  type PluginConnectionCheck,
  type PluginConnectionCheckResult,
  type PluginRouter,
  type PluginSettingDefinition,
  type PluginSettingReadOptions,
  type ServerPluginApi,

} from "@crimsoncowlabs/el-dorado-plugin-api";
import { planPlugins, type PluginConfigEntry } from "@crimsoncowlabs/el-dorado-plugin-api/loader";
import { pluginBoardName } from "@crimsoncowlabs/el-dorado-settings-catalogue";
import { currentUser } from "../auth.js";
import { movePluginSettingToFirstAdmin, pluginSettingEnvVar, resolvePluginEnabled } from "../config.js";
import { FIRST_ADMIN_ID } from "../users.js";
import { actAsUser, actingUserId } from "./actingUser.js";
import type { AiTool, AiToolRegistry } from "../llm/toolRegistry.js";
import { createHostedApiClient } from "./hostedApiClient.js";
import { validateBroker, type BrokerRegistry } from "./brokers.js";
import { validateMarketDataSource, type MarketDataSourceRegistry } from "./marketDataSources.js";
import { createPluginTradingApi, type TradingPluginState } from "./trading.js";
import { forgetUsersConnections, recordConnectionReport } from "./connectionChecks.js";
import { checkPluginSettingConditions, definePluginSetting, hasPerUserSettings, resolveDeclaredPluginSetting, saveManagedPluginSetting, type PluginSetting } from "./settings.js";
import { checkSetupSteps, defineSetupSteps, type SetupStep } from "./setupSteps.js";
import { ensurePluginDataDir } from "./dataDir.js";
import { createIndicatorRegistry, defineIndicator, pluginIndicatorKey, type IndicatorRegistry } from "../indicators/registry.js";
import { createChartOverlayRegistry, defineChartOverlay, pluginChartOverlayKey, type ChartOverlayRegistry } from "../chartOverlays/registry.js";

export interface LoadServerPluginsOptions {
  /** The plugins config's entries, in load order. */
  plugins: readonly PluginConfigEntry[];
  /** The installed package's parsed package.json, or null if it isn't installed. */
  readPackageJson: (name: string) => unknown;
  /** Imports the package's "./server" entry module. */
  importServerEntry: (name: string) => Promise<unknown>;
  toolRegistry: AiToolRegistry;
  /** Receives each loaded plugin's Market Data Source (Plugin API 1.2.0), in load order. */
  marketDataSources: MarketDataSourceRegistry;
  /** Receives each loaded plugin's Broker (Plugin API 1.2.0, ADR-0011), in load order. */
  brokers: BrokerRegistry;
  /** Receives each loaded plugin's Indicators (Plugin API 2.12.0, #162), in load order. Left out
   * (a test with no use for them), they go into a registry of their own. */
  indicators?: IndicatorRegistry;
  /** Receives each loaded plugin's Chart Overlays (Plugin API 2.12.0, #164), in load order. Left
   * out (a test with no use for them), they go into a registry of their own. */
  chartOverlays?: ChartOverlayRegistry;
  /** DATA_DIR: each plugin's Plugin data directory is `<dataDir>/plugins/<id>` (Plugin API 2.12.0, #150). */
  dataDir: string;
  /** Receives one line per skipped plugin. */
  log: (line: string) => void;
}

/** A plugin that loaded, whether or not it is switched on. */
export interface LoadedPlugin {
  /** npm package name. */
  name: string;
  /** Its manifest id: its routes live under /api/plugins/<id>, its Settings under plugin.<id>. */
  id: string;
  /** Its package.json `description`, the Plugins page's intro for it (eodgooch/OpenTerminal#253); "" when it has none. */
  description: string;
  /** Its package.json `homepage`, only when it is an `https:` URL: the Docs link in its pane
   * header (Plugin API 2.4.0, #41). */
  homepage?: string;
  /** Its plugins config entry's `enabled`, which a stored or env Setting overrides. */
  enabledByDefault: boolean;
  /** The Plugin Settings its server entry declared (Plugin API 1.1.0, eodgooch/OpenTerminal#177), in order. */
  settings: PluginSetting[];
  /** Where its hosted API answers whether the License Key covers it, when its server entry
   * declared a `statusPath` (Plugin API 1.1.0, eodgooch/OpenTerminal#180); the Plugins page shows and checks it. */
  statusProbe?: StatusProbe;
  /** Whether its server entry declared that it trades (Plugin API 1.2.0, eodgooch/OpenTerminal#203), so the
   * Plugins page offers it a Trade Grant. */
  trades: boolean;
  /** Its connection check, when its server entry registered one (Plugin API 1.2.0, eodgooch/OpenTerminal#204);
   * The Plugins page shows its last answer and runs it on Check. */
  connectionCheck?: PluginConnectionCheck;
  /** Its setup steps (Plugin API 2.4.0, #42), in order, only when its server entry declared at
   * least one. The Plugins page shows them at the top of its pane. */
  setupSteps?: SetupStep[];
}

/**
 * A Plugin's name as the Plugins page shows it (the settings catalogue's pluginBoardName, #219):
 * its npm package name without the scope and the `el-dorado-plugin-` prefix every Plugin's
 * carries ("tastytrade" of `@crimsoncowlabs/el-dorado-plugin-tastytrade`). Any other name is kept as it is.
 */
export function pluginDisplayName(packageName: string): string {
  return pluginBoardName(packageName);
}

/** A plugin's declared `statusPath` and the base URL of the hosted-API client it was declared on. */
export interface StatusProbe {
  baseUrl: string;
  statusPath: string;
}

export interface LoadServerPluginsResult {
  /** Every loaded plugin's router under its id, or null when no plugin registered one. */
  router: Router | null;
  /** The plugins that loaded, in load order. */
  loaded: LoadedPlugin[];
}

/** What one plugin's entry asked for, held back until the whole entry has run successfully. */
interface Staged {
  tools: PluginAiTool[];
  router: PluginRouter | null;
  settings: PluginSetting[];
  statusProbe?: StatusProbe;
  marketDataSource?: MarketDataSource;
  broker?: Broker;
  trades: boolean;
  connectionCheck?: PluginConnectionCheck;
  setupSteps?: SetupStep[];
  userRemoved: Array<(userId: number) => void>;
  indicators: IndicatorDefinition[];
  chartOverlays: ChartOverlayDefinition[];
}

/** What every loaded plugin asked to be told when a User is deleted (Plugin API 2.7.0, #67). */
const userRemovedListeners: Array<{ pluginId: string; listener: (userId: number) => void }> = [];

/**
 * Tells every loaded plugin that asked (`onUserRemoved`, Plugin API 2.7.0, #67) that a User was
 * deleted, so it can close what it kept for them (a Broker session, its timers), and forgets every
 * plugin's connection answer for them. A listener that throws is logged and skipped.
 */
export function notifyPluginsUserRemoved(userId: number, log: (line: string) => void = console.error): void {
  forgetUsersConnections(userId);
  for (const { pluginId, listener } of userRemovedListeners) {
    try {
      listener(userId);
    } catch (err) {
      log(`[plugins] Plugin "${pluginId}" failed while a User was removed: ${oneLine(err)}`);
    }
  }
}

/** Forgets every plugin's onUserRemoved listener (tests). */
export function resetUserRemovedListeners(): void {
  userRemovedListeners.length = 0;
}

/**
 * `dataRoot` is DATA_DIR, under which the plugin's own data directory is made.
 * `state` says whether the plugin has loaded and is switched on, asked by its trading API (eodgooch/OpenTerminal#203)
 * and its connection reports (#33); `brokers` is the registry it trades through. `log` takes a
 * misused report's line.
 */
async function runEntry(
  mod: unknown,
  id: string,
  state: TradingPluginState,
  brokers: BrokerRegistry,
  dataRoot: string,
  log: (line: string) => void
): Promise<Staged> {
  const entry = (mod as { default?: unknown } | null)?.default;
  if (typeof entry !== "function") {
    throw new Error("its server entry's default export must be a function (api) => void");
  }
  const staged: Staged = { tools: [], router: null, settings: [], trades: false, userRemoved: [], indicators: [], chartOverlays: [] };
  let loading = true;
  const logged = new Set<string>();
  const logOnce = (why: string): void => {
    if (logged.has(why)) return;
    logged.add(why);
    log(`[plugins] Ignoring a connection status from plugin "${id}": ${why}`);
  };
  const declared = (key: string): PluginSetting => {
    const setting = staged.settings.find((s) => s.key === key);
    if (!setting) throw new Error(`"${key}" isn't a Setting plugin "${id}" declared with registerSetting`);
    return setting;
  };
  /** Whose value of a per-user Setting a call means: the one `options` names, else the acting User's. */
  const ownerOf = (options?: PluginSettingReadOptions): number | undefined =>
    options?.server === true ? FIRST_ADMIN_ID : typeof options?.userId === "number" ? options.userId : actingUserId();
  const api: ServerPluginApi = {
    pluginId: id,
    routePrefix: `${PLUGIN_ROUTE_PREFIX}/${id}`,
    registerAiTool(tool: PluginAiTool) {
      staged.tools.push(tool);
    },
    registerRouter(router: PluginRouter) {
      if (staged.router) throw new Error("a plugin can register only one router");
      staged.router = router;
    },
    // ADR-0008/eodgooch/OpenTerminal#146: the real cache-and-purge-and-classify client, scoped to this plugin's
    // own id so a 401/403 from one plugin's hosted API never purges another plugin's cache.
    // Plugin API 1.1.0 (eodgooch/OpenTerminal#180) adds an optional statusPath, declared while the entry runs like a
    // Setting, so the Plugins page knows from start-up which plugins have a status.
    hostedApiClient(baseUrl: string, options?: HostedApiClientOptions) {
      if (options?.statusPath !== undefined) {
        const { statusPath } = options;
        if (!loading) throw new Error("a statusPath must be declared while the plugin loads, before its entry returns");
        if (typeof statusPath !== "string" || !statusPath.startsWith("/")) {
          throw new Error('statusPath must be a path starting with "/"');
        }
        if (staged.statusProbe) throw new Error("a plugin can declare only one statusPath");
        staged.statusProbe = { baseUrl, statusPath };
        return createHostedApiClient(id, baseUrl, { recordsStatus: true });
      }
      return createHostedApiClient(id, baseUrl);
    },
    // Plugin API 1.1.0 (eodgooch/OpenTerminal#177). Settings are declared while the entry runs, so the list Settings
    // › Plugins draws is fixed once the server is up; values are read fresh on every call.
    registerSetting(definition: PluginSettingDefinition) {
      if (!loading) throw new Error("registerSetting must be called while the plugin loads, before its entry returns");
      const setting = definePluginSetting(definition);
      if (staged.settings.some((s) => s.key === setting.key)) throw new Error(`the Setting "${setting.key}" is declared twice`);
      staged.settings.push(setting);
    },
    // Plugin API 2.6.0 (#65): a per-user Setting is the acting User's, or the one `options` names.
    getSetting(key: string, options?: PluginSettingReadOptions) {
      return resolveDeclaredPluginSetting(id, declared(key), ownerOf(options)).value;
    },
    // Plugin API 2.8.0 (#124): only a Setting declared `managed`, which nobody else can save.
    setSetting(key: string, value: string, options?: PluginSettingReadOptions) {
      saveManagedPluginSetting(id, declared(key), value, ownerOf(options));
    },
    actingUserId,
    // Plugin API 2.12.0 (#150): this plugin's own directory, from its id, never an argument.
    dataDir: () => ensurePluginDataDir(dataRoot, id),
    // Plugin API 1.2.0 (ADR-0011, eodgooch/OpenTerminal#193): declared while the entry runs, like a Setting.
    registerMarketDataSource(source: MarketDataSource) {
      if (!loading) throw new Error("registerMarketDataSource must be called while the plugin loads, before its entry returns");
      if (staged.marketDataSource) throw new Error("a plugin can register only one Market Data Source");
      staged.marketDataSource = validateMarketDataSource(source);
    },
    // Plugin API 1.2.0 (ADR-0011, eodgooch/OpenTerminal#196): declared while the entry runs, like a Market Data Source.
    registerBroker(broker: Broker) {
      if (!loading) throw new Error("registerBroker must be called while the plugin loads, before its entry returns");
      if (staged.broker) throw new Error("a plugin can register only one Broker");
      staged.broker = validateBroker(broker);
    },
    // Plugin API 1.2.0 (ADR-0011, eodgooch/OpenTerminal#203): declared while the entry runs; the API it returns is
    // used at any time after, and checks the plugin's Trade Grant on every call.
    declareTrading() {
      if (!loading) throw new Error("declareTrading must be called while the plugin loads, before its entry returns");
      if (staged.trades) throw new Error("a plugin can declare that it trades only once");
      staged.trades = true;
      return createPluginTradingApi(state, brokers);
    },
    // Plugin API 1.2.0 (eodgooch/OpenTerminal#204): declared while the entry runs; run only from the Plugins page.
    registerConnectionCheck(check: PluginConnectionCheck) {
      if (!loading) throw new Error("registerConnectionCheck must be called while the plugin loads, before its entry returns");
      if (typeof check !== "function") throw new Error("a connection check must be a function () => Promise<{ ok, message }>");
      if (staged.connectionCheck) throw new Error("a plugin can register only one connection check");
      staged.connectionCheck = check;
    },
    // Plugin API 2.2.0 (#33): called at any time once the plugin has loaded. Never throws, so a
    // plugin can call it from anywhere (say, the moment it locks itself). Ignored before the
    // plugin's registrations land, while it is switched off, and from a plugin with no check;
    // a malformed report is ignored too. A misuse is logged once per plugin.
    reportConnectionStatus(report: PluginConnectionCheckResult, options?: PluginSettingReadOptions) {
      if (!state.loaded()) return;
      if (!staged.connectionCheck) return logOnce("it registered no connection check");
      if (!state.enabled()) return;
      // A Plugin with per-user Settings is connected with each User's own (#65): a report made while
      // the core calls it for a User is that User's, or the one's it names (Plugin API 2.10.0, #127).
      // Any other report is the server's.
      const userId = hasPerUserSettings(staged.settings) ? ownerOf(options) : undefined;
      if (!recordConnectionReport(id, report, userId)) {
        logOnce("a malformed connection status (it needs ok true or false, and a message when false)");
      }
    },
    // Plugin API 2.4.0 (#42): declared once while the entry runs. Its shape is checked here; what
    // it names is checked once the entry has run (checkSetupSteps).
    registerSetupSteps(steps: unknown) {
      if (!loading) throw new Error("registerSetupSteps must be called while the plugin loads, before its entry returns");
      if (staged.setupSteps) throw new Error("a plugin can register its setup steps only once");
      staged.setupSteps = defineSetupSteps(steps);
    },
    // Plugin API 2.7.0 (#67): declared while the entry runs; called once a User is deleted.
    onUserRemoved(listener: (userId: number) => void) {
      if (!loading) throw new Error("onUserRemoved must be called while the plugin loads, before its entry returns");
      if (typeof listener !== "function") throw new Error("onUserRemoved needs a function (userId) => void");
      staged.userRemoved.push(listener);
    },
    // Plugin API 2.12.0 (#162): declared while the entry runs, each checked as it is registered.
    registerIndicator(definition: IndicatorDefinition) {
      if (!loading) throw new Error("registerIndicator must be called while the plugin loads, before its entry returns");
      const indicator = defineIndicator(definition);
      if (staged.indicators.some((i) => i.id === indicator.id)) throw new Error(`the Indicator "${indicator.id}" is registered twice`);
      staged.indicators.push(indicator);
    },
    // Plugin API 2.12.0 (#164): declared while the entry runs, each checked as it is registered.
    registerChartOverlay(definition: ChartOverlayDefinition) {
      if (!loading) throw new Error("registerChartOverlay must be called while the plugin loads, before its entry returns");
      const overlay = defineChartOverlay(definition);
      if (staged.chartOverlays.some((o) => o.id === overlay.id)) throw new Error(`the Chart Overlay "${overlay.id}" is registered twice`);
      staged.chartOverlays.push(overlay);
    },
  };
  try {
    await entry(api);
  } finally {
    loading = false;
  }
  return staged;
}

/** Throws the registry's own clash error before anything is registered, so a clash leaves no trace. */
function assertNoToolClash(registry: AiToolRegistry, tools: PluginAiTool[]): void {
  const seen = new Set<string>();
  for (const { def } of tools) {
    if (registry.get(def.name) || seen.has(def.name)) throw new Error(`AI tool "${def.name}" is already registered`);
    seen.add(def.name);
  }
}

/**
 * Throws if one of a plugin's Settings would be overridden by the same env var as another
 * plugin's Setting or on/off switch (ids and keys map to env vars with `-` and `_` alike, so
 * plugin "a-b" key "c" and plugin "a" key "b_c" both read ELDORADO_PLUGIN_A_B_C).
 */
function assertNoEnvVarClash(envVarOwners: ReadonlyMap<string, string>, id: string, settings: PluginSetting[]): void {
  for (const { key } of settings) {
    const envVar = pluginSettingEnvVar(id, key);
    const owner = envVarOwners.get(envVar);
    if (owner !== undefined) throw new Error(`the Setting "${key}"'s env var ${envVar} is already used by "${owner}"`);
  }
}

function oneLine(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).replace(/\s*\n\s*/g, " ");
}

/** Whether a loaded plugin is switched on right now, read fresh on every call. */
export function isPluginEnabled(plugin: LoadedPlugin): boolean {
  return resolvePluginEnabled(plugin.id, plugin.enabledByDefault).enabled;
}

/**
 * Lets a request through to a switched-on plugin's router. For a switched-off one it leaves
 * the plugins router altogether, so the request ends in the same 404 as a path no plugin
 * serves.
 */
function onlyWhileEnabled(plugin: LoadedPlugin): RequestHandler {
  return (_req, _res, next) => (isPluginEnabled(plugin) ? next() : next("router"));
}

/** Runs the rest of a plugin's router for the User who made the request (#65), so its
 * `getSetting` reads their per-user Settings. */
const asRequestingUser: RequestHandler = (req, _res, next) => actAsUser(currentUser(req).id, next);

/** A plugin's AI tool, run for the User whose chat turn made the Tool Call (#65), who is also
 * passed to it as its context. */
function toolForUser(tool: PluginAiTool): Pick<AiTool, "def" | "run"> {
  return { def: tool.def, run: (args, context) => actAsUser(context.userId, () => tool.run(args, { userId: context.userId })) };
}

export async function loadServerPlugins(opts: LoadServerPluginsOptions): Promise<LoadServerPluginsResult> {
  const enabledByDefault = new Map(opts.plugins.map((p) => [p.name, p.enabled]));
  const plan = planPlugins(
    opts.plugins.map((p) => p.name),
    opts.readPackageJson
  );
  for (const { message } of plan.skipped) opts.log(message);

  const parent = Router();
  const indicators = opts.indicators ?? createIndicatorRegistry();
  const chartOverlays = opts.chartOverlays ?? createChartOverlayRegistry();
  let mounted = false;
  const loaded: LoadedPlugin[] = [];
  // Every accepted plugin's on/off env var, and each loaded plugin's Settings' env vars, by owner.
  const envVarOwners = new Map(plan.accepted.map((p) => [pluginSettingEnvVar(p.id, "enabled"), p.name]));

  for (const accepted of plan.accepted) {
    const plugin: LoadedPlugin = {
      name: accepted.name,
      id: accepted.id,
      description: accepted.description,
      ...(accepted.homepage ? { homepage: accepted.homepage } : {}),
      enabledByDefault: enabledByDefault.get(accepted.name) ?? true,
      settings: [],
      trades: false,
    };
    if (!accepted.hasServer) {
      loaded.push(plugin);
      continue;
    }
    try {
      // Its trading API (eodgooch/OpenTerminal#203) refuses until its registrations have landed, and for good if they never do.
      let landed = false;
      const state: TradingPluginState = { pluginId: plugin.id, loaded: () => landed, enabled: () => isPluginEnabled(plugin) };
      const staged = await runEntry(await opts.importServerEntry(plugin.name), plugin.id, state, opts.brokers, opts.dataDir, opts.log);
      assertNoToolClash(opts.toolRegistry, staged.tools);
      assertNoEnvVarClash(envVarOwners, plugin.id, staged.settings);
      checkPluginSettingConditions(staged.settings);
      checkSetupSteps(staged.setupSteps ?? [], staged.settings, staged.connectionCheck !== undefined, staged.router !== null);
      plugin.settings = staged.settings;
      if (staged.setupSteps?.length) plugin.setupSteps = staged.setupSteps;
      if (staged.statusProbe) plugin.statusProbe = staged.statusProbe;
      if (staged.connectionCheck) plugin.connectionCheck = staged.connectionCheck;
      for (const { key } of staged.settings) envVarOwners.set(pluginSettingEnvVar(plugin.id, key), plugin.name);
      for (const tool of staged.tools) opts.toolRegistry.register({ ...toolForUser(tool), enabled: () => isPluginEnabled(plugin) });
      if (staged.marketDataSource) {
        opts.marketDataSources.register({
          pluginId: plugin.id,
          enabled: () => isPluginEnabled(plugin),
          source: staged.marketDataSource,
        });
      }
      if (staged.broker) {
        opts.brokers.register({ pluginId: plugin.id, enabled: () => isPluginEnabled(plugin), broker: staged.broker });
      }
      for (const definition of staged.indicators) {
        indicators.register({
          key: pluginIndicatorKey(plugin.id, definition.id),
          pluginId: plugin.id,
          pluginName: pluginDisplayName(plugin.name),
          enabled: () => isPluginEnabled(plugin),
          definition,
        });
      }
      for (const definition of staged.chartOverlays) {
        chartOverlays.register({
          key: pluginChartOverlayKey(plugin.id, definition.id),
          pluginId: plugin.id,
          enabled: () => isPluginEnabled(plugin),
          definition,
        });
      }
      if (staged.router) {
        parent.use(`/${plugin.id}`, onlyWhileEnabled(plugin), asRequestingUser, staged.router as RequestHandler);
        mounted = true;
      }
      plugin.trades = staged.trades;
      for (const listener of staged.userRemoved) userRemovedListeners.push({ pluginId: plugin.id, listener });
      for (const { key } of staged.settings.filter((s) => s.perUser)) movePluginSettingToFirstAdmin(plugin.id, key);
      loaded.push(plugin);
      landed = true;
    } catch (err) {
      opts.log(`[plugins] Skipping plugin "${plugin.name}": its server entry failed: ${oneLine(err)}`);
    }
  }

  return { router: mounted ? parent : null, loaded };
}
