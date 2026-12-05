// The API server's plugin loader (ADR-0008, #145). At start-up, after the built-in AI tools
// are registered, it loads each configured plugin's server entry and hands it a small
// ServerPluginApi to register AI tools (into the shared AI tool registry) and one Express
// router (mounted at /api/plugins/<id>, behind requireApiKey; see mount.ts).
//
// A bad plugin never takes the server down: one that isn't installed, targets another
// pluginApi major, throws while loading or registering, or collides with an existing tool
// name is skipped with exactly one log line, and none of its registrations land.
//
// Every listed plugin is loaded, switched on or off (ADR-0010, #176), and gated on its
// plugin.<id>.enabled Setting on every request: a switched-off plugin's router answers 404
// and its AI tools are left out of the tool list, so switching it needs no restart.
import { Router, type RequestHandler } from "express";
import { PLUGIN_ROUTE_PREFIX, type PluginAiTool, type PluginRouter, type ServerPluginApi } from "@openterminal/plugin-api";
import { planPlugins, type PluginConfigEntry } from "@openterminal/plugin-api/loader";
import { resolvePluginEnabled } from "../config.js";
import type { AiTool, AiToolRegistry } from "../llm/toolRegistry.js";
import { createHostedApiClient } from "./hostedApiClient.js";

export interface LoadServerPluginsOptions {
  /** The plugins config's entries, in load order. */
  plugins: readonly PluginConfigEntry[];
  /** The installed package's parsed package.json, or null if it isn't installed. */
  readPackageJson: (name: string) => unknown;
  /** Imports the package's "./server" entry module. */
  importServerEntry: (name: string) => Promise<unknown>;
  toolRegistry: AiToolRegistry;
  /** Receives one line per skipped plugin. */
  log: (line: string) => void;
}

/** A plugin that loaded, whether or not it is switched on. */
export interface LoadedPlugin {
  /** npm package name. */
  name: string;
  /** Its manifest id: its routes live under /api/plugins/<id>, its Settings under plugin.<id>. */
  id: string;
  /** Its plugins config entry's `enabled`, which a stored or env Setting overrides. */
  enabledByDefault: boolean;
}

export interface LoadServerPluginsResult {
  /** Every loaded plugin's router under its id, or null when no plugin registered one. */
  router: Router | null;
  /** The plugins that loaded, in load order. */
  loaded: LoadedPlugin[];
}

/** What one plugin's entry asked for, held back until the whole entry has run successfully. */
interface Staged {
  tools: AiTool[];
  router: PluginRouter | null;
}

async function runEntry(mod: unknown, id: string): Promise<Staged> {
  const entry = (mod as { default?: unknown } | null)?.default;
  if (typeof entry !== "function") {
    throw new Error("its server entry's default export must be a function (api) => void");
  }
  const staged: Staged = { tools: [], router: null };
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
    // ADR-0008/#146: the real cache-and-purge-and-classify client, scoped to this plugin's
    // own id so a 401/403 from one plugin's hosted API never purges another plugin's cache.
    hostedApiClient: (baseUrl: string) => createHostedApiClient(id, baseUrl),
  };
  await entry(api);
  return staged;
}

/** Throws the registry's own clash error before anything is registered, so a clash leaves no trace. */
function assertNoToolClash(registry: AiToolRegistry, tools: AiTool[]): void {
  const seen = new Set<string>();
  for (const { def } of tools) {
    if (registry.get(def.name) || seen.has(def.name)) throw new Error(`AI tool "${def.name}" is already registered`);
    seen.add(def.name);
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

export async function loadServerPlugins(opts: LoadServerPluginsOptions): Promise<LoadServerPluginsResult> {
  const enabledByDefault = new Map(opts.plugins.map((p) => [p.name, p.enabled]));
  const plan = planPlugins(
    opts.plugins.map((p) => p.name),
    opts.readPackageJson
  );
  for (const { message } of plan.skipped) opts.log(message);

  const parent = Router();
  let mounted = false;
  const loaded: LoadedPlugin[] = [];

  for (const accepted of plan.accepted) {
    const plugin: LoadedPlugin = {
      name: accepted.name,
      id: accepted.id,
      enabledByDefault: enabledByDefault.get(accepted.name) ?? true,
    };
    if (!accepted.hasServer) {
      loaded.push(plugin);
      continue;
    }
    try {
      const staged = await runEntry(await opts.importServerEntry(plugin.name), plugin.id);
      assertNoToolClash(opts.toolRegistry, staged.tools);
      for (const tool of staged.tools) opts.toolRegistry.register({ ...tool, enabled: () => isPluginEnabled(plugin) });
      if (staged.router) {
        parent.use(`/${plugin.id}`, onlyWhileEnabled(plugin), staged.router as RequestHandler);
        mounted = true;
      }
      loaded.push(plugin);
    } catch (err) {
      opts.log(`[plugins] Skipping plugin "${plugin.name}": its server entry failed: ${oneLine(err)}`);
    }
  }

  return { router: mounted ? parent : null, loaded };
}
