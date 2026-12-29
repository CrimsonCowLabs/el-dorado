"use client";

import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { BarInterval } from "../lib/chartState";
import { tileCharts as tiled, type TilePreset } from "../lib/chartTiling";
import {
  ACTIVE_GROUP,
  DEFAULT_LINK_SYNC,
  readLinkGroups,
  shownSymbol,
  widgetLink,
  type LinkGroup,
  type LinkGroupState,
  type LinkGroups,
  type LinkSync,
} from "../lib/linkGroups";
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
  /** Its own symbol, shown when it is in no link group. */
  symbol?: string;
  /** Its link group (#167, lib/linkGroups.ts): amber follows the active symbol, another colour
   * its group's symbol; null for none. Read through widgetLink(), never directly. */
  link?: LinkGroup | null;
  /** Before #167: true for the amber group, false for none. Read when `link` is missing, never written. */
  linked?: boolean;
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
  /** Each link group's own symbol and what its charts share (#167). */
  linkGroups: LinkGroups;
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
  /** Sets a widget's own symbol, taking it out of its link group (the title bar's ticker). */
  setWidgetSymbol: (id: string, symbol: string) => void;
  /** A symbol picked in a widget (the chart's symbol search): for its whole link group, or its own. */
  pickWidgetSymbol: (id: string, symbol: string) => void;
  /** Puts a widget in a link group, or none, without its symbol jumping: one joining a group
   * with no symbol yet gives it its own, and one leaving keeps the symbol it showed. */
  setWidgetLink: (id: string, group: LinkGroup | null) => void;
  /** Turns what a group's charts share on or off; turning on the Bar Interval's takes `interval`
   * (the chart it was turned on from) as the group's. */
  setLinkSync: (group: LinkGroup, change: Partial<LinkSync>, interval?: BarInterval) => void;
  /** The Bar Interval a group's charts share, while they share one. */
  setLinkInterval: (group: LinkGroup, interval: BarInterval) => void;
  /** Tiles `preset` chart widgets over the top `rows` grid rows (lib/chartTiling.ts). */
  tileCharts: (preset: TilePreset, rows: number) => void;
  setWidgetState: (id: string, state: Record<string, unknown>) => void;
  setLayout: (layout: LayoutItem[]) => void;
  addToWatchlist: (s: string) => void;
  removeFromWatchlist: (s: string) => void;
  resetWorkspace: () => void;
};

const DEFAULT_WIDGETS: WidgetInstance[] = [
  { id: "w-chart", type: "chart", link: ACTIVE_GROUP },
  { id: "w-quote", type: "quote", link: ACTIVE_GROUP },
  { id: "w-watchlist", type: "watchlist", link: null },
  { id: "w-news", type: "news", link: ACTIVE_GROUP },
  { id: "w-macro", type: "macro", link: null },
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
      linkGroups: {},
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
            widgets: [...st.widgets, { id, type, symbol, link: symbol ? null : ACTIVE_GROUP }],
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
          widgets: st.widgets.map((w) => (w.id === id ? withLink({ ...w, symbol: sym }, null) : w)),
        }));
      },
      pickWidgetSymbol: (id, symbol) => {
        const sym = normalizeSymbol(symbol);
        const widget = useTerminal.getState().widgets.find((w) => w.id === id);
        if (!sym || !widget) return;
        const group = widgetLink(widget);
        if (group === ACTIVE_GROUP) return set({ activeSymbol: sym });
        if (group === null) {
          return set((st) => ({ widgets: st.widgets.map((w) => (w.id === id ? { ...w, symbol: sym } : w)) }));
        }
        set((st) => ({ linkGroups: withGroup(st.linkGroups, group, { symbol: sym }) }));
      },
      setWidgetLink: (id, group) =>
        set((st) => {
          const widget = st.widgets.find((w) => w.id === id);
          if (!widget || widgetLink(widget) === group) return {};
          const shown = shownSymbol(widget, st.activeSymbol, st.linkGroups);
          let linkGroups = st.linkGroups;
          if (group !== null && group !== ACTIVE_GROUP && !st.linkGroups[group]?.symbol) {
            linkGroups = withGroup(linkGroups, group, { symbol: shown });
          }
          const next = group === null ? { ...widget, symbol: shown } : widget;
          return { linkGroups, widgets: st.widgets.map((w) => (w.id === id ? withLink(next, group) : w)) };
        }),
      setLinkSync: (group, change, interval) =>
        set((st) => {
          const sync = { ...groupState(st.linkGroups, group).sync, ...change };
          return { linkGroups: withGroup(st.linkGroups, group, { sync, ...(change.interval === true && interval && { interval }) }) };
        }),
      setLinkInterval: (group, interval) =>
        set((st) => ({ linkGroups: withGroup(st.linkGroups, group, { interval }) })),
      tileCharts: (preset, rows) =>
        set((st) => {
          // New charts join the first chart's group, showing what it shows.
          const first = st.widgets.find((w) => w.type === "chart");
          const group = first ? widgetLink(first) : ACTIVE_GROUP;
          const stamp = Date.now();
          return tiled(st, preset, rows, (n) => ({
            id: `w-chart-${stamp}-${n}`,
            type: "chart",
            link: group,
            ...(group === null && first && { symbol: shownSymbol(first, st.activeSymbol, st.linkGroups) }),
          }));
        }),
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
      resetWorkspace: () => set({ widgets: DEFAULT_WIDGETS, layout: DEFAULT_LAYOUT, linkGroups: {} }),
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
          linkGroups: readLinkGroups(saved.linkGroups),
        };
      },
    }
  )
);

/** A group's state, or a new one with the default sync. */
function groupState(groups: LinkGroups, group: LinkGroup) {
  return groups[group] ?? { sync: DEFAULT_LINK_SYNC };
}

/** The groups with one group's state changed by `patch`. */
function withGroup(groups: LinkGroups, group: LinkGroup, patch: Partial<LinkGroupState>): LinkGroups {
  return { ...groups, [group]: { ...groupState(groups, group), ...patch } };
}

/** The widget in `group`, its pre-#167 `linked` flag dropped. */
function withLink(widget: WidgetInstance, group: LinkGroup | null): WidgetInstance {
  const { linked: _linked, ...rest } = widget;
  return { ...rest, link: group };
}

/** Symbol a widget should display: the active one in the amber group, its group's in another,
 * else its own (lib/linkGroups.ts). */
export function useWidgetSymbol(widget: WidgetInstance): string {
  const active = useTerminal((s) => s.activeSymbol);
  const groups = useTerminal((s) => s.linkGroups);
  return shownSymbol(widget, active, groups);
}
