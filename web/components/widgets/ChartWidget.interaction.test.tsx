// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useTerminal, type WidgetInstance } from "../../store/terminal";
import { OLDER_PAGE_BARS, rangeOf } from "../../lib/chartSeries";
import ChartWidget from "./ChartWidget";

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
    panes: [] as Array<{ factor: number; setStretchFactor(f: number): void; getStretchFactor(): number }>,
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
      { key: "fast", label: "Fast length", type: "integer", default: 12 },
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

let olderAnswer: (before: number, bars: number) => ReturnType<typeof bar>[];
const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  if (url.startsWith("/api/search")) return new Response("[]");
  if (url.startsWith("/api/drawings")) return new Response(JSON.stringify({ drawings: [] }));
  if (url === "/api/indicators") {
    return new Response(
      JSON.stringify({
        indicators: [...CORE_INFOS, ...(indicatorServer.pluginOn ? [MOMENTUM_INFO] : []), ...(indicatorServer.cloudOn ? CLOUD_INFOS : [])],
      })
    );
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
  indicatorServer.lookback = 200;
  calculations.length = 0;
  live.price = undefined;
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
