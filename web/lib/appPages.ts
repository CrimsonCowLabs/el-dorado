// The web app's pages (ADR-0018, #52): the Workspace, the Accounts page and the Settings page,
// one TopBar tab each, and which one a URL belongs to, kept free of React like settingsPage.ts.

import { SETTINGS_PATH, settingsHref } from "./settingsPage";

export const WORKSPACE_PATH = "/";
export const ACCOUNTS_PATH = "/accounts";

export type AppPageId = "workspace" | "accounts" | "settings";

export type AppPage = { id: AppPageId; label: string; href: string };

/** The TopBar's tabs, in order. */
export const APP_PAGES: AppPage[] = [
  { id: "workspace", label: "Workspace", href: WORKSPACE_PATH },
  { id: "accounts", label: "Accounts", href: ACCOUNTS_PATH },
  { id: "settings", label: "Settings", href: settingsHref() },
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
