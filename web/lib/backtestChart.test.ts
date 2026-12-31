import { beforeEach, describe, expect, it } from "vitest";
import type { BacktestResult, BacktestTrade } from "./backtest";
import { entryBeforeBars, placeTrades, tradeRange, useBacktestChart } from "./backtestChart";

// #205: a Backtest's trades placed on the chart's bars, whatever its Bar Interval, the view a
// trade clicked in the report scrolls a chart to, and the page's store the two widgets share.

const at = (day: string) => Date.parse(`${day}T00:00:00Z`) / 1000;
const trade = (id: number, entry: string, exit: string | null): BacktestTrade => ({
  id,
  side: "long",
  quantity: 1,
  entryTime: at(entry),
  entryPrice: 10,
  exitTime: exit === null ? null : at(exit),
  exitPrice: 11,
  open: exit === null,
  pnl: 1,
  returnPercent: 10,
});
// Mon 2026-03-02 through Fri 2026-03-13: ten 1D bars.
const daily = ["02", "03", "04", "05", "06", "09", "10", "11", "12", "13"].map((d) => at(`2026-03-${d}`));
const NOW = at("2026-12-31");

describe("placeTrades (#205)", () => {
  it("puts each fill on its own 1D bar, an open trade with no exit", () => {
    const marks = placeTrades({ trades: [trade(1, "2026-03-03", "2026-03-10"), trade(2, "2026-03-12", null)], lastBar: daily[9] }, daily, NOW);
    // The open one runs to the run's last bar, where it is marked to the close.
    expect(marks.map((m) => [m.trade.id, m.entry, m.exit])).toEqual([
      [1, 1, 6],
      [2, 8, 9],
    ]);
  });

  it("puts a fill on its week's bar at 1W and its month's at 1M", () => {
    const weekly = [at("2026-02-23"), at("2026-03-02"), at("2026-03-09"), at("2026-03-16")];
    expect(placeTrades({ trades: [trade(1, "2026-03-04", "2026-03-12")], lastBar: daily[9] }, weekly, NOW).map((m) => [m.entry, m.exit])).toEqual([[1, 2]]);
    const monthly = [at("2026-01-02"), at("2026-02-02"), at("2026-03-02"), at("2026-04-01")];
    expect(placeTrades({ trades: [trade(1, "2026-02-10", "2026-03-12")], lastBar: daily[9] }, monthly, NOW).map((m) => [m.entry, m.exit])).toEqual([[1, 2]]);
  });

  it("puts a fill on the intraday bar holding its day's 09:30 open in New York", () => {
    // 2026-03-10 (EDT): hourly bars from 08:30 to 15:30 New York time, 12:30 to 19:30 UTC.
    const hourly = Array.from({ length: 8 }, (_, i) => at("2026-03-10") + (12 * 60 + 30) * 60 + i * 3_600);
    const [mark] = placeTrades({ trades: [trade(1, "2026-03-10", "2026-03-10")], lastBar: at("2026-03-10") }, hourly, NOW);
    // 13:30 UTC is 09:30 there: the second bar.
    expect(mark.entry).toBe(1);
  });

  it("leaves out a fill before the first bar or past the last drawn one, and a trade with neither", () => {
    const shown = daily.slice(2, 7); // 03-04 through 03-10, as a replay at 03-10 shows them
    const trades = [trade(1, "2026-03-02", "2026-03-05"), trade(2, "2026-03-09", "2026-03-12"), trade(3, "2026-03-12", "2026-03-13"), trade(4, "2026-03-10", null)];
    const marks = placeTrades({ trades, lastBar: daily[9] }, shown, NOW);
    // An open trade's mark at the run's last close is a price the replay hasn't got to.
    expect(marks.map((m) => [m.trade.id, m.entry, m.exit])).toEqual([
      [1, null, 1],
      [2, 3, null],
      [4, 4, null],
    ]);
  });

  it("knows a trade whose entry is before the bars loaded", () => {
    expect(entryBeforeBars(trade(1, "2026-02-27", null), daily)).toBe(true);
    expect(entryBeforeBars(trade(1, "2026-03-02", null), daily)).toBe(false);
    expect(entryBeforeBars(trade(1, "2026-03-02", null), [])).toBe(true);
  });
});

describe("tradeRange (#205)", () => {
  it("centres a trade that fits in the bars in view, keeping the zoom", () => {
    expect(tradeRange(100, 110, { from: 0, to: 40 }, 300)).toEqual({ from: 85, to: 125 });
  });

  it("puts the entry a margin in from the left where the trade is wider than the view", () => {
    expect(tradeRange(100, 200, { from: 0, to: 40 }, 300)).toEqual({ from: 96, to: 136 });
  });

  it("runs an open trade to the last bar, and takes a span of its own with no view yet", () => {
    expect(tradeRange(280, null, { from: 0, to: 40 }, 300)).toEqual({ from: 269.5, to: 309.5 });
    expect(tradeRange(100, 104, null, 300)).toEqual({ from: 72, to: 132 });
  });
});

const result = (symbol: string): BacktestResult =>
  ({ symbol, side: "long", trades: [trade(1, "2026-03-03", null)], range: { from: daily[0], to: daily[9], bars: 10 } }) as unknown as BacktestResult;

describe("the page's Backtest trades (#205)", () => {
  beforeEach(() => useBacktestChart.setState({ bySymbol: {}, focus: null }));

  it("keeps each widget's last run by its symbol, a new run replacing the widget's old one", () => {
    const { show } = useBacktestChart.getState();
    show("b1", result("AAPL"));
    show("b2", result("MSFT"));
    expect(Object.keys(useBacktestChart.getState().bySymbol).sort()).toEqual(["AAPL", "MSFT"]);
    show("b1", result("NVDA"));
    expect(Object.keys(useBacktestChart.getState().bySymbol).sort()).toEqual(["MSFT", "NVDA"]);
    // Another widget's run of the same symbol takes its place.
    show("b2", result("NVDA"));
    expect(useBacktestChart.getState().bySymbol).toMatchObject({ NVDA: { owner: "b2" } });
  });

  it("takes a widget's trades down when it goes, and a trade asked for with them", () => {
    const { show, drop, focusTrade } = useBacktestChart.getState();
    show("b1", result("AAPL"));
    focusTrade("b1", "AAPL", 1);
    expect(useBacktestChart.getState().focus).toMatchObject({ owner: "b1", symbol: "AAPL", tradeId: 1 });
    drop("b2");
    expect(useBacktestChart.getState().bySymbol.AAPL).toBeDefined();
    drop("b1");
    expect(useBacktestChart.getState()).toMatchObject({ bySymbol: {}, focus: null });
  });

  it("tells a second click on the same trade from the first", () => {
    const { focusTrade } = useBacktestChart.getState();
    focusTrade("b1", "AAPL", 1);
    const first = useBacktestChart.getState().focus!.nonce;
    focusTrade("b1", "AAPL", 1);
    expect(useBacktestChart.getState().focus!.nonce).not.toBe(first);
  });
});

