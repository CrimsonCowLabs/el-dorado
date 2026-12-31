// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { LineSeries } from "lightweight-charts";
import type { Candle } from "../../lib/api";
import type { OverlayGroup } from "../../lib/chartOverlays";
import type { PriceAlert } from "../../lib/priceAlerts";
import { CALCULATION_INTERVAL_MS } from "../../lib/chartIndicators";
import { useDrawingsStore } from "../../lib/drawingsStore";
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
const server = {
  alerts: [] as PriceAlert[],
  events: [] as unknown[],
  calculating: Promise.resolve() as Promise<unknown>,
  /** AAPL's bars, when a test serves others. */
  bars: null as Candle[] | null,
};
// EMA and RSI (#173) smooth over their own earlier values, so a value is only right calculated
// over every bar before it: the fake server's are the textbook ones, over whatever it is posted.
const EMA_INFO = { ...SMA_INFO, key: "ema", name: "Exponential Moving Average", shortName: "EMA", outputs: [{ key: "ema", label: "EMA", kind: "line", color: "#ff8a65" }] };
const RSI_INFO = { ...SMA_INFO, key: "rsi", name: "Relative Strength Index", shortName: "RSI", placement: "pane", outputs: [{ key: "rsi", label: "RSI", kind: "line", color: "#ba68c8" }] };
const LENGTH = 5;
function ema(closes: readonly number[]): number[] {
  const k = 2 / (LENGTH + 1);
  const out: number[] = [];
  closes.forEach((c, i) => out.push(i === 0 ? c : c * k + out[i - 1] * (1 - k)));
  return out;
}
function rsi(closes: readonly number[]): (number | null)[] {
  let gain = 0;
  let loss = 0;
  return closes.map((c, i) => {
    if (i === 0) return null;
    const up = Math.max(0, c - closes[i - 1]);
    const down = Math.max(0, closes[i - 1] - c);
    // Wilder's smoothing: the first average is the plain one, each after it carries the last on.
    gain = i <= LENGTH ? gain + up / LENGTH : (gain * (LENGTH - 1) + up) / LENGTH;
    loss = i <= LENGTH ? loss + down / LENGTH : (loss * (LENGTH - 1) + down) / LENGTH;
    return i < LENGTH ? null : loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  });
}
const AHEAD_INFO = { ...SMA_INFO, key: "ahead", name: "Ahead", shortName: "AHD", parameters: [], outputs: [{ key: "lead", label: "Lead", kind: "line", color: "#4fc3f7" }] };
const EARNINGS = { key: "earnings", name: "Earnings", label: "E", color: "#ffb020" };

const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  if (url.startsWith("/api/search")) return new Response("[]");
  if (url.startsWith("/api/drawings")) return new Response(JSON.stringify({ drawings: [] }));
  if (url.startsWith("/api/alerts")) return new Response(JSON.stringify({ alerts: server.alerts, allHours: false }));
  if (url === "/api/indicators") return new Response(JSON.stringify({ indicators: [SMA_INFO, AHEAD_INFO, EMA_INFO, RSI_INFO] }));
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
          i.indicator === "ahead"
            ? { values: { lead: [...closes, closes.at(-1)!, closes.at(-1)!] } }
            : i.indicator === "ema"
              ? { values: { ema: ema(closes) } }
              : i.indicator === "rsi"
                ? { values: { rsi: rsi(closes) } }
                : { values: { sma: closes } }
        ),
      })
    );
  }
  const u = new URL(url, "http://x");
  if (u.searchParams.has("before")) return new Response("[]");
  const bars = u.pathname.endsWith("/SPY") ? spy : (server.bars ?? aapl);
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
/** A press and let go on bar `k`, as a Drawing tool takes it. */
const press = (k: number) => {
  const canvas = document.querySelector(".chart-canvas")!;
  fireEvent.pointerDown(canvas, { clientX: 10 + k * 20, clientY: 50, button: 0, buttons: 1, pointerType: "mouse" });
  fireEvent.pointerUp(window, { clientX: 10 + k * 20, clientY: 50, button: 0, pointerType: "mouse" });
};
const placedDrawings = () => useDrawingsStore.getState().bySymbol.AAPL?.drawings ?? [];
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
  server.bars = null;
  live.price = undefined;
  useDrawingsStore.setState({ bySymbol: {}, pending: {}, saveError: null, alertError: null, alertsVersion: 0 });
});
afterEach(() => {
  cleanup();
  useDrawingsStore.setState({ pending: {} });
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

  it("replays volume candles (#212) as any chart type, each with the real bar's volume", async () => {
    show({ chartType: "volumeCandles" });
    await loaded();
    await replayFrom(30);
    expect(priceSeries().data.map((d) => d.volume)).toEqual(aapl.slice(0, 31).map((c) => c.volume));
    fireEvent.click(screen.getByRole("button", { name: "Step" }));
    await waitFor(() => expect(shownBars()).toBe(32));
    expect(priceSeries().data.at(-1)).toMatchObject({ time: aapl[31].time, close: aapl[31].close, volume: aapl[31].volume });
  });

  it("replays a chart at a typed Bar Interval as any other (#207)", async () => {
    show({ window: "1M", interval: "2h" });
    await loaded();
    await replayFrom(30);
    expect(priceSeries().data.at(-1)!.time).toBe(aapl[30].time);

    fireEvent.click(screen.getByRole("button", { name: "Step" }));
    await waitFor(() => expect(shownBars()).toBe(32));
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

  it("starts from the bars a view leaving room for values ahead shows, not the room (#177)", async () => {
    show({ indicators: [{ id: "ahead-1", indicator: "ahead", params: {}, styles: {} }] });
    await loaded();
    const last = aapl.length - 1 + 0.5;
    await waitFor(() => expect(fake.state.range).toEqual({ from: -0.5, to: last + 2 }));
    await replayFrom(39);
    expect(fake.state.range).toEqual({ from: -0.5, to: last });
  });

  it("saves a Bar Interval picked at the replay's last bar as the span of times in view, not as following the newest bar (#184)", async () => {
    show({});
    await loaded();
    await replayFrom(39);
    fireEvent.click(screen.getByRole("button", { name: "1h" }));
    // The replay's last bar isn't the live chart's newest: leaving the replay, or a reload, shows that span.
    expect(savedState()).toMatchObject({ interval: "1h", view: { range: { from: aapl[0].time, to: aapl[39].time } } });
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

  it("is left with Escape, as with Exit replay, the live ticks coming again", async () => {
    const view = show({ window: "1D", interval: "5m" });
    await loaded();
    await replayFrom(35);
    live.price = 500;
    rerender(view);
    // A maximized chart is restored by the Workspace's Escape, but only once the replay is left.
    let restoring = false;
    const onKey = (e: KeyboardEvent) => (restoring = !e.defaultPrevented);
    window.addEventListener("keydown", onKey);
    try {
      fireEvent.keyDown(screen.getByLabelText("AAPL chart"), { key: "Escape" });
      await loaded();
      expect(screen.queryByText("● REPLAY")).toBeNull();
      expect(restoring).toBe(false);
      await waitFor(() => expect(priceSeries().updates.at(-1)).toMatchObject({ time: aapl[49].time, close: 500 }));
      fireEvent.keyDown(screen.getByLabelText("AAPL chart"), { key: "Escape" });
      expect(restoring).toBe(true);
    } finally {
      window.removeEventListener("keydown", onKey);
    }
  });

  it("is left with Escape while its start bar is being picked", async () => {
    show({});
    await loaded();
    fireEvent.click(screen.getByRole("button", { name: "Replay" }));
    fireEvent.keyDown(screen.getByLabelText("AAPL chart"), { key: "Escape" });
    expect(screen.queryByText("Click a bar to replay from")).toBeNull();
    expect(screen.getByRole("button", { name: "Replay", pressed: false })).toBeTruthy();
  });

  it("closes an open menu with Escape before leaving", async () => {
    show({});
    await loaded();
    await replayFrom(30);
    fireEvent.click(screen.getByRole("button", { name: "Overlays" }));
    expect(screen.getByRole("menu", { name: "Chart Overlays" })).toBeTruthy();
    fireEvent.keyDown(screen.getByLabelText("AAPL chart"), { key: "Escape" });
    expect(screen.queryByRole("menu", { name: "Chart Overlays" })).toBeNull();
    expect(screen.getByText("● REPLAY")).toBeTruthy();
    fireEvent.keyDown(screen.getByLabelText("AAPL chart"), { key: "Escape" });
    await loaded();
    expect(screen.queryByText("● REPLAY")).toBeNull();
  });

  it("closes the Drawings list with Escape before leaving, wherever the focus is", async () => {
    show({});
    await loaded();
    await replayFrom(30);
    fireEvent.click(screen.getByRole("button", { name: "Drawings list" }));
    expect(screen.getByRole("dialog", { name: "Drawings on this symbol" })).toBeTruthy();
    fireEvent.keyDown(screen.getByLabelText("AAPL chart"), { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Drawings on this symbol" })).toBeNull();
    expect(screen.getByText("● REPLAY")).toBeTruthy();
  });

  it("cancels a half-placed Drawing with Escape before leaving", async () => {
    show({});
    await loaded();
    await replayFrom(30);
    fireEvent.click(screen.getByRole("button", { name: "Trend line" }));
    press(5);
    const chart = screen.getByLabelText("AAPL chart");
    // The half-placed Drawing, then the tool, then the replay.
    fireEvent.keyDown(chart, { key: "Escape" });
    expect(screen.getByText("● REPLAY")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Trend line", pressed: true })).toBeTruthy();
    fireEvent.keyDown(chart, { key: "Escape" });
    expect(screen.getByRole("button", { name: "Trend line", pressed: false })).toBeTruthy();
    expect(screen.getByText("● REPLAY")).toBeTruthy();
    fireEvent.keyDown(chart, { key: "Escape" });
    await loaded();
    expect(screen.queryByText("● REPLAY")).toBeNull();
    expect(placedDrawings()).toEqual([]);
  });

  it("puts the Drawing tool aside while its start bar is picked, so the click places no Drawing", async () => {
    show({});
    await loaded();
    fireEvent.click(screen.getByRole("button", { name: "Horizontal line" }));
    expect(screen.getByRole("button", { name: "Horizontal line", pressed: true })).toBeTruthy();
    await replayFrom(30);
    expect(placedDrawings()).toEqual([]);
    expect(screen.getByRole("button", { name: "Horizontal line", pressed: false })).toBeTruthy();
  });

  it("stops picking its start bar when a Drawing tool is picked, so the click places the Drawing", async () => {
    show({});
    await loaded();
    fireEvent.click(screen.getByRole("button", { name: "Replay" }));
    fireEvent.click(screen.getByRole("button", { name: "Horizontal line" }));
    expect(screen.queryByText("Click a bar to replay from")).toBeNull();
    press(30);
    fireEvent.click(document.querySelector(".chart-canvas")!, { clientX: 10 + 30 * 20, clientY: 50 });
    expect(placedDrawings()).toHaveLength(1);
    expect(screen.queryByText("● REPLAY")).toBeNull();
    expect(shownBars()).toBe(aapl.length);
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

describe("bounded Indicator calculations (#173)", () => {
  const copies = [
    { id: "sma-1", indicator: "sma", params: {}, styles: {} },
    { id: "ema-1", indicator: "ema", params: { length: LENGTH }, styles: {} },
    { id: "rsi-1", indicator: "rsi", params: { length: LENGTH }, styles: {} },
  ];
  // Ticks are a fake clock's, so a loaded test machine doesn't stretch them; the clock still runs
  // on with real time too, which the bounds below measure by.
  const sleep = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  // The first values over a few thousand bars can take a while on a loaded test machine.
  const slow = { timeout: 5_000 };
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  // A bar with no value is drawn as a gap: a point with no value.
  const values = (color: string) => line(color).data.flatMap((d) => (d.value === undefined ? [] : [[d.time, d.value]]));
  /** What a full calculation over `bars` draws for each Indicator: SMA, EMA, RSI. */
  const full = (bars: readonly Candle[]) => {
    const closes = bars.map((b) => b.close);
    const at = (vs: readonly (number | null)[]) => vs.flatMap((v, i) => (v === null ? [] : [[bars[i].time, v]]));
    return { sma: at(closes), ema: at(ema(closes)), rsi: at(rsi(closes)) };
  };
  const drawnValues = () => ({ sma: values("#ffd966"), ema: values("#ff8a65"), rsi: values("#ba68c8") });

  it.each([50, 3000])("sends a bounded number of calculations a second as the price ticks, with %i bars loaded, and draws the last tick's", async (count) => {
    const bars: Candle[] = Array.from({ length: count }, (_, k) => {
      const open = 100 + Math.sin(k / 7) * 10;
      const close = open + (k % 4) - 1.5;
      return { time: START + k * 300, open, high: Math.max(open, close) + 1, low: Math.min(open, close) - 1, close, volume: 1000 };
    });
    server.bars = bars;
    const view = show({ window: "1D", interval: "5m", indicators: copies });
    await waitFor(() => expect(drawnValues()).toEqual(full(bars)), slow);
    const before = calculations.length;

    // A quote every 50ms or so: 40 ticks.
    let price = bars.at(-1)!.close;
    const started = Date.now();
    for (let i = 0; i < 40; i++) {
      price += i % 2 === 0 ? 0.75 : -0.25;
      live.price = price;
      rerender(view);
      await sleep(50);
    }
    // At most one a CALCULATION_INTERVAL_MS (500ms) of the time the ticks took, not one a tick.
    const elapsed = Date.now() - started;
    expect(calculations.length - before).toBeLessThanOrEqual(Math.floor(elapsed / CALCULATION_INTERVAL_MS) + 1);
    expect(calculations.length - before).toBeLessThan(40);
    expect(calculations.length - before).toBeGreaterThan(0);

    // Once the ticks stop, the last one is calculated, and the lines are a full calculation over
    // the bars as it moved the last one.
    await waitFor(() => expect(calculations.at(-1)!.bars.at(-1)![4]).toBe(price), slow);
    expect(calculations.at(-1)!.bars).toHaveLength(count);
    const last = bars.at(-1)!;
    const ticked = [...bars.slice(0, -1), { ...last, close: price, high: Math.max(last.high, price), low: Math.min(last.low, price) }];
    await waitFor(() => expect(drawnValues()).toEqual(full(ticked)), slow);
  }, 30_000);

  it("sends no more while a calculation is unanswered, however many ticks come", async () => {
    const view = show({ window: "1D", interval: "5m", indicators: copies });
    await loaded();
    await waitFor(() => expect(drawnValues()).toEqual(full(aapl)), slow);
    let release = () => {};
    server.calculating = new Promise<void>((r) => (release = r));
    const before = calculations.length;
    for (let i = 0; i < 20; i++) {
      live.price = 150 + i;
      rerender(view);
      await sleep(100);
    }
    expect(calculations.length - before).toBe(1);
    await act(async () => release());
    await waitFor(() => expect(calculations.at(-1)!.bars.at(-1)![4]).toBe(169), slow);
  }, 30_000);

  it("draws values ahead of the last bar only past the bars shown, while a step's calculation is still to come", async () => {
    show({ indicators: [{ id: "ahead-1", indicator: "ahead", params: {}, styles: {} }] });
    await loaded();
    await replayFrom(5);
    const lead = () => line("#4fc3f7").data;
    // The replayed bars' own values: two past the last bar shown.
    await waitFor(() => expect(lead().at(-1)?.time).toBe(aapl[7].time), slow);
    // The next calculation is held, so the step draws the last one's values a bar behind.
    let release = () => {};
    server.calculating = new Promise<void>((r) => (release = r));
    fireEvent.click(screen.getByRole("button", { name: "Step" }));
    await waitFor(() => expect(shownBars()).toBe(7));
    // Each time once, in order, as lightweight-charts asserts: the bar stepped onto was a time
    // ahead in the last calculation, so it is drawn as a bar with that value, not twice.
    const times = lead().map((d) => Number(d.time));
    expect(times).toEqual([...aapl.slice(0, 7).map((c) => c.time), aapl[7].time]);
    expect(lead().find((d) => d.time === aapl[6].time)?.value).toBe(aapl[5].close);
    await act(async () => release());
    await waitFor(() => expect(lead().at(-1)?.time).toBe(aapl[8].time), slow);
  }, 30_000);

  it("at 10x replay sends a calculation for some steps, not each, and draws only full calculations' values up to the replay point", async () => {
    show({ indicators: copies });
    await loaded();
    await waitFor(() => expect(drawnValues()).toEqual(full(aapl)), slow);
    await replayFrom(5);
    await waitFor(() => expect(drawnValues()).toEqual(full(aapl.slice(0, 6))), slow);
    const before = calculations.length;
    fireEvent.change(screen.getByLabelText("Replay speed"), { target: { value: "10" } });
    fireEvent.click(screen.getByRole("button", { name: "Play" }));
    // 44 steps at 10 a second, looked at after each.
    const started = Date.now();
    for (let i = 0; i < 44; i++) {
      await act(() => vi.advanceTimersByTimeAsync(100));
      const shown = shownBars();
      const drawn = drawnValues();
      const replayed = full(aapl.slice(0, shown));
      // Each value drawn is one a full calculation over the bars shown has, at a bar shown: none
      // from after the replay point, though the last calculated may be a step or more behind.
      for (const key of ["sma", "ema", "rsi"] as const) {
        for (const [time, value] of drawn[key]) {
          expect(time).toBeLessThanOrEqual(aapl[shown - 1].time);
          expect(replayed[key].find(([t]) => t === time)?.[1]).toBe(value);
        }
      }
    }
    expect(shownBars()).toBe(50);
    // At most one a CALCULATION_INTERVAL_MS (500ms) of the 4.4s or so played, not one for each of the 44 steps.
    const elapsed = Date.now() - started;
    expect(calculations.length - before).toBeLessThanOrEqual(Math.floor(elapsed / CALCULATION_INTERVAL_MS) + 1);
    expect(calculations.length - before).toBeLessThan(44);
    // Stopped at the last bar, it is all calculated.
    await act(() => vi.advanceTimersByTimeAsync(1000));
    await waitFor(() => expect(drawnValues()).toEqual(full(aapl)), slow);
  }, 30_000);
});
