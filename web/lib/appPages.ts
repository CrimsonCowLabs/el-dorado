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

function within(path: string, root: string): boolean {
  return path === root || path.startsWith(`${root}/`);
}

/** The page a path belongs to, its tab marked; undefined for any other path (sign-in, setup). */
export function appPageOf(pathname: string): AppPageId | undefined {
  const path = pathname.replace(/\/+$/, "") || WORKSPACE_PATH;
  if (path === WORKSPACE_PATH) return "workspace";
  if (within(path, ACCOUNTS_PATH)) return "accounts";
  if (within(path, SETTINGS_PATH)) return "settings";
  return undefined;
}

/** Where focus goes in a menu of `count` items, from `current` (-1 for none), on a key; null
 * for a key the menu doesn't use. The arrows wrap at either end. */
export function nextMenuIndex(key: string, current: number, count: number): number | null {
  if (count === 0) return null;
  switch (key) {
    case "ArrowDown":
      return current < 0 ? 0 : (current + 1) % count;
    case "ArrowUp":
      return current < 0 ? count - 1 : (current - 1 + count) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}
