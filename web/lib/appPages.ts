// The web app's pages (ADR-0018, #52): the Workspace, the Accounts page and the Settings page,
// one TopBar tab each, then a tab per Plugin page (ADR-0027, #146), and which one a URL belongs
// to, kept free of React like settingsPage.ts.

import { APP_LABELS, APP_PATHS } from "@crimsoncowlabs/el-dorado-settings-catalogue/help";
import { pluginPageHref, pluginPageOf, pluginPageTabId, type PluginPageEntry } from "./pluginPages";
import { SETTINGS_PATH, settingsHref } from "./settingsPage";

export const WORKSPACE_PATH = APP_PATHS.WORKSPACE;
export const ACCOUNTS_PATH = APP_PATHS.ACCOUNTS;

export type AppPageId = "workspace" | "accounts" | "settings";

export type AppPage = { id: AppPageId; label: string; href: string };

/** The TopBar's tabs, in order. */
export const APP_PAGES: AppPage[] = [
  { id: "workspace", label: APP_LABELS.WORKSPACE, href: WORKSPACE_PATH },
  { id: "accounts", label: APP_LABELS.ACCOUNTS, href: ACCOUNTS_PATH },
  { id: "settings", label: APP_LABELS.SETTINGS, href: settingsHref() },
];

/** A path without its trailing slashes, "/" staying "/". */
export function normalizePath(pathname: string): string {
  return pathname.replace(/\/+$/, "") || WORKSPACE_PATH;
}

/** Whether a link to `href` stays on the URL shown, so leaving it needn't ask. */
export function isHere(href: string, pathname: string): boolean {
  return normalizePath(href) === normalizePath(pathname);
}

function within(path: string, root: string): boolean {
  return path === root || path.startsWith(`${root}/`);
}

/** The page a path belongs to, its tab marked; undefined for any other path (sign-in, setup). */
export function appPageOf(pathname: string): AppPageId | undefined {
  const path = normalizePath(pathname);
  if (path === WORKSPACE_PATH) return "workspace";
  if (within(path, ACCOUNTS_PATH)) return "accounts";
  if (within(path, SETTINGS_PATH)) return "settings";
  return undefined;
}

/** A TopBar tab: a built-in page's, or a Plugin page's, whose id is `page:<plugin id>`. */
export type AppTab = { id: string; label: string; href: string };

/** The TopBar's tabs, in order: the built-in pages, then the shown Plugin pages (#146). */
export function appTabs(pluginPages: readonly PluginPageEntry[]): AppTab[] {
  return [
    ...APP_PAGES,
    ...pluginPages.map((page) => ({ id: pluginPageTabId(page.pluginId), label: page.label, href: pluginPageHref(page.pluginId) })),
  ];
}

/** The id of the tab a path belongs to, a Plugin page's on every path below it; undefined for any other. */
export function appTabOf(pathname: string): string | undefined {
  const page = pluginPageOf(normalizePath(pathname));
  return page ? pluginPageTabId(page.pluginId) : appPageOf(pathname);
}
