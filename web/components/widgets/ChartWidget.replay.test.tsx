// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { LineSeries } from "lightweight-charts";
import type { Candle } from "../../lib/api";
import type { OverlayGroup } from "../../lib/chartOverlays";
import type { PriceAlert } from "../../lib/priceAlerts";
import { useTerminal, type WidgetInstance } from "../../store/terminal";
import { OverlayLayer } from "./chartOverlayLayer";
import ChartWidget from "./ChartWidget";

// #170: bar replay. lightweight-charts is the fake ChartWidget.types.test.tsx has, whose
// coordinateToLogical undoes logicalToCoordinate so a click picks the bar under it.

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
      // The inverse of logicalToCoordinate, so a click picks the bar under it.
      coordinateToLogical: (x: number) => (x - 10) / 20,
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
const day = (k: number) => START + k * DAY;
/** AAPL: 50 daily bars rising on the whole, every third one down on the day, with volume growing. */
const aapl: Candle[] = Array.from({ length: 50 }, (_, k) => {
  const open = 100 + k;
  const close = k % 3 === 2 ? open - 1.5 : open + 2;
  return { time: day(k), open, high: Math.max(open, close) + 1, low: Math.min(open, close) - 0.5, close, volume: 1000 + 10 * k };
});
const spy = aapl.map((c) => ({ ...c, close: c.close * 3 }));

// The server's SMA (#162), for what the Indicators are calculated over.
const SMA_INFO = {
  key: "sma",
  name: "Simple Moving Average",
  shortName: "SMA",
  placement: "price",
  parameters: [{ key: "length", label: "Length", type: "integer", default: 20, min: 1, max: 1000 }],
  outputs: [{ key: "sma", label: "SMA", kind: "line", color: "#ffd966" }],
};
type Calculation = { bars: number[][] };
const calculations: Calculation[] = [];
const server = { alerts: [] as PriceAlert[], events: [] as unknown[], calculating: Promise.resolve() as Promise<unknown> };
const AHEAD_INFO = { ...SMA_INFO, key: "ahead", name: "Ahead", shortName: "AHD", parameters: [], outputs: [{ key: "lead", label: "Lead", kind: "line", color: "#4fc3f7" }] };
const EARNINGS = { key: "earnings", name: "Earnings", label: "E", color: "#ffb020" };

const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  if (url.startsWith("/api/search")) return new Response("[]");
  if (url.startsWith("/api/drawings")) return new Response(JSON.stringify({ drawings: [] }));
  if (url.startsWith("/api/alerts")) return new Response(JSON.stringify({ alerts: server.alerts, allHours: false }));
  if (url === "/api/indicators") return new Response(JSON.stringify({ indicators: [SMA_INFO, AHEAD_INFO] }));
  if (url === "/api/chart-overlays") return new Response(JSON.stringify({ overlays: [EARNINGS] }));
  if (url.startsWith("/api/chart-overlays/")) return new Response(JSON.stringify({ events: server.events }));
  if (url === "/api/indicators/lookback") return new Response(JSON.stringify({ bars: 0 }));
  if (url === "/api/indicators/calculate") {
    const body = JSON.parse(String(init?.body)) as Calculation & { indicators: Array<{ indicator: string }> };
    calculations.push(body);
    await server.calculating;
    // SMA's value at each bar is its close; "ahead" draws two more past the last bar, as
    // Ichimoku's leading spans do, at the last close.
    const closes = body.bars.map((row) => row[4]);
    return new Response(
      JSON.stringify({
        results: body.indicators.map((i) =>
          i.indicator === "ahead" ? { values: { lead: [...closes, closes.at(-1)!, closes.at(-1)!] } } : { values: { sma: closes } }
        ),
      })
    );
  }
  const u = new URL(url, "http://x");
  if (u.searchParams.has("before")) return new Response("[]");
  const bars = u.pathname.endsWith("/SPY") ? spy : aapl;
  return new Response(JSON.stringify(bars), { headers: { "x-window-start": String(bars[0].time) } });
});

const alive = () => fake.state.series.filter((s) => !s.removed);
/** The price series: the first one added of those there now (the volume comes after it). */
const priceSeries = () => alive()[0];
const savedState = () => useTerminal.getState().widgets[0]?.state ?? {};
const legendText = () => document.querySelector(".chart-legend-row")?.textContent ?? "";

let client: QueryClient;
function Harness() {
  const w = useTerminal((s) => s.widgets[0]);
  return <ChartWidget widget={w} />;
}
function show(state: Record<string, unknown>) {
  const widget: WidgetInstance = { id: "w1", type: "chart", symbol: "AAPL", state: { window: "6M", interval: "1D", indicators: [], overlays: [], ...state } };
  useTerminal.setState({ widgets: [widget], activeSymbol: "AAPL", maximizedWidget: null, linkGroups: {} });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <Harness />
    </QueryClientProvider>
  );
}
const rerender = (view: ReturnType<typeof show>) =>
  view.rerender(
    <QueryClientProvider client={client}>
      <Harness />
    </QueryClientProvider>
  );
const shownBars = () => priceSeries().data.length;
const loaded = () => waitFor(() => expect(shownBars()).toBe(aapl.length));
/** Replay from bar `k`: the Replay button, then a click on that bar. */
const replayFrom = async (k: number) => {
  fireEvent.click(screen.getByRole("button", { name: "Replay" }));
  expect(screen.getByText("Click a bar to replay from")).toBeTruthy();
  const canvas = document.querySelector(".chart-canvas")!;
  fireEvent.pointerDown(canvas, { clientX: 10 + k * 20, clientY: 50 });
  fireEvent.click(canvas, { clientX: 10 + k * 20, clientY: 50 });
  await waitFor(() => expect(shownBars()).toBe(k + 1));
};
const line = (title: string) => alive().find((s) => s.type === LineSeries && s.options.color === title)!;

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fake.state.range = null;
  fake.state.onRange = null;
  fake.state.series.length = 0;
  calculations.length = 0;
  server.alerts = [];
  server.events = [];
  server.calculating = Promise.resolve();
  live.price = undefined;
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("bar replay", () => {
  it("hides every bar after the one picked, its volume too, and shows them again a step at a time", async () => {
    show({});
    await loaded();
    await replayFrom(30);
    expect(priceSeries().data.at(-1)!.time).toBe(aapl[30].time);
    expect(alive()[1].data.map((d) => d.time)).toEqual(aapl.slice(0, 31).map((c) => c.time));
    expect(legendText()).toContain(`C ${aapl[30].close.toFixed(2)}`);
    expect(screen.getByText("● REPLAY")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Step" }));
    await waitFor(() => expect(shownBars()).toBe(32));
    // Shift+Right steps too.
    fireEvent.keyDown(screen.getByLabelText("AAPL chart"), { key: "ArrowRight", shiftKey: true });
    await waitFor(() => expect(shownBars()).toBe(33));
    expect(priceSeries().data.at(-1)!.time).toBe(aapl[32].time);
  });

  it("plays a bar at a time at the speed picked, pauses, and stops at the last bar", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      show({});
      await loaded();
      await replayFrom(40);
      fireEvent.click(screen.getByRole("button", { name: "Play" }));
      await act(() => vi.advanceTimersByTimeAsync(1000));
      expect(shownBars()).toBe(42);
      fireEvent.change(screen.getByLabelText("Replay speed"), { target: { value: "10" } });
      await act(() => vi.advanceTimersByTimeAsync(300));
      expect(shownBars()).toBe(45);
      fireEvent.click(screen.getByRole("button", { name: "Pause" }));
      await act(() => vi.advanceTimersByTimeAsync(1000));
      expect(shownBars()).toBe(45);
      fireEvent.click(screen.getByRole("button", { name: "Play" }));
      await act(() => vi.advanceTimersByTimeAsync(2000));
      expect(shownBars()).toBe(50);
      expect(screen.getByRole("button", { name: "Play" })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("calculates the Indicators over the replayed bars only, drawing none of the live bars' values meanwhile", async () => {
    show({
      indicators: [
        { id: "sma-1", indicator: "sma", params: {}, styles: {} },
        { id: "ahead-1", indicator: "ahead", params: {}, styles: {} },
      ],
    });
    await loaded();
    await waitFor(() => expect(line("#4fc3f7").data).toHaveLength(52));

    // The replay's own values are still being calculated...
    let release = () => {};
    server.calculating = new Promise<void>((r) => (release = r));
    await replayFrom(20);
    await waitFor(() => expect(calculations.at(-1)!.bars.at(-1)![0]).toBe(aapl[20].time));
    expect(calculations.at(-1)!.bars).toHaveLength(21);
    // ...so the live bars' (whose leading values run past the replay point) aren't drawn.
    expect(line("#ffd966").data).toEqual([]);
    expect(line("#4fc3f7").data).toEqual([]);

    await act(async () => release());
    await waitFor(() => expect(line("#4fc3f7").data).toHaveLength(23));
    expect(line("#ffd966").data.map((d) => d.value)).toEqual(aapl.slice(0, 21).map((c) => c.close));
    // The values ahead of the last bar are the replayed bars' own.
    expect(line("#4fc3f7").data.slice(21).map((d) => d.value)).toEqual([aapl[20].close, aapl[20].close]);
    expect(legendText()).not.toContain(String(aapl[21].close));
  });

  it("marks no Chart Overlay event from after the replay point, not even one still to come", async () => {
    const groups = vi.spyOn(OverlayLayer.prototype, "setGroups");
    const dayOf = (k: number) => new Date(aapl[k].time * 1000).toISOString().slice(0, 10);
    server.events = [
      { date: dayOf(10), title: "Q1", details: [] },
      { date: dayOf(25), title: "Q2", details: [] },
      { date: "2099-01-01", title: "Q3", details: [] },
    ];
    show({ overlays: ["earnings"] });
    await loaded();
    const titles = () => (groups.mock.calls.at(-1)?.[0] as OverlayGroup[]).flatMap((g) => g.events.map((e) => e.title));
    await waitFor(() => expect(titles()).toEqual(["Q1", "Q2", "Q3"]));
    await replayFrom(20);
    await waitFor(() => expect(titles()).toEqual(["Q1"]));
    // Replayed past its day, the next one is marked at its bar.
    for (let i = 0; i < 5; i++) fireEvent.click(screen.getByRole("button", { name: "Step" }));
    await waitFor(() => expect(titles()).toEqual(["Q1", "Q2"]));
    const q2 = (groups.mock.calls.at(-1)![0] as OverlayGroup[]).find((g) => g.events[0].title === "Q2")!;
    expect(q2).toMatchObject({ logical: 25, ahead: false });
  });

  it("stops a compared symbol's line at the replay point", async () => {
    show({ compare: ["SPY"] });
    await loaded();
    const spyLine = () => alive().find((s) => s.type === LineSeries && s.options.title === "SPY")!;
    await waitFor(() => expect(spyLine().data).toHaveLength(50));
    await replayFrom(15);
    await waitFor(() => expect(spyLine().data).toHaveLength(16));
    expect(spyLine().data.at(-1)!.time).toBe(aapl[15].time);
  });

  it("keeps the view where it was as the later bars are hidden, following them once they reach its right edge", async () => {
    show({});
    await loaded();
    fireEvent.pointerDown(document.querySelector(".chart-canvas")!);
    act(() => fake.chart.timeScale().setVisibleLogicalRange({ from: 20, to: 40.5 }));
    await replayFrom(39);
    expect(fake.state.range).toEqual({ from: 20, to: 40.5 });
    fireEvent.click(screen.getByRole("button", { name: "Step" }));
    await waitFor(() => expect(shownBars()).toBe(41));
    expect(fake.state.range).toEqual({ from: 20, to: 40.5 });
    fireEvent.click(screen.getByRole("button", { name: "Step" }));
    await waitFor(() => expect(shownBars()).toBe(42));
    expect(fake.state.range).toEqual({ from: 21, to: 41.5 });
  });

  it("takes no live ticks, and leaving it restores the live chart, its view and its ticks", async () => {
    const view = show({ window: "1D", interval: "5m" });
    await loaded();
    fireEvent.pointerDown(document.querySelector(".chart-canvas")!);
    act(() => fake.chart.timeScale().setVisibleLogicalRange({ from: 30, to: 49.5 }));
    await waitFor(() => expect(savedState().view).toBeDefined());
    const saved = savedState().view;
    await replayFrom(35);

    live.price = 500;
    rerender(view);
    await new Promise((r) => setTimeout(r, 50));
    expect(priceSeries().updates).toEqual([]);
    expect(shownBars()).toBe(36);
    // The replay is never saved, nor the view it moves to.
    act(() => fake.chart.timeScale().setVisibleLogicalRange({ from: 5, to: 20 }));
    await new Promise((r) => setTimeout(r, 600));
    expect(savedState().view).toEqual(saved);
    expect(JSON.stringify(savedState())).not.toContain("replay");

    fireEvent.click(screen.getByRole("button", { name: "Exit replay" }));
    await loaded();
    expect(screen.queryByText("● REPLAY")).toBeNull();
    expect(fake.state.range).toEqual({ from: 30, to: 49.5 });
    // The quote it holds now is merged at once, though it hasn't moved since the replay began.
    await waitFor(() => expect(priceSeries().updates.at(-1)).toMatchObject({ time: aapl[49].time, close: 500 }));
    live.price = 501;
    rerender(view);
    await waitFor(() => expect(priceSeries().updates.at(-1)).toMatchObject({ time: aapl[49].time, close: 501 }));
  });

  it("sets a Price Alert at the real last price, not the replayed one", async () => {
    show({});
    await loaded();
    await replayFrom(10);
    fireEvent.keyDown(screen.getByLabelText("AAPL chart"), { code: "KeyA", key: "a", altKey: true });
    const form = await screen.findByRole("form", { name: "Create alert for AAPL" });
    expect((within(form).getByLabelText("Price") as HTMLInputElement).value).toBe(String(aapl[49].close));
  });
});
