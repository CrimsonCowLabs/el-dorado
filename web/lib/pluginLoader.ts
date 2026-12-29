import {
  PLUGIN_ROUTE_PREFIX,
  type PluginPageDefinition,
  type PluginTourStep,
  type PluginWidgetDefinition,
  type WebPluginApi,
} from "@crimsoncowlabs/el-dorado-plugin-api";
import { dailyPriceBars, type DailyPriceBarsReader } from "./dailyPriceBars";
import type { LoadedPluginPage } from "./pluginPages";
import type { LoadedPluginTourStep } from "./tour";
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
  /** Receives each loaded plugin's Tour steps (Plugin API 1.1.0, eodgooch/OpenTerminal#178), in order. */
  registerTourStep: (step: LoadedPluginTourStep) => void;
  /** Receives each loaded plugin's page (Plugin API 2.12.0, ADR-0027, #146), in order. */
  registerPage: (page: LoadedPluginPage) => void;
  /** Receives one line per skipped plugin. */
  log: (line: string) => void;
  /** Every plugin's `dailyPriceBars` (Plugin API 2.12.0, #147): one shared, paced reader. */
  dailyPriceBars?: DailyPriceBarsReader;
};

const TOUR_STEP_FIELDS = ["id", "target", "title", "body"] as const;

/** Copies only the four fields a plugin may set, so it can't pass a widget, a pluginId or
 * needsLlmProvider of its own. */
function checkedTourStep(step: PluginTourStep): PluginTourStep {
  for (const field of TOUR_STEP_FIELDS) {
    const value = (step as Partial<PluginTourStep> | undefined)?.[field];
    if (typeof value !== "string" || value.trim() === "") throw new Error(`A tour step's ${field} must be a non-empty string`);
  }
  return { id: step.id, target: step.target, title: step.title, body: step.body };
}

/** Copies only the two fields a plugin may set, so it can't pass a pluginId of its own. */
function checkedPage(def: PluginPageDefinition): PluginPageDefinition {
  const { label, component } = (def ?? {}) as Partial<PluginPageDefinition>;
  if (typeof label !== "string" || label.trim() === "") throw new Error("A page's label must be a non-empty string");
  // A function component or class, or an object such as React.memo's or React.lazy's.
  if (typeof component !== "function" && (typeof component !== "object" || component === null)) {
    throw new Error("A page's component must be a React component");
  }
  return { label, component };
}

function oneLine(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).replace(/\s*\n\s*/g, " ");
}

/**
 * Runs each plugin's web entry with a WebPluginApi and registers its widgets after the
 * built-ins, through the same registerWidget the built-ins use (ADR-0008), and hands on its
 * Tour steps (Plugin API 1.1.0, eodgooch/OpenTerminal#178) and its page (Plugin API 2.12.0, ADR-0027, #146), and
 * gives it `dailyPriceBars` (Plugin API 2.12.0, #147) to read a symbol's daily Price Bars. A
 * plugin whose entry throws, whose widget type is already taken, whose tour step is bad, or that
 * registers a bad page or a second one is skipped with one log line and none of its widgets,
 * steps or page are registered, so a bad plugin never breaks the workspace.
 *
 * A step's target lives inside one of the plugin's own widgets, so a plugin with steps must
 * register a widget. When it registers exactly one, that widget is the one the step's Add
 * it now adds; with several, the loader can't tell which holds the target, and the step's
 * centered card offers none.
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
      const stagedSteps: PluginTourStep[] = [];
      let stagedPage: PluginPageDefinition | undefined;
      const api: WebPluginApi = {
        pluginId: plugin.id,
        routePath: (path) => `${PLUGIN_ROUTE_PREFIX}/${plugin.id}${path.startsWith("/") ? path : `/${path}`}`,
        registerWidget: (def: PluginWidgetDefinition) => {
          // WidgetBody renders a Plugin's component with the Plugin API's PluginWidgetInstance
          // (pluginWidgetInstance, #167), not the core's WidgetInstance.
          staged.push({ ...def, component: def.component as unknown as WidgetDefinition["component"], pluginId: plugin.id });
        },
        registerTourStep: (step: PluginTourStep) => {
          const checked = checkedTourStep(step);
          if (stagedSteps.some((s) => s.id === checked.id)) throw new Error(`Tour step "${checked.id}" is already registered`);
          stagedSteps.push(checked);
        },
        registerPage: (def: PluginPageDefinition) => {
          if (stagedPage) throw new Error("A plugin may register only one page");
          stagedPage = checkedPage(def);
        },
        dailyPriceBars: deps.dailyPriceBars ?? dailyPriceBars,
      };
      plugin.entry(api);
      const seen = new Set<string>();
      for (const def of staged) {
        if (deps.getWidget(def.type) || seen.has(def.type)) throw new Error(`Widget type "${def.type}" is already registered`);
        seen.add(def.type);
      }
      if (stagedSteps.length > 0 && staged.length === 0) {
        throw new Error("A tour step needs a widget of the plugin's own to point into");
      }
      const widget = staged.length === 1 ? staged[0].type : undefined;
      for (const def of staged) deps.registerWidget(def);
      for (const step of stagedSteps) {
        deps.registerTourStep({ ...step, id: `${plugin.id}.${step.id}`, pluginId: plugin.id, ...(widget ? { widget } : {}) });
      }
      if (stagedPage) deps.registerPage({ ...stagedPage, pluginId: plugin.id });
      loaded.push(plugin.name);
    } catch (err) {
      deps.log(`[plugins] Skipping plugin "${plugin.name}": its web entry failed: ${oneLine(err)}`);
    }
  }
  return loaded;
}
