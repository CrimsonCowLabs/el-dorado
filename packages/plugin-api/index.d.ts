// The OpenTerminal Plugin API surface (ADR-0008): what a plugin's server and web entries are
// given and what they may register. Deliberately structural (no imports from the core and
// no express dependency) so plugins, the API server and the web app can all depend on this
// package without any import cycle.
//
// A plugin is an npm package whose package.json declares
//   "openterminal": { "id": "<lower-case-id>", "pluginApi": 1 }
// and exports a server entry ("./server") and/or a web entry ("./web"), each with a default
// export of the matching *Entry function type below.
//
// Contains no licensing code, by design (ADR-0008).

import type { ComponentType } from "react";

/** The Plugin API version the core implements. */
export declare const PLUGIN_API_VERSION: "1.0.0";
/** The major a plugin must declare as `openterminal.pluginApi` to be loaded. */
export declare const PLUGIN_API_MAJOR: number;
/** A plugin's router is mounted at `${PLUGIN_ROUTE_PREFIX}/<plugin id>` on the API server. */
export declare const PLUGIN_ROUTE_PREFIX: "/api/plugins";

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
}

/** The default export of a plugin's "./web" entry. Called once, synchronously, when the web app loads. */
export type WebPluginEntry = (api: WebPluginApi) => void;
