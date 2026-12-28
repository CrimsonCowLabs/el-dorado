// Plugin pages (Plugin API 2.12.0, ADR-0027, #146): the page each Plugin's web entry registered,
// which URL belongs to which, and which of them the TopBar and the Command Palette offer. Kept
// free of React components like appPages.ts; PluginPageScreen draws a page.

import { PLUGIN_PAGE_PREFIX, type PluginPageDefinition } from "@crimsoncowlabs/el-dorado-plugin-api";
import type { DisabledPlugins } from "./pluginAvailability";

/** A page as the plugin loader hands it on: the plugin's definition and the Plugin it is from. */
export type LoadedPluginPage = PluginPageDefinition & { pluginId: string };

/** What the TopBar and the Command Palette name a page by. */
export type PluginPageEntry = Pick<LoadedPluginPage, "pluginId" | "label">;

/** The id of a Plugin page's TopBar tab and Command Palette command. */
export function pluginPageTabId(pluginId: string): `page:${string}` {
  return `page:${pluginId}`;
}

const registered: LoadedPluginPage[] = [];

/** Called by the plugin loader (components/allWidgets.ts) once per page, in `plugins` config order. */
export function registerPluginPage(page: LoadedPluginPage): void {
  registered.push(page);
}

/** Every loaded Plugin's page, switched on or off, in `plugins` config order. */
export function listPluginPages(): readonly LoadedPluginPage[] {
  return registered;
}

/** The URL of a Plugin page's view `to`, a path within the page such as "", "/topic/risk" or
 * "/topic/risk?sort=new". Anything without a leading "/", "?" or "#" is taken as below the root. */
export function pluginPageHref(pluginId: string, to = ""): string {
  const root = `${PLUGIN_PAGE_PREFIX}/${pluginId}`;
  if (to === "" || to === "/") return root;
  return /^[/?#]/.test(to) ? `${root}${to}` : `${root}/${to}`;
}

/** The Plugin page a path is on, and the path below the page's root, split and decoded; undefined
 * for any path outside /p/<plugin id>. */
export function pluginPageOf(pathname: string): { pluginId: string; path: string[] } | undefined {
  const root = `${PLUGIN_PAGE_PREFIX}/`;
  if (!pathname.startsWith(root)) return undefined;
  const [pluginId, ...rest] = pathname.slice(root.length).split("/");
  if (!pluginId) return undefined;
  const path = rest
    .filter((segment) => segment !== "")
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    });
  return { pluginId, path };
}

/** The pages the TopBar and the Command Palette offer: none of a switched-off Plugin's, and none
 * until the page knows which Plugins are switched off, so a switched-off one never flashes in. */
export function shownPluginPages(pages: readonly LoadedPluginPage[], disabled: DisabledPlugins): LoadedPluginPage[] {
  if (!disabled) return [];
  return pages.filter((page) => !disabled.has(page.pluginId));
}
