// Where a Chart Overlay's events (#164, ADR-0028) are marked on a chart, and which marker a
// pointer is over. Pure: the chart widget's layer passes in the chart's own scale.
//
// An event has a day (`date`, YYYY-MM-DD) or a moment (`time`). The chart's bars are times, so an
// event is put on the bar that holds it, whatever the Bar Interval:
//
// - Daily and longer bars are stamped at UTC midnight of their first trading day (chartTime.ts),
//   so a day falls in the last bar starting on or before it: its own at 1D, its week's at 1W, its
//   month's at 1M, and a weekend's at the Friday before at 1D.
// - Intraday bars are real moments, so a day is the bar holding that New York day's 09:30 open,
//   its first regular-hours bar with EXT on or off, or with none that day (a weekend, a holiday)
//   the last bar before it; a moment is the bar it falls in. The open is 13:30 UTC under EDT and
//   14:30 UTC under EST, read per day from the market calendar (#172).
//
// An event before the first loaded bar isn't marked. One after the last bar is marked on it,
// unless it is still to come (an earnings date ahead), when it is marked past it at the bars'
// usual spacing, as a Drawing's time past the last bar is (drawingGeometry.ts).
import { EQUITY_SESSION_MINUTES, etClock } from "@crimsoncowlabs/el-dorado-market-calendar";
import { hasIntradayBars } from "./chartTime";
import type { ChartOverlayEvent, ChartOverlayInfo } from "./chartOverlaysApi";
import { timeIndex } from "./drawingGeometry";

/** One shown Chart Overlay and the events the server answered for the chart's symbol. */
export type OverlayEvents = { info: ChartOverlayInfo; events: readonly ChartOverlayEvent[] };

/** The events of one Chart Overlay that share a bar: one marker. */
export type OverlayGroup = {
  /** Stable for the overlay and bar: `<overlay key>|<logical>`. */
  id: string;
  overlay: ChartOverlayInfo;
  /** Its row, counted up from the bottom of the price pane: the overlay's place among those shown. */
  lane: number;
  /** The bar's logical index among the drawn bars; past the last one for an event still to come. */
  logical: number;
  ahead: boolean;
  events: ChartOverlayEvent[];
  /** What the marker shows: the events' own label and colour when they all share one, else the overlay's. */
  label: string;
  color: string;
};

const NEW_YORK = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });

/** The New York trading day of a moment in UTC epoch seconds, YYYY-MM-DD. */
export function newYorkDay(seconds: number): string {
  return NEW_YORK.format(new Date(seconds * 1000));
}

/** The UTC day of a moment, YYYY-MM-DD: a daily bar's own day. */
export function utcDay(seconds: number): string {
  return new Date(seconds * 1000).toISOString().slice(0, 10);
}

/**
 * What a day is matched by among daily and longer bars, from their median spacing: the day itself
 * at 1D, its week's Monday at 1W, its month at 1M.
 */
function periodFor(times: readonly number[]): (day: string) => string {
  const gaps = times.slice(1).map((t, i) => t - times[i]).sort((a, b) => a - b);
  const gap = gaps[gaps.length >> 1] ?? 0;
  if (gap >= 28 * 86_400) return (day) => `${day.slice(0, 7)}-01`;
  if (gap >= 7 * 86_400) {
    return (day) => {
      const t = dayStart(day);
      const weekday = (new Date(t * 1000).getUTCDay() + 6) % 7; // Monday 0
      return utcDay(t - weekday * 86_400);
    };
  }
  return (day) => day;
}

/** A day's UTC midnight in epoch seconds. */
function dayStart(day: string): number {
  return Date.parse(`${day}T00:00:00Z`) / 1000;
}

/**
 * When New York's regular session opens on a day (09:30 there), in UTC epoch seconds: 13:30 UTC
 * under EDT, 14:30 UTC under EST, by the market calendar's New York clock. A weekend or a
 * holiday has its 09:30 too; nothing opens then, but it orders the day among the bars.
 */
export function newYorkOpen(day: string): number {
  const coreOpen = EQUITY_SESSION_MINUTES.coreOpen;
  // New York is 4 hours behind UTC under EDT, else 5 under EST.
  const edt = dayStart(day) + coreOpen * 60 + 4 * 3_600;
  const clock = etClock(new Date(edt * 1000));
  return clock.date === day && clock.minutes === coreOpen ? edt : edt + 3_600;
}

/** The last index whose value is at or below `v` in an ascending list; -1 when none is. */
function lastAtOrBelow<T>(list: readonly T[], v: T): number {
  let lo = 0;
  let hi = list.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid] <= v) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

/**
 * Which day each drawn bar (`times`, ascending) holds, as a day is matched to it: its New York day
 * for intraday bars; for daily and longer ones the period of the day it starts (the day at 1D, its
 * week's Monday at 1W, its month at 1M), with `periodOf` giving any day's.
 */
export function barPeriods(times: readonly number[]): { intraday: boolean; days: string[]; periodOf: (day: string) => string } {
  const intraday = hasIntradayBars(times.map((time) => ({ time })));
  // Daily and longer bars hold a day, a week or a month: a day is matched to the bar of its
  // period, so a week whose bar starts on a Tuesday after a holiday still holds its Monday.
  const periodOf = intraday ? (day: string) => day : periodFor(times);
  return { intraday, days: times.map(intraday ? newYorkDay : (t) => periodOf(utcDay(t))), periodOf };
}

type Placement = { logical: number; ahead: boolean };

/**
 * Where a day's or a moment's event goes among the drawn bars (`times`, ascending), as the Chart
 * Overlays place their events, whatever the Bar Interval; null before the first bar. `now` (UTC
 * epoch seconds) tells an event still to come from one whose bar isn't loaded yet. A Backtest's
 * trades (#205) are placed by their days with it too.
 */
export function eventPlacer(
  times: readonly number[],
  now: number
): { placeDay: (eventDay: string) => Placement | null; placeTime: (time: number) => Placement | null } {
  const n = times.length;
  const { intraday, days, periodOf } = barPeriods(times);
  const index = timeIndex(times);
  const today = newYorkDay(now);
  const last = n - 1;

  /** Past the last bar, at the bars' usual spacing, never before it. */
  const aheadAt = (time: number): Placement => {
    const logical = Math.max(last, Math.floor(index.toLogical(time) ?? last));
    return { logical, ahead: logical > last };
  };

  const placeDay = (eventDay: string): Placement | null => {
    if (n === 0) return null;
    const day = periodOf(eventDay);
    if (day < days[0]) return null;
    const j = lastAtOrBelow(days, day);
    if (!intraday) {
      if (j === last && day > days[last]) return eventDay > today ? aheadAt(dayStart(eventDay)) : { logical: last, ahead: false };
      return { logical: j, ahead: false };
    }
    const open = newYorkOpen(eventDay);
    // A day not yet open (today before 09:30, a day still to come) goes past the last bar, at its open.
    if (open > times[last] && eventDay >= today && open > now) return aheadAt(open);
    if (j === last && day > days[last]) return { logical: last, ahead: false };
    if (days[j] !== day) return { logical: j, ahead: false };
    // The bar holding the open: the first regular-hours bar, after any premarket ones.
    const k = lastAtOrBelow(times, open);
    if (k >= 0 && days[k] === day) return { logical: k, ahead: false };
    // The day's bars all start after the open: its first one.
    let first = j;
    while (first > 0 && days[first - 1] === day) first--;
    return { logical: first, ahead: false };
  };

  const placeTime = (time: number): Placement | null => {
    if (n === 0) return null;
    if (!intraday) return placeDay(newYorkDay(time));
    const j = lastAtOrBelow(times, time);
    if (j < 0) return null;
    if (j === last && time > now) {
      const at = aheadAt(time);
      if (at.ahead) return at;
    }
    return { logical: j, ahead: false };
  };

  return { placeDay, placeTime };
}

/**
 * Where each shown Chart Overlay's events go among the drawn bars (`times`, ascending), as one
 * marker per overlay and bar. `now` (UTC epoch seconds) tells an event still to come from one
 * whose bar isn't loaded yet.
 */
export function placeOverlayEvents(shown: readonly OverlayEvents[], times: readonly number[], now: number): OverlayGroup[] {
  if (times.length === 0) return [];
  const { placeDay, placeTime } = eventPlacer(times, now);

  const groups = new Map<string, OverlayGroup>();
  shown.forEach(({ info, events }, lane) => {
    for (const event of events) {
      const at = event.date !== undefined ? placeDay(event.date) : event.time !== undefined ? placeTime(event.time) : null;
      if (!at) continue;
      const id = `${info.key}|${at.logical}`;
      const group = groups.get(id);
      if (group) group.events.push(event);
      else groups.set(id, { id, overlay: info, lane, logical: at.logical, ahead: at.ahead, events: [event], label: info.label, color: info.color });
    }
  });
  const out = [...groups.values()];
  for (const g of out) {
    const label = g.events[0].label;
    const color = g.events[0].color;
    g.label = label !== undefined && g.events.every((e) => e.label === label) ? label : g.overlay.label;
    g.color = color !== undefined && g.events.every((e) => e.color === color) ? color : g.overlay.color;
  }
  return out;
}

/** A marker's radius, the gap between rows and its distance from the bottom of the price pane. */
export const MARKER_RADIUS = 7;
export const MARKER_GAP = 3;
export const MARKER_BOTTOM = 4;

/** Where a marker is drawn on the price pane, in its own pixels. */
export type MarkerSpot = { group: OverlayGroup; x: number; y: number; r: number };

/** The markers on screen: each group at its bar's x (`xOf`), its row up from the pane's bottom. */
export function layoutMarkers(
  groups: readonly OverlayGroup[],
  xOf: (logical: number) => number | null,
  pane: { width: number; height: number }
): MarkerSpot[] {
  const r = MARKER_RADIUS;
  const spots: MarkerSpot[] = [];
  for (const group of groups) {
    const x = xOf(group.logical);
    if (x === null || x < -r || x > pane.width + r) continue;
    const y = pane.height - MARKER_BOTTOM - r - group.lane * (2 * r + MARKER_GAP);
    if (y < r) continue;
    spots.push({ group, x, y, r });
  }
  return spots;
}

/** How far outside a marker a pointer still picks it, by pointer. */
export const MARKER_TOLERANCE = { mouse: 2, touch: 8 };

/** The marker nearest `point` that it is over, within `tolerance` of its edge; null for none. */
export function markerAt(spots: readonly MarkerSpot[], point: { x: number; y: number }, tolerance: number): MarkerSpot | null {
  let best: MarkerSpot | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const spot of spots) {
    const d = Math.hypot(point.x - spot.x, point.y - spot.y);
    if (d <= spot.r + tolerance && d < bestDistance) {
      best = spot;
      bestDistance = d;
    }
  }
  return best;
}

/** The most events a marker's details list before saying how many more there are. */
export const MAX_SHOWN_EVENTS = 6;
