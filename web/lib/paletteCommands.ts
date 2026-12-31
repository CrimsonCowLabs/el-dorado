// Commands the Command Palette offers alongside symbol search. Each one names a store
// action by id, or a page to go to by `href`; CommandPalette maps the id to what it does.

import { ACCOUNTS_PATH, WORKSPACE_PATH } from "./appPages";
import { pluginPageHref, pluginPageTabId, type PluginPageEntry } from "./pluginPages";
import { pluginsPageHref } from "./pluginsPage";
import { settingsHref } from "./settingsPage";

export type PaletteCommandId =
  | "workspace"
  | "accounts"
  | "settings"
  | "tour"
  | "plugins"
  | `plugin:${string}`
  | `page:${string}`;

export type PaletteCommand = { id: PaletteCommandId; label: string; hint: string; href?: string };

export const PALETTE_COMMANDS: PaletteCommand[] = [
  // A command per page under the TopBar's tabs (ADR-0018, #52).
  { id: "workspace", label: "Workspace", hint: "The Workspace: your widgets, chart and watchlist", href: WORKSPACE_PATH },
  { id: "accounts", label: "Accounts", hint: "The Accounts page: what your Portfolios are worth", href: ACCOUNTS_PATH },
  { id: "settings", label: "Settings", hint: "The Settings page: LLM Provider, market data, passkeys and password", href: settingsHref() },
  { id: "plugins", label: "Plugins", hint: "Each Plugin's item in Settings: switch, set up and check Plugins", href: pluginsPageHref() },
  { id: "tour", label: "Take the tour", hint: "A walk through the workspace" },
];

/** Shorter queries are left to symbol search, so a ticker like "SE" never opens a command. */
const MIN_QUERY_LENGTH = 3;

/** One "Plugins: <name>" command per installed Plugin, opening its item on the Plugins page (eodgooch/OpenTerminal#252). */
function pluginCommands(plugins: ReadonlyArray<{ id: string; name: string }>): PaletteCommand[] {
  return plugins.map((p) => ({
    id: `plugin:${p.id}`,
    label: `Plugins: ${p.name}`,
    hint: "Its Plugin item in Settings",
    href: pluginsPageHref(p.id),
  }));
}

/** One command per shown Plugin page (Plugin API 2.12.0, ADR-0027, #146), opening it. */
function pageCommands(pages: readonly PluginPageEntry[]): PaletteCommand[] {
  return pages.map((p) => ({
    id: pluginPageTabId(p.pluginId),
    label: p.label,
    hint: `A page from the ${p.pluginId} Plugin`,
    href: pluginPageHref(p.pluginId),
  }));
}

/** The commands whose name starts with what's typed (case-insensitive). None for an empty
 * or short query, so Enter on an empty palette still does nothing. `plugins` are the
 * installed Plugins, in `plugins` config order; their commands follow Plugins. The Plugins page
 * is the server's (ADR-0021, #64), so a User who isn't an Admin (`admin` false) gets none of them.
 * `pages` are the Plugin pages the TopBar shows (#146), whose commands follow the built-in pages'. */
export function matchPaletteCommands(
  query: string,
  plugins: ReadonlyArray<{ id: string; name: string }> = [],
  admin = true,
  pages: readonly PluginPageEntry[] = []
): PaletteCommand[] {
  const q = query.trim().toLowerCase();
  if (q.length < MIN_QUERY_LENGTH) return [];
  const commands = PALETTE_COMMANDS.flatMap((c) => {
    if (c.id === "settings") return [c, ...pageCommands(pages)];
    if (c.id !== "plugins") return [c];
    return admin ? [c, ...pluginCommands(plugins)] : [];
  });
  return commands.filter((c) => c.label.toLowerCase().startsWith(q));
}
