// A Backtest (#204, ADR-0029): entry and exit rules, each a condition list in the Price Alerts'
// model (priceAlerts/conditions.ts, one to five joined with AND, on the price and on Indicators,
// never a script and never a line Drawing), run over one symbol's stored 1D Price Bars in a range
// the User picks, and traded by the engine (engine.ts).
//
// The bars are the symbol's stored daily history (priceHistory's getFullDailyHistory, the one
// /api/market/daily-history serves: one bar per trading day, never aggregated, backfilled to full
// history the first time). The range is from its `from` date through its `to` date, both
// included, the whole history when left out. Each Indicator is calculated by the server's registry
// on the range's bars with as many warmup bars before `from` as its lookback asks (as a 1D alert's
// and a screen's are), anchored at the range's first bar; where the history before `from` is
// shorter, the Indicator has no value on the range's first bars and no signal comes from them
// (`warmup.short` says so).
//
// A rule holds at bar i's close when every condition holds there (seriesConditionAt, as a screen
// reads its last bar): a level when it holds at bar i, a crossing when the line is on the other
// side at bar i from where it was at the bar before (the range's first bar may cross from the
// bar before it, where the history has one). A condition with no value at bar i (an Indicator still warming up) does
// not hold.
import type { ReadHistory } from "../indicators/forSymbol.js";
import type { IndicatorRegistry } from "../indicators/registry.js";
import { ALERT_CONDITIONS_MAX, conditionOf, conditionProblem, conditionProblemOf, isAlertDate, isAlertSymbol, isIndicatorTarget } from "../priceAlerts/alerts.js";
import { seriesConditionAt, type Condition } from "../priceAlerts/conditions.js";
import { indicatorAlertCalculator } from "../priceAlerts/indicatorAlerts.js";
import type { HistoryResult } from "../priceHistory.js";
import { runBacktest, type BacktestReport, type BacktestSettings, type BacktestSide } from "./engine.js";

/** A Backtest as the API takes it. */
export interface BacktestInput extends BacktestSettings {
  symbol: string;
  /** The rule that opens a position, and the one that closes it. */
  entry: Condition[];
  exit: Condition[];
  /** The range's first and last days (YYYY-MM-DD, UTC), included; the whole history when left out. */
  from?: string;
  to?: string;
}

/** What a run leaves out of the input: its settings' defaults. */
export const BACKTEST_DEFAULTS = { quantity: 100, commission: 0, slippagePercent: 0, capital: 10_000 } as const;

const SIDES: readonly BacktestSide[] = ["long", "short"];
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isFiniteNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** A day's time (UTC midnight, Unix seconds, as daily bars are keyed), or null for what isn't a real YYYY-MM-DD date. */
const dayTime = (date: unknown): number | null => (isAlertDate(date) ? Date.parse(`${date}T00:00:00Z`) / 1000 : null);

/** Why a value isn't one of a rule's conditions, or null. */
function ruleConditionProblem(value: unknown): string | null {
  if (isObject(value) && isObject(value.target) && value.target.kind === "drawing") return "A Backtest's rules are on the price or an Indicator, never a line Drawing.";
  if (isObject(value) && value.symbol !== undefined) return "A Backtest's rules are on its symbol: they name no symbol.";
  return conditionProblem(value, null);
}

function ruleProblem(name: "entry" | "exit", rule: unknown): string | null {
  const Name = name === "entry" ? "Entry" : "Exit";
  if (!Array.isArray(rule) || rule.length === 0) return `The ${name} rule is a list of conditions, at least one.`;
  if (rule.length > ALERT_CONDITIONS_MAX) return `The ${name} rule joins at most ${ALERT_CONDITIONS_MAX} conditions.`;
  for (const [i, condition] of rule.entries()) {
    const problem = ruleConditionProblem(condition);
    if (problem) return `${Name}: ${conditionProblemOf(problem, i, rule.length)}`;
  }
  return null;
}

/** Why a value isn't a Backtest as the API takes it (BacktestInput), or null. Whether its
 * Indicators are registered is the route's to check (resolveConditions). */
export function backtestInputProblem(value: unknown): string | null {
  if (!isObject(value)) return "A Backtest is an object: { symbol, side, entry, exit, from?, to?, quantity?, commission?, slippagePercent?, capital? }.";
  const { symbol, side, entry, exit, from, to, quantity, commission, slippagePercent, capital } = value;
  if (!isAlertSymbol(symbol)) return "A Backtest's symbol is an upper-case symbol.";
  if (typeof side !== "string" || !SIDES.includes(side as BacktestSide)) return 'A Backtest is "long" or "short".';
  const problem = ruleProblem("entry", entry) ?? ruleProblem("exit", exit);
  if (problem) return problem;
  for (const [key, date] of [["from", from], ["to", to]] as const) {
    if (date !== undefined && dayTime(date) === null) return `A Backtest's ${key} is a date, YYYY-MM-DD.`;
  }
  if (typeof from === "string" && typeof to === "string" && from > to) return "A Backtest's range starts on or before it ends.";
  if (quantity !== undefined && (!Number.isSafeInteger(quantity) || (quantity as number) <= 0)) return "A Backtest trades a whole number of shares, at least 1.";
  if (commission !== undefined && (!isFiniteNumber(commission) || commission < 0)) return "A Backtest's commission is a number of dollars, 0 or more.";
  if (slippagePercent !== undefined && (!isFiniteNumber(slippagePercent) || slippagePercent < 0 || slippagePercent >= 100)) {
    return "A Backtest's slippage is a percent from 0 to under 100.";
  }
  if (capital !== undefined && (!isFiniteNumber(capital) || capital <= 0)) return "A Backtest's starting capital is a number of dollars above 0.";
  return null;
}

/** Only a Backtest's own fields, its settings' defaults filled in. */
export function backtestInputOf(value: Partial<BacktestInput> & Pick<BacktestInput, "symbol" | "side" | "entry" | "exit">): BacktestInput {
  return {
    symbol: value.symbol,
    side: value.side,
    entry: value.entry.map(conditionOf),
    exit: value.exit.map(conditionOf),
    ...(value.from !== undefined && { from: value.from }),
    ...(value.to !== undefined && { to: value.to }),
    quantity: value.quantity ?? BACKTEST_DEFAULTS.quantity,
    commission: value.commission ?? BACKTEST_DEFAULTS.commission,
    slippagePercent: value.slippagePercent ?? BACKTEST_DEFAULTS.slippagePercent,
    capital: value.capital ?? BACKTEST_DEFAULTS.capital,
  };
}

export interface BacktestDeps {
  /** The Indicators a condition may name. */
  registry: IndicatorRegistry;
  /** A symbol's whole stored 1D history, oldest first. */
  readDaily: (symbol: string) => Promise<HistoryResult>;
  now?: () => number;
}

/** A run's answer: the range it ran over, its warmup, and the engine's report. */
export interface BacktestRun extends BacktestReport {
  /** The range's first and last bars (Unix seconds) and how many it holds. */
  range: { from: number; to: number; bars: number };
  /** The warmup bars the rules' Indicators ask for, and whether the history before the range had fewer. */
  warmup: { bars: number; short: boolean };
}

/** Why a run has nothing to trade: the range holds too few of the symbol's bars. */
export class BacktestRangeError extends Error {}

/**
 * Runs a Backtest whose conditions are resolved (resolveConditions): reads the symbol's 1D bars,
 * reads each rule at every bar's close in the range, and trades them. Throws what the read throws
 * (NoPriceDataError for a symbol with no Price Bars), and BacktestRangeError for a range with
 * fewer than two bars.
 */
export async function backtestSymbol(deps: BacktestDeps, input: BacktestInput): Promise<BacktestRun> {
  const daily = await deps.readDaily(input.symbol);
  const candles = daily.candles;
  const fromTime = input.from === undefined ? -Infinity : (dayTime(input.from) ?? -Infinity);
  const toTime = input.to === undefined ? Infinity : (dayTime(input.to) ?? Infinity);
  const start = candles.findIndex((c) => c.time >= fromTime);
  let end = candles.length - 1;
  while (end >= 0 && candles[end].time > toTime) end--;
  if (start === -1 || end - start + 1 < 2) {
    throw new BacktestRangeError(`${input.symbol} has ${start === -1 || end < start ? "no" : "only one"} 1D Price Bar in that range: a Backtest needs at least two.`);
  }
  const n = end - start + 1;

  // Each Indicator reads the range with its own warmup bars before it, as a 1D alert's reads its
  // window, and at least the one bar before, so the range's first bar may cross from it.
  let warmupBars = 0;
  const readRange: ReadHistory = async (_symbol, _window, _sessions, warmup) => {
    warmupBars = Math.max(warmupBars, warmup);
    return { ...daily, candles: candles.slice(Math.max(0, start - Math.max(1, warmup)), end + 1), windowStart: candles[start].time };
  };
  const seriesOf = indicatorAlertCalculator({ registry: deps.registry, readHistory: readRange });
  const now = (deps.now ?? Date.now)();
  const closes = candles.slice(0, end + 1).map((c) => c.close);

  /** A rule's signal at each of the range's bars: every condition holds at its close. */
  const signalsOf = async (rule: readonly Condition[]): Promise<boolean[]> => {
    const signals = new Array<boolean>(n).fill(true);
    for (const condition of rule) {
      // The two sides, and the index in them of the range's first bar.
      let of: (number | null)[] = closes;
      let against: (number | null)[] | null = null;
      let first = start;
      if (isIndicatorTarget(condition.target)) {
        const series = await seriesOf({ symbol: input.symbol, interval: "1D", sessions: ["core"], target: condition.target }, null, now, false);
        ({ of, against } = series);
        // Its bars end at the range's last (read by readRange, with no live tick to add one).
        first = series.bars.length - n;
      }
      for (let i = 0; i < n; i++) {
        if (signals[i]) signals[i] = seriesConditionAt(condition.condition, of, against, condition.price, first + i)?.met === true;
      }
    }
    return signals;
  };

  const entry = await signalsOf(input.entry);
  const exit = await signalsOf(input.exit);
  const report = runBacktest(candles.slice(start, end + 1), entry, exit, input);
  return {
    ...report,
    range: { from: candles[start].time, to: candles[end].time, bars: n },
    warmup: { bars: warmupBars, short: start < warmupBars },
  };
}
