// The API server's plugin loader (ADR-0008, #145). At start-up, after the built-in AI tools
// are registered, it loads each configured plugin's server entry and hands it a small
// ServerPluginApi to register AI tools (into the shared AI tool registry) and one Express
// router (mounted at /api/plugins/<id>, behind requireApiKey; see mount.ts).
//
// A bad plugin never takes the server down: one that isn't installed, targets another
// pluginApi major, throws while loading or registering, or collides with an existing tool
// name is skipped with exactly one log line, and none of its registrations land.
import { Router, type RequestHandler } from "express";
import { PLUGIN_ROUTE_PREFIX, type PluginAiTool, type PluginRouter, type ServerPluginApi } from "@openterminal/plugin-api";
import { planPlugins } from "@openterminal/plugin-api/loader";
import type { AiTool, AiToolRegistry } from "../llm/toolRegistry.js";
import { createHostedApiClient } from "./hostedApiClient.js";

export interface LoadServerPluginsOptions {
  /** Package names from the plugins config, in load order. */
  pluginNames: readonly string[];
  /** The installed package's parsed package.json, or null if it isn't installed. */
  readPackageJson: (name: string) => unknown;
  /** Imports the package's "./server" entry module. */
  importServerEntry: (name: string) => Promise<unknown>;
  toolRegistry: AiToolRegistry;
  /** Receives one line per skipped plugin. */
  log: (line: string) => void;
}

export interface LoadServerPluginsResult {
  /** Every loaded plugin's router under its id, or null when no plugin registered one. */
  router: Router | null;
  /** Package names of the plugins that loaded, in load order. */
  loaded: string[];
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

export async function loadServerPlugins(opts: LoadServerPluginsOptions): Promise<LoadServerPluginsResult> {
  const plan = planPlugins(opts.pluginNames, opts.readPackageJson);
  for (const { message } of plan.skipped) opts.log(message);

  const parent = Router();
  let mounted = false;
  const loaded: string[] = [];

  for (const plugin of plan.accepted) {
    if (!plugin.hasServer) {
      loaded.push(plugin.name);
      continue;
    }
    try {
      const staged = await runEntry(await opts.importServerEntry(plugin.name), plugin.id);
      assertNoToolClash(opts.toolRegistry, staged.tools);
      for (const tool of staged.tools) opts.toolRegistry.register(tool);
      if (staged.router) {
        parent.use(`/${plugin.id}`, staged.router as RequestHandler);
        mounted = true;
      }
      loaded.push(plugin.name);
    } catch (err) {
      opts.log(`[plugins] Skipping plugin "${plugin.name}": its server entry failed: ${oneLine(err)}`);
    }
  }

  return { router: mounted ? parent : null, loaded };
}
