"use client";

import { useQuery } from "@tanstack/react-query";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { apiGet } from "../lib/api";
import { isHere, WORKSPACE_PATH } from "../lib/appPages";
import { matchPaletteCommands, type PaletteCommand } from "../lib/paletteCommands";
import { PLUGIN_SETTINGS_QUERY_KEY, PLUGINS_PATH, type PluginsResponse } from "../lib/pluginSettings";
import { useIsAdmin } from "../lib/useWebSession";
import { normalizeSymbol } from "../lib/symbol";
import { paletteWatchlistId, useWatchlists } from "../lib/watchlists";
import { useTerminal } from "../store/terminal";
import { useLeaveGuard } from "./leaveGuard";
import { useShownPluginPages } from "./useShownPluginPages";
import { useSymbolSearch, type SearchResult } from "../lib/symbolSearch";

export default function CommandPalette() {
  const open = useTerminal((s) => s.commandOpen);
  const setOpen = useTerminal((s) => s.setCommandOpen);
  const setActiveSymbol = useTerminal((s) => s.setActiveSymbol);
  const widgets = useTerminal((s) => s.widgets);
  const lists = useWatchlists();
  const setTourOpen = useTerminal((s) => s.setTourOpen);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const router = useRouter();
  const pathname = usePathname();
  const confirmLeave = useLeaveGuard();

  const { data: results = [] } = useSymbolSearch(query, open);

  useEffect(() => {
    if (open) {
      setQuery("");
      setSelected(0);
      setTimeout(() => inputRef.current?.focus(), 30);
    }
  }, [open]);

  // The installed Plugins, for a "Plugins: <name>" command each (eodgooch/OpenTerminal#252). Until they load, or if
  // they can't, the palette still offers Plugins.
  const { data: plugins } = useQuery({
    queryKey: PLUGIN_SETTINGS_QUERY_KEY,
    queryFn: () => apiGet<PluginsResponse>(PLUGINS_PATH),
    enabled: open,
  });

  // The Plugins commands are only an Admin's (#64).
  const admin = useIsAdmin() === true;
  // A command per switched-on Plugin's page (ADR-0027, #146), for every User.
  const pages = useShownPluginPages();

  // Commands (e.g. Settings) come first, then symbol results; one selection runs across both.
  const commands = matchPaletteCommands(query, plugins?.plugins, admin, pages);
  const total = commands.length + results.length;

  useEffect(() => setSelected(0), [results.length, commands.length]);

  if (!open) return null;

  // Opened from a page other than the Workspace (#52), a symbol and the Tour both go to the
  // Workspace, whose chart and widgets they are for; leaving a page with unsaved edits asks first.
  const goTo = (href: string | undefined): boolean => {
    if (!href || isHere(href, pathname)) return true;
    if (!confirmLeave()) return false;
    router.push(href);
    return true;
  };

  const pick = (r: SearchResult, watch = false) => {
    if (!goTo(WORKSPACE_PATH)) return;
    setActiveSymbol(r.symbol);
    // Shift+Enter adds it to the list the first Watchlist widget shows, or the User's first (#196).
    const watchlistId = lists.watchlists && paletteWatchlistId(widgets, lists.watchlists);
    const symbol = normalizeSymbol(r.symbol);
    if (watch && watchlistId !== undefined && symbol) {
      lists.addSymbol(watchlistId, symbol).catch((err: unknown) => console.warn("Couldn't add it to the Watchlist:", err));
    }
    setOpen(false);
  };

  const run = (command: PaletteCommand) => {
    if (!goTo(command.id === "tour" ? WORKSPACE_PATH : command.href)) return;
    setOpen(false);
    if (command.id === "tour") setTourOpen(true);
  };

  const pickSelected = (watch: boolean) => {
    if (selected < commands.length) run(commands[selected]);
    else if (results[selected - commands.length]) pick(results[selected - commands.length], watch);
  };

  return (
    <div
      className="fixed inset-0 bg-black/70 z-50 flex items-start justify-center pt-24"
      onClick={() => setOpen(false)}
    >
      <div
        className="w-[560px] bg-[var(--panel)] border border-[var(--amber-dim)]"
        onClick={(e) => e.stopPropagation()}
      >
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") setOpen(false);
            if (e.key === "ArrowDown") setSelected((s) => Math.min(s + 1, total - 1));
            if (e.key === "ArrowUp") setSelected((s) => Math.max(s - 1, 0));
            if (e.key === "Enter") pickSelected(e.shiftKey);
          }}
          placeholder="Ticker, company, ETF, crypto, index, or Settings…  (Enter = load · Shift+Enter = load + watchlist)"
          className="w-full !border-0 !border-b !border-[var(--border)] px-3 py-2 text-[13px]"
        />
        <div className="max-h-80 overflow-auto">
          {commands.map((c, i) => (
            <div
              key={c.id}
              onClick={() => run(c)}
              className={`px-3 py-1.5 flex gap-3 cursor-pointer ${
                i === selected ? "bg-[#1f1a10] text-[var(--amber)]" : "hover:bg-[#161616]"
              }`}
            >
              <span className="min-w-24 font-bold">{c.label}</span>
              <span className="flex-1 truncate dim">{c.hint}</span>
              <span className="dim w-16 text-right">command</span>
            </div>
          ))}
          {results.map((r, i) => (
            <div
              key={r.symbol + i}
              onClick={() => pick(r)}
              className={`px-3 py-1.5 flex gap-3 cursor-pointer ${
                i + commands.length === selected ? "bg-[#1f1a10] text-[var(--amber)]" : "hover:bg-[#161616]"
              }`}
            >
              <span className="w-24 font-bold">{r.symbol}</span>
              <span className="flex-1 truncate">{r.name}</span>
              <span className="dim">{r.exchange}</span>
              <span className="dim w-16 text-right">{r.type}</span>
            </div>
          ))}
          {query && total === 0 && (
            <div className="px-3 py-3 dim">No results for “{query}”</div>
          )}
        </div>
      </div>
    </div>
  );
}
