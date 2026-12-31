// The Screener (#202): a condition list in the Price Alerts' model, run by the server on demand
// over a Watchlist of the User's or the S&P 500, on 1D Price Bars (server/src/screener/screen.ts,
// POST /api/screens/run). Each condition is read at a symbol's last 1D bar; a crossing is one
// that crossed on that bar.
import { apiPost } from "./api";
import {
  ALERT_CONDITIONS_MAX,
  conditionDraftProblem,
  conditionProblemOf,
  formatAlertPrice,
  type AlertConditionInput,
  type AlertConditionView,
} from "./priceAlerts";

/** What a screen runs over: one of the User's Watchlists, or the S&P 500 list the server keeps. */
export type ScreenUniverse = { kind: "watchlist"; watchlistId: number } | { kind: "sp500" };

/** A screen as the server takes it (and #203 will save it). */
export type ScreenInput = { universe: ScreenUniverse; conditions: AlertConditionInput[] };

/** One condition's values at a symbol's last bar: what crosses, what it is compared with, and whether it holds. */
export type ScreenValue = { value: number; level: number; met: boolean };

/** What a run answers. */
export type ScreenResult = {
  universe: ScreenUniverse & { name: string; symbols: number };
  /** The conditions as the server kept them, each on an Indicator with its lines' names. */
  conditions: AlertConditionView[];
  interval: "1D";
  ranAt: string;
  /** Whether the run reached its time bound, leaving symbols unread (listed in `missing`). */
  timedOut: boolean;
  timeBoundMs: number;
  /** The symbols every condition holds on, in the universe's order, with each condition's values
   * on the last bar (`barTime`, Unix seconds). */
  matches: Array<{ symbol: string; barTime: number; values: ScreenValue[] }>;
  /** The symbols whose history couldn't be read, or is too short for a condition, and why. */
  missing: Array<{ symbol: string; reason: string }>;
  counts: { symbols: number; matched: number; notMatched: number; missing: number };
};

export const SCREEN_RUN_PATH = "/api/screens/run";

/** Runs a screen on the server. A run reads up to the whole universe's bars, so it may take a while. */
export const runScreen = (screen: ScreenInput) => apiPost<ScreenResult>(SCREEN_RUN_PATH, { screen });

/** A new screen's condition: the price above its SMA 200. */
export const DEFAULT_SCREEN_CONDITIONS: AlertConditionInput[] = [
  { condition: "greater-than", price: 0, target: { kind: "indicator", of: "price", against: { indicator: "sma", params: { length: 200 }, output: "sma" } } },
];

/** The value a universe picker holds for a universe: "sp500", or "watchlist:<id>". */
export const universeKey = (universe: ScreenUniverse): string => (universe.kind === "sp500" ? "sp500" : `watchlist:${universe.watchlistId}`);

/** The universe a picker's value names. */
export function universeOfKey(key: string): ScreenUniverse {
  const id = Number(key.startsWith("watchlist:") ? key.slice("watchlist:".length) : NaN);
  return Number.isSafeInteger(id) && id > 0 ? { kind: "watchlist", watchlistId: id } : { kind: "sp500" };
}

/** Why a screen's conditions can't run yet, or null: as an alert's, on the price and on
 * Indicators only, one to five of them. */
export function screenDraftProblem(conditions: readonly AlertConditionInput[]): string | null {
  if (conditions.length === 0) return "Add a condition.";
  if (conditions.length > ALERT_CONDITIONS_MAX) return `A screen joins at most ${ALERT_CONDITIONS_MAX} conditions.`;
  for (const [i, condition] of conditions.entries()) {
    const problem = condition.target?.kind === "drawing" ? "A screen's conditions are on the price or an Indicator." : conditionDraftProblem(condition);
    if (problem) return conditionProblemOf(problem, i, conditions.length);
  }
  return null;
}

/** A condition's value at the last bar as a cell shows it: "349.00 vs 249.50". */
export const formatScreenValue = ({ value, level }: ScreenValue): string => `${formatAlertPrice(value)} vs ${formatAlertPrice(level)}`;

/** A bar's date as the results name it: "30 Dec 2026". */
export function formatBarDate(barTime: number): string {
  return new Date(barTime * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}
