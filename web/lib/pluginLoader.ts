import { PLUGIN_ROUTE_PREFIX, type PluginWidgetDefinition, type WebPluginApi } from "@openterminal/plugin-api";
import type { WidgetDefinition, WidgetRegistry } from "./widgetRegistry";

/**
 * One entry of the build-time generated module (generated/webPlugins.ts, written by
 * scripts/generate-plugin-entries.mjs). By the time a plugin is listed there it has already
 * passed the pluginApi major-version check, which runs at build time so an incompatible
 * plugin's code never enters the bundle.
 */
export type GeneratedWebPlugin = {
  /** npm package name. */
  name: string;
  /** The plugin's manifest id; its server routes live under /api/plugins/<id>. */
  id: string;
  /** The default export of the package's "./web" entry. */
  entry: unknown;
};

type Deps = {
  registerWidget: WidgetRegistry["register"];
  getWidget: WidgetRegistry["get"];
  /** Receives one line per skipped plugin. */
  log: (line: string) => void;
};

function oneLine(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).replace(/\s*\n\s*/g, " ");
}

/**
 * Runs each plugin's web entry with a WebPluginApi and registers its widgets after the
 * built-ins, through the same registerWidget the built-ins use (ADR-0008). A plugin whose
 * entry throws, or whose widget type is already taken, is skipped with one log line and
 * none of its widgets are registered, so a bad plugin never breaks the workspace.
 * Returns the names of the plugins that loaded.
 */
export function registerWebPlugins(plugins: readonly GeneratedWebPlugin[], deps: Deps): string[] {
  const loaded: string[] = [];
  for (const plugin of plugins) {
    try {
      if (typeof plugin.entry !== "function") {
        throw new Error("its default export must be a function (api) => void");
      }
      // Held back until the whole entry has run, so a failure halfway leaves no trace.
      const staged: WidgetDefinition[] = [];
      const api: WebPluginApi = {
        pluginId: plugin.id,
        routePath: (path) => `${PLUGIN_ROUTE_PREFIX}/${plugin.id}${path.startsWith("/") ? path : `/${path}`}`,
        registerWidget: (def: PluginWidgetDefinition) => {
          staged.push({ ...def, pluginId: plugin.id });
        },
      };
      plugin.entry(api);
      const seen = new Set<string>();
      for (const def of staged) {
        if (deps.getWidget(def.type) || seen.has(def.type)) throw new Error(`Widget type "${def.type}" is already registered`);
        seen.add(def.type);
      }
      for (const def of staged) deps.registerWidget(def);
      loaded.push(plugin.name);
    } catch (err) {
      deps.log(`[plugins] Skipping plugin "${plugin.name}": its web entry failed: ${oneLine(err)}`);
    }
  }
  return loaded;
}
