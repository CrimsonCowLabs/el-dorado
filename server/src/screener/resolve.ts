// A screen made ready to run, and a run's answer (#202, #203): shared by the on-demand run
// (POST /api/screens/run) and the saved screens' run after the close (savedScreenJob.ts), so both
// check a screen the same way and answer in the same shape.
//
// Resolving reads the screen's universe as it is now (its Watchlist's symbols, or the S&P 500
// list the server keeps) and checks each condition's Indicator: one that isn't registered is
// refused (400), one on a switched-off Plugin can't run now (409).
import type { IndicatorRegistry } from "../indicators/registry.js";
import { conditionProblemOf, isIndicatorTarget } from "../priceAlerts/alerts.js";
import type { Condition } from "../priceAlerts/conditions.js";
import { indicatorConditionInfo, resolveIndicatorCondition } from "../priceAlerts/indicatorAlerts.js";
import sp500 from "../data/sp500-nasdaq100.json" with { type: "json" };
import { SCREEN_INTERVAL, type ScreenInput, type ScreenRow, type ScreenValue } from "./screen.js";

/** The S&P 500 list's name, as the Screener names it. */
export const SP500_NAME = "S&P 500";

export interface ResolveScreenDeps {
  /** One of a User's Watchlists, or null: what a screen on a Watchlist runs over. */
  watchlist: (userId: number, id: number) => { name: string; symbols: string[] } | null;
  /** The Indicators a condition may name. */
  indicators: IndicatorRegistry;
  /** The S&P 500 list's symbols; the server's list by default. */
  sp500?: readonly string[];
}

/** A screen ready to run: its universe's name and symbols now, and its conditions resolved. */
export interface ResolvedScreen {
  name: string;
  symbols: readonly string[];
  conditions: Condition[];
}

/** Why a screen can't run: 400 for one that names what isn't there, 409 for one that can't run now. */
export interface ScreenRefusal {
  status: 400 | 409;
  error: string;
}

export const isScreenRefusal = <T extends object>(v: T | ScreenRefusal): v is ScreenRefusal => "error" in v;

/** The universe and conditions a User's screen runs on now, or why it can't. */
export function resolveScreen(deps: ResolveScreenDeps, userId: number, screen: ScreenInput): ResolvedScreen | ScreenRefusal {
  let name = SP500_NAME;
  let symbols: readonly string[] = deps.sp500 ?? sp500.tickers;
  if (screen.universe.kind === "watchlist") {
    const list = deps.watchlist(userId, screen.universe.watchlistId);
    if (!list) return { status: 400, error: "There's no such Watchlist of yours." };
    name = list.name;
    symbols = list.symbols;
  }
  const conditions = resolveConditions(deps.indicators, screen.conditions);
  if (isScreenRefusal(conditions)) return conditions;
  return { name, symbols, conditions };
}

/** A condition list ready to run now, each condition's Indicator resolved, or why it can't run:
 * a screen's, and a Backtest's rules (#204). */
export function resolveConditions(indicators: IndicatorRegistry, list: readonly Condition[]): Condition[] | ScreenRefusal {
  const conditions: Condition[] = [];
  for (const [i, condition] of list.entries()) {
    if (!isIndicatorTarget(condition.target)) {
      conditions.push(condition);
      continue;
    }
    const resolved = resolveIndicatorCondition(indicators, { ...condition, target: condition.target });
    if ("error" in resolved) return { status: 400, error: conditionProblemOf(resolved.error, i, list.length) };
    const { paused } = indicatorConditionInfo(indicators, condition.target);
    if (paused) return { status: 409, error: conditionProblemOf(`It can't run now: ${paused.replace(/^paused: /, "")}.`, i, list.length) };
    conditions.push(resolved.condition);
  }
  return conditions;
}

/** A condition list as the API answers it: each condition on an Indicator with its lines' names. */
export type ConditionView = Condition & { indicator?: ReturnType<typeof indicatorConditionInfo> };

export const conditionViews = (indicators: IndicatorRegistry, conditions: readonly Condition[]): ConditionView[] =>
  conditions.map((c) => (isIndicatorTarget(c.target) ? { ...c, indicator: indicatorConditionInfo(indicators, c.target) } : c));

/** A run's answer, as the API gives it and a saved screen keeps it. */
export interface ScreenAnswer {
  universe: ScreenInput["universe"] & { name: string; symbols: number };
  conditions: ConditionView[];
  interval: typeof SCREEN_INTERVAL;
  ranAt: string;
  timedOut: boolean;
  timeBoundMs: number;
  matches: Array<{ symbol: string; barTime: number; values: ScreenValue[] }>;
  missing: Array<{ symbol: string; reason: string }>;
  counts: { symbols: number; matched: number; notMatched: number; missing: number };
}

/** A run's rows as the API answers them: the matches and the missing apart, in the universe's order. */
export function screenAnswer(
  indicators: IndicatorRegistry,
  screen: ScreenInput,
  resolved: ResolvedScreen,
  run: { ranAt: number; rows: ScreenRow[]; timedOut: boolean; timeBoundMs: number }
): ScreenAnswer {
  const { rows } = run;
  const matches = rows.flatMap((r) => (r.outcome === "match" ? [{ symbol: r.symbol, barTime: r.barTime, values: r.values }] : []));
  const missing = rows.flatMap((r) => (r.outcome === "missing" ? [{ symbol: r.symbol, reason: r.reason }] : []));
  return {
    universe: { ...screen.universe, name: resolved.name, symbols: resolved.symbols.length },
    // A condition on an Indicator is answered with its lines' names.
    conditions: conditionViews(indicators, resolved.conditions),
    interval: SCREEN_INTERVAL,
    ranAt: new Date(run.ranAt).toISOString(),
    timedOut: run.timedOut,
    timeBoundMs: run.timeBoundMs,
    matches,
    missing,
    counts: { symbols: rows.length, matched: matches.length, notMatched: rows.length - matches.length - missing.length, missing: missing.length },
  };
}
