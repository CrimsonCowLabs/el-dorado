// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useTerminal, type WidgetInstance } from "../../store/terminal";
import { OLDER_PAGE_BARS, rangeOf } from "../../lib/chartSeries";
import ChartWidget from "./ChartWidget";
import { LevelsLayer } from "./chartLevelsLayer";

// #158: the chart's TradingView layout and behaviour, driven in happy-dom. lightweight-charts
// draws on a canvas happy-dom doesn't have, so it is replaced by a fake that keeps the visible
// logical range and hands back the range-change handler, which is all the widget drives.

const fake = vi.hoisted(() => {
  type Range = { from: number; to: number } | null;
  const state = {
    range: null as Range,
    onRange: null as ((r: Range) => void) | null,
    setRanges: [] as NonNullable<Range>[],
    options: [] as unknown[],
    panes: [] as Array<{ factor: number; setStretchFactor(f: number): void; getStretchFactor(): number; getHeight(): number }>,
  };
  const series = () => ({
    setData: vi.fn(),
    update: vi.fn(),
    priceScale: () => ({ applyOptions: vi.fn() }),
    // The Drawings layer (#160) rides on the price series.
    attachPrimitive: vi.fn(),
    detachPrimitive: vi.fn(),
  });
  const chart = {
    addSeries: vi.fn((_type: unknown, _options: unknown, pane = 0) => {
      while (state.panes.length <= pane) {
        state.panes.push({
          factor: 1,
          setStretchFactor(f: number) {
            this.factor = f;
          },
          getStretchFactor() {
            return this.factor;
          },
          getHeight: () => 400,
        });
      }
      return series();
    }),
    removeSeries: vi.fn(),
    timeScale: () => ({
      getVisibleLogicalRange: () => state.range,
      setVisibleLogicalRange: (r: { from: number; to: number }) => {
        state.range = r;
        state.setRanges.push(r);
      },
      subscribeVisibleLogicalRangeChange: (h: (r: Range) => void) => {
        state.onRange = h;
      },
      // Bar n of what is drawn is at x = 10 + 20n (the Chart Overlays' markers, #164).
      logicalToCoordinate: (l: number) => 10 + l * 20,
      width: () => 2000,
    }),
    subscribeCrosshairMove: vi.fn(),
    applyOptions: vi.fn((o: unknown) => state.options.push(o)),
    panes: () => state.panes,
    remove: vi.fn(),
  };
  return { state, chart };
});

vi.mock("lightweight-charts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("lightweight-charts")>()),
  createChart: () => fake.chart,
}));

// A live quote, when a test gives one (#162: the Indicators tick with it).
const live = vi.hoisted(() => ({ price: undefined as number | undefined }));
vi.mock("../../lib/useLivePrice", () => ({
  useLivePrice: () => ({ data: live.price === undefined ? undefined : { price: live.price }, error: null, dataUpdatedAt: 0 }),
}));
// The live tick applies whatever the time of day, so a test can drive it.
vi.mock("../../lib/liveTick", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/liveTick")>()),
  shouldApplyLiveTick: (p: { price: number | null | undefined; lastCandle: unknown }) => live.price !== undefined && !!p.lastCandle && !!p.price,
}));

const DAY = 86_400;
const START = 1_700_006_400; // a UTC midnight
const bar = (i: number) => ({ time: START + i * DAY, open: 10, high: 12, low: 9, close: 11, volume: 100 });
/** 200 warmup bars then a 50-bar window, as /history serves a daily window with warmup. */
const served = Array.from({ length: 250 }, (_, i) => bar(i));
const windowStart = served[200].time;

// The server's Indicators (#162): the core's, and the example plugin's while `pluginOn`.
const line = (key: string, color: string) => ({ key, label: key.toUpperCase(), kind: "line", color });
const length = (def: number) => ({ key: "length", label: "Length", type: "integer", default: def, min: 1, max: 1000 });
const CORE_INFOS = [
  { key: "sma", name: "Simple Moving Average", shortName: "SMA", placement: "price", parameters: [length(20)], outputs: [line("sma", "#ffd966")] },
  { key: "rsi", name: "Relative Strength Index", shortName: "RSI", placement: "pane", parameters: [length(14)], outputs: [line("rsi", "#ff9900")] },
  {
    key: "macd",
    name: "MACD",
    shortName: "MACD",
    placement: "pane",
    parameters: [
      { key: "fast", label: "Fast length", type: "integer", default: 12, lessThan: "slow" },
      { key: "slow", label: "Slow length", type: "integer", default: 26 },
      { key: "signal", label: "Signal length", type: "integer", default: 9 },
    ],
    outputs: [{ key: "histogram", label: "Histogram", kind: "histogram", color: "#057d38", negativeColor: "#9e2a2a" }, line("macd", "#ff9900"), line("signal", "#ffffff")],
  },
];
const MOMENTUM_INFO = {
  key: "example:momentum",
  pluginId: "example",
  name: "Momentum (example)",
  shortName: "MOM",
  placement: "pane",
  parameters: [length(10)],
  outputs: [line("momentum", "#4fc3f7")],
};
// #163: a cloud drawn ahead of the last bar between two lines, and dots, listed while `cloudOn`.
const CLOUD_AHEAD = 3;
const CLOUD_INFOS = [
  {
    key: "ichimoku",
    name: "Ichimoku Cloud",
    shortName: "Ichimoku",
    placement: "price",
    parameters: [{ key: "displacement", label: "Displacement", type: "integer", default: 4, min: 1, max: 250 }],
    outputs: [line("span_a", "#a5d6a7"), line("span_b", "#ef9a9a")],
    fills: [{ key: "cloud", label: "Cloud", from: "span_a", to: "span_b", color: "#43a047", negativeColor: "#f44336" }],
  },
  {
    key: "psar",
    name: "Parabolic SAR",
    shortName: "SAR",
    placement: "price",
    parameters: [],
    outputs: [{ key: "sar", label: "SAR", kind: "dots", color: "#2962ff" }],
  },
];
const indicatorServer = { pluginOn: false, cloudOn: false, lookback: 200 };
type Calculation = { bars: number[][]; anchor: number; indicators: Array<{ indicator: string; params: Record<string, number> }> };
const calculations: Calculation[] = [];

// The server's Chart Overlays (#164): the core's, the example plugin's while `pluginOn`, and each
// one's events for the symbol.
const OVERLAY_INFOS = [
  { key: "earnings", name: "Earnings", label: "E", color: "#ffb020" },
  { key: "insider", name: "Insider trades", label: "I", color: "#4fc3f7" },
  { key: "congress", name: "Congress trades", label: "C", color: "#ba68c8" },
];
const PROVERBS_INFO = { key: "example:proverbs", pluginId: "example", name: "Proverbs (example)", label: "P", color: "#ffd966" };
const dayOf = (i: number) => new Date((START + i * DAY) * 1000).toISOString().slice(0, 10);
// The core's Options Levels (#192), listed while `levelsOn`, answering for the expiry asked.
const LEVELS_INFO = {
  key: "options-levels",
  name: "Options Levels",
  label: "OL",
  color: "#26c6da",
  kind: "levels",
  parts: [
    { id: "max-pain", name: "Max pain" },
    { id: "implied-move", name: "Implied move" },
    { id: "open-interest", name: "Open interest" },
  ],
  choiceName: "Expiry",
};
const levelsAnswer = (choice: string | null) => ({
  lines: [{ part: "max-pain", price: 10, title: "Max pain 10", color: "#e040fb" }],
  bands: [{ part: "implied-move", halfWidth: choice === "2099-02-20" ? 2 : 0.5, title: "Implied move ±0.50 (11 straddle)" }],
  histograms: [
    {
      part: "open-interest",
      title: `Open interest ${choice ?? "2099-01-16"}`,
      series: [
        { name: "Calls", color: "#ffb020" },
        { name: "Puts", color: "#9da3ab" },
      ],
      rows: [
        { price: 10, values: [120, 300] },
        { price: 11, values: [80, null] },
      ],
    },
  ],
  // #195: max pain on the day of the second-last bar.
  history: [{ part: "max-pain", color: "#e040fb", points: [{ date: new Date(bar(248).time * 1000).toISOString().slice(0, 10), price: 9.5 }] }],
  choices: ["2099-01-16", "2099-02-20"],
  choice: choice ?? "2099-01-16",
  source: choice ? "plugin:tastytrade" : "nasdaq",
  delayed: !choice,
  notes: [{ part: "max-pain", text: "Max pain counts the 1 contract whose open interest isn't known as none open." }],
});
const levelsCalls = () => fetchMock.mock.calls.map(([url]) => url as string).filter((u) => u.includes("/levels?"));
const overlayServer = {
  levelsOn: false,
  pluginOn: false,
  events: {} as Record<string, unknown[]>,
  failing: new Set<string>(),
};

// The User's Indicator templates (#208), as the server keeps them.
const templateServer = { templates: [] as Array<Record<string, unknown>>, sent: [] as Array<{ method: string; url: string; body: unknown }> };

let olderAnswer: (before: number, bars: number) => ReturnType<typeof bar>[];
const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  if (url.startsWith("/api/indicator-templates")) {
    const method = init?.method ?? "GET";
    if (method === "GET") return new Response(JSON.stringify({ templates: templateServer.templates }));
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    templateServer.sent.push({ method, url, body });
    if (method === "DELETE") {
      templateServer.templates = templateServer.templates.filter((t) => `/api/indicator-templates/${t.id}` !== url);
      return new Response(null, { status: 204 });
    }
    const template = { id: templateServer.templates.length + 1, createdAt: "", updatedAt: "", unavailable: [], ...body };
    if (method === "POST") templateServer.templates = [...templateServer.templates, template];
    return new Response(JSON.stringify({ template }), { status: method === "POST" ? 201 : 200 });
  }
  if (url.startsWith("/api/search")) return new Response("[]");
  // The server's reading of a typed symbol (#210).
  if (url.startsWith("/api/spread?")) {
    const typed = new URL(url, "http://x").searchParams.get("expression") ?? "";
    if (typed.endsWith("+")) return new Response(JSON.stringify({ error: "The expression ends too soon." }), { status: 400 });
    if (typed === "BRK-B") return new Response(JSON.stringify({ symbol: "BRK-B", spread: null }));
    return new Response(JSON.stringify({ symbol: "AAPL / SPY", spread: { expression: "AAPL / SPY", symbols: ["AAPL", "SPY"] } }));
  }
  if (url.startsWith("/api/drawings")) return new Response(JSON.stringify({ drawings: [] }));
  if (url === "/api/indicators") {
    return new Response(
      JSON.stringify({
        indicators: [...CORE_INFOS, ...(indicatorServer.pluginOn ? [MOMENTUM_INFO] : []), ...(indicatorServer.cloudOn ? CLOUD_INFOS : [])],
      })
    );
  }
  if (url === "/api/chart-overlays") {
    return new Response(
      JSON.stringify({ overlays: [...OVERLAY_INFOS, ...(overlayServer.levelsOn ? [LEVELS_INFO] : []), ...(overlayServer.pluginOn ? [PROVERBS_INFO] : [])] })
    );
  }
  if (url.startsWith("/api/chart-overlays/options-levels/levels?")) {
    return new Response(JSON.stringify(levelsAnswer(new URL(url, "http://x").searchParams.get("choice"))));
  }
  if (url.startsWith("/api/chart-overlays/")) {
    const key = decodeURIComponent(url.split("/")[3]);
    if (key === PROVERBS_INFO.key && !overlayServer.pluginOn) return new Response(JSON.stringify({ error: "switched off" }), { status: 404 });
    if (overlayServer.failing.has(key)) return new Response(JSON.stringify({ error: "SEC EDGAR is down" }), { status: 502 });
    return new Response(JSON.stringify({ events: overlayServer.events[key] ?? [] }));
  }
  if (url === "/api/indicators/lookback") return new Response(JSON.stringify({ bars: indicatorServer.lookback }));
  if (url === "/api/indicators/calculate") {
    const body = JSON.parse(String(init?.body)) as Calculation;
    calculations.push(body);
    // Each output's value at a bar is its close, plus the copy's first parameter, so copies differ.
    const results = body.indicators.map(({ indicator, params }) => {
      const info = [...CORE_INFOS, MOMENTUM_INFO, ...CLOUD_INFOS].find((i) => i.key === indicator)!;
      const offset = Object.values(params)[0] ?? 0;
      // Ichimoku's spans reach CLOUD_AHEAD bars past the last; span_b is under span_a at first, then over it.
      const ahead = indicator === "ichimoku" ? CLOUD_AHEAD : 0;
      const values = (key: string) => [
        ...body.bars.map((row) => row[4] + offset + (key === "span_b" ? -1 : 0)),
        ...Array.from({ length: ahead }, (_, i) => 20 + i + (key === "span_b" ? 5 : 0)),
      ];
      return { values: Object.fromEntries(info.outputs.map((o) => [o.key, values(o.key)])) };
    });
    return new Response(JSON.stringify({ results }));
  }
  const q = new URL(url, "http://x").searchParams;
  if (q.has("before")) {
    const before = Number(q.get("before"));
    return new Response(JSON.stringify(olderAnswer(before, Number(q.get("bars")))));
  }
  return new Response(JSON.stringify(served), { headers: { "x-window-start": String(windowStart) } });
});
const historyCalls = () => fetchMock.mock.calls.map(([url]) => url as string).filter((u) => u.startsWith("/api/history"));
const olderCalls = () => historyCalls().filter((u) => u.includes("before="));

function Harness() {
  const widget = useTerminal((s) => s.widgets[0]);
  return <ChartWidget widget={widget} />;
}

let client: QueryClient;
function show(state?: Record<string, unknown>, linked = true) {
  const widget: WidgetInstance = { id: "w-chart", type: "chart", linked, symbol: linked ? undefined : "MSFT", ...(state && { state }) };
  useTerminal.setState({ widgets: [widget], activeSymbol: "AAPL", maximizedWidget: null });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <Harness />
    </QueryClientProvider>
  );
}
const saved = () => useTerminal.getState().widgets[0].state ?? {};
const canvas = (container: HTMLElement) => container.querySelector(".chart-canvas") as HTMLElement;
const loaded = () => waitFor(() => expect(fake.state.setRanges.length).toBeGreaterThan(0));

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  olderAnswer = (before, bars) =>
    Array.from({ length: bars }, (_, i) => ({ ...bar(0), time: before - (bars - i) * DAY }));
  fake.state.range = null;
  fake.state.onRange = null;
  fake.state.setRanges = [];
  fake.state.options = [];
  fake.state.panes = [];
  indicatorServer.pluginOn = false;
  indicatorServer.cloudOn = false;
  overlayServer.pluginOn = false;
  overlayServer.levelsOn = false;
  overlayServer.events = {};
  overlayServer.failing = new Set();
  indicatorServer.lookback = 200;
  calculations.length = 0;
  live.price = undefined;
  templateServer.templates = [];
  templateServer.sent = [];
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("ChartWidget top bar and zoom presets", () => {
  it("opens on 6M daily bars zoomed to the window, as before", async () => {
    show();
    await loaded();

    expect(historyCalls()[0]).toBe("/api/history/AAPL?range=6M&warmup=200");
    expect(screen.getByRole("button", { name: "1D", pressed: true, description: "1D bars" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "6M", pressed: true })).toBeTruthy();
    // The window's 50 bars, the 200 warmup bars kept out of view.
    expect(fake.state.setRanges[0]).toEqual({ from: -0.5, to: 49.5 });
  });

  it("comes back after a reload with the saved Bar Interval, chart type, Indicators and EXT", async () => {
    show({ window: "1D", interval: "5m", chartType: "line", indicators: ["RSI"], ext: true });
    await loaded();

    expect(historyCalls()[0]).toBe("/api/history/AAPL?range=1D&sessions=all&warmup=200");
    expect(screen.getByRole("button", { name: "5m", pressed: true })).toBeTruthy();
    expect((screen.getByLabelText("Chart type") as HTMLSelectElement).value).toBe("line");
    expect(screen.getByRole("button", { name: "EXT", pressed: true })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Indicators/ }));
    const onChart = await screen.findByRole("list", { name: "On this chart" });
    expect(within(onChart).getAllByRole("listitem").map((li) => li.querySelector(".chart-indicators-label")?.textContent)).toEqual(["RSI 14"]);
    // RSI has its own pane.
    await waitFor(() => expect(fake.state.panes).toHaveLength(2));
  });

  it("comes back after a reload with the saved view", async () => {
    const view = { range: { from: served[230].time, to: served[245].time } };
    show({ window: "6M", interval: "1D", view });
    await loaded();

    // Drawn from the window's first bar: bars 30 to 45 of it.
    expect(fake.state.setRanges.at(-1)).toEqual(rangeOf(view, served.slice(200).map((b) => b.time)));
    expect(screen.queryByRole("button", { name: "6M", pressed: true })).toBeNull();
  });

  it("picking a Chart Window changes both the Bar Interval and the span", async () => {
    show();
    await loaded();

    fireEvent.click(screen.getByRole("button", { name: "1D", description: "Zoom to 1D" }));

    expect(saved()).toMatchObject({ window: "1D", interval: "5m", view: null });
    await waitFor(() => expect(historyCalls()).toContain("/api/history/AAPL?range=1D&warmup=200"));
  });

  it("picking a Bar Interval keeps the visible span", async () => {
    show();
    await loaded();
    act(() => {
      fake.state.range = { from: 10, to: 40 };
    });

    fireEvent.click(screen.getByRole("button", { name: "1h" }));

    expect(saved()).toMatchObject({
      interval: "1h",
      window: "1M",
      view: { range: { from: served[210].time, to: served[240].time } },
    });
    await waitFor(() => expect(historyCalls()).toContain("/api/history/AAPL?range=1M&warmup=200"));
  });

  it("saves the chart type and the Indicators picked", async () => {
    show();
    await loaded();

    fireEvent.change(screen.getByLabelText("Chart type"), { target: { value: "area" } });
    fireEvent.click(screen.getByRole("button", { name: /Indicators/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Add MACD" }));

    expect(saved()).toMatchObject({
      chartType: "area",
      indicators: [
        { id: "SMA20", indicator: "sma", params: { length: 20 } },
        { id: "macd-1", indicator: "macd", params: {}, styles: {} },
      ],
    });
  });

  it("saves a pan as the view, so it comes back", async () => {
    show();
    await loaded();

    vi.useFakeTimers();
    try {
      fireEvent.pointerDown(canvas(document.body));
      act(() => {
        fake.state.range = { from: 20, to: 35 };
        fake.state.onRange?.(fake.state.range);
      });
      act(() => vi.advanceTimersByTime(600));
    } finally {
      vi.useRealTimers();
    }

    expect(saved()).toMatchObject({ view: { range: { from: served[220].time, to: served[235].time } } });
    expect(screen.queryByRole("button", { name: "6M", pressed: true })).toBeNull();
  });
});

// #177: values an Indicator draws ahead of the last bar (Ichimoku's cloud) are in the default view.
describe("ChartWidget room ahead of the last bar", () => {
  const ichimoku = { id: "ich", indicator: "ichimoku", params: {}, styles: {} };
  const PRESET = { from: -0.5, to: 49.5 };
  const WITH_CLOUD = { from: -0.5, to: 49.5 + CLOUD_AHEAD };
  beforeEach(() => {
    indicatorServer.cloudOn = true;
  });

  it("opens with Ichimoku's cloud ahead of the last bar in view", async () => {
    show({ window: "6M", indicators: [ichimoku] });
    await waitFor(() => expect(fake.state.setRanges.at(-1)).toEqual(WITH_CLOUD));
  });

  it("keeps the right edge at the last bar when no Indicator draws ahead", async () => {
    show({ window: "6M", indicators: [{ id: "sar", indicator: "psar", params: {}, styles: {} }] });
    await waitFor(() => expect(calculations.length).toBeGreaterThan(0));
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(fake.state.setRanges.at(-1)).toEqual(PRESET);
  });

  it("leaves the room again after picking a Chart Window, and a Bar Interval at the last bar", async () => {
    show({ window: "6M", indicators: [ichimoku] });
    await waitFor(() => expect(fake.state.setRanges.at(-1)).toEqual(WITH_CLOUD));
    // The User pans back, then picks a Chart Window.
    fireEvent.pointerDown(canvas(document.body));
    act(() => {
      fake.state.range = { from: 20, to: 35 };
      fake.state.onRange?.(fake.state.range);
    });
    fireEvent.pointerUp(canvas(document.body));
    fireEvent.click(screen.getByRole("button", { name: "6M", description: "Zoom to 6M" }));
    await waitFor(() => expect(fake.state.setRanges.at(-1)).toEqual(WITH_CLOUD));

    // A Bar Interval picked with the last bar in view keeps the span, and the room past it.
    const before = fake.state.setRanges.length;
    fireEvent.click(screen.getByRole("button", { name: "1h" }));
    await waitFor(() => expect(historyCalls()).toContain("/api/history/AAPL?range=1M&warmup=200"));
    await waitFor(() => expect(fake.state.setRanges.length).toBeGreaterThan(before));
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(fake.state.setRanges.at(-1)).toEqual(WITH_CLOUD);
    // Saved as the bars it shows, without the room: a reload follows the last bar as before.
    await waitFor(() => expect(saved()).toMatchObject({ view: { latest: { bars: 50 } } }));
  });

  it("restores a saved view following the last bar with the room again after a reload (#183)", async () => {
    show({ window: "6M", indicators: [ichimoku] });
    await waitFor(() => expect(fake.state.setRanges.at(-1)).toEqual(WITH_CLOUD));
    fireEvent.click(screen.getByRole("button", { name: "1h" }));
    await waitFor(() => expect(saved()).toMatchObject({ view: { latest: { bars: 50 } } }));

    // A reload: the chart opens again from the Workspace saved.
    const state = saved();
    cleanup();
    fake.state.range = null;
    fake.state.setRanges = [];
    show(state);
    await waitFor(() => expect(fake.state.setRanges.at(-1)).toEqual(WITH_CLOUD));
    // Still saved as the bars it shows, without the room, once the view's save (500ms after it
    // is set) has been made.
    await act(() => new Promise((r) => setTimeout(r, 600)));
    expect(saved()).toMatchObject({ view: { latest: { bars: 50 } } });
  });

  it("saves a Bar Interval pick reaching the last bar as following it at once, so a reload before the view's save keeps the room (#184)", async () => {
    show({ window: "6M", indicators: [ichimoku] });
    await waitFor(() => expect(fake.state.setRanges.at(-1)).toEqual(WITH_CLOUD));
    fireEvent.click(screen.getByRole("button", { name: "1h" }));
    // Saved by the pick itself, before its new bars are shown and the view's 500ms save runs.
    expect(saved()).toMatchObject({ interval: "1h", view: { latest: { from: served[200].time } } });

    // A reload at once: the chart opens again from the Workspace the pick saved.
    const state = saved();
    cleanup();
    fake.state.range = null;
    fake.state.setRanges = [];
    show(state);
    await waitFor(() => expect(fake.state.setRanges.at(-1)).toEqual(WITH_CLOUD));
    // Then saved as the bars it shows, without the room (#177).
    await waitFor(() => expect(saved()).toMatchObject({ view: { latest: { bars: 50 } } }));
  });

  it("restores a saved view following the last bar as it was when no Indicator draws ahead (#183)", async () => {
    show({ window: "6M", view: { latest: { bars: 30 } }, indicators: [{ id: "sar", indicator: "psar", params: {}, styles: {} }] });
    await waitFor(() => expect(calculations.length).toBeGreaterThan(0));
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(fake.state.setRanges.at(-1)).toEqual({ from: 19.5, to: 49.5 });
  });

  it("saves a User's move from that view without the room, as the bars it shows", async () => {
    show({ window: "6M", indicators: [ichimoku] });
    await waitFor(() => expect(fake.state.setRanges.at(-1)).toEqual(WITH_CLOUD));
    vi.useFakeTimers();
    try {
      fireEvent.pointerDown(canvas(document.body));
      act(() => {
        fake.state.range = { from: 0.5, to: 50.5 + CLOUD_AHEAD };
        fake.state.onRange?.(fake.state.range);
      });
      act(() => vi.advanceTimersByTime(600));
    } finally {
      vi.useRealTimers();
    }
    expect(saved()).toMatchObject({ view: { latest: { bars: 49 } } });
  });

  it("leaves a Bar Interval's span ending before the last bar, a saved view and the User's own as they are", async () => {
    const view = { range: { from: served[230].time, to: served[245].time } };
    show({ window: "6M", interval: "1D", view, indicators: [ichimoku] });
    await waitFor(() => expect(calculations.length).toBeGreaterThan(0));
    await act(() => new Promise((r) => setTimeout(r, 20)));
    const restored = rangeOf(view, served.slice(200).map((b) => b.time));
    expect(fake.state.setRanges.at(-1)).toEqual(restored);

    act(() => {
      fake.state.range = { from: 10, to: 40 };
    });
    fireEvent.click(screen.getByRole("button", { name: "1h" }));
    await waitFor(() => expect(historyCalls()).toContain("/api/history/AAPL?range=1M&warmup=200"));
    await waitFor(() => expect(fake.state.setRanges.at(-1)?.to).toBe(40.5));
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(fake.state.setRanges.at(-1)).toMatchObject({ to: 40.5 });
  });
});

// #159: the Bar Intervals 1m, 30m and 4h.
describe("ChartWidget at 1m, 30m and 4h", () => {
  it.each([
    ["1m", "1D"],
    ["30m", "5D"],
    ["4h", "1M"],
  ])("picking %s asks for %s's span at that Bar Interval", async (interval, window) => {
    show();
    await loaded();

    fireEvent.click(screen.getByRole("button", { name: interval }));

    expect(saved()).toMatchObject({ interval, window });
    await waitFor(() => expect(historyCalls()).toContain(`/api/history/AAPL?range=${window}&interval=${interval}&warmup=200`));
    expect(screen.getByRole("button", { name: interval, pressed: true })).toBeTruthy();
  });

  it("comes back after a reload at 4h, and loads older bars at 4h", async () => {
    show({ window: "1M", interval: "4h" });
    await loaded();
    expect(historyCalls()[0]).toBe("/api/history/AAPL?range=1M&interval=4h&warmup=200");

    fireEvent.pointerDown(canvas(document.body));
    act(() => {
      fake.state.range = { from: 5, to: 30 };
      fake.state.onRange?.(fake.state.range);
    });

    await waitFor(() =>
      expect(olderCalls()).toEqual([`/api/history/AAPL?range=1M&interval=4h&before=${served[0].time}&bars=${OLDER_PAGE_BARS}`])
    );
  });

  it("says so when none of the symbol's sources serves 1m bars, rather than an empty pane", async () => {
    const usual = fetchMock.getMockImplementation()!;
    onTestFinished(() => void fetchMock.mockImplementation(usual));
    fetchMock.mockImplementation(async (url: string) =>
      url.includes("interval=1m")
        ? new Response(JSON.stringify({ error: "None of AAPL's sources serves 1m Price Bars.", code: "no_interval_bars" }), {
            status: 404,
          })
        : new Response(JSON.stringify(served), { headers: { "x-window-start": String(windowStart) } })
    );
    show({ window: "1D", interval: "1m" });

    expect(await screen.findByText("None of AAPL's sources serves 1m Price Bars. Pick another Bar Interval.")).toBeTruthy();
    expect(screen.queryByText(/^Error:/)).toBeNull();
  });
});

// #207: a typed Bar Interval.
describe("ChartWidget at a typed Bar Interval", () => {
  const typeInterval = (text: string) => {
    const field = screen.getByRole("textbox", { name: "Custom Bar Interval" });
    fireEvent.change(field, { target: { value: text } });
    fireEvent.keyDown(field, { key: "Enter" });
    return field;
  };

  it("picks a typed interval on Enter, asks for its window's span at it, and shows it picked", async () => {
    show();
    await loaded();

    const field = typeInterval("120m");

    expect(saved()).toMatchObject({ interval: "2h", window: "1M" });
    await waitFor(() => expect(historyCalls()).toContain("/api/history/AAPL?range=1M&interval=2h&warmup=200"));
    expect(screen.getByRole("button", { name: "2h", pressed: true })).toBeTruthy();
    expect((field as HTMLInputElement).value).toBe("");
  });

  it("marks one that isn't an interval and picks nothing", async () => {
    show();
    await loaded();
    const before = JSON.stringify(saved());

    const field = typeInterval("13h");

    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(JSON.stringify(saved())).toBe(before);
  });

  it("comes back after a reload at a typed interval", async () => {
    show({ window: "1Y", interval: "2D" });
    await loaded();
    expect(historyCalls()[0]).toBe("/api/history/AAPL?range=1Y&interval=2D&warmup=200");
    expect(screen.getByRole("button", { name: "2D", pressed: true })).toBeTruthy();
  });
});

describe("ChartWidget saved state from elsewhere", () => {
  it("shows the view of a Workspace copy saved on another device, arriving after the chart opened", async () => {
    show();
    await loaded();
    const view = { range: { from: served[210].time, to: served[230].time } };

    act(() => {
      const [w] = useTerminal.getState().widgets;
      useTerminal.setState({ widgets: [{ ...w, state: { window: "6M", interval: "1D", view } }] });
    });

    await waitFor(() => expect(fake.state.setRanges.at(-1)).toEqual(rangeOf(view, served.slice(200).map((b) => b.time))));
  });

  it("doesn't take a range change the code causes after the User stopped for theirs", async () => {
    show();
    await loaded();

    vi.useFakeTimers();
    try {
      fireEvent.pointerDown(canvas(document.body));
      act(() => vi.advanceTimersByTime(2_000));
      act(() => fake.state.onRange?.({ from: 5, to: 30 }));
      act(() => vi.advanceTimersByTime(1_000));
    } finally {
      vi.useRealTimers();
    }

    expect(saved()).not.toHaveProperty("view");
    expect(olderCalls()).toEqual([]);
  });
});

describe("ChartWidget older Price Bars on scroll", () => {
  it("loads older bars at the same Bar Interval when scrolled left, without a jump", async () => {
    show();
    await loaded();

    fireEvent.pointerDown(canvas(document.body));
    act(() => {
      fake.state.range = { from: 5, to: 30 };
      fake.state.onRange?.(fake.state.range);
    });

    await waitFor(() => expect(olderCalls()).toEqual([`/api/history/AAPL?range=6M&before=${served[0].time}&bars=${OLDER_PAGE_BARS}`]));
    // The 200 old warmup bars and 300 of the page are drawn in front: the same bars stay in view.
    await waitFor(() => expect(fake.state.setRanges.at(-1)).toEqual({ from: 505, to: 530 }));
  });

  it("stops cleanly at the start of history", async () => {
    olderAnswer = (before) => [{ ...bar(0), time: before - DAY }];
    show();
    await loaded();

    fireEvent.pointerDown(canvas(document.body));
    act(() => {
      fake.state.range = { from: 2, to: 30 };
      fake.state.onRange?.(fake.state.range);
    });
    // History ran out: everything loaded is drawn, the warmup bars too (1 + 200 in front).
    await waitFor(() => expect(fake.state.setRanges.at(-1)).toEqual({ from: 203, to: 231 }));
    fireEvent.pointerDown(canvas(document.body));
    act(() => {
      fake.state.range = { from: -3, to: 20 };
      fake.state.onRange?.(fake.state.range);
    });

    expect(olderCalls()).toHaveLength(1);
  });

  it("doesn't load older bars just for showing a preset", async () => {
    show();
    await loaded();
    act(() => fake.state.onRange?.({ from: -0.5, to: 49.5 }));

    expect(olderCalls()).toEqual([]);
  });
});

describe("ChartWidget maximize and symbol search", () => {
  it("maximizes the chart and restores the grid", async () => {
    show();
    await loaded();

    fireEvent.click(screen.getByRole("button", { name: "Maximize" }));
    expect(useTerminal.getState().maximizedWidget).toBe("w-chart");
    // A maximized chart takes the mouse wheel.
    await waitFor(() => expect(fake.state.options).toContainEqual({ handleScroll: { mouseWheel: true }, handleScale: { mouseWheel: true } }));

    fireEvent.click(screen.getByRole("button", { name: "Restore" }));
    expect(useTerminal.getState().maximizedWidget).toBeNull();
  });

  it("typing a symbol on the focused chart opens the search, and Enter opens it on a linked chart", async () => {
    const { container } = show();
    await loaded();
    const root = container.querySelector(".chart-widget") as HTMLElement;

    fireEvent.keyDown(root, { key: "t" });
    const input = screen.getByLabelText("Symbol") as HTMLInputElement;
    expect(input.value).toBe("T");
    fireEvent.change(input, { target: { value: "TSLA" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(useTerminal.getState().activeSymbol).toBe("TSLA");
    expect(screen.queryByLabelText("Symbol")).toBeNull();
  });

  it("sets an unlinked chart's own symbol, and Escape closes the search without restoring the grid", async () => {
    show(undefined, false);
    await loaded();
    useTerminal.setState({ maximizedWidget: "w-chart" });

    fireEvent.click(screen.getByRole("button", { name: "MSFT" }));
    const escape = fireEvent.keyDown(screen.getByLabelText("Symbol"), { key: "Escape" });
    expect(escape).toBe(false); // default prevented, so the Workspace leaves the chart maximized
    expect(screen.queryByLabelText("Symbol")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "MSFT" }));
    fireEvent.change(screen.getByLabelText("Symbol"), { target: { value: "nvda" } });
    fireEvent.keyDown(screen.getByLabelText("Symbol"), { key: "Enter" });
    expect(useTerminal.getState().widgets[0]).toMatchObject({ symbol: "NVDA", linked: false });
  });
});

// #210: an expression typed into the symbol search is read by the server and charted as a Spread.
describe("ChartWidget Spread Charts", () => {
  const typeAndEnter = (value: string) => {
    fireEvent.click(screen.getByRole("button", { name: "AAPL" }));
    fireEvent.change(screen.getByLabelText("Symbol"), { target: { value } });
    fireEvent.keyDown(screen.getByLabelText("Symbol"), { key: "Enter" });
  };

  it("charts an expression as its normalized Spread, with its Drawings and Price Alerts kept under it (#211) and no Chart Overlays", async () => {
    show();
    await loaded();
    expect(screen.getByRole("toolbar", { name: "Drawings" })).toBeTruthy();

    typeAndEnter("aapl/spy");
    await waitFor(() => expect(useTerminal.getState().activeSymbol).toBe("AAPL / SPY"));
    expect(fetchMock.mock.calls.map(([u]) => u as string)).toContain("/api/spread?expression=AAPL%2FSPY");
    await waitFor(() => expect(historyCalls()).toContain("/api/history/AAPL%20%2F%20SPY?range=6M&warmup=200"));
    expect(screen.getByRole("toolbar", { name: "Drawings" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Alert/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Overlays/ })).toBeNull();
    // Its Drawings and alerts are asked for under its normalized expression.
    await waitFor(() => {
      const asked = fetchMock.mock.calls.map(([u]) => u as string);
      expect(asked).toContain("/api/drawings?symbol=AAPL%20%2F%20SPY");
      expect(asked).toContain("/api/alerts?symbol=AAPL%20%2F%20SPY");
    });
  });

  it("picks a ticker the server says isn't a Spread, and says why an expression can't be read", async () => {
    show();
    await loaded();
    typeAndEnter("BRK-B");
    await waitFor(() => expect(useTerminal.getState().activeSymbol).toBe("BRK-B"));

    fireEvent.click(screen.getByRole("button", { name: "BRK-B" }));
    fireEvent.change(screen.getByLabelText("Symbol"), { target: { value: "AAPL +" } });
    fireEvent.keyDown(screen.getByLabelText("Symbol"), { key: "Enter" });
    expect((await screen.findByRole("alert")).textContent).toBe("The expression ends too soon.");
    expect(useTerminal.getState().activeSymbol).toBe("BRK-B");
    expect(screen.getByLabelText("Symbol")).toBeTruthy();
  });

  it("compares a symbol, never an expression", async () => {
    show();
    await loaded();
    fireEvent.click(screen.getByRole("button", { name: "+ Compare" }));
    fireEvent.change(screen.getByLabelText("Compare symbol"), { target: { value: "aapl/spy" } });
    fireEvent.keyDown(screen.getByLabelText("Compare symbol"), { key: "Enter" });
    expect((saved().compare as string[] | undefined) ?? []).toEqual([]);
    expect(fetchMock.mock.calls.map(([u]) => u as string).some((u) => u.startsWith("/api/spread"))).toBe(false);
  });
});

// #162: Indicators registered on the server, any number of them, with their own parameters,
// colours and panes, all saved in the widget's state.
describe("ChartWidget Indicators", () => {
  const lineColors = () =>
    fake.chart.addSeries.mock.calls
      .map(([, options]) => (options as { color?: string; lineWidth?: number }) ?? {})
      .filter((o) => o.lineWidth !== undefined && o.color !== "#ff9900");
  const openDialog = async () => {
    fireEvent.click(screen.getByRole("button", { name: /Indicators/ }));
    return screen.findByRole("dialog", { name: "Indicators" });
  };

  it("shows SMA 20, 50 and 200 together, each in its own colour, with parameters that can be edited", async () => {
    show({ window: "6M" });
    await loaded();
    const dialog = await openDialog();
    fireEvent.click(within(dialog).getByRole("button", { name: "Add Simple Moving Average" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Add Simple Moving Average" }));

    // Three copies at SMA 20: the second's length edited to 50, then the third's to 200.
    fireEvent.click(within(dialog).getAllByRole("button", { name: "Edit SMA 20" })[1]);
    fireEvent.change(within(dialog).getByRole("spinbutton", { name: "Length" }), { target: { value: "50" } });
    fireEvent.click(within(dialog).getAllByRole("button", { name: "Edit SMA 20" })[1]);
    fireEvent.change(within(dialog).getByRole("spinbutton", { name: "Length" }), { target: { value: "200" } });

    const copies = (saved() as { indicators: Array<{ params: Record<string, number>; styles: Record<string, { color?: string }> }> }).indicators;
    expect(copies.map((c) => c.params.length ?? 20)).toEqual([20, 50, 200]);
    expect(copies.map((c) => c.styles.sma?.color ?? "#ffd966")).toEqual(["#ffd966", "#4fc3f7", "#ba68c8"]);
    expect(within(dialog).getAllByRole("listitem").map((li) => li.querySelector(".chart-indicators-label")?.textContent).filter(Boolean)).toEqual([
      "SMA 20",
      "SMA 50",
      "SMA 200",
    ]);

    // Each is calculated by the server with its own length, and drawn in its own colour.
    await waitFor(() =>
      expect(calculations.at(-1)?.indicators).toEqual([
        { indicator: "sma", params: { length: 20 } },
        { indicator: "sma", params: { length: 50 } },
        { indicator: "sma", params: { length: 200 } },
      ])
    );
    await waitFor(() => expect(lineColors().slice(-3).map((o) => o.color)).toEqual(["#ffd966", "#4fc3f7", "#ba68c8"]));
  });

  it("won't save a MACD whose fast length isn't shorter than its slow one, saying why next to the fields (#174)", async () => {
    show({ window: "6M", indicators: [{ id: "m", indicator: "macd", params: {}, styles: {} }] });
    await loaded();
    const dialog = await openDialog();
    fireEvent.click(within(dialog).getByRole("button", { name: "Edit MACD 12 26 9" }));
    const fast = within(dialog).getByRole("spinbutton", { name: "Fast length" });
    const slow = within(dialog).getByRole("spinbutton", { name: "Slow length" });
    const paramsSaved = () => (saved() as { indicators: Array<{ params: Record<string, number> }> }).indicators[0].params;
    const problem = () => within(dialog).queryByText("Fast length must be less than Slow length");

    for (const value of ["26", "40"]) {
      fireEvent.change(fast, { target: { value } });
      expect(fast.getAttribute("aria-invalid")).toBe("true");
      expect(problem()).not.toBeNull();
      expect(paramsSaved().fast).toBeUndefined();
    }
    fireEvent.change(fast, { target: { value: "20" } });
    expect(problem()).toBeNull();
    expect(paramsSaved()).toEqual({ fast: 20 });

    // The slow length can't go to or below the fast one either.
    fireEvent.change(slow, { target: { value: "20" } });
    expect(slow.getAttribute("aria-invalid")).toBe("true");
    expect(problem()).not.toBeNull();
    expect(paramsSaved()).toEqual({ fast: 20 });
    fireEvent.change(slow, { target: { value: "21" } });
    expect(problem()).toBeNull();
    expect(paramsSaved()).toEqual({ fast: 20, slow: 21 });

    // A refused fast length is saved once a longer slow one mends it.
    fireEvent.change(fast, { target: { value: "30" } });
    expect(paramsSaved()).toEqual({ fast: 20, slow: 21 });
    fireEvent.change(slow, { target: { value: "50" } });
    expect(problem()).toBeNull();
    expect(fast.getAttribute("aria-invalid")).toBe("false");
    expect(paramsSaved()).toEqual({ fast: 30, slow: 50 });
  });

  it("restyles a copy's line from the dialog", async () => {
    show({ window: "6M" });
    await loaded();
    const dialog = await openDialog();
    fireEvent.click(within(dialog).getByRole("button", { name: "Edit SMA 20" }));
    fireEvent.input(within(dialog).getByLabelText("SMA colour"), { target: { value: "#00ff00" } });
    fireEvent.change(within(dialog).getByLabelText("SMA width"), { target: { value: "3" } });

    expect(saved()).toMatchObject({ indicators: [{ id: "SMA20", styles: { sma: { color: "#00ff00", width: 3 } } }] });
    await waitFor(() => expect(lineColors().at(-1)).toMatchObject({ color: "#00ff00", lineWidth: 3 }));
  });

  it("removes a copy, with its pane", async () => {
    show({ window: "6M", indicators: ["SMA20", "RSI"], paneSizes: { RSI: 0.5 } });
    await loaded();
    const dialog = await openDialog();
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove RSI 14" }));
    expect(saved()).toMatchObject({ indicators: [{ id: "SMA20" }], paneSizes: {} });
  });

  it("calculates an SMA from the RSI's output, picked as its Source, and draws it in the RSI's pane (#209)", async () => {
    show({ window: "6M", indicators: [{ id: "r", indicator: "rsi", params: {}, styles: {} }, { id: "s", indicator: "sma", params: { length: 9 }, styles: {} }] });
    await loaded();
    const dialog = await openDialog();
    fireEvent.click(within(dialog).getByRole("button", { name: "Edit SMA 9" }));
    const source = within(dialog).getByRole("combobox", { name: "Source" });
    // The RSI can be a source; the SMA itself isn't offered.
    expect(within(source).getAllByRole("option").map((o) => o.textContent)).toEqual(["Price", "RSI 14"]);
    fireEvent.change(source, { target: { value: JSON.stringify(["r", "rsi"]) } });
    expect(saved()).toMatchObject({ indicators: [{ id: "r" }, { id: "s", source: { copy: "r", output: "rsi" } }] });
    expect(within(dialog).getAllByText("SMA 9 (RSI 14)").length).toBeGreaterThan(0);
    await waitFor(() =>
      expect(calculations.at(-1)?.indicators[1]).toEqual({ indicator: "sma", params: { length: 9 }, source: { indicator: "rsi", params: { length: 14 }, output: "rsi" } })
    );
    // Drawn in the RSI's pane (1), not over the price.
    await waitFor(() => {
      const smaCall = fake.chart.addSeries.mock.calls.findLast(([, options]) => (options as { color?: string })?.color === "#ffd966");
      expect(smaCall?.[2]).toBe(1);
    });
    expect(fake.state.panes).toHaveLength(2);
  });

  it("asks before removing a copy others are calculated from, and removes them with it (#209)", async () => {
    const copies = [
      { id: "r", indicator: "rsi", params: {}, styles: {} },
      { id: "s", indicator: "sma", params: { length: 9 }, styles: {}, source: { copy: "r", output: "rsi" } },
      { id: "t", indicator: "sma", params: {}, styles: {} },
    ];
    show({ window: "6M", indicators: copies, paneSizes: { r: 0.5 } });
    await loaded();
    const dialog = await openDialog();
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove RSI 14" }));
    const ask = within(dialog).getByRole("alertdialog", { name: "Remove RSI 14?" });
    expect(ask.textContent).toContain("SMA 9 (RSI 14) is calculated from RSI 14");
    expect((saved() as { indicators: unknown[] } | undefined)?.indicators ?? copies).toHaveLength(3);
    fireEvent.click(within(ask).getByRole("button", { name: "Cancel" }));
    expect(within(dialog).queryByRole("alertdialog")).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove RSI 14" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove 2" }));
    expect(saved()).toMatchObject({ indicators: [{ id: "t" }], paneSizes: {} });
  });

  it("gives RSI and MACD each a pane, whose sizes are saved and come back", async () => {
    show({ window: "6M", indicators: ["RSI", "MACD"], paneSizes: { price: 2, RSI: 0.75 } });
    await loaded();
    await waitFor(() => expect(fake.state.panes).toHaveLength(3));
    // The saved sizes are applied: the price pane's, RSI's, and MACD's own default.
    expect(fake.state.panes.map((p) => p.factor)).toEqual([2, 0.75, 1]);

    // A separator dragged: the panes' new shares are saved by pane.
    fake.state.panes[2].factor = 0.4;
    fireEvent.pointerUp(canvas(document.body));
    expect(saved()).toMatchObject({ paneSizes: { price: 2, RSI: 0.75, MACD: 0.4 } });
  });

  it("asks /history for as many warmup bars as its Indicators look back", async () => {
    indicatorServer.lookback = 50;
    show({ window: "6M", indicators: [{ id: "s", indicator: "sma", params: { length: 50 }, styles: {} }] });
    await loaded();
    expect(historyCalls()[0]).toBe("/api/history/AAPL?range=6M&warmup=50");
    const lookbackCall = fetchMock.mock.calls.find(([url]) => url === "/api/indicators/lookback");
    expect(JSON.parse(String((lookbackCall![1] as RequestInit).body))).toEqual({ indicators: [{ indicator: "sma", params: { length: 50 } }] });
  });

  it("draws Ichimoku's spans and cloud ahead of the last bar, and SAR as dots (#163)", async () => {
    indicatorServer.cloudOn = true;
    show({
      window: "6M",
      indicators: [
        { id: "ich", indicator: "ichimoku", params: {}, styles: {} },
        { id: "sar", indicator: "psar", params: {}, styles: {} },
      ],
    });
    await loaded();
    const seriesWith = (color: string) => {
      const i = fake.chart.addSeries.mock.calls.findLastIndex(([, options]) => (options as { color?: string })?.color === color);
      return fake.chart.addSeries.mock.results[i].value as { setData: ReturnType<typeof vi.fn>; attachPrimitive: ReturnType<typeof vi.fn> };
    };
    const lastBar = served[served.length - 1].time;
    await waitFor(() => expect(seriesWith("#a5d6a7").setData.mock.calls.at(-1)?.[0]?.length).toBeGreaterThan(0));
    const spanA = seriesWith("#a5d6a7").setData.mock.calls.at(-1)![0] as Array<{ time: number; value?: number }>;
    // The window's 50 bars, then CLOUD_AHEAD more a day apart, past the last bar.
    expect(spanA).toHaveLength(50 + CLOUD_AHEAD);
    expect(spanA.slice(-CLOUD_AHEAD)).toEqual([1, 2, 3].map((d, i) => ({ time: lastBar + d * DAY, value: 20 + i })));

    // The cloud is shaded between the two spans, on span A's line, ahead of the last bar too.
    const layer = seriesWith("#a5d6a7").attachPrimitive.mock.calls[0][0] as {
      data: { times: number[]; from: Map<number, number>; to: Map<number, number> };
    };
    await waitFor(() => expect(layer.data.times).toHaveLength(50 + CLOUD_AHEAD));
    expect(layer.data.to.get(lastBar + 3 * DAY)).toBe(27);

    // SAR: a marker at each value, no line.
    const sarOptions = fake.chart.addSeries.mock.calls.findLast(([, o]) => (o as { color?: string })?.color === "#2962ff")![1];
    expect(sarOptions).toMatchObject({ lineVisible: false, pointMarkersVisible: true });

    // The cloud's colours can be changed in the dialog, and are saved.
    const dialog = await openDialog();
    fireEvent.click(within(dialog).getByRole("button", { name: "Edit Ichimoku 4" }));
    fireEvent.input(within(dialog).getByLabelText("Cloud colour where it is below"), { target: { value: "#000000" } });
    expect(saved()).toMatchObject({ indicators: [{ id: "ich", styles: { cloud: { negativeColor: "#000000" } } }, { id: "sar" }] });
  });

  it("lists the example plugin's Indicator while the plugin is on, and not once it is switched off", async () => {
    indicatorServer.pluginOn = true;
    show({ window: "6M" });
    await loaded();
    let dialog = await openDialog();
    fireEvent.click(await within(dialog).findByRole("button", { name: "Add Momentum (example)" }));
    expect(saved()).toMatchObject({ indicators: [{ id: "SMA20" }, { id: "example-momentum-1", indicator: "example:momentum" }] });
    // In a pane of its own, in the legend.
    await waitFor(() => expect(fake.state.panes).toHaveLength(2));
    const legend = () => document.querySelector(".chart-legend")?.textContent ?? "";
    await waitFor(() => expect(legend()).toContain("MOM 10"));

    indicatorServer.pluginOn = false;
    await act(() => client.invalidateQueries({ queryKey: ["indicators"] }));
    dialog = screen.getByRole("dialog", { name: "Indicators" });
    await waitFor(() => expect(within(dialog).queryByRole("button", { name: "Add Momentum (example)" })).toBeNull());
    // Its copy is kept, but not drawn: the legend has only SMA 20.
    expect(within(dialog).getByText(/example:momentum \(not available\)/)).toBeTruthy();
    expect(legend()).not.toContain("MOM 10");
    expect(legend()).toContain("SMA 20");
  });

  it("saves the chart's Indicators as a template, with their settings and panes (#208)", async () => {
    show({ window: "6M", indicators: ["SMA20", "RSI"], paneSizes: { price: 2, RSI: 0.75, gone: 3 } });
    await loaded();
    const dialog = await openDialog();
    await within(dialog).findByText(/No templates yet/);
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Template name" }), { target: { value: " Trend " } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(within(dialog).getByRole("status").textContent).toBe('Saved "Trend".'));
    expect(templateServer.sent).toEqual([
      {
        method: "POST",
        url: "/api/indicator-templates",
        body: {
          name: "Trend",
          indicators: [
            { id: "SMA20", indicator: "sma", params: { length: 20 }, styles: {} },
            { id: "RSI", indicator: "rsi", params: { length: 14 }, styles: {} },
          ],
          paneSizes: { price: 2, RSI: 0.75 },
        },
      },
    ]);
    // Listed; saving under its name again, whatever the case, updates it.
    await within(dialog).findByRole("button", { name: "Replace this chart's Indicators with Trend" });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Template name" }), { target: { value: "trend" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Update" }));
    await waitFor(() => expect(templateServer.sent.at(-1)).toMatchObject({ method: "PATCH", url: "/api/indicator-templates/1" }));
    expect(templateServer.sent.at(-1)?.body).toMatchObject({ name: "trend", paneSizes: { price: 2, RSI: 0.75 } });

    fireEvent.click(within(dialog).getByRole("button", { name: "Delete the template Trend" }));
    await within(dialog).findByText(/No templates yet/);
  });

  it("applies a template, replacing the chart's Indicators or adding to them, and says what it left out (#208)", async () => {
    templateServer.templates = [
      {
        id: 7,
        name: "Momentum",
        createdAt: "",
        updatedAt: "",
        indicators: [
          { id: "RSI", indicator: "rsi", params: { length: 7 }, styles: {} },
          { id: "mom", indicator: "example:momentum", params: {}, styles: {} },
          { id: "s20", indicator: "sma", params: {}, styles: { sma: { color: "#000000" } } },
        ],
        paneSizes: { price: 3, RSI: 0.5, mom: 0.6 },
        unavailable: [{ id: "mom", indicator: "example:momentum", name: "Momentum (example)", reason: "the example Plugin is switched off" }],
      },
    ];
    show({ window: "6M", indicators: ["SMA20", "RSI"], paneSizes: { price: 2, RSI: 0.75 } });
    await loaded();
    const dialog = await openDialog();

    fireEvent.click(await within(dialog).findByRole("button", { name: "Add Momentum to this chart's Indicators" }));
    expect(saved()).toMatchObject({
      indicators: [{ id: "SMA20" }, { id: "RSI", params: { length: 14 } }, { id: "rsi-1", indicator: "rsi", params: { length: 7 } }],
      paneSizes: { price: 2, RSI: 0.75, "rsi-1": 0.5 },
    });
    expect(within(dialog).getByRole("status").textContent).toBe(
      'Applied "Momentum". Left out: Momentum (example) (the example Plugin is switched off). Already on the chart: SMA 20.'
    );
    await waitFor(() => expect(fake.state.panes.map((p) => p.factor)).toEqual([2, 0.75, 0.5]));

    fireEvent.click(within(dialog).getByRole("button", { name: "Replace this chart's Indicators with Momentum" }));
    expect((saved() as { indicators: unknown[] }).indicators).toEqual([
      { id: "RSI", indicator: "rsi", params: { length: 7 }, styles: {} },
      { id: "s20", indicator: "sma", params: {}, styles: { sma: { color: "#000000" } } },
    ]);
    expect(saved()).toMatchObject({ paneSizes: { price: 3, RSI: 0.5 } });
    expect(within(dialog).getByRole("status").textContent).toBe('Applied "Momentum". Left out: Momentum (example) (the example Plugin is switched off).');
  });

  it("draws the server's values in the legend, and has them calculated again as the price ticks", async () => {
    const view = show({ window: "1D" });
    await loaded();
    await waitFor(() => expect(screen.getByText("SMA 20")).toBeTruthy());
    // The fake server's SMA 20 is each close plus 20: the last bar's close is 11.
    await waitFor(() => expect(screen.getByText("SMA 20").parentElement?.textContent).toContain("31.00"));
    const before = calculations.length;

    // The next quote moves the last bar; the chart renders again with it.
    live.price = 12.5;
    view.rerender(
      <QueryClientProvider client={client}>
        <Harness />
      </QueryClientProvider>
    );
    await waitFor(() => expect(calculations.length).toBeGreaterThan(before));
    // The last bar posted is the one the live quote moved.
    await waitFor(() => expect(calculations.at(-1)?.bars.at(-1)?.[4]).toBe(12.5));
  });
});

describe("ChartWidget Chart Overlays (#164)", () => {
  // The window's drawn bars are served[200] on: bar n of them is at x = 10 + 20n, and a marker's
  // row is up from the price pane's 400px bottom (chartOverlays.ts).
  const xOf = (servedIndex: number) => 10 + (servedIndex - 200) * 20;
  const ROW = [0, 1, 2].map((row) => 400 - 4 - 7 - row * 17);
  const pointAt = (container: HTMLElement, servedIndex: number, row = 0) => {
    fireEvent.pointerMove(canvas(container), { clientX: xOf(servedIndex), clientY: ROW[row], pointerType: "mouse", buttons: 0 });
  };
  const tip = () => screen.queryByRole("tooltip");
  const openMenu = () => {
    fireEvent.click(screen.getByRole("button", { name: /^Overlays/ }));
    return screen.getByRole("menu", { name: "Chart Overlays" });
  };

  it("marks earnings by default at their bar, and shows the details on hover", async () => {
    overlayServer.events.earnings = [{ date: dayOf(210), title: "Earnings for the quarter ending Sep 2026", details: ["EPS 1.52 vs 1.50 forecast"] }];
    const { container } = show();
    await loaded();
    await waitFor(() => {
      pointAt(container, 210);
      expect(tip()).toBeTruthy();
    });
    expect(tip()?.textContent).toContain("Earnings for the quarter ending Sep 2026");
    expect(tip()?.textContent).toContain("EPS 1.52 vs 1.50 forecast");
    expect(tip()?.textContent).toContain(dayOf(210));

    // Off the marker, its details go.
    pointAt(container, 215);
    expect(tip()).toBeNull();
  });

  it("shows a marker's details on a tap until the next tap elsewhere", async () => {
    overlayServer.events.earnings = [{ date: dayOf(230), title: "Earnings", details: [] }];
    const { container } = show();
    await loaded();
    const tapAt = (servedIndex: number) => fireEvent.click(canvas(container), { clientX: xOf(servedIndex), clientY: ROW[0] });
    await waitFor(() => {
      tapAt(230);
      expect(tip()).toBeTruthy();
    });
    // A pointer passing elsewhere leaves a tapped marker's details up.
    pointAt(container, 240);
    expect(tip()).toBeTruthy();
    tapAt(240);
    expect(tip()).toBeNull();
  });

  it("turns insider and Congress trades on from the Overlays menu, saved with the widget, each on its own row", async () => {
    overlayServer.events.insider = [{ date: dayOf(220), title: "Jane Doe (CFO)", details: ["Open market sale"], color: "#ff3d3d" }];
    overlayServer.events.congress = [{ date: dayOf(220), title: "Sen. A. Member (Senate)", details: ["Bought $1,001 - $15,000"] }];
    const { container } = show();
    await loaded();
    const menu = openMenu();
    expect(within(menu).getAllByRole("menuitemcheckbox").map((i) => [i.textContent, i.getAttribute("aria-checked")])).toEqual([
      ["EEarnings", "true"],
      ["IInsider trades", "false"],
      ["CCongress trades", "false"],
    ]);
    fireEvent.click(within(menu).getByRole("menuitemcheckbox", { name: /Insider trades/ }));
    fireEvent.click(within(menu).getByRole("menuitemcheckbox", { name: /Congress trades/ }));
    expect(saved()).toMatchObject({ overlays: ["earnings", "insider", "congress"] });

    // A row each, in the order they were turned on, up from earnings', empty here.
    await waitFor(() => {
      pointAt(container, 220, 2);
      expect(tip()?.textContent).toContain("Sen. A. Member (Senate)");
    });
    pointAt(container, 220, 1);
    expect(tip()?.textContent).toContain("Jane Doe (CFO)");
    pointAt(container, 220, 0);
    expect(tip()).toBeNull();

    fireEvent.click(within(menu).getByRole("menuitemcheckbox", { name: /Insider trades/ }));
    expect(saved()).toMatchObject({ overlays: ["earnings", "congress"] });
  });

  it("comes back after a reload with the saved Chart Overlays", async () => {
    show({ overlays: ["congress"] });
    await loaded();
    const menu = openMenu();
    await waitFor(() => expect(within(menu).getByRole("menuitemcheckbox", { name: /Congress trades/ }).getAttribute("aria-checked")).toBe("true"));
    expect(within(menu).getByRole("menuitemcheckbox", { name: /Earnings/ }).getAttribute("aria-checked")).toBe("false");
    expect(screen.getByRole("button", { name: /^Overlays 1/ })).toBeTruthy();
  });

  it("lists and marks the example plugin's Chart Overlay while the plugin is on, and neither once it is switched off", async () => {
    overlayServer.pluginOn = true;
    overlayServer.events["example:proverbs"] = [{ date: dayOf(225), title: "A crowd proverb", details: ["Buy the rumour, sell the news."] }];
    const { container } = show();
    await loaded();
    let menu = openMenu();
    fireEvent.click(await within(menu).findByRole("menuitemcheckbox", { name: /Proverbs \(example\)/ }));
    expect(saved()).toMatchObject({ overlays: ["earnings", "example:proverbs"] });
    // The proverbs are on the second row, over earnings', empty here.
    await waitFor(() => {
      pointAt(container, 225, 1);
      expect(tip()?.textContent).toContain("Buy the rumour, sell the news.");
    });

    overlayServer.pluginOn = false;
    await act(() => client.invalidateQueries({ queryKey: ["chart-overlays"] }));
    menu = screen.getByRole("menu", { name: "Chart Overlays" });
    await waitFor(() => expect(within(menu).queryByRole("menuitemcheckbox", { name: /Proverbs/ })).toBeNull());
    pointAt(container, 225, 1);
    pointAt(container, 225, 0);
    expect(tip()).toBeNull();
    // It stays turned on for this chart, so it comes back with the plugin.
    expect(saved()).toMatchObject({ overlays: ["earnings", "example:proverbs"] });
  });

  it("marks nothing and says nothing is wrong for a symbol with no events", async () => {
    const { container } = show({ overlays: ["earnings", "insider", "congress"] });
    await loaded();
    const menu = openMenu();
    await waitFor(() => expect(within(menu).getAllByRole("menuitemcheckbox")).toHaveLength(3));
    for (const i of [200, 210, 249]) for (const row of [0, 1, 2]) pointAt(container, i, row);
    expect(tip()).toBeNull();
    expect(within(menu).queryByText("unavailable")).toBeNull();
  });

  it("says so beside an overlay whose events couldn't be had", async () => {
    overlayServer.failing.add("insider");
    show({ overlays: ["insider"] });
    await loaded();
    const menu = openMenu();
    await waitFor(() => expect(within(menu).getByText("unavailable").getAttribute("title")).toBe("SEC EDGAR is down"));
  });
});

describe("ChartWidget Options Levels (#192)", () => {
  const openMenu = () => {
    fireEvent.click(screen.getByRole("button", { name: /^Overlays/ }));
    return screen.getByRole("menu", { name: "Chart Overlays" });
  };
  /** The levels layer on the price series, and what it draws now. */
  const levelsLayer = () => {
    const layers = fake.chart.addSeries.mock.results.flatMap((r) =>
      (r.value as { attachPrimitive: ReturnType<typeof vi.fn> }).attachPrimitive.mock.calls.map(([p]) => p).filter((p) => p instanceof LevelsLayer)
    );
    return layers.at(-1) as LevelsLayer | undefined;
  };

  it("is listed off by default, and once on draws max pain and the implied move about the last close, labelled with its source", async () => {
    overlayServer.levelsOn = true;
    show();
    await loaded();
    const menu = openMenu();
    const item = await within(menu).findByRole("menuitemcheckbox", { name: /Options Levels/ });
    expect(item.getAttribute("aria-checked")).toBe("false");
    expect(levelsCalls()).toEqual([]);

    fireEvent.click(item);
    expect(saved()).toMatchObject({ overlays: ["earnings", "options-levels"] });
    await waitFor(() => expect(levelsLayer()?.drawn().lines).toHaveLength(1));
    expect(levelsCalls()).toEqual(["/api/chart-overlays/options-levels/levels?symbol=AAPL"]);
    // The last drawn bar closes at 11.
    expect(levelsLayer()?.drawn()).toEqual({
      lines: [{ overlay: "options-levels", price: 10, title: "Max pain 10", color: "#e040fb" }],
      bands: [{ overlay: "options-levels", from: 10.5, to: 11.5, title: "Implied move ±0.50 (11 straddle)", color: "#26c6da" }],
      histograms: [
        {
          overlay: "options-levels",
          title: "Open interest 2099-01-16",
          series: [
            { name: "Calls", color: "#ffb020" },
            { name: "Puts", color: "#9da3ab" },
          ],
          rows: [
            { price: 10, values: [120, 300] },
            { price: 11, values: [80, null] },
          ],
        },
      ],
      history: [{ overlay: "options-levels", color: "#e040fb", points: [{ date: new Date(bar(248).time * 1000).toISOString().slice(0, 10), price: 9.5 }] }],
    });
    // Its past day is a step across that day's bar, the second-last of the 50 drawn (past the warmup).
    expect(levelsLayer()?.drawnSteps()).toEqual([{ color: "#e040fb", runs: [[{ from: 47.5, to: 48.5, price: 9.5 }]] }]);
    const legend = screen.getByTestId("chart-legend-levels");
    expect(legend.textContent).toContain("Open interest 2099-01-16CallsPuts");
    expect(legend.textContent).toContain("2099-01-16");
    expect(legend.textContent).toContain("Max pain 10");
    expect(legend.textContent).toContain("from Nasdaq DELAYED");
    expect(legend.textContent).toContain("open interest isn't known");
  });

  it("switches each part on and off, and picks the expiry, saved with the widget", async () => {
    overlayServer.levelsOn = true;
    show({ overlays: ["options-levels"] });
    await loaded();
    await waitFor(() => expect(levelsLayer()?.drawn().bands).toHaveLength(1));
    const menu = openMenu();
    fireEvent.click(within(menu).getByRole("menuitemcheckbox", { name: "Max pain" }));
    expect(saved()).toMatchObject({ overlaySettings: { "options-levels": { off: ["max-pain"] } } });
    await waitFor(() => expect(levelsLayer()?.drawn().lines).toEqual([]));
    expect(levelsLayer()?.drawnSteps()).toEqual([]);
    expect(levelsLayer()?.drawn().bands).toHaveLength(1);
    expect(screen.getByTestId("chart-legend-levels").textContent).not.toContain("Max pain");
    fireEvent.click(within(menu).getByRole("menuitemcheckbox", { name: "Open interest" }));
    expect(saved()).toMatchObject({ overlaySettings: { "options-levels": { off: ["max-pain", "open-interest"] } } });
    await waitFor(() => expect(levelsLayer()?.drawn().histograms).toEqual([]));
    fireEvent.click(within(menu).getByRole("menuitemcheckbox", { name: "Open interest" }));
    await waitFor(() => expect(levelsLayer()?.drawn().histograms).toHaveLength(1));

    const select = within(menu).getByRole("combobox", { name: "Options Levels expiry" }) as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual(["Nearest (2099-01-16)", "2099-01-16", "2099-02-20"]);
    fireEvent.change(select, { target: { value: "2099-02-20" } });
    expect(saved()).toMatchObject({ overlaySettings: { "options-levels": { choice: "2099-02-20", off: ["max-pain"] } } });
    await waitFor(() => expect(levelsLayer()?.drawn().bands[0]).toMatchObject({ from: 9, to: 13 }));
    expect(levelsCalls().at(-1)).toBe("/api/chart-overlays/options-levels/levels?symbol=AAPL&choice=2099-02-20");
    expect(screen.getByTestId("chart-legend-levels").textContent).toContain("from tastytrade REAL-TIME");

    fireEvent.click(within(menu).getByRole("menuitemcheckbox", { name: "Max pain" }));
    await waitFor(() => expect(levelsLayer()?.drawn().lines).toHaveLength(1));
  });

  it("comes back after a reload with the saved expiry and parts", async () => {
    overlayServer.levelsOn = true;
    show({ overlays: ["options-levels"], overlaySettings: { "options-levels": { choice: "2099-02-20", off: ["implied-move"] } } });
    await loaded();
    await waitFor(() => expect(levelsLayer()?.drawn().lines).toHaveLength(1));
    expect(levelsLayer()?.drawn().bands).toEqual([]);
    expect(levelsCalls()).toEqual(["/api/chart-overlays/options-levels/levels?symbol=AAPL&choice=2099-02-20"]);
    const menu = openMenu();
    expect(within(menu).getByRole("menuitemcheckbox", { name: "Implied move" }).getAttribute("aria-checked")).toBe("false");
    expect((within(menu).getByRole("combobox", { name: "Options Levels expiry" }) as HTMLSelectElement).value).toBe("2099-02-20");
  });
});
