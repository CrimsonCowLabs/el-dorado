// The Backtest (#204): entry and exit rules, each a condition list in the Price Alerts' model, run
// by the server over one symbol's stored 1D Price Bars in a range (server/src/backtest/run.ts and
// engine.ts, POST /api/backtests/run). A signal on a bar's close fills at the next bar's open, a
// fixed number of shares, slippage against each fill and a commission on each.
import { apiPost } from "./api";
import { ALERT_CONDITIONS_MAX, conditionDraftProblem, conditionProblemOf, type AlertConditionInput, type AlertConditionView } from "./priceAlerts";

export type BacktestSide = "long" | "short";

/** A Backtest as the server takes it. `from` and `to` are YYYY-MM-DD, both included. */
export type BacktestInput = {
  symbol: string;
  side: BacktestSide;
  entry: AlertConditionInput[];
  exit: AlertConditionInput[];
  from?: string;
  to?: string;
  quantity: number;
  commission: number;
  slippagePercent: number;
  capital: number;
};

/** One trade: `id` counts from 1, and with its bar times (Unix seconds) names it in the run's answer.
 * An open one (`exitTime` null) is marked to the last close (`exitPrice`). */
export type BacktestTrade = {
  id: number;
  side: BacktestSide;
  quantity: number;
  entryTime: number;
  entryPrice: number;
  exitTime: number | null;
  exitPrice: number;
  open: boolean;
  pnl: number;
  returnPercent: number;
};

export type BacktestSummary = {
  startingCapital: number;
  endingEquity: number;
  netPnl: number;
  closedTrades: number;
  wins: number;
  losses: number;
  /** Percent of closed trades that made money; null with none closed. */
  winRate: number | null;
  maxDrawdown: number;
  maxDrawdownPercent: number;
  openTrade: boolean;
};

/** What a run answers. */
export type BacktestResult = Omit<BacktestInput, "entry" | "exit" | "from" | "to"> & {
  entry: AlertConditionView[];
  exit: AlertConditionView[];
  interval: "1D";
  ranAt: string;
  range: { from: number; to: number; bars: number };
  warmup: { bars: number; short: boolean };
  trades: BacktestTrade[];
  summary: BacktestSummary;
  equity: Array<{ time: number; value: number }>;
};

export const BACKTEST_RUN_PATH = "/api/backtests/run";

export const runBacktest = (backtest: BacktestInput) => apiPost<BacktestResult>(BACKTEST_RUN_PATH, { backtest });

const sma = (length: number) => ({ indicator: "sma", params: { length }, output: "sma" });

/** A new Backtest's rules: in when the price crosses up through its SMA 50, out when it crosses down. */
export const DEFAULT_ENTRY: AlertConditionInput[] = [{ condition: "crossing-up", price: 0, target: { kind: "indicator", of: "price", against: sma(50) } }];
export const DEFAULT_EXIT: AlertConditionInput[] = [{ condition: "crossing-down", price: 0, target: { kind: "indicator", of: "price", against: sma(50) } }];

/** A date `years` before `today` (YYYY-MM-DD): the default range's start. */
export function yearsBefore(today: Date, years: number): string {
  const d = new Date(Date.UTC(today.getUTCFullYear() - years, today.getUTCMonth(), today.getUTCDate()));
  return d.toISOString().slice(0, 10);
}

/** Why a rule can't run yet, or null: as a screen's, on the price and on Indicators, one to five. */
export function ruleDraftProblem(name: "Entry" | "Exit", conditions: readonly AlertConditionInput[]): string | null {
  if (conditions.length === 0) return `${name}: add a condition.`;
  if (conditions.length > ALERT_CONDITIONS_MAX) return `${name}: a rule joins at most ${ALERT_CONDITIONS_MAX} conditions.`;
  for (const [i, condition] of conditions.entries()) {
    const problem = condition.target?.kind === "drawing" ? "A Backtest's rules are on the price or an Indicator." : conditionDraftProblem(condition);
    if (problem) return `${name}: ${conditionProblemOf(problem, i, conditions.length)}`;
  }
  return null;
}

/** Dollars as the report shows them: "1,234.50", "-121.00". */
export const formatMoney = (value: number): string =>
  value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** A percent as the report shows it: "26.49%". */
export const formatPercent = (value: number): string => `${value.toFixed(2)}%`;
