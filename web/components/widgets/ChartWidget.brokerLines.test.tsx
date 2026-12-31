// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Candle } from "../../lib/api";
import { brokerLines } from "../../lib/chartBrokerLines";
import type { OpenOrder } from "../../lib/openOrders";
import { useTerminal, type WidgetInstance } from "../../store/terminal";
import { BrokerLinesLayer } from "./chartBrokerLinesLayer";
import ChartWidget from "./ChartWidget";

// #214: the User's working orders and open Positions in the charted symbol, from every Linked
// Portfolio, as lines on the chart, read through the Open Orders and Portfolio widgets' queries.
// lightweight-charts is a fake that keeps each series' primitives; the server is a fake answering
// as the paper broker's Linked Portfolio would, so no Broker is called.

type FakeLine = { options: Record<string, unknown>; removed: boolean };
type FakeSeries = {
  type: unknown;
  options: Record<string, unknown>;
  data: Array<Record<string, number | string | undefined>>;
  updates: Array<Record<string, number | string | undefined>>;
  primitives: unknown[];
  lines: FakeLine[];
  removed: boolean;
};
const fake = vi.hoisted(() => {
  type Range = { from: number; to: number } | null;
  const state = {
    range: null as Range,
    onRange: null as ((r: Range) => void) | null,
    series: [] as FakeSeries[],
  };
  const pane = { getHeight: () => 400, setStretchFactor: () => {}, getStretchFactor: () => 1 };
  const makeSeries = (type: unknown, options: Record<string, unknown> = {}) => {
    const s: FakeSeries = { type, options: { ...options }, data: [], updates: [], primitives: [], lines: [], removed: false };
    state.series.push(s);
    return {
      _fake: s,
      setData: (data: FakeSeries["data"]) => {
        s.data = data;
      },
      update: (d: FakeSeries["data"][number]) => {
        s.updates.push(d);
      },
      applyOptions: (o: Record<string, unknown>) => {
        Object.assign(s.options, o);
      },
      priceScale: () => ({ applyOptions: () => {} }),
      attachPrimitive: (p: { attached?: (param: unknown) => void }) => {
        s.primitives.push(p);
        p.attached?.({ requestUpdate: () => {}, series: null, chart: null });
      },
      detachPrimitive: (p: { detached?: () => void }) => {
        s.primitives = s.primitives.filter((q) => q !== p);
        p.detached?.();
      },
      createPriceLine: (options: Record<string, unknown>) => {
        const line: FakeLine = { options: { ...options }, removed: false };
        s.lines.push(line);
        return { _line: line, applyOptions: (o: Record<string, unknown>) => Object.assign(line.options, o) };
      },
      removePriceLine: (l: { _line: FakeLine }) => {
        l._line.removed = true;
      },
      coordinateToPrice: () => 100,
      priceToCoordinate: () => 100,
    };
  };
  const chart = {
    addSeries: (type: unknown, options?: Record<string, unknown>) => makeSeries(type, options),
    addCustomSeries: (view: unknown, options?: Record<string, unknown>) => makeSeries(view, options),
    removeSeries: (api: { _fake: FakeSeries }) => {
      api._fake.removed = true;
    },
    timeScale: () => ({
      getVisibleLogicalRange: () => state.range,
      setVisibleLogicalRange: (r: { from: number; to: number }) => {
        state.range = r;
        state.onRange?.(r);
      },
      subscribeVisibleLogicalRangeChange: (h: (r: Range) => void) => {
        state.onRange = h;
      },
      logicalToCoordinate: (l: number) => 10 + l * 20,
      timeToCoordinate: () => 100,
      coordinateToLogical: () => 0,
      width: () => 2000,
    }),
    subscribeCrosshairMove: () => {},
    setCrosshairPosition: () => {},
    clearCrosshairPosition: () => {},
    applyOptions: () => {},
    panes: () => [pane],
    remove: () => {},
  };
  return { state, chart };
});

vi.mock("lightweight-charts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("lightweight-charts")>()),
  createChart: () => fake.chart,
}));
// A live quote, when a test gives one; the live tick applies whatever the time of day.
const live = vi.hoisted(() => ({ price: undefined as number | undefined }));
vi.mock("../../lib/useLivePrice", () => ({
  useLivePrice: () => ({ data: live.price === undefined ? undefined : { price: live.price }, error: null, dataUpdatedAt: 0 }),
}));
vi.mock("../../lib/liveTick", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/liveTick")>()),
  shouldApplyLiveTick: (p: { price: number | null | undefined; lastCandle: unknown }) => live.price !== undefined && !!p.lastCandle && !!p.price,
}));

const DAY = 86_400;
const START = 1_700_006_400; // a UTC midnight
const aapl: Candle[] = Array.from({ length: 30 }, (_, k) => ({ time: START + k * DAY, open: 100 + k, high: 102 + k, low: 99 + k, close: 101 + k, volume: 1000 }));

const PAPER = { id: 3, name: "Paper", accountType: "taxable", link: { brokerId: "paper-broker", accountId: "a1", accountName: "Paper margin", environment: "sandbox", linkedAt: "", fillsFrom: null, fillsThrough: null, brokerAvailable: true }, cashBalance: null, cashUpdatedAt: null };
const MANUAL = { id: 4, name: "Manual", accountType: "taxable", link: null, cashBalance: 0, cashUpdatedAt: null };
const order = (id: string, over: Partial<OpenOrder> = {}): OpenOrder => ({
  id,
  clientOrderId: `c-${id}`,
  status: "open",
  legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "BUY", quantity: 10 }],
  type: "limit",
  timeInForce: "day",
  limitPrice: 120,
  stopPrice: null,
  submittedAt: "",
  placedBy: null,
  ...over,
});
const server = {
  allHours: false,
  portfolios: [PAPER, MANUAL] as unknown[],
  orders: [] as OpenOrder[],
  positions: [] as unknown[],
};
const urls: string[] = [];

const fetchMock = vi.fn(async (url: string) => {
  urls.push(url);
  if (url.startsWith("/api/search")) return new Response("[]");
  if (url.startsWith("/api/drawings")) return new Response(JSON.stringify({ drawings: [] }));
  if (url.startsWith("/api/alerts")) return new Response(JSON.stringify({ alerts: [], allHours: server.allHours }));
  if (url === "/api/indicators") return new Response(JSON.stringify({ indicators: [] }));
  if (url === "/api/chart-overlays") return new Response(JSON.stringify({ overlays: [] }));
  if (url === "/api/indicators/lookback") return new Response(JSON.stringify({ bars: 0 }));
  if (url === "/api/portfolios") return new Response(JSON.stringify(server.portfolios));
  if (url === "/api/portfolios/3/orders") return new Response(JSON.stringify({ environment: "sandbox", orders: server.orders }));
  if (url === "/api/portfolios/3/positions") return new Response(JSON.stringify(server.positions));
  if (url.startsWith("/api/portfolios/")) return new Response(JSON.stringify({ error: "not this one" }), { status: 404 });
  const u = new URL(url, "http://x");
  if (u.searchParams.has("before")) return new Response("[]");
  return new Response(JSON.stringify(aapl), { headers: { "x-window-start": String(aapl[0].time) } });
});

const alive = () => fake.state.series.filter((s) => !s.removed);
const priceSeries = () => alive()[0];
const savedState = () => useTerminal.getState().widgets[0]?.state ?? {};
const linesLayer = () => priceSeries()?.primitives.find((p): p is BrokerLinesLayer => p instanceof BrokerLinesLayer);
const titles = () => linesLayer()?.lines().map((l) => l.title) ?? [];

let client: QueryClient;
function Harness() {
  const w = useTerminal((s) => s.widgets[0]);
  return <ChartWidget widget={w} />;
}
function show(state: Record<string, unknown> = {}, symbol = "AAPL") {
  const widget: WidgetInstance = { id: "w1", type: "chart", symbol, state: { window: "6M", interval: "1D", indicators: [], overlays: [], ...state } };
  useTerminal.setState({ widgets: [widget], activeSymbol: symbol, maximizedWidget: null, linkGroups: {} });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <Harness />
    </QueryClientProvider>
  );
}
const loaded = () => waitFor(() => expect(priceSeries()?.data.length).toBe(aapl.length));
const BUTTON = { name: "Orders and positions" };

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fake.state.range = null;
  fake.state.onRange = null;
  fake.state.series.length = 0;
  server.allHours = false;
  server.portfolios = [PAPER, MANUAL];
  server.orders = [order("o1"), order("o2", { type: "stop", stopPrice: 95, limitPrice: null, legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "SELL", quantity: 5 }] })];
  server.positions = [{ symbol: "AAPL", instrumentType: "EQUITY", optionType: null, strike: null, expiration: null, quantity: 100, avgCost: 110, realizedPnl: 0, multiplier: 1 }];
  urls.length = 0;
  live.price = undefined;
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("the order and position lines", () => {
  it("draws each Linked Portfolio's working orders and Position in the symbol, from the Open Orders and Portfolio widgets' queries", async () => {
    live.price = 125;
    show();
    await loaded();
    await waitFor(() => expect(titles()).toEqual(["LONG 100 · P&L +1,500.00 · Paper", "BUY 10 LMT · Paper", "SELL 5 STP · Paper"]));
    expect(linesLayer()!.lines().map((l) => [l.key, l.price])).toEqual([
      ["position:3:AAPL", 110],
      ["order:3:o1", 120],
      ["order:3:o2", 95],
    ]);
    // The same cache entries the widgets read; the manual Portfolio isn't asked.
    expect(client.getQueryData(["open-orders", 3])).toEqual({ environment: "sandbox", orders: server.orders });
    expect(client.getQueryData(["positions", 3])).toEqual(server.positions);
    expect(urls.some((u) => u.startsWith("/api/portfolios/4"))).toBe(false);
    expect(screen.getByRole("button", BUTTON).getAttribute("aria-pressed")).toBe("true");
  });

  it("follows the orders as they fill or cancel, fetching the Positions again when one goes", async () => {
    show();
    await loaded();
    await waitFor(() => expect(linesLayer()?.lines()).toHaveLength(3));
    const positionFetches = () => urls.filter((u) => u === "/api/portfolios/3/positions").length;
    const before = positionFetches();
    server.orders = [server.orders[1]];
    server.positions = [{ symbol: "AAPL", instrumentType: "EQUITY", quantity: 110, avgCost: 111, multiplier: 1 }];
    await act(() => client.invalidateQueries({ queryKey: ["open-orders", 3] }));
    await waitFor(() => expect(titles()).toEqual(["LONG 110 · P&L — · Paper", "SELL 5 STP · Paper"]));
    expect(positionFetches()).toBeGreaterThan(before);
    expect(linesLayer()!.lines()[0].price).toBe(111);
  });

  it("is switched off and on again from the top bar, saved for this chart", async () => {
    show();
    await loaded();
    await waitFor(() => expect(linesLayer()?.lines()).toHaveLength(3));
    fireEvent.click(screen.getByRole("button", BUTTON));
    expect(savedState().brokerLines).toBe(false);
    await waitFor(() => expect(linesLayer()).toBeUndefined());
    fireEvent.click(screen.getByRole("button", BUTTON));
    expect(savedState().brokerLines).toBe(true);
    await waitFor(() => expect(linesLayer()?.lines()).toHaveLength(3));
  });

  it("draws nothing saved switched off, and fetches no orders for it", async () => {
    show({ brokerLines: false });
    await loaded();
    await waitFor(() => expect(screen.getByRole("button", BUTTON).getAttribute("aria-pressed")).toBe("false"));
    expect(linesLayer()).toBeUndefined();
    expect(urls.some((u) => u === "/api/portfolios/3/orders")).toBe(false);
  });

  it("isn't offered without a Linked Portfolio, or for crypto", async () => {
    server.portfolios = [MANUAL];
    const { unmount } = show();
    await loaded();
    await waitFor(() => expect(urls).toContain("/api/portfolios"));
    expect(screen.queryByRole("button", BUTTON)).toBeNull();
    unmount();

    server.portfolios = [PAPER];
    server.allHours = true;
    show({}, "BTC-USD");
    await loaded();
    await waitFor(() => expect(urls.some((u) => u.startsWith("/api/alerts"))).toBe(true));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole("button", BUTTON)).toBeNull();
    expect(linesLayer()).toBeUndefined();
  });

  it("draws the lines the chart's symbol has, by the same rules as brokerLines", async () => {
    show();
    await loaded();
    await waitFor(() => expect(linesLayer()?.lines()).toHaveLength(3));
    expect(linesLayer()!.lines()).toEqual(brokerLines("AAPL", [{ portfolio: PAPER, orders: server.orders, positions: server.positions as never }], null));
  });
});
