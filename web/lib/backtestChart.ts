"use client";

// A Backtest's trades on the chart (#205). The Backtest widget's last run is kept in the page, by
// symbol, for the chart widgets to mark: every chart showing that symbol, in any Link Group or
// none, as the Drawings are the same on every chart of a symbol. It isn't saved in the Workspace:
// a reload, like the Backtest widget going, takes it away, as it takes away the report. A trade
// clicked in the report is asked to be shown, and every chart of the symbol scrolls to it.
//
// A trade's fills are at 1D bars' times (UTC midnight of the trading day), so a fill is put on the
// chart's bar that holds that day's open, whatever the Bar Interval, as a Chart Overlay's event of
// that day is (chartOverlays.ts): its own bar at 1D, its week's at 1W, its month's at 1M, the bar
// holding 09:30 New York time on intraday bars.
import { create } from "zustand";
import type { BacktestResult, BacktestTrade } from "./backtest";
import { barPeriods, eventPlacer, utcDay } from "./chartOverlays";

/** One symbol's trades as the Backtest widget `owner` last ran them; `lastBar` is the run's last
 * bar's time, the close an open trade is marked to. */
export type ShownBacktest = { owner: string; symbol: string; side: BacktestResult["side"]; trades: readonly BacktestTrade[]; lastBar: number };

/** A trade of `owner`'s run asked to be shown on the charts of its symbol; `nonce` tells a second click on it from the first. */
export type TradeFocus = { owner: string; symbol: string; tradeId: number; nonce: number };

type BacktestChartStore = {
  bySymbol: Record<string, ShownBacktest>;
  focus: TradeFocus | null;
  /** A run's trades, for the charts of its symbol: they replace whatever was shown for it. */
  show: (owner: string, result: BacktestResult) => void;
  /** The trades the Backtest widget `owner` put up are taken down (it went, with its report). */
  drop: (owner: string) => void;
  focusTrade: (owner: string, symbol: string, tradeId: number) => void;
};

let nonce = 0;

export const useBacktestChart = create<BacktestChartStore>((set) => ({
  bySymbol: {},
  focus: null,
  show: (owner, result) =>
    set((s) => {
      const bySymbol = Object.fromEntries(Object.entries(s.bySymbol).filter(([, shown]) => shown.owner !== owner));
      bySymbol[result.symbol] = { owner, symbol: result.symbol, side: result.side, trades: result.trades, lastBar: result.range.to };
      return { bySymbol, focus: s.focus?.symbol === result.symbol ? null : s.focus };
    }),
  drop: (owner) =>
    set((s) => {
      const kept = Object.entries(s.bySymbol).filter(([, shown]) => shown.owner !== owner);
      if (kept.length === Object.keys(s.bySymbol).length) return s;
      const bySymbol = Object.fromEntries(kept);
      return { bySymbol, focus: s.focus && bySymbol[s.focus.symbol] ? s.focus : null };
    }),
  focusTrade: (owner, symbol, tradeId) => set({ focus: { owner, symbol, tradeId, nonce: ++nonce } }),
}));

/** A trade as the chart marks it: its fills' bars among the drawn ones (logical indexes), null for
 * a fill not among them (before the first bar loaded, after the last one drawn, or none yet). An
 * open trade's `exit` is the run's last bar, where it is marked to that close. */
export type TradeMark = { trade: BacktestTrade; entry: number | null; exit: number | null };

/**
 * Where a trade's fills go among the drawn bars (`times`, ascending), by their days, as a Chart
 * Overlay's events of those days go. A day after the last drawn bar's (a replay's moment before
 * it) isn't marked: the chart hasn't got there.
 */
export function tradeMarker(times: readonly number[], lastBar: number, now: number): (trade: BacktestTrade) => TradeMark {
  if (times.length === 0) return (trade) => ({ trade, entry: null, exit: null });
  const { days, periodOfTime } = barDays(times);
  const lastDay = days[days.length - 1];
  const { placeDay } = eventPlacer(times, now);
  const place = (time: number | null): number | null => {
    if (time === null || periodOfTime(time) > lastDay) return null;
    return placeDay(utcDay(time))?.logical ?? null;
  };
  return (trade) => ({ trade, entry: place(trade.entryTime), exit: place(trade.open ? lastBar : trade.exitTime) });
}

/** The drawn bars' days, and the one a 1D bar's time is matched to among them. */
function barDays(times: readonly number[]): { days: string[]; periodOfTime: (time: number) => string } {
  const { intraday, days, periodOf } = barPeriods(times);
  return { days, periodOfTime: (time) => (intraday ? utcDay(time) : periodOf(utcDay(time))) };
}

/** The trades with a fill among the drawn bars, as the chart marks them. */
export function placeTrades(shown: Pick<ShownBacktest, "trades" | "lastBar">, times: readonly number[], now: number): TradeMark[] {
  const mark = tradeMarker(times, shown.lastBar, now);
  return shown.trades.map(mark).filter((m) => m.entry !== null || m.exit !== null);
}

/** Whether a trade's entry is before the first drawn bar's day: the chart needs older bars, or another Bar Interval, to show it. */
export function entryBeforeBars(trade: BacktestTrade, times: readonly number[]): boolean {
  if (times.length === 0) return true;
  const { days, periodOfTime } = barDays(times);
  return periodOfTime(trade.entryTime) < days[0];
}

/** How many bars a chart with no view yet shows around a trade. */
const DEFAULT_SPAN = 60;

/**
 * The view (logical range) a chart scrolls to for a trade whose entry is at bar `entry` and exit
 * at `exit` (the last drawn bar, `count - 1`, for an open one), keeping as many bars in view as it
 * shows now (`visible`): the trade centred where it fits with a margin either side, else its entry
 * a margin in from the left edge, the exit past the right. The zoom is never changed.
 */
export function tradeRange(entry: number, exit: number | null, visible: { from: number; to: number } | null, count: number): { from: number; to: number } {
  const width = visible && visible.to > visible.from ? visible.to - visible.from : Math.min(DEFAULT_SPAN, Math.max(count, 1));
  const end = exit ?? count - 1;
  const margin = Math.max(2, width * 0.1);
  const span = Math.max(0, end - entry);
  const from = span + 2 * margin <= width ? (entry + end) / 2 - width / 2 : entry - margin;
  return { from, to: from + width };
}
