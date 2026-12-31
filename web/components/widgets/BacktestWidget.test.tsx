// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { BacktestResult } from "../../lib/backtest";
import { useBacktestChart } from "../../lib/backtestChart";
import { useTerminal, type WidgetInstance } from "../../store/terminal";
import BacktestWidget from "./BacktestWidget";

// The Backtest widget (#204): entry and exit rules in the Price Alerts' condition fields, run on
// the server over the widget's symbol's 1D bars, its report's figures, equity curve and trades.

// The equity curve's chart, as lightweight-charts would draw it: what it was given.
const drawn = vi.hoisted(() => ({ data: [] as unknown[], removed: 0 }));
vi.mock("lightweight-charts", () => ({
  LineSeries: "Line",
  createChart: () => ({
    addSeries: () => ({ setData: (data: unknown[]) => (drawn.data = data) }),
    timeScale: () => ({ fitContent: () => {} }),
    remove: () => drawn.removed++,
  }),
}));

const SMA_INFO = {
  key: "sma",
  name: "Simple Moving Average",
  shortName: "SMA",
  placement: "price",
  parameters: [{ key: "length", label: "Length", type: "integer", default: 20, min: 1, max: 1000 }],
  outputs: [{ key: "sma", label: "SMA", kind: "line", color: "#ffd966" }],
};
const DAY = 86_400;
const D0 = Date.parse("2026-01-05T00:00:00Z") / 1000;
const sma50 = { indicator: "sma", params: { length: 50 }, output: "sma" };
const RESULT: BacktestResult = {
  symbol: "AAPL",
  side: "long",
  quantity: 10,
  commission: 1,
  slippagePercent: 1,
  capital: 1000,
  entry: [{ condition: "crossing-up", price: 0, target: { kind: "indicator", of: "price", against: sma50 }, indicator: { of: null, against: "SMA 50", paused: null } }],
  exit: [{ condition: "less-than", price: 90 }],
  interval: "1D",
  ranAt: "2026-12-30T22:00:00.000Z",
  range: { from: D0, to: D0 + 3 * DAY, bars: 4 },
  warmup: { bars: 50, short: true },
  trades: [
    { id: 1, side: "long", quantity: 10, entryTime: D0 + DAY, entryPrice: 111.1, exitTime: D0 + 2 * DAY, exitPrice: 128.7, open: false, pnl: 174, returnPercent: 15.66 },
    { id: 2, side: "long", quantity: 10, entryTime: D0 + 3 * DAY, entryPrice: 101, exitTime: null, exitPrice: 104, open: true, pnl: 29, returnPercent: 2.87 },
  ],
  summary: {
    startingCapital: 1000,
    endingEquity: 1203,
    netPnl: 203,
    closedTrades: 1,
    wins: 1,
    losses: 0,
    winRate: 100,
    maxDrawdown: 11,
    maxDrawdownPercent: 1.0,
    openTrade: true,
  },
  equity: [
    { time: D0, value: 1000 },
    { time: D0 + DAY, value: 1088 },
    { time: D0 + 2 * DAY, value: 1174 },
    { time: D0 + 3 * DAY, value: 1203 },
  ],
};

let runs: unknown[];
let answer: () => Response;
const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  if (url === "/api/indicators") return new Response(JSON.stringify({ indicators: [SMA_INFO] }));
  if (url === "/api/backtests/run" && init?.method === "POST") {
    runs.push(JSON.parse(String(init.body)));
    return answer();
  }
  return new Response("{}", { status: 404 });
});

const widget: WidgetInstance = { id: "w-backtest", type: "backtest", linked: true };
function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <BacktestWidget widget={widget} />
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  runs = [];
  drawn.data = [];
  answer = () => new Response(JSON.stringify(RESULT));
  useTerminal.setState({ activeSymbol: "AAPL" });
  useBacktestChart.setState({ bySymbol: {}, focus: null });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("BacktestWidget", () => {
  it("runs the symbol's entry and exit rules with its settings, and reports the figures, equity curve and trades", async () => {
    show();
    await screen.findAllByRole("option", { name: "SMA" });
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-01-01" } });
    fireEvent.change(screen.getByLabelText("To"), { target: { value: "2026-12-30" } });
    fireEvent.change(screen.getByLabelText("Shares"), { target: { value: "10" } });
    fireEvent.change(screen.getByLabelText("Slippage %"), { target: { value: "1" } });
    fireEvent.change(screen.getByLabelText("Capital $"), { target: { value: "1000" } });
    // The exit rule: a second condition, the price below 90, joins the default cross down.
    const exitRule = screen.getByRole("group", { name: "Exit rule" });
    fireEvent.click(within(exitRule).getByRole("button", { name: "+ Price condition" }));
    const second = within(exitRule).getByRole("group", { name: "Condition 2" });
    fireEvent.change(within(second).getByRole("combobox"), { target: { value: "less-than" } });
    fireEvent.change(within(second).getByLabelText("Price"), { target: { value: "90" } });
    fireEvent.click(screen.getByRole("button", { name: "Run" }));

    await waitFor(() => expect(runs).toHaveLength(1));
    expect(runs[0]).toMatchObject({
      backtest: {
        symbol: "AAPL",
        side: "long",
        entry: [{ condition: "crossing-up", price: 0, target: { kind: "indicator", of: "price", against: sma50 } }],
        from: "2026-01-01",
        to: "2026-12-30",
        quantity: 10,
        commission: 1,
        slippagePercent: 1,
        capital: 1000,
      },
    });
    expect((runs[0] as { backtest: { exit: unknown[] } }).backtest.exit).toEqual([
      { condition: "crossing-down", price: 0, target: { kind: "indicator", of: "price", against: sma50 } },
      { condition: "less-than", price: 90 },
    ]);

    const report = await screen.findByLabelText("Backtest report");
    expect(within(report).getByRole("status").textContent).toMatch(/^AAPL long · 4 1D bars, 5 Jan 2026 to 8 Jan 2026 · enter Price crossing up SMA 50/);
    expect(within(report).getByText(/shorter than the rules' 50-bar warmup/)).toBeTruthy();
    const summary = within(report).getByLabelText("Summary");
    expect(summary.textContent).toContain("Net P&L203.00");
    expect(summary.textContent).toContain("Win rate100.00% (1 of 1)");
    expect(summary.textContent).toContain("Max drawdown11.00 (1.00%)");
    expect(summary.textContent).toContain("Trades1 closed, 1 open");
    expect(drawn.data).toEqual(RESULT.equity);
    const rows = within(within(report).getByRole("table", { name: "Trades" })).getAllByRole("row").slice(1);
    expect(rows.map((r) => r.textContent)).toEqual(["16 Jan 2026111.107 Jan 2026128.70174.0015.66%", "28 Jan 2026101.00open104.0029.002.87%"]);
    expect(rows[1].getAttribute("data-trade-id")).toBe("2");
  });

  it("says why a run was refused, and what's wrong with a setting before it runs", async () => {
    answer = () => new Response(JSON.stringify({ error: "No Price Bars for AAPL." }), { status: 404 });
    show();
    await screen.findAllByRole("option", { name: "SMA" });
    fireEvent.change(screen.getByLabelText("Shares"), { target: { value: "1.5" } });
    expect(screen.getByRole("alert").textContent).toBe("Shares is a whole number, at least 1.");
    expect((screen.getByRole("button", { name: "Run" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Shares"), { target: { value: "100" } });
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    expect((await screen.findByRole("alert")).textContent).toBe("No Price Bars for AAPL.");
  });

  it("puts its run's trades up for the charts of the symbol, scrolls them to a trade clicked, and takes them down when it goes (#205)", async () => {
    const { unmount } = show();
    await screen.findAllByRole("option", { name: "SMA" });
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    const report = await screen.findByLabelText("Backtest report");
    expect(useBacktestChart.getState().bySymbol.AAPL).toMatchObject({ owner: "w-backtest", side: "long", trades: RESULT.trades });

    fireEvent.click(within(report).getByRole("button", { name: "Show trade 2 on the chart" }));
    expect(useBacktestChart.getState().focus).toMatchObject({ owner: "w-backtest", symbol: "AAPL", tradeId: 2 });
    const rows = within(within(report).getByRole("table", { name: "Trades" })).getAllByRole("row").slice(1);
    await waitFor(() => expect(rows[1].classList.contains("active")).toBe(true));
    expect(rows[0].classList.contains("active")).toBe(false);
    // A click anywhere on the row does it too.
    fireEvent.click(rows[0]);
    expect(useBacktestChart.getState().focus).toMatchObject({ tradeId: 1 });

    unmount();
    expect(useBacktestChart.getState()).toMatchObject({ bySymbol: {}, focus: null });
  });

  it("puts nothing up for the charts from a run that ends after it went (#205)", async () => {
    let finish: (r: Response) => void = () => {};
    const pending = new Promise<Response>((resolve) => (finish = resolve));
    const { unmount } = show();
    await screen.findAllByRole("option", { name: "SMA" });
    // The run's answer comes once the widget has gone.
    fetchMock.mockImplementationOnce(async () => pending);
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    unmount();
    finish(new Response(JSON.stringify(RESULT)));
    await new Promise((r) => setTimeout(r, 20));
    expect(useBacktestChart.getState().bySymbol).toEqual({});
  });
});
