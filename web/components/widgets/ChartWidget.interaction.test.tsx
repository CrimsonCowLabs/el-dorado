// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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

vi.mock("../../lib/useLivePrice", () => ({
  useLivePrice: () => ({ data: undefined, error: null, dataUpdatedAt: 0 }),
}));

const DAY = 86_400;
const START = 1_700_006_400; // a UTC midnight
const bar = (i: number) => ({ time: START + i * DAY, open: 10, high: 12, low: 9, close: 11, volume: 100 });
/** 200 warmup bars then a 50-bar window, as /history serves a daily window with warmup. */
const served = Array.from({ length: 250 }, (_, i) => bar(i));
const windowStart = served[200].time;

let olderAnswer: (before: number, bars: number) => ReturnType<typeof bar>[];
const fetchMock = vi.fn(async (url: string) => {
  if (url.startsWith("/api/search")) return new Response("[]");
  if (url.startsWith("/api/drawings")) return new Response(JSON.stringify({ drawings: [] }));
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

function show(state?: Record<string, unknown>, linked = true) {
  const widget: WidgetInstance = { id: "w-chart", type: "chart", linked, symbol: linked ? undefined : "MSFT", ...(state && { state }) };
  useTerminal.setState({ widgets: [widget], activeSymbol: "AAPL", maximizedWidget: null });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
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
    expect(screen.getByRole("menuitemcheckbox", { name: "RSI" }).getAttribute("aria-checked")).toBe("true");
    // RSI has its own pane.
    expect(fake.state.panes).toHaveLength(2);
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
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "MACD" }));

    expect(saved()).toMatchObject({ chartType: "area", indicators: ["SMA20", "MACD"] });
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
