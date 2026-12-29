// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { BarSeries, CandlestickSeries, LineSeries } from "lightweight-charts";
import { OLDER_PAGE_BARS } from "../../lib/chartSeries";
import { useTerminal, type WidgetInstance } from "../../store/terminal";
import ChartWidget from "./ChartWidget";

// #168: symbols compared on a chart, each a percent-change line from the first bar in view.
// lightweight-charts is a fake that keeps each series' type, options and data, and the visible
// logical range; as the real one does, any change to the range is told to its handler.

type FakeSeries = {
  type: unknown;
  options: Record<string, unknown>;
  data: Array<{ time: number; value?: number }>;
  removed: boolean;
  formats: unknown[];
};
const fake = vi.hoisted(() => {
  type Range = { from: number; to: number } | null;
  const state = {
    range: null as Range,
    onRange: null as ((r: Range) => void) | null,
    series: [] as FakeSeries[],
  };
  const pane = { getHeight: () => 400, setStretchFactor: () => {}, getStretchFactor: () => 1 };
  const chart = {
    addSeries: (type: unknown, options: Record<string, unknown> = {}) => {
      const s: FakeSeries = { type, options: { ...options }, data: [], removed: false, formats: [] };
      state.series.push(s);
      return {
        _fake: s,
        setData: (data: FakeSeries["data"]) => {
          s.data = data;
        },
        update: () => {},
        applyOptions: (o: Record<string, unknown>) => {
          Object.assign(s.options, o);
          if ("priceFormat" in o) s.formats.push(o.priceFormat);
        },
        priceScale: () => ({ applyOptions: () => {} }),
        attachPrimitive: () => {},
        detachPrimitive: () => {},
        createPriceLine: () => ({}),
        removePriceLine: () => {},
        coordinateToPrice: () => 100,
        priceToCoordinate: () => 100,
      };
    },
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
vi.mock("../../lib/useLivePrice", () => ({
  useLivePrice: () => ({ data: undefined, error: null, dataUpdatedAt: 0 }),
}));

const DAY = 86_400;
const START = 1_700_006_400; // a UTC midnight
const day = (k: number) => START + k * DAY;
const candle = (time: number, close: number) => ({ time, open: close, high: close + 1, low: close - 1, close, volume: 1 });
/** AAPL: 50 daily bars, days 0 to 49, closing at 100 + the day. */
const aapl = Array.from({ length: 50 }, (_, k) => candle(day(k), 100 + k));
/** SPY: the same days, closing at 300 + 2 × the day. */
const spy = Array.from({ length: 50 }, (_, k) => candle(day(k), 300 + 2 * k));

const fetchMock = vi.fn(async (url: string) => {
  if (url.startsWith("/api/search")) return new Response("[]");
  if (url.startsWith("/api/drawings")) return new Response(JSON.stringify({ drawings: [] }));
  if (url.startsWith("/api/alerts")) return new Response(JSON.stringify({ alerts: [], allHours: false }));
  if (url === "/api/indicators") return new Response(JSON.stringify({ indicators: [] }));
  if (url === "/api/chart-overlays") return new Response(JSON.stringify({ overlays: [] }));
  const u = new URL(url, "http://x");
  const bars = u.pathname.endsWith("/SPY") ? spy : aapl;
  const before = u.searchParams.get("before");
  if (before !== null) {
    // Ten older days, then history runs out.
    const page = Array.from({ length: 10 }, (_, i) => candle(Number(before) - (10 - i) * DAY, bars[0].close - 10 + i));
    return new Response(JSON.stringify(page));
  }
  return new Response(JSON.stringify(bars), { headers: { "x-window-start": String(bars[0].time) } });
});
const historyCalls = () => fetchMock.mock.calls.map(([url]) => url as string).filter((u) => u.startsWith("/api/history"));

const live = () => fake.state.series.filter((s) => !s.removed);
const priceSeries = () => live().find((s) => s.type === CandlestickSeries)!;
const lineOf = (symbol: string) => live().find((s) => s.type === LineSeries && s.options.title === symbol);
const valueAt = (s: FakeSeries | undefined, time: number) => s?.data.find((p) => p.time === time)?.value;
/** The label the price scale gives a price: the price series' formatter, or its plain price. */
const scaleLabel = (price: number) => {
  const format = priceSeries().options.priceFormat as { type: string; formatter?: (p: number) => string } | undefined;
  return format?.type === "custom" && format.formatter ? format.formatter(price) : String(price);
};
const savedState = () => useTerminal.getState().widgets[0]?.state ?? {};

function show(state: Record<string, unknown>) {
  const widget: WidgetInstance = { id: "w1", type: "chart", symbol: "AAPL", state: { window: "6M", interval: "1D", indicators: [], overlays: [], ...state } };
  useTerminal.setState({ widgets: [widget], activeSymbol: "AAPL", maximizedWidget: null, linkGroups: {} });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function Live() {
    const w = useTerminal((s) => s.widgets[0]);
    return <ChartWidget widget={w} />;
  }
  return render(
    <QueryClientProvider client={client}>
      <Live />
    </QueryClientProvider>
  );
}
/** The view scrolled to bars `from` to `to` (logical indexes), as a drag would. */
const scrollTo = (from: number, to: number, byUser = false) => {
  if (byUser) fireEvent.pointerDown(document.querySelector(".chart-canvas")!);
  act(() => fake.chart.timeScale().setVisibleLogicalRange({ from, to }));
};

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fake.state.range = null;
  fake.state.onRange = null;
  fake.state.series.length = 0;
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("a compared symbol", () => {
  it("draws SPY on an AAPL chart as percent change from the same first bar in view, which moves as the view scrolls", async () => {
    show({ compare: ["SPY"] });
    await waitFor(() => expect(valueAt(lineOf("SPY"), day(49))).toBeDefined());

    scrollTo(10, 40);
    // Both are 0% at day 10: SPY's line meets AAPL's close there (110), and the scale reads 0%.
    expect(valueAt(lineOf("SPY"), day(10))).toBeCloseTo(110);
    expect(scaleLabel(110)).toBe("0.00%");
    // SPY is up 20/320 by day 20 (340 from 320), drawn at AAPL's 110 up as much.
    expect(valueAt(lineOf("SPY"), day(20))).toBeCloseTo(110 * (340 / 320));
    expect(scaleLabel(121)).toBe("+10.00%");
    // Its row in the legend: SPY's change by the last bar, 398 from 320; and AAPL's own, 149 from 110.
    expect(screen.getByText("SPY", { selector: ".chart-legend-symbol" })).toBeTruthy();
    await waitFor(() => expect(screen.getByText("+24.37%")).toBeTruthy());
    expect(screen.getByText("+35.45%", { selector: ".chart-legend-percent" })).toBeTruthy();

    // Scrolled on, the first bar in view is day 20's, and both start there.
    scrollTo(20, 45);
    expect(valueAt(lineOf("SPY"), day(20))).toBeCloseTo(120);
    expect(scaleLabel(120)).toBe("0.00%");
    expect(scaleLabel(108)).toBe("\u221210.00%");
    await waitFor(() => expect(screen.getByText("+24.17%", { selector: ".chart-legend-percent" })).toBeTruthy());
    expect(screen.getByText("+17.06%")).toBeTruthy();
  });

  it("is added from the top bar and saved with the widget, and removing the last one gives the price scale back", async () => {
    show({});
    await waitFor(() => expect(priceSeries()).toBeTruthy());
    expect(scaleLabel(110)).toBe("110");

    fireEvent.click(screen.getByRole("button", { name: "+ Compare" }));
    fireEvent.change(screen.getByLabelText("Compare symbol"), { target: { value: "spy" } });
    fireEvent.keyDown(screen.getByLabelText("Compare symbol"), { key: "Enter" });

    expect(savedState().compare).toEqual(["SPY"]);
    await waitFor(() => expect(valueAt(lineOf("SPY"), day(49))).toBeDefined());
    expect(historyCalls()).toContain("/api/history/SPY?range=6M");
    expect(scaleLabel(110)).toMatch(/%$/);

    fireEvent.click(screen.getByRole("button", { name: "Stop comparing SPY" }));
    await waitFor(() => expect(lineOf("SPY")).toBeUndefined());
    expect(savedState().compare).toEqual([]);
    expect(priceSeries().options.priceFormat).toEqual({ type: "price", precision: 2, minMove: 0.01 });
    expect(scaleLabel(110)).toBe("110");
    expect(screen.queryByText(/%$/, { selector: ".chart-legend *" })).toBeNull();
  });

  it("stays in percent, drawn over the price, when the chart type changes", async () => {
    show({ compare: ["SPY"] });
    await waitFor(() => expect(valueAt(lineOf("SPY"), day(49))).toBeDefined());
    scrollTo(10, 40, true);

    fireEvent.change(screen.getByLabelText("Chart type"), { target: { value: "bars" } });
    await waitFor(() => expect(priceSeries()).toBeUndefined());
    const bars = live().find((s) => s.type === BarSeries)!;
    const format = bars.options.priceFormat as { type: string; formatter: (p: number) => string };
    expect(format.formatter(121)).toBe("+10.00%");
    // The line is added again after the new price series, with its values.
    expect(live().indexOf(lineOf("SPY")!)).toBeGreaterThan(live().indexOf(bars));
    expect(valueAt(lineOf("SPY"), day(10))).toBeCloseTo(110);
  });

  it("doesn't compare the chart's own symbol with itself", async () => {
    show({ compare: ["AAPL", "SPY"] });
    await waitFor(() => expect(lineOf("SPY")).toBeTruthy());
    expect(lineOf("AAPL")).toBeUndefined();

    fireEvent.click(screen.getByRole("button", { name: "+ Compare" }));
    fireEvent.change(screen.getByLabelText("Compare symbol"), { target: { value: "AAPL" } });
    fireEvent.keyDown(screen.getByLabelText("Compare symbol"), { key: "Enter" });
    expect(savedState().compare).toEqual(["AAPL", "SPY"]);
  });

  it("loads its older bars too as the chart scrolls back", async () => {
    show({ compare: ["SPY"] });
    await waitFor(() => expect(valueAt(lineOf("SPY"), day(49))).toBeDefined());

    scrollTo(2, 30, true);
    await waitFor(() => expect(historyCalls()).toContain(`/api/history/AAPL?range=6M&before=${day(0)}&bars=${OLDER_PAGE_BARS}`));
    await waitFor(() => expect(historyCalls()).toContain(`/api/history/SPY?range=6M&before=${day(0)}&bars=${OLDER_PAGE_BARS}`));
    // AAPL's ten older days are drawn, and SPY has a value at each.
    await waitFor(() => expect(valueAt(lineOf("SPY"), day(-10))).toBeDefined());
  });
});
