// Bar replay (#170, ADR-0028): a chart widget shown as it was at a moment in the past, then moved
// on a bar at a time. Pure: the chart widget keeps the state, cuts its bars with `replayedCount`, and
// runs `playReplay`'s clock while it plays.

import type { LogicalRange } from "./chartSeries";
import { barSpacing } from "./linkGroups";

/** The replay a chart widget is in: none, choosing its start bar, or replaying, `until` its replay
 * point (UTC epoch seconds, the end of its last bar). */
export type Replay = { mode: "off" } | { mode: "picking" } | { mode: "replaying"; until: number; playing: boolean; speed: ReplaySpeed };

/** How many bars a second playing shows: 1×, 3× or 10×. */
export const REPLAY_SPEEDS = [1, 3, 10] as const;
export type ReplaySpeed = (typeof REPLAY_SPEEDS)[number];

export const REPLAY_OFF: Replay = { mode: "off" };

export type ReplayAction =
  | { type: "pick" }
  | { type: "start"; time: number }
  | { type: "step" }
  | { type: "play" }
  | { type: "pause" }
  | { type: "speed"; speed: ReplaySpeed }
  | { type: "exit" };

/**
 * When bar `i` of `times` (ascending) ends: `spacing` (the bars' usual one) on, or the next bar's
 * start if that is sooner (a month's bar, the Friday before a weekend). So a bar of any Bar
 * Interval has ended by a replay point only once all of it has happened.
 */
export function barEnd(times: readonly number[], i: number, spacing = barSpacing(times)): number {
  const own = times[i] + spacing;
  return i + 1 < times.length ? Math.min(own, times[i + 1]) : own;
}

/** How many of the bars (`times`, ascending) a chart in `replay` shows: every one out of replay,
 * else those that ended by its replay point. */
export function replayedCount(times: readonly number[], replay: Replay): number {
  if (replay.mode !== "replaying") return times.length;
  const spacing = barSpacing(times);
  // Bars end in order, so the first one not yet ended is found by halving.
  let lo = 0;
  let hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (barEnd(times, mid, spacing) <= replay.until) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The last index whose time is at or below `time`; -1 when none is. */
function lastAtOrBefore(times: readonly number[], time: number): number {
  let lo = 0;
  let hi = times.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= time) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

/** The replay after `action`, over the chart's drawn bars (`times`, ascending, as they are now). */
export function replayReducer(replay: Replay, action: ReplayAction, times: readonly number[]): Replay {
  switch (action.type) {
    case "pick":
      return replay.mode === "off" ? { mode: "picking" } : replay;
    case "start": {
      if (replay.mode !== "picking") return replay;
      const i = lastAtOrBefore(times, action.time);
      return i < 0 ? replay : { mode: "replaying", until: barEnd(times, i), playing: false, speed: 1 };
    }
    case "step": {
      if (replay.mode !== "replaying") return replay;
      const n = replayedCount(times, replay);
      // Nothing more to show: a replay playing stops at the last bar.
      if (n >= times.length) return replay.playing ? { ...replay, playing: false } : replay;
      const next = { ...replay, until: barEnd(times, n) };
      return n + 1 >= times.length ? { ...next, playing: false } : next;
    }
    case "play":
      return replay.mode === "replaying" && !replay.playing && replayedCount(times, replay) < times.length ? { ...replay, playing: true } : replay;
    case "pause":
      return replay.mode === "replaying" && replay.playing ? { ...replay, playing: false } : replay;
    case "speed":
      return replay.mode === "replaying" ? { ...replay, speed: action.speed } : replay;
    case "exit":
      return REPLAY_OFF;
  }
}

/** How long one bar shows for while playing at `speed`: 1× is a bar a second. */
export function stepMs(speed: ReplaySpeed): number {
  return Math.round(1000 / speed);
}

/** Calls `step` once a bar's time at `speed` until the returned stop is called. */
export function playReplay(speed: ReplaySpeed, step: () => void): () => void {
  const timer = setInterval(step, stepMs(speed));
  return () => clearInterval(timer);
}

/**
 * The Chart Overlay events a chart in `replay` marks: every one out of replay, else those that had
 * happened by its replay point. One at a moment must be before it; a day's (an earnings date, a
 * filing's day) must have ended, as a UTC day, since an event dated a day may come at any time in it.
 */
export function replayedEvents<E extends { date?: string; time?: number }>(events: readonly E[], replay: Replay): readonly E[] {
  if (replay.mode !== "replaying") return events;
  const { until } = replay;
  return events.filter((e) => {
    if (e.time !== undefined) return e.time < until;
    if (e.date !== undefined) return Date.parse(`${e.date}T00:00:00Z`) / 1000 + 86_400 <= until;
    return false;
  });
}

/**
 * Where a chart's view goes in replay when its shown bars go from `prevCount` to `nextCount`, the
 * first one the same: where it was, so bars appear in it as they are replayed, until one is past
 * its right edge, when it follows them. One scrolled back off the last bar isn't moved.
 */
export function replayRange(prev: LogicalRange, prevCount: number, nextCount: number): LogicalRange {
  const lastInView = prevCount - 1 <= prev.to;
  const shift = nextCount > prevCount && lastInView ? Math.max(0, nextCount - 1 + 0.5 - prev.to) : 0;
  return { from: prev.from + shift, to: prev.to + shift };
}
