import { describe, expect, it } from "vitest";
import { runBacktest, type BacktestBar, type BacktestSettings } from "./engine.js";

// The Backtest's engine (#204), pinned to fixtures worked by hand. A signal on bar i's close fills
// at bar i+1's open, slippage against the fill, a fixed commission per fill.

const DAY = 86_400;
const T0 = Date.parse("2026-01-05T00:00:00Z") / 1000;
const barsOf = (prices: Array<[open: number, close: number]>): BacktestBar[] => prices.map(([open, close], i) => ({ time: T0 + i * DAY, open, close }));
const at = (n: number, ...on: number[]) => Array.from({ length: n }, (_, i) => on.includes(i));

describe("runBacktest", () => {
  // Long, 10 shares, $1 a fill, 1% slippage, $1,000 to start. Worked by hand:
  //   bar 0 close: entry signal          -> buy at bar 1's open 110 + 1% = 111.10
  //   bar 1 close: exit signal           -> sell at bar 2's open 130 - 1% = 128.70: (128.70 - 111.10) x 10 - 2 = +174
  //   bar 2 close: flat, entry signal    -> buy at bar 3's open 100 + 1% = 101.00
  //   bar 5 close: exit signal           -> sell at bar 6's open 90 - 1% = 89.10: (89.10 - 101.00) x 10 - 2 = -121
  //   bar 6 close: entry signal          -> buy at bar 7's open 100 + 1% = 101.00, still open at the end:
  //                                         marked to bar 7's close 104: (104 - 101) x 10 - 1 = +29
  // Equity at each close: 1000, 1088, 1174, 1063, 863, 1013, 1053, 1082. The peak is 1174 (bar 2),
  // the trough after it 863 (bar 4): a drawdown of 311, 26.49% of the peak.
  const bars = barsOf([
    [100, 100],
    [110, 120],
    [130, 125],
    [100, 90],
    [80, 70],
    [75, 85],
    [90, 95],
    [100, 104],
  ]);
  const long: BacktestSettings = { side: "long", quantity: 10, commission: 1, slippagePercent: 1, capital: 1000 };
  // Entry signals on bars 0, 2, 6 and 7 (the last bar's has no next bar); a second entry on bar 3,
  // while in a position, is ignored. Exit signals on bars 1 and 5.
  const entry = at(8, 0, 2, 3, 6, 7);
  const exit = at(8, 1, 5);
  const report = runBacktest(bars, entry, exit, long);

  it("fills at the next bar's open, slippage against each fill and a commission on each", () => {
    expect(report.trades).toHaveLength(3);
    const [first, second, third] = report.trades;
    expect(first).toMatchObject({ id: 1, side: "long", quantity: 10, entryTime: T0 + DAY, exitTime: T0 + 2 * DAY, open: false });
    expect(first.entryPrice).toBeCloseTo(111.1, 10);
    expect(first.exitPrice).toBeCloseTo(128.7, 10);
    expect(first.pnl).toBeCloseTo(174, 10);
    expect(second).toMatchObject({ id: 2, entryTime: T0 + 3 * DAY, exitTime: T0 + 6 * DAY, open: false });
    expect(second.entryPrice).toBeCloseTo(101, 10);
    expect(second.exitPrice).toBeCloseTo(89.1, 10);
    expect(second.pnl).toBeCloseTo(-121, 10);
  });

  it("marks a position still open at the end to the last close, flagged, with its entry commission only", () => {
    const third = report.trades[2];
    expect(third).toMatchObject({ id: 3, entryTime: T0 + 7 * DAY, exitTime: null, open: true });
    expect(third.entryPrice).toBeCloseTo(101, 10);
    expect(third.exitPrice).toBe(104);
    expect(third.pnl).toBeCloseTo(29, 10);
  });

  it("draws the equity curve marked to market at each close", () => {
    expect(report.equity.map((p) => p.time)).toEqual(bars.map((b) => b.time));
    const values = report.equity.map((p) => p.value);
    [1000, 1088, 1174, 1063, 863, 1013, 1053, 1082].forEach((v, i) => expect(values[i]).toBeCloseTo(v, 10));
  });

  it("sums up net P&L, win rate on closed trades and the marked-to-market max drawdown", () => {
    const s = report.summary;
    expect(s.startingCapital).toBe(1000);
    expect(s.endingEquity).toBeCloseTo(1082, 10);
    expect(s.netPnl).toBeCloseTo(82, 10);
    expect(s).toMatchObject({ closedTrades: 2, wins: 1, losses: 1, openTrade: true });
    expect(s.winRate).toBeCloseTo(50, 10);
    expect(s.maxDrawdown).toBeCloseTo(311, 10);
    expect(s.maxDrawdownPercent).toBeCloseTo((311 / 1174) * 100, 10);
  });

  it("shorts: sells at the open less slippage, buys back at the open plus slippage", () => {
    // 0.5% slippage: sell at 100 - 0.5% = 99.50, buy back at 90 + 0.5% = 90.45:
    // (99.50 - 90.45) x 10 - 2 = +88.50. Equity: 1000, 1000 + (99.50 - 95) x 10 - 1 = 1044, 1088.50.
    const short = runBacktest(barsOf([[100, 100], [100, 95], [90, 92]]), at(3, 0), at(3, 1), { ...long, side: "short", slippagePercent: 0.5 });
    expect(short.trades).toHaveLength(1);
    expect(short.trades[0]).toMatchObject({ side: "short", open: false });
    expect(short.trades[0].entryPrice).toBeCloseTo(99.5, 10);
    expect(short.trades[0].exitPrice).toBeCloseTo(90.45, 10);
    expect(short.trades[0].pnl).toBeCloseTo(88.5, 10);
    [1000, 1044, 1088.5].forEach((v, i) => expect(short.equity[i].value).toBeCloseTo(v, 10));
    expect(short.summary.maxDrawdown).toBe(0);
    expect(short.summary.winRate).toBe(100);
  });

  it("never fills an exit and a new entry at the same open, and takes no trade without one", () => {
    // Bar 1's close has both signals while in a position: it exits only, so the next entry is bar 2's.
    const both = runBacktest(barsOf([[10, 10], [10, 10], [10, 10], [10, 10]]), at(4, 0, 1, 2), at(4, 1), { ...long, commission: 0, slippagePercent: 0 });
    expect(both.trades.map((t) => [t.entryTime, t.exitTime])).toEqual([
      [T0 + DAY, T0 + 2 * DAY],
      [T0 + 3 * DAY, null],
    ]);
    const none = runBacktest(barsOf([[10, 10], [10, 11]]), at(2), at(2), long);
    expect(none.trades).toEqual([]);
    expect(none.summary).toMatchObject({ netPnl: 0, closedTrades: 0, winRate: null, maxDrawdown: 0, openTrade: false });
  });
});
