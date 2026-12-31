// The condition model (#199, ADR-0029): what a Price Alert watches is a list of conditions, all
// of which must hold, a flat AND with no OR and no nesting. Each condition is one of the shapes a
// Price Alert has always had: the price against a level, against a line Drawing (#166) or against
// an Indicator's line, or an Indicator's line against a level or another line (#171). A Price
// Alert holds a list of one for now; multi-condition alerts (#200), Watchlist alerts, the 1D
// screener (#202) and the backtester (#204) build on the same list.
//
// This module is pure: a condition's shape, a comparison on a pair of values or on bar series,
// and how a list's checks combine. What a condition is checked against (a live quote, a line
// where it is now, an Indicator's bars) is its user's to read: alerts.ts for a Price Alert.
import type { AlertCondition, AlertTarget } from "./alerts.js";

/** One condition: what the price (or an Indicator's line) is compared with, and how. */
export interface Condition {
  /** How the two sides are compared. */
  condition: AlertCondition;
  /** The level the condition compares with. On a Drawing, the line's level when the condition
   * was last saved; on an Indicator against another line, 0. */
  price: number;
  /** What the price is compared with, when not `price`: a line Drawing or an Indicator's lines. */
  target?: AlertTarget;
}

/** A condition of just these fields, with no target when it has none. */
export function conditionOfFields({ condition, price, target }: Condition): Condition {
  return { condition, price, ...(target !== undefined && { target }) };
}

/** Whether the value `previous` then `current` meets the condition against `level`. A crossing
 * needs a value from before: with none (null) it never crosses. A line's level moves, so the
 * value before is measured against the level it had then (`previousLevel`, the same by default). */
export function conditionMet(
  condition: AlertCondition,
  level: number,
  previous: number | null,
  current: number,
  previousLevel: number = level
): boolean {
  const wasBelow = previous !== null && previous < previousLevel;
  const wasAbove = previous !== null && previous > previousLevel;
  switch (condition) {
    case "greater-than":
      return current > level;
    case "less-than":
      return current < level;
    case "crossing-up":
      return wasBelow && current >= level;
    case "crossing-down":
      return wasAbove && current <= level;
    case "crossing":
      return (wasBelow && current >= level) || (wasAbove && current <= level);
  }
}

/** A condition read on bars: whether it holds at bar `i`, and its two sides' values there. */
export interface SeriesConditionAt {
  met: boolean;
  /** What crosses (the price's close, or an Indicator's line) at bar `i`. */
  value: number;
  /** What it is compared with at bar `i`: the other line, or the level. */
  level: number;
}

/**
 * Whether a condition holds at bar `i` of two aligned series: `of` (what crosses) against
 * `against` (another line), or against `level` when `against` is null. A crossing is the line on
 * the other side at bar `i` from where it was at the bar before, so it holds on the bar where the
 * cross happens; with no bar before, or no value at it, nothing crosses. Null where either side
 * has no value at bar `i` (an Indicator still warming up).
 */
export function seriesConditionAt(
  condition: AlertCondition,
  of: readonly (number | null)[],
  against: readonly (number | null)[] | null,
  level: number,
  i: number
): SeriesConditionAt | null {
  const levelAt = (j: number) => (against ? (against[j] ?? null) : level);
  const value = of[i] ?? null;
  const here = levelAt(i);
  if (value === null || here === null) return null;
  const previous = i > 0 ? (of[i - 1] ?? null) : null;
  const previousLevel = i > 0 ? levelAt(i - 1) : null;
  const met = conditionMet(condition, here, previousLevel === null ? null : previous, value, previousLevel ?? here);
  return { met, value, level: here };
}

/** What one condition's check says: skipped (it can't be read now), or read, with whether it
 * holds, what it keeps for the next check and what it says about itself. */
export type ConditionCheck<S, D> = { kind: "skip" } | { kind: "checked"; met: boolean; state: S; detail: D };

/** What a list's checks say together: skipped, or read, with whether every condition holds and
 * each one's state and detail, in the list's order. */
export type ConditionListCheck<S, D> = { kind: "skip" } | { kind: "checked"; met: boolean; states: S[]; details: D[] };

/**
 * How a condition list's checks combine: it holds when every condition holds (a flat AND). When
 * any condition can't be read now, the list is skipped and nothing is kept, so no condition's
 * memory moves on without the others. An empty list is skipped: it never holds.
 */
export function checkConditionList<S, D>(checks: readonly ConditionCheck<S, D>[]): ConditionListCheck<S, D> {
  if (checks.length === 0) return { kind: "skip" };
  const states: S[] = [];
  const details: D[] = [];
  let met = true;
  for (const check of checks) {
    if (check.kind === "skip") return { kind: "skip" };
    met &&= check.met;
    states.push(check.state);
    details.push(check.detail);
  }
  return { kind: "checked", met, states, details };
}
