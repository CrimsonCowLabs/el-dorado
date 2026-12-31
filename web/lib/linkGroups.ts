/**
 * Link groups (#167): widgets that share a symbol, by colour. A symbol-aware widget is in one
 * group or none. The amber group is the Workspace's active symbol, the one the Command Palette
 * and the Watchlist set: a widget "linked" before #167 is in it. Each other group keeps a symbol
 * of its own, in the Workspace's `linkGroups`. Charts in a group can also share their Bar
 * Interval, their crosshair and their time scroll, each switched on or off for the whole group.
 *
 * Everything here is pure, but for the small bus (`chartLinkBus`) the charts of one page tell
 * each other their crosshair and visible span through.
 */
import { isBarIntervalName } from "./barInterval";
import type { BarInterval } from "./chartState";
import type { ChartView } from "./chartState";
import { normalizeChartSymbol } from "./symbol";

export const LINK_GROUPS = ["amber", "blue", "green", "violet", "pink"] as const;
export type LinkGroup = (typeof LINK_GROUPS)[number];

/** The active symbol's group: where a widget linked before #167 is, and a new widget starts. */
export const ACTIVE_GROUP: LinkGroup = "amber";

/** Each group's colour, as its CSS token (DESIGN.md's Link Group colours, declared on :root in
 * globals.css): amber is the palette's Lamp Amber, the others link-blue, link-green and so on. */
export const LINK_GROUP_COLOR: Record<LinkGroup, string> = {
  amber: "var(--link-amber)",
  blue: "var(--link-blue)",
  green: "var(--link-green)",
  violet: "var(--link-violet)",
  pink: "var(--link-pink)",
};

export const LINK_GROUP_NAME: Record<LinkGroup, string> = {
  amber: "Amber (active symbol)",
  blue: "Blue",
  green: "Green",
  violet: "Violet",
  pink: "Pink",
};

/** What a group's charts share besides the symbol. */
export type LinkSync = { interval: boolean; crosshair: boolean; time: boolean };
export const DEFAULT_LINK_SYNC: LinkSync = { interval: false, crosshair: true, time: false };

/** One group's own state: its symbol (none for amber, whose symbol is the active one), what its
 * charts share, and the Bar Interval they share while `sync.interval` is on. */
export type LinkGroupState = { symbol?: string; interval?: BarInterval; sync: LinkSync };
export type LinkGroups = Partial<Record<LinkGroup, LinkGroupState>>;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isGroup = (v: unknown): v is LinkGroup => typeof v === "string" && (LINK_GROUPS as readonly string[]).includes(v);

/**
 * A widget's group. A widget saved before #167 has no `link`, only `linked`: linked is the amber
 * group, unlinked none. An unknown group (from a later build) is none, so the widget keeps its own symbol.
 */
export function widgetLink(widget: { link?: unknown; linked?: unknown }): LinkGroup | null {
  if (widget.link !== undefined) return isGroup(widget.link) ? widget.link : null;
  return widget.linked === true ? ACTIVE_GROUP : null;
}

/** The Workspace's saved groups, each field checked; anything unreadable is left out. */
export function readLinkGroups(raw: unknown): LinkGroups {
  if (!isObject(raw)) return {};
  const out: LinkGroups = {};
  for (const group of LINK_GROUPS) {
    const g = raw[group];
    if (!isObject(g)) continue;
    const sync = isObject(g.sync) ? g.sync : {};
    const state: LinkGroupState = {
      sync: {
        interval: typeof sync.interval === "boolean" ? sync.interval : DEFAULT_LINK_SYNC.interval,
        crosshair: typeof sync.crosshair === "boolean" ? sync.crosshair : DEFAULT_LINK_SYNC.crosshair,
        time: typeof sync.time === "boolean" ? sync.time : DEFAULT_LINK_SYNC.time,
      },
    };
    // A group's charts may show a Spread (#210).
    const symbol = typeof g.symbol === "string" ? normalizeChartSymbol(g.symbol) : null;
    if (symbol && group !== ACTIVE_GROUP) state.symbol = symbol;
    // A typed interval (#207) is shared as a picked one is.
    if (isBarIntervalName(g.interval)) state.interval = g.interval;
    out[group] = state;
  }
  return out;
}

/** What a group's charts share; the defaults for a group never set. */
export function linkSync(groups: LinkGroups, group: LinkGroup | null): LinkSync | null {
  if (group === null) return null;
  return groups[group]?.sync ?? DEFAULT_LINK_SYNC;
}

/** The symbol a widget shows: the active one in amber, its group's in another, else its own. */
export function shownSymbol(
  widget: { link?: unknown; linked?: unknown; symbol?: string },
  activeSymbol: string,
  groups: LinkGroups
): string {
  const group = widgetLink(widget);
  if (group === ACTIVE_GROUP) return activeSymbol;
  if (group !== null) return groups[group]?.symbol ?? widget.symbol ?? activeSymbol;
  return widget.symbol ?? activeSymbol;
}

/**
 * The widget as a Plugin's component is given it (the Plugin API's PluginWidgetInstance, which
 * knows no link groups): `linked` in the amber group, else not, with the symbol it shows (`shown`)
 * as its own, so a Plugin's widget in another group shows that group's symbol.
 */
export function pluginWidgetInstance(
  widget: { id: string; type: string; link?: unknown; linked?: unknown; symbol?: string },
  shown: string
): { id: string; type: string; symbol?: string; linked: boolean } {
  const linked = widgetLink(widget) === ACTIVE_GROUP;
  const symbol = linked ? widget.symbol : shown;
  return { id: widget.id, type: widget.type, ...(symbol !== undefined && { symbol }), linked };
}

/** Index of the first time >= `time` in `times` (ascending); `times.length` when none is. */
function lowerBound(times: readonly number[], time: number): number {
  let lo = 0;
  let hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] < time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The bars' usual spacing in seconds: the median gap, so a weekend or a night doesn't count. */
export function barSpacing(times: readonly number[]): number {
  if (times.length < 2) return 60;
  const gaps: number[] = [];
  for (let i = 1; i < times.length; i++) gaps.push(times[i] - times[i - 1]);
  gaps.sort((a, b) => a - b);
  return gaps[gaps.length >> 1] || 60;
}

/**
 * Where another chart's crosshair, on its bar starting at `time` and `span` seconds long, falls
 * among these bars (`times`, ascending): the time of the bar to put this chart's crosshair on, or
 * null when none of these bars is at that time. A finer chart takes its first bar inside the other's
 * (a day's first 5m bar for a 1D bar); a coarser one the bar the other's starts in (the 1D bar of a
 * 5m bar). So the crosshair tracks the same time across Bar Intervals.
 */
export function barForTime(times: readonly number[], time: number, span: number): number | null {
  const n = times.length;
  if (n === 0) return null;
  const i = lowerBound(times, time);
  if (i < n && times[i] < time + Math.max(span, 1)) return times[i];
  const j = i - 1;
  if (j < 0) return null;
  // The bar before runs to the next one, or (the last bar) its usual spacing on.
  const end = j + 1 < n ? times[j + 1] : times[j] + barSpacing(times);
  return time < end ? times[j] : null;
}

/** What one chart of a group tells the others: where its crosshair is (null: off the chart),
 * or the span it was scrolled or zoomed to, as bar times. */
export type ChartLinkEvent = { kind: "crosshair"; time: number | null; span: number } | { kind: "range"; view: ChartView };
type Listener = (event: ChartLinkEvent) => void;

/** The page's charts, by group. Not saved: a crosshair and a scroll are of the moment. */
function makeBus() {
  const listeners = new Map<LinkGroup, Map<Listener, string>>();
  return {
    /** Tells every other chart listening in `group`; the one telling (`source`, its widget id) isn't told. */
    publish(group: LinkGroup, source: string, event: ChartLinkEvent) {
      for (const [listener, id] of [...(listeners.get(group) ?? [])]) if (id !== source) listener(event);
    },
    /** Listens in `group` as the chart of widget `id`; returns the unsubscribe. */
    subscribe(group: LinkGroup, id: string, listener: Listener): () => void {
      const set = listeners.get(group) ?? new Map<Listener, string>();
      listeners.set(group, set);
      set.set(listener, id);
      return () => {
        set.delete(listener);
      };
    },
  };
}
export const chartLinkBus = makeBus();
