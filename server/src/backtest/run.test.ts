import { describe, expect, it } from "vitest";
import { registerCoreIndicators } from "../indicators/builtins.js";
import { createIndicatorRegistry, defineIndicator } from "../indicators/registry.js";
import type { IndicatorLineRef } from "../priceAlerts/alerts.js";
import type { Condition } from "../priceAlerts/conditions.js";
import { NoPriceDataError, type HistoryResult } from "../priceHistory.js";
import { backtestInputOf, backtestInputProblem, BacktestRangeError, backtestSymbol, type BacktestInput } from "./run.js";

// A Backtest's rules read bar by bar over a symbol's stored 1D bars (#204). The bars are a fake
// history, so no provider is called.

const DAY = 86_400;
const D0 = Date.parse("2026-03-02T00:00:00Z") / 1000;
const dateOf = (i: number) => new Date((D0 + i * DAY) * 1000).toISOString().slice(0, 10);
const registry = createIndicatorRegistry();
registerCoreIndicators(registry);
// A line at 10.5 that needs no warmup bars.
registry.register({
  key: "test:level",
  pluginId: "test",
  enabled: () => true,
  definition: defineIndicator({
    id: "level",
    name: "Level",
    placement: "price",
    parameters: [],
    outputs: [{ key: "value", label: "Level", color: "#ffffff" }],
    lookback: () => 0,
    calculate: ({ bars }) => ({ value: bars.map(() => 10.5) }),
  }),
});
const sma3: IndicatorLineRef = { indicator: "sma", params: { length: 3 }, output: "sma" };

// Closes on days 0 to 9 (each bar opens at its close). Their SMA 3 from day 2: 10, 9.67, 10.33,
// 11.33, 12, 11, 10, 10.33. The price crosses up through it on day 4 (12 over 10.33, from 9 under
// 9.67) and day 8 (10 reaching 10, from 9 under 11), and down on day 6 (11 under 12).
const CLOSES = [10, 10, 10, 9, 12, 13, 11, 9, 10, 12];
const readDaily = async (symbol: string): Promise<HistoryResult> => {
  if (symbol !== "ACME") throw new NoPriceDataError(symbol);
  return { candles: CLOSES.map((close, i) => ({ time: D0 + i * DAY, open: close, high: close, low: close, close, volume: 0 })), asOf: 0, stale: false };
};
const crosses = (condition: "crossing-up" | "crossing-down"): Condition => ({ condition, price: 0, target: { kind: "indicator", of: "price", against: sma3 } });
const input = (over: Partial<BacktestInput> = {}): BacktestInput =>
  backtestInputOf({ symbol: "ACME", side: "long", entry: [crosses("crossing-up")], exit: [crosses("crossing-down")], quantity: 10, ...over });

describe("backtestSymbol", () => {
  it("reads each rule at every close of the range, its Indicators warmed up on the bars before it", async () => {
    const result = await backtestSymbol({ registry, readDaily }, input({ from: dateOf(3) }));
    expect(result.range).toEqual({ from: D0 + 3 * DAY, to: D0 + 9 * DAY, bars: 7 });
    expect(result.warmup).toEqual({ bars: 3, short: false });
    // Day 4's cross up buys at day 5's open (13); day 6's cross down sells at day 7's (9); day 8's
    // buys at day 9's (12), open at the end, marked to its close.
    expect(result.trades.map(({ entryTime, entryPrice, exitTime, exitPrice, pnl, open }) => ({ entryTime, entryPrice, exitTime, exitPrice, pnl, open }))).toEqual([
      { entryTime: D0 + 5 * DAY, entryPrice: 13, exitTime: D0 + 7 * DAY, exitPrice: 9, pnl: -40, open: false },
      { entryTime: D0 + 9 * DAY, entryPrice: 12, exitTime: null, exitPrice: 12, pnl: 0, open: true },
    ]);
    expect(result.summary).toMatchObject({ netPnl: -40, closedTrades: 1, winRate: 0, maxDrawdown: 40 });
  });

  it("ends the range on its last day, so a signal there never fills", async () => {
    const result = await backtestSymbol({ registry, readDaily }, input({ from: dateOf(3), to: dateOf(8) }));
    expect(result.range.bars).toBe(6);
    expect(result.trades).toHaveLength(1);
    expect(result.trades[0].open).toBe(false);
  });

  it("joins a rule's conditions with AND, on the price too", async () => {
    // The cross up on day 4 has its close 12 above 11.5; day 8's (10) doesn't.
    const result = await backtestSymbol({ registry, readDaily }, input({ entry: [crosses("crossing-up"), { condition: "greater-than", price: 11.5 }] }));
    expect(result.trades.map((t) => t.entryTime)).toEqual([D0 + 5 * DAY]);
  });

  it("says when the history before the range is shorter than its warmup, reading no signal where an Indicator has no value", async () => {
    const result = await backtestSymbol({ registry, readDaily }, input());
    expect(result.range.bars).toBe(10);
    expect(result.warmup).toEqual({ bars: 3, short: true });
    expect(result.trades[0].entryTime).toBe(D0 + 5 * DAY);
  });

  it("lets the range's first bar cross from the bar before it, an Indicator with no warmup too", async () => {
    // Day 3 closes at 9, under 10.5; day 4 at 12, over it: a cross up on the range's first bar.
    const level: Condition = { condition: "crossing-up", price: 0, target: { kind: "indicator", of: "price", against: { indicator: "test:level", params: {}, output: "value" } } };
    const result = await backtestSymbol({ registry, readDaily }, input({ from: dateOf(4), entry: [level], exit: [{ condition: "less-than", price: 1 }] }));
    expect(result.warmup).toEqual({ bars: 0, short: false });
    expect(result.trades[0].entryTime).toBe(D0 + 5 * DAY);
  });

  it("refuses a range with fewer than two bars, and passes on a symbol with none", async () => {
    await expect(backtestSymbol({ registry, readDaily }, input({ from: dateOf(9) }))).rejects.toThrow(BacktestRangeError);
    await expect(backtestSymbol({ registry, readDaily }, input({ from: "2027-01-01" }))).rejects.toThrow(/no 1D Price Bar/);
    await expect(backtestSymbol({ registry, readDaily }, input({ symbol: "NONE" }))).rejects.toThrow(NoPriceDataError);
  });
});

describe("backtestInputProblem", () => {
  const rule = [{ condition: "greater-than", price: 1 }];
  const ok = { symbol: "ACME", side: "long", entry: rule, exit: rule };
  it("takes a symbol, a side and two rules of one to five conditions, the rest optional", () => {
    expect(backtestInputProblem(ok)).toBeNull();
    expect(backtestInputProblem({ ...ok, side: "short", from: "2020-01-01", to: "2026-12-30", quantity: 5, commission: 1, slippagePercent: 0.1, capital: 5000 })).toBeNull();
  });
  it("refuses anything else, saying what is wrong", () => {
    expect(backtestInputProblem({ ...ok, symbol: "acme" })).toMatch(/symbol/);
    expect(backtestInputProblem({ ...ok, side: "both" })).toMatch(/long" or "short/);
    expect(backtestInputProblem({ ...ok, entry: [] })).toMatch(/entry rule .* at least one/);
    expect(backtestInputProblem({ ...ok, exit: Array(6).fill(rule[0]) })).toMatch(/exit rule joins at most 5/);
    expect(backtestInputProblem({ ...ok, exit: [rule[0], { condition: "crossing", price: 1, target: { kind: "drawing", drawingId: "d1" } }] })).toBe(
      "Exit: Condition 2: A Backtest's rules are on the price or an Indicator, never a line Drawing."
    );
    expect(backtestInputProblem({ ...ok, entry: [{ ...rule[0], symbol: "ACME" }] })).toMatch(/name no symbol/);
    expect(backtestInputProblem({ ...ok, entry: [{ condition: "script", price: 1 }] })).toMatch(/condition is one of/);
    expect(backtestInputProblem({ ...ok, from: "2026-02-30" })).toMatch(/from is a date/);
    expect(backtestInputProblem({ ...ok, from: "2026-05-01", to: "2026-04-01" })).toMatch(/starts on or before/);
    expect(backtestInputProblem({ ...ok, quantity: 1.5 })).toMatch(/whole number of shares/);
    expect(backtestInputProblem({ ...ok, commission: -1 })).toMatch(/commission/);
    expect(backtestInputProblem({ ...ok, slippagePercent: 100 })).toMatch(/slippage/);
    expect(backtestInputProblem({ ...ok, capital: 0 })).toMatch(/capital/);
  });
  it("keeps only a Backtest's own fields, with its settings' defaults", () => {
    expect(backtestInputOf({ ...ok, extra: 1, entry: [{ ...rule[0], extra: true }] } as never)).toEqual({
      symbol: "ACME",
      side: "long",
      entry: rule,
      exit: rule,
      quantity: 100,
      commission: 0,
      slippagePercent: 0,
      capital: 10_000,
    });
  });
});
