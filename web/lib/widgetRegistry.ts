import type { ComponentType } from "react";
import type { WidgetInstance } from "../store/terminal";

/**
 * Everything the workspace needs to know about one kind of widget. This is the single
 * place a widget is wired in (issue eodgooch/OpenTerminal#143): the add-widget menu, the panel renderer and
 * addWidget's default size all read from here. Built-ins register through the same
 * registerWidget a Plugin's web entry will use (ADR-0008, eodgooch/OpenTerminal#145), so the shape stays
 * generic: nothing here knows which widgets exist.
 */
export type WidgetDefinition = {
  /** Stored as WidgetInstance.type in the persisted workspace, so never rename one. */
  type: string;
  /** Panel title bar text. */
  title: string;
  /** Add-widget menu text, which is terser and upper-case unlike the panel title. */
  menuLabel: string;
  /** Widgets that don't care about the instance can ignore the prop. */
  component: ComponentType<{ widget: WidgetInstance }>;
  /** Shows the ticker tag and the link-to-active-symbol toggle in the title bar. */
  symbolAware: boolean;
  /** Grid size (12 columns, 30px rows) a freshly added widget starts at. */
  defaultSize: { w: number; h: number };
  /** Key that adds this widget together with Alt, shown as ⌥<key> in the menu. */
  shortcut?: string;
  /** The Plugin it comes from, set by the plugin loader; none for a built-in. A switched-off
   * Plugin's widgets leave the add-widget menu and show a placeholder (ADR-0010, eodgooch/OpenTerminal#176). */
  pluginId?: string;
};

export type WidgetRegistry = {
  register: (def: WidgetDefinition) => void;
  get: (type: string) => WidgetDefinition | undefined;
  /** In registration order, which is the add-widget menu's order. */
  list: () => readonly WidgetDefinition[];
};

export function createWidgetRegistry(): WidgetRegistry {
  // A Map keeps insertion order, so registration order is the menu order for free.
  const defs = new Map<string, WidgetDefinition>();
  return {
    register(def) {
      // Fail loudly: silently replacing a widget would let a plugin hijack a built-in's
      // persisted panels, and silently ignoring it would hide a plugin's bug.
      if (defs.has(def.type)) {
        throw new Error(`Widget type "${def.type}" is already registered`);
      }
      defs.set(def.type, def);
    },
    get: (type) => defs.get(type),
    list: () => [...defs.values()],
  };
}

// The app's one registry. Exported as plain functions so callers (and later plugins)
// never hold the registry object itself.
const registry = createWidgetRegistry();
export const registerWidget = registry.register;
export const getWidget = registry.get;
export const listWidgets = registry.list;
