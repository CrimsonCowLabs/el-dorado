"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";
import { renamedLocalStorage } from "../lib/renamedStorage";
import { normalizeSymbol } from "../lib/symbol";
import { getWidget } from "../lib/widgetRegistry";
import { workspaceOf, type Workspace } from "../lib/workspaceSync";

// Any type id the widget registry knows, built-in or (from eodgooch/OpenTerminal#145) a plugin's. It's an open
// string rather than a union because the registry, not this file, decides which exist, and
// a persisted workspace may hold a type that is no longer registered (Workspace renders a
// placeholder for those).
export type WidgetType = string;

export type WidgetInstance = {
  id: string;
  type: WidgetType;
  symbol?: string;
  linked: boolean; // follows the globally active symbol
  /** The widget's own saved state, kept with the Workspace (#158): the chart's Bar Interval,
   * view, chart type, Indicators, EXT and pane sizes (lib/chartState.ts). Plain JSON; each
   * widget type reads its own and defaults what it doesn't find. */
  state?: Record<string, unknown>;
};

export type LayoutItem = { i: string; x: number; y: number; w: number; h: number };

type TerminalState = {
  activeSymbol: string;
  widgets: WidgetInstance[];
  layout: LayoutItem[];
  watchlist: string[];
  commandOpen: boolean;
  /** The Tour (ADR-0010, eodgooch/OpenTerminal#175) is running. Not persisted, so a reload never restarts it. */
  tourOpen: boolean;
  /** The widget filling the Workspace (#158), or null for the grid. Not persisted, and the
   * grid's layout is never changed by it, so restoring shows the grid as it was. */
  maximizedWidget: string | null;
  setMaximizedWidget: (id: string | null) => void;
  setActiveSymbol: (s: string) => void;
  setCommandOpen: (open: boolean) => void;
  setTourOpen: (open: boolean) => void;
  addWidget: (type: WidgetType, symbol?: string) => void;
  removeWidget: (id: string) => void;
  setWidgetSymbol: (id: string, symbol: string) => void;
  toggleLinked: (id: string) => void;
  setWidgetState: (id: string, state: Record<string, unknown>) => void;
  setLayout: (layout: LayoutItem[]) => void;
  addToWatchlist: (s: string) => void;
  removeFromWatchlist: (s: string) => void;
  resetWorkspace: () => void;
};

const DEFAULT_WIDGETS: WidgetInstance[] = [
  { id: "w-chart", type: "chart", linked: true },
  { id: "w-quote", type: "quote", linked: true },
  { id: "w-watchlist", type: "watchlist", linked: false },
  { id: "w-news", type: "news", linked: true },
  { id: "w-macro", type: "macro", linked: false },
];

const DEFAULT_LAYOUT: LayoutItem[] = [
  { i: "w-chart", x: 0, y: 0, w: 7, h: 12 },
  { i: "w-quote", x: 7, y: 0, w: 5, h: 6 },
  { i: "w-watchlist", x: 7, y: 6, w: 5, h: 6 },
  { i: "w-news", x: 0, y: 12, w: 7, h: 7 },
  { i: "w-macro", x: 7, y: 12, w: 5, h: 7 },
];

/** The Workspace a browser with nothing saved shows (ADR-0017: it never seeds the server's). */
export const DEFAULT_WORKSPACE: Workspace = {
  activeSymbol: "AAPL",
  widgets: DEFAULT_WIDGETS,
  layout: DEFAULT_LAYOUT,
  watchlist: ["AAPL", "MSFT", "NVDA", "TSLA", "AMZN", "GOOGL", "META", "SPY"],
};

// Only reached for a type nothing registered, which the add-widget menu can't offer; it
// keeps addWidget total rather than writing a layout item with no size.
const FALLBACK_SIZE = { w: 6, h: 8 };

export const useTerminal = create<TerminalState>()(
  persist(
    (set) => ({
      ...DEFAULT_WORKSPACE,
      commandOpen: false,
      tourOpen: false,
      maximizedWidget: null,
      setMaximizedWidget: (id) => set({ maximizedWidget: id }),
      setActiveSymbol: (s) => {
        const sym = normalizeSymbol(s);
        if (sym) set({ activeSymbol: sym });
      },
      setCommandOpen: (open) => set({ commandOpen: open }),
      setTourOpen: (open) => set({ tourOpen: open }),
      addWidget: (type, symbol) =>
        set((st) => {
          const id = `w-${type}-${Date.now()}`;
          const size = getWidget(type)?.defaultSize ?? FALLBACK_SIZE;
          const maxY = st.layout.reduce((m, l) => Math.max(m, l.y + l.h), 0);
          return {
            widgets: [...st.widgets, { id, type, symbol, linked: !symbol }],
            layout: [...st.layout, { i: id, x: 0, y: maxY, ...size }],
          };
        }),
      removeWidget: (id) =>
        set((st) => ({
          widgets: st.widgets.filter((w) => w.id !== id),
          layout: st.layout.filter((l) => l.i !== id),
          maximizedWidget: st.maximizedWidget === id ? null : st.maximizedWidget,
        })),
      setWidgetSymbol: (id, symbol) => {
        const sym = normalizeSymbol(symbol);
        if (!sym) return;
        set((st) => ({
          widgets: st.widgets.map((w) => (w.id === id ? { ...w, symbol: sym, linked: false } : w)),
        }));
      },
      toggleLinked: (id) =>
        set((st) => ({
          widgets: st.widgets.map((w) => (w.id === id ? { ...w, linked: !w.linked } : w)),
        })),
      setWidgetState: (id, state) =>
        set((st) => ({
          widgets: st.widgets.map((w) => (w.id === id ? { ...w, state } : w)),
        })),
      setLayout: (layout) => set({ layout }),
      addToWatchlist: (s) => {
        const sym = normalizeSymbol(s);
        if (!sym) return;
        set((st) => ({
          watchlist: st.watchlist.includes(sym) ? st.watchlist : [...st.watchlist, sym],
        }));
      },
      removeFromWatchlist: (s) => set((st) => ({ watchlist: st.watchlist.filter((x) => x !== s) })),
      resetWorkspace: () => set({ widgets: DEFAULT_WIDGETS, layout: DEFAULT_LAYOUT }),
    }),
    // The local copy of the Workspace (ADR-0017, #43): a cache of the server's, shown at once on
    // load and kept in step with it by lib/workspaceSync.ts. Only the Workspace is kept, never
    // whether the Command Palette, Settings or the Tour is open, and a copy saved before #43
    // (which kept commandOpen) restores only its Workspace.
    {
      name: "eldorado-workspace",
      storage: renamedLocalStorage("openterminal-workspace"),
      partialize: (state): Workspace => workspaceOf(state),
      merge: (persisted, current) => {
        const saved = (persisted ?? {}) as Partial<Workspace>;
        return {
          ...current,
          activeSymbol: saved.activeSymbol ?? current.activeSymbol,
          widgets: saved.widgets ?? current.widgets,
          layout: saved.layout ?? current.layout,
          watchlist: saved.watchlist ?? current.watchlist,
        };
      },
    }
  )
);

/** Symbol a widget should display: its own, or the active one when linked. */
export function useWidgetSymbol(widget: WidgetInstance): string {
  const active = useTerminal((s) => s.activeSymbol);
  return widget.linked ? active : widget.symbol ?? active;
}
