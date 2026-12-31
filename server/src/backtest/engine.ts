// The Backtest's engine (#204, ADR-0029): entry and exit signals, already read bar by bar from the
// rules' condition lists (run.ts), traded over a symbol's 1D Price Bars. Pure: no reads, no clock.
//
// The rules of a run, as CONTEXT.md's Backtest entry states them:
// - A signal is read at bar i's close and fills at bar i+1's open. A signal on the last bar has no
//   next bar, so it never fills.
// - One position at a time, long or short (the run's side). Flat at a bar's close, an entry signal
//   there opens one; in a position at a bar's close, an exit signal there closes it, and that
//   bar's entry signal is not read. So an exit and a new entry never fill at the same open: the
//   earliest a new entry is read is the close of the bar the exit filled at.
// - Each fill moves by the slippage against it, a percent of the open: a buy fills above it, a
//   sell below. Each fill pays the fixed commission, so a closed trade pays it twice.
// - A fixed number of shares per trade (`quantity`), whatever the equity.
// - A position still open after the last bar is marked to the last close, with no slippage and only
//   its entry commission paid, and flagged open. It counts in net P&L and the equity curve, not in
//   the win rate.
// - Equity is the starting capital plus every closed trade's P&L plus the open position marked to
//   the close, one point at each bar's close. The max drawdown is the largest fall of that curve
//   from a peak before it (marked to market), in dollars and as a percent of that peak.

export type BacktestSide = "long" | "short";

/** One 1D Price Bar as the engine reads it: its time (Unix seconds), open and close. */
export interface BacktestBar {
  time: number;
  open: number;
  close: number;
}

export interface BacktestSettings {
  side: BacktestSide;
  /** Shares per trade. */
  quantity: number;
  /** Dollars per fill. */
  commission: number;
  /** Percent of the open each fill moves against the trade. */
  slippagePercent: number;
  /** The equity curve's start. */
  capital: number;
}

/** One trade. `id` counts from 1 in the order the trades were opened, and with the bar times it
 * names a trade for as long as the run's answer is kept (#205 marks them on the chart). */
export interface BacktestTrade {
  id: number;
  side: BacktestSide;
  quantity: number;
  /** The bar the entry filled at (its open), Unix seconds, and the fill's price. */
  entryTime: number;
  entryPrice: number;
  /** The bar the exit filled at, or null for a position still open at the end. */
  exitTime: number | null;
  /** The exit's fill, or the last close an open position is marked to. */
  exitPrice: number;
  open: boolean;
  /** Dollars, its commissions paid. */
  pnl: number;
  /** The P&L as a percent of the entry's value (entry price times quantity). */
  returnPercent: number;
}

export interface BacktestSummary {
  startingCapital: number;
  endingEquity: number;
  netPnl: number;
  closedTrades: number;
  wins: number;
  losses: number;
  /** Percent of the closed trades with a P&L above 0; null with none closed. */
  winRate: number | null;
  maxDrawdown: number;
  maxDrawdownPercent: number;
  /** Whether the last trade is still open, marked to the last close. */
  openTrade: boolean;
}

export interface BacktestReport {
  trades: BacktestTrade[];
  summary: BacktestSummary;
  /** Equity at each bar's close. */
  equity: Array<{ time: number; value: number }>;
}

/**
 * Trades `bars` (oldest first) on `entry` and `exit`, each bar's signal read at its close (one per
 * bar, true where the rule's list holds there).
 */
export function runBacktest(bars: readonly BacktestBar[], entry: readonly boolean[], exit: readonly boolean[], settings: BacktestSettings): BacktestReport {
  const { side, quantity, commission, capital } = settings;
  const slip = settings.slippagePercent / 100;
  const dir = side === "long" ? 1 : -1;
  // A buy fills above the open, a sell below.
  const entryFill = (open: number) => open * (1 + dir * slip);
  const exitFill = (open: number) => open * (1 - dir * slip);
  const pnlOf = (entryPrice: number, exitPrice: number, commissions: number) => (exitPrice - entryPrice) * dir * quantity - commissions;

  const trades: BacktestTrade[] = [];
  const equity: BacktestReport["equity"] = [];
  let realized = 0;
  let position: { entryTime: number; entryPrice: number } | null = null;
  let pending: "entry" | "exit" | null = null;

  for (const [i, bar] of bars.entries()) {
    // Last close's signal fills at this open.
    if (pending === "exit" && position) {
      const exitPrice = exitFill(bar.open);
      const pnl = pnlOf(position.entryPrice, exitPrice, 2 * commission);
      trades.push(tradeOf(trades.length + 1, settings, position, { exitTime: bar.time, exitPrice, open: false, pnl }));
      realized += pnl;
      position = null;
    } else if (pending === "entry" && !position) {
      position = { entryTime: bar.time, entryPrice: entryFill(bar.open) };
    }
    pending = null;
    // At this close: an exit when in a position, an entry when flat.
    if (position ? exit[i] : entry[i]) pending = position ? "exit" : "entry";
    const marked = position ? pnlOf(position.entryPrice, bar.close, commission) : 0;
    equity.push({ time: bar.time, value: capital + realized + marked });
  }

  const last = bars.at(-1);
  if (position && last) {
    trades.push(tradeOf(trades.length + 1, settings, position, { exitTime: null, exitPrice: last.close, open: true, pnl: pnlOf(position.entryPrice, last.close, commission) }));
  }
  return { trades, equity, summary: summaryOf(trades, equity, capital) };
}

function tradeOf(
  id: number,
  { side, quantity }: BacktestSettings,
  position: { entryTime: number; entryPrice: number },
  exit: Pick<BacktestTrade, "exitTime" | "exitPrice" | "open" | "pnl">
): BacktestTrade {
  const value = position.entryPrice * quantity;
  return { id, side, quantity, ...position, ...exit, returnPercent: value > 0 ? (exit.pnl / value) * 100 : 0 };
}

function summaryOf(trades: readonly BacktestTrade[], equity: BacktestReport["equity"], capital: number): BacktestSummary {
  const closed = trades.filter((t) => !t.open);
  const wins = closed.filter((t) => t.pnl > 0).length;
  let peak = capital;
  let maxDrawdown = 0;
  let maxDrawdownPercent = 0;
  for (const { value } of equity) {
    peak = Math.max(peak, value);
    const fall = peak - value;
    if (fall > maxDrawdown) {
      maxDrawdown = fall;
      maxDrawdownPercent = peak > 0 ? (fall / peak) * 100 : 0;
    }
  }
  const endingEquity = equity.at(-1)?.value ?? capital;
  return {
    startingCapital: capital,
    endingEquity,
    netPnl: endingEquity - capital,
    closedTrades: closed.length,
    wins,
    losses: closed.length - wins,
    winRate: closed.length > 0 ? (wins / closed.length) * 100 : null,
    maxDrawdown,
    maxDrawdownPercent,
    openTrade: trades.at(-1)?.open ?? false,
  };
}
