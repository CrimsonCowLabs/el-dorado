// The Screener (#202, ADR-0029): a condition list, written in the Price Alerts' condition model
// (priceAlerts/conditions.ts), run on demand over a universe of symbols, a Watchlist of the User's
// or the S&P 500 list the server keeps (data/sp500-nasdaq100.json, the credit-spread universe
// scan's), on 1D Price Bars from stored history. It answers each symbol as matching, not
// matching or missing: a symbol whose bars can't be read, or are too few for a condition (an
// SMA 200 on a stock listed last month), is reported missing with why, never counted as a
// non-match.
//
// What a condition reads is what a Price Alert on 1D bars reads (priceAlerts/indicatorAlerts.ts):
// the 1Y Chart Window's bars, in `core`, with as many warmup bars as the longest lookback among
// its Indicators, each Indicator calculated by the server's registry as the chart calculates it.
// Every condition is read at the last 1D bar, the latest the stored history holds (today's
// forming bar while the market is open, as on the chart): a level holds when it holds there, and
// a crossing is the line on the other side at the last bar from where it was at the bar before,
// so "crosses" means crossed on the last bar. No live quote moves the bar.
//
// A run is bounded: at most SCREEN_CONCURRENCY symbols are read at once, and the run answers
// within SCREEN_TIME_BOUND_MS whatever its sources do; a symbol not read by then is reported
// missing ("not read in time"). Reads still in flight carry on and store their bars, so the next
// run reads them from the store. A screen (ScreenInput) is what a saved screen keeps (#203, saved.ts).
import { bulkPriceHistory, NoPriceDataError } from "../priceHistory.js";
import { mapWithConcurrency } from "../concurrency.js";
import type { ReadHistory } from "../indicators/forSymbol.js";
import type { IndicatorRegistry } from "../indicators/registry.js";
import { ALERT_CONDITIONS_MAX, conditionOf, conditionProblem, conditionProblemOf, isCrossing, isIndicatorTarget } from "../priceAlerts/alerts.js";
import { seriesConditionAt, type Condition } from "../priceAlerts/conditions.js";
import { INDICATOR_ALERT_WINDOWS, indicatorAlertCalculator, indicatorAlertNames } from "../priceAlerts/indicatorAlerts.js";

/** The most conditions one screen joins with AND, as a Price Alert does. */
export const SCREEN_CONDITIONS_MAX = ALERT_CONDITIONS_MAX;

/** What a screen runs over: one of the User's Watchlists, as it is when the screen runs, or the
 * S&P 500 list the server keeps. */
export type ScreenUniverse = { kind: "watchlist"; watchlistId: number } | { kind: "sp500" };

/** A screen as the API takes it, and as a saved screen keeps it (#203): what it runs over and the conditions,
 * all of which must hold, on the price and on Indicators (a line Drawing is on one symbol). */
export interface ScreenInput {
  universe: ScreenUniverse;
  conditions: Condition[];
}

/** The Bar Interval a screen reads, and the Chart Window its bars come from (a 1D alert's). */
export const SCREEN_INTERVAL = "1D" as const;
export const SCREEN_WINDOW = INDICATOR_ALERT_WINDOWS[SCREEN_INTERVAL];

/** The history a run reads, on demand or after the close: bulk, never a plugin's Price Bar source. */
export const bulkHistory: ReadHistory = (symbol, window, sessions, warmup) => bulkPriceHistory.getHistoryWithFreshness(symbol, window, sessions, warmup);

/** How many symbols a run reads at once. */
export const SCREEN_CONCURRENCY = 8;

/** How long a run may take, however many symbols it reads: a 500-symbol run whose every symbol
 * must be fetched (none stored yet) at about a second each finishes inside it at
 * SCREEN_CONCURRENCY at once; one from stored bars takes a few seconds. */
export const SCREEN_TIME_BOUND_MS = 90_000;

/** One condition's values at a symbol's last bar: what crosses (the close, or an Indicator's
 * line), what it is compared with (the level, or the other line) and whether it holds. */
export interface ScreenValue {
  value: number;
  level: number;
  met: boolean;
}

/** One symbol's answer: read, matching or not, with each condition's values at its last bar
 * (`barTime`, Unix seconds); or missing, with why. */
export type ScreenRow =
  | { symbol: string; outcome: "match" | "no-match"; barTime: number; values: ScreenValue[] }
  | { symbol: string; outcome: "missing"; reason: string };

export interface ScreenResult {
  rows: ScreenRow[];
  /** Whether the run reached its time bound, leaving symbols unread. */
  timedOut: boolean;
  /** Settles once every read the run started is done, those that outlast its time bound too. */
  settled: Promise<void>;
}

export interface ScreenDeps {
  /** The Indicators a condition may name. */
  registry: IndicatorRegistry;
  /** The bars of a Chart Window with warmup bars, from stored history. */
  readHistory: ReadHistory;
  concurrency?: number;
  timeBoundMs?: number;
  now?: () => number;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isWatchlistId = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0;

/** Why a value isn't one of a screen's conditions, or null: a Watchlist alert's, worded for a screen. */
function screenConditionProblem(value: unknown): string | null {
  if (isObject(value) && isObject(value.target) && value.target.kind === "drawing") {
    return "A screen's conditions are on the price or an Indicator: a line Drawing is on one symbol.";
  }
  if (isObject(value) && value.symbol !== undefined) return "A screen's conditions are on each symbol it screens: they name no symbol.";
  return conditionProblem(value, null);
}

/** Why a value isn't a screen as the API takes it (ScreenInput), or null when it is one. Whether
 * its Watchlist is the User's and its Indicators are registered is the route's to check. */
export function screenInputProblem(value: unknown): string | null {
  if (!isObject(value)) return "A screen is an object: { universe, conditions }.";
  const { universe, conditions } = value;
  if (!isObject(universe) || (universe.kind !== "watchlist" && universe.kind !== "sp500")) {
    return 'A screen runs over a Watchlist ({ kind: "watchlist", watchlistId }) or the S&P 500 ({ kind: "sp500" }).';
  }
  if (universe.kind === "watchlist" && !isWatchlistId(universe.watchlistId)) return "A screen names one of your Watchlists by its id.";
  if (!Array.isArray(conditions) || conditions.length === 0) return "A screen has a list of conditions, at least one.";
  if (conditions.length > SCREEN_CONDITIONS_MAX) return `A screen joins at most ${SCREEN_CONDITIONS_MAX} conditions.`;
  for (const [i, condition] of conditions.entries()) {
    const problem = screenConditionProblem(condition);
    if (problem) return conditionProblemOf(problem, i, conditions.length);
  }
  return null;
}

/** Only a screen's own fields, so nothing else sent along is kept. */
export function screenInputOf(value: ScreenInput): ScreenInput {
  const { universe, conditions } = value;
  return {
    universe: universe.kind === "watchlist" ? { kind: "watchlist", watchlistId: universe.watchlistId } : { kind: "sp500" },
    conditions: conditions.map(conditionOf),
  };
}

/** A condition's name in a missing symbol's reason: its Indicator line's, or the price's. */
function conditionName(registry: IndicatorRegistry, condition: Condition): string {
  if (!isIndicatorTarget(condition.target)) return "the price";
  const names = indicatorAlertNames(registry, condition.target);
  return names.subject ?? names.line ?? "its Indicator";
}

const missing = (symbol: string, reason: string): ScreenRow => ({ symbol, outcome: "missing", reason });

/** Why a symbol's bars couldn't be read, or its Indicators calculated, as its row says. */
function readFailure(symbol: string, err: unknown): string {
  if (err instanceof NoPriceDataError) return `no Price Bars for ${symbol}`;
  return `couldn't be read: ${err instanceof Error ? err.message : String(err)}`;
}

/** The two sides of one condition on one symbol's bars, and the bars they are read on. */
type Sides = { times: number[]; of: (number | null)[]; against: (number | null)[] | null };

/**
 * Runs a screen's conditions over `symbols`, each read at its last 1D bar, in the symbols' order.
 * Symbols are read SCREEN_CONCURRENCY at once, and the run answers by its time bound.
 */
export async function runScreen(deps: ScreenDeps, conditions: readonly Condition[], symbols: readonly string[]): Promise<ScreenResult> {
  const now = deps.now ?? Date.now;
  const boundMs = deps.timeBoundMs ?? SCREEN_TIME_BOUND_MS;
  const seriesOf = indicatorAlertCalculator({ registry: deps.registry, readHistory: deps.readHistory });

  const sidesOf = async (symbol: string, condition: Condition, closes: () => Promise<Sides>): Promise<Sides> => {
    if (!isIndicatorTarget(condition.target)) return closes();
    const series = await seriesOf({ symbol, interval: SCREEN_INTERVAL, sessions: ["core"], target: condition.target }, null, now(), false);
    return { times: series.bars.map((b) => b.time), of: series.of, against: series.against };
  };

  const screenSymbol = async (symbol: string): Promise<ScreenRow> => {
    let read: Promise<Sides> | null = null;
    // The price's closes, read once however many conditions are on the price.
    const closes = () =>
      (read ??= deps.readHistory(symbol, SCREEN_WINDOW, "core", 0).then(({ candles }) => ({
        times: candles.map((c) => c.time),
        of: candles.map((c) => c.close),
        against: null,
      })));
    const values: ScreenValue[] = [];
    let barTime: number | null = null;
    for (const [i, condition] of conditions.entries()) {
      let sides: Sides;
      try {
        sides = await sidesOf(symbol, condition, closes);
      } catch (err) {
        return missing(symbol, readFailure(symbol, err));
      }
      const last = sides.times.length - 1;
      if (last < 0) return missing(symbol, `no 1D Price Bars for ${symbol}`);
      // Every condition is read on the same stored series, so they share the last bar.
      barTime ??= sides.times[last];
      const at = seriesConditionAt(condition.condition, sides.of, sides.against, condition.price, last);
      const tooFew = conditionProblemOf(`too little history for ${conditionName(deps.registry, condition)}`, i, conditions.length);
      // A crossing needs the bar before; with none, or no value there, it can't be read.
      if (!at || (isCrossing(condition.condition) && seriesConditionAt(condition.condition, sides.of, sides.against, condition.price, last - 1) === null)) {
        return missing(symbol, tooFew);
      }
      values.push(at);
    }
    return { symbol, outcome: values.every((v) => v.met) ? "match" : "no-match", barTime: barTime ?? 0, values };
  };

  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => {
    timer = setTimeout(() => {
      timedOut = true;
      resolve("late");
    }, boundMs);
  });
  const notInTime = `not read in time: a run answers within ${Math.round(boundMs / 1000)} seconds; run it again once its bars are stored`;
  const reads: Promise<ScreenRow>[] = [];
  try {
    const rows = await mapWithConcurrency([...symbols], deps.concurrency ?? SCREEN_CONCURRENCY, async (symbol) => {
      if (timedOut) return missing(symbol, notInTime);
      // A read past the bound carries on (and stores its bars) while the run answers without it.
      const read = screenSymbol(symbol);
      reads.push(read);
      const row = await Promise.race([read, late]);
      return row === "late" ? missing(symbol, notInTime) : row;
    });
    return { rows, timedOut, settled: Promise.allSettled(reads).then(() => undefined) };
  } finally {
    clearTimeout(timer);
  }
}
