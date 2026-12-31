// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { BacktestResult, BacktestTrade } from "../../lib/backtest";
import { useBacktestChart } from "../../lib/backtestChart";
import { OLDER_PAGE_BARS } from "../../lib/chartSeries";
import { useTerminal, type WidgetInstance } from "../../store/terminal";
import ChartWidget from "./ChartWidget";
import { TradesLayer } from "./chartTradesLayer";

// #205: a Backtest's trades marked on the chart widget, switched off per chart, and a trade picked
// in the report scrolled to. lightweight-charts is a fake that keeps the visible logical range,
// as ChartWidget.interaction.test.tsx's does; the trades layer's marks are watched on its class.

const fake = vi.hoisted(() => {
  type Range = { from: number; to: number } | null;
  const state = { range: null as Range, setRanges: [] as NonNullable<Range>[] };
  const series = () => ({
    setData: vi.fn(),
    update: vi.fn(),
    priceScale: () => ({ applyOptions: vi.fn() }),
    attachPrimitive: vi.fn(),
    detachPrimitive: vi.fn(),
    priceToCoordinate: (p: number) => 400 - 2 * p,
  });
  const chart = {
    addSeries: vi.fn(() => series()),
    removeSeries: vi.fn(),
    timeScale: () => ({
      getVisibleLogicalRange: () => state.range,
      setVisibleLogicalRange: (r: { from: number; to: number }) => {
        state.range = r;
        state.setRanges.push(r);
      },
      subscribeVisibleLogicalRangeChange: vi.fn(),
      logicalToCoordinate: (l: number) => 10 + l * 20,
      width: () => 2000,
    }),
    subscribeCrosshairMove: vi.fn(),
    applyOptions: vi.fn(),
    panes: () => [{ setStretchFactor: vi.fn(), getStretchFactor: () => 1, getHeight: () => 400 }],
    remove: vi.fn(),
  };
  return { state, chart };
});

vi.mock("lightweight-charts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("lightweight-charts")>()),
  createChart: () => fake.chart,
}));
vi.mock("../../lib/useLivePrice", () => ({ useLivePrice: () => ({ data: undefined, error: null, dataUpdatedAt: 0 }) }));

const DAY = 86_400;
const START = 1_700_006_400; // a UTC midnight
const bar = (time: number) => ({ time, open: 10, high: 12, low: 9, close: 11, volume: 100 });
/** A daily window of 50 bars, as /history serves 6M or 1Y with no warmup. */
const daily = Array.from({ length: 50 }, (_, i) => bar(START + i * DAY));
/** The last day's 5m bars, as it serves 1D. */
const LAST_DAY = START + 49 * DAY;
const fiveMinute = Array.from({ length: 78 }, (_, i) => bar(LAST_DAY + 14.5 * 3_600 + i * 300));

const fetchMock = vi.fn(async (url: string) => {
  if (url.startsWith("/api/search")) return new Response("[]");
  if (url.startsWith("/api/drawings")) return new Response(JSON.stringify({ drawings: [] }));
  if (url === "/api/indicators") return new Response(JSON.stringify({ indicators: [] }));
  if (url === "/api/chart-overlays") return new Response(JSON.stringify({ overlays: [] }));
  if (url.startsWith("/api/alerts")) return new Response(JSON.stringify({ alerts: [] }));
  const q = new URL(url, "http://x").searchParams;
  if (q.has("before")) {
    const before = Number(q.get("before"));
    const bars = Number(q.get("bars"));
    return new Response(JSON.stringify(Array.from({ length: bars }, (_, i) => bar(before - (bars - i) * DAY))));
  }
  const served = q.get("range") === "1D" ? fiveMinute : daily;
  return new Response(JSON.stringify(served), { headers: { "x-window-start": String(served[0].time) } });
});
const historyCalls = () => fetchMock.mock.calls.map(([url]) => url as string).filter((u) => u.startsWith("/api/history"));
const olderCalls = () => historyCalls().filter((u) => u.includes("before="));

const trade = (id: number, entryTime: number, exitTime: number | null): BacktestTrade => ({
  id,
  side: "long",
  quantity: 100,
  entryTime,
  entryPrice: 10,
  exitTime,
  exitPrice: 11,
  open: exitTime === null,
  pnl: 100,
  returnPercent: 10,
});
function backtest(trades: BacktestTrade[], symbol = "AAPL") {
  act(() => useBacktestChart.getState().show("w-backtest", { symbol, side: "long", trades, range: { from: daily[0].time, to: daily[49].time, bars: 50 } } as unknown as BacktestResult));
}

function Harness() {
  const widget = useTerminal((s) => s.widgets[0]);
  return <ChartWidget widget={widget} />;
}
function show(state: Record<string, unknown> = {}) {
  const widget: WidgetInstance = { id: "w-chart", type: "chart", linked: true, state: { indicators: [], overlays: [], ...state } };
  useTerminal.setState({ widgets: [widget], activeSymbol: "AAPL", maximizedWidget: null, linkGroups: {} });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <Harness />
    </QueryClientProvider>
  );
}
const saved = () => useTerminal.getState().widgets[0].state ?? {};
const loaded = () => waitFor(() => expect(fake.state.setRanges.length).toBeGreaterThan(0));
let setMarks: ReturnType<typeof vi.spyOn>;
const lastMarks = () => setMarks.mock.calls.at(-1)?.[0] as Array<{ trade: { id: number }; entry: number | null; exit: number | null }>;

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fake.state.range = null;
  fake.state.setRanges = [];
  useBacktestChart.setState({ bySymbol: {}, focus: null });
  setMarks = vi.spyOn(TradesLayer.prototype, "setMarks");
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("a Backtest's trades on the chart widget (#205)", () => {
  it("marks the Backtest's trades of its symbol at their bars, and none of another symbol's", async () => {
    show();
    await loaded();
    expect(screen.queryByRole("button", { name: "Backtest trades" })).toBeNull();
    backtest([trade(1, daily[20].time, daily[25].time), trade(2, daily[40].time, null)], "MSFT");
    expect(screen.queryByRole("button", { name: "Backtest trades" })).toBeNull();

    backtest([trade(1, daily[20].time, daily[25].time), trade(2, daily[40].time, null)]);
    await waitFor(() => expect(lastMarks()?.map((m) => [m.trade.id, m.entry, m.exit])).toEqual([[1, 20, 25], [2, 40, 49]]));
    expect(screen.getByRole("button", { name: "Backtest trades", pressed: true })).toBeTruthy();
  });

  it("switches them off on this chart alone, saved with its other settings", async () => {
    show();
    await loaded();
    backtest([trade(1, daily[20].time, daily[25].time)]);
    await waitFor(() => expect(lastMarks()).toHaveLength(1));

    fireEvent.click(screen.getByRole("button", { name: "Backtest trades" }));
    await waitFor(() => expect(lastMarks()).toEqual([]));
    expect(saved()).toMatchObject({ backtestTrades: false });
    expect(screen.getByRole("button", { name: "Backtest trades", pressed: false })).toBeTruthy();
    // A trade picked meanwhile doesn't move a chart not marking them.
    const before = fake.state.setRanges.length;
    act(() => useBacktestChart.getState().focusTrade("w-backtest", "AAPL", 1));
    await new Promise((r) => setTimeout(r, 20));
    expect(fake.state.setRanges.length).toBe(before);

    fireEvent.click(screen.getByRole("button", { name: "Backtest trades" }));
    await waitFor(() => expect(lastMarks()).toHaveLength(1));
  });

  it("scrolls to a trade picked in the report, keeping the zoom", async () => {
    show({ view: { range: { from: daily[0].time, to: daily[9].time } } });
    await loaded();
    backtest([trade(1, daily[30].time, daily[33].time)]);
    const width = fake.state.range!.to - fake.state.range!.from;

    act(() => useBacktestChart.getState().focusTrade("w-backtest", "AAPL", 1));
    await waitFor(() => expect(fake.state.range!.from).toBeCloseTo(31.5 - width / 2));
    expect(fake.state.range!.to - fake.state.range!.from).toBeCloseTo(width);
    expect(olderCalls()).toEqual([]);
    // Saved as the User's view.
    await waitFor(() => expect(saved()).toMatchObject({ view: { range: { from: expect.any(Number), to: expect.any(Number) } } }));
  });

  it("doesn't scroll to a trade picked in another Backtest's report, nor after another symbol is picked", async () => {
    show();
    await loaded();
    backtest([trade(1, daily[5].time, daily[8].time)]);
    await waitFor(() => expect(lastMarks()).toHaveLength(1));
    const before = fake.state.setRanges.length;
    act(() => useBacktestChart.getState().focusTrade("w-other-backtest", "AAPL", 1));
    act(() => useBacktestChart.getState().focusTrade("w-backtest", "MSFT", 1));
    await new Promise((r) => setTimeout(r, 20));
    expect(fake.state.setRanges.length).toBe(before);
  });

  it("loads older bars back to a trade before the bars loaded, at the same Bar Interval", async () => {
    show();
    await loaded();
    const entry = daily[0].time - 30 * DAY;
    backtest([trade(1, entry, entry + 5 * DAY)]);

    act(() => useBacktestChart.getState().focusTrade("w-backtest", "AAPL", 1));
    await waitFor(() => expect(olderCalls()).toEqual([`/api/history/AAPL?range=6M&before=${daily[0].time}&bars=${OLDER_PAGE_BARS}`]));
    // The trade's entry is the 30th bar before the window's first, once they are loaded.
    const at = OLDER_PAGE_BARS - 30;
    await waitFor(() => expect(fake.state.range!.from).toBeLessThan(at));
    expect(fake.state.range!.to).toBeGreaterThan(at + 5);
    expect(historyCalls().every((u) => u.startsWith("/api/history/AAPL?range=6M"))).toBe(true);
    expect(saved().interval).toBeUndefined();
  });

  it("goes to 1D bars for a trade before an intraday chart's bars, and only then", async () => {
    show({ window: "1D", interval: "5m" });
    await loaded();
    // A trade on the last day is among the 5m bars: the Bar Interval stays.
    backtest([trade(1, LAST_DAY, null), trade(2, daily[30].time, daily[33].time)]);
    act(() => useBacktestChart.getState().focusTrade("w-backtest", "AAPL", 1));
    // Its fill is at the open, 09:30 New York time, the bar at 14:30 UTC: the first.
    await waitFor(() => expect(lastMarks()?.map((m) => [m.trade.id, m.entry])).toEqual([[1, 0]]));
    await waitFor(() => expect(fake.state.range!.from).toBeLessThan(0));
    expect(saved()).toMatchObject({ interval: "5m" });

    act(() => useBacktestChart.getState().focusTrade("w-backtest", "AAPL", 2));
    await waitFor(() => expect(saved()).toMatchObject({ interval: "1D", window: "1Y" }));
    await waitFor(() => expect(historyCalls()).toContain("/api/history/AAPL?range=1Y"));
    await waitFor(() => expect(fake.state.range!.from).toBeLessThan(30));
    expect(fake.state.range!.to).toBeGreaterThan(33);
  });
});
