// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { LinkGroups } from "../../lib/linkGroups";
import { useTerminal, type WidgetInstance } from "../../store/terminal";
import ChartWidget from "./ChartWidget";

// #167: chart widgets in a link group share the symbol, and as the group says their Bar Interval,
// crosshair and time scroll. lightweight-charts is a fake with one instance per chart, each keeping
// its visible logical range and crosshair and handing back its handlers. As the real one does, a
// crosshair put on a chart by code fires its own crosshair handler, with no source event.

type Range = { from: number; to: number };
type Crosshair = { time?: number; sourceEvent?: unknown };
type FakeChart = {
  widget: string;
  range: Range | null;
  setRanges: Range[];
  onRange: ((r: Range | null) => void) | null;
  onCrosshair: ((p: Crosshair) => void) | null;
  crosshairs: Array<{ price: number; time: number }>;
  cleared: number;
};
const fake = vi.hoisted(() => {
  const charts: FakeChart[] = [];
  const series = () => ({
    setData: vi.fn(),
    update: vi.fn(),
    priceScale: () => ({ applyOptions: vi.fn() }),
    attachPrimitive: vi.fn(),
    detachPrimitive: vi.fn(),
    createPriceLine: vi.fn(() => ({})),
    removePriceLine: vi.fn(),
    coordinateToPrice: () => 100,
    priceToCoordinate: () => 100,
  });
  const pane = { getHeight: () => 400, setStretchFactor: vi.fn(), getStretchFactor: () => 1 };
  function createChart(el: HTMLElement) {
    const c: FakeChart = {
      widget: el.closest("[data-testid]")?.getAttribute("data-testid") ?? "",
      range: null,
      setRanges: [],
      onRange: null,
      onCrosshair: null,
      crosshairs: [],
      cleared: 0,
    };
    charts.push(c);
    return {
      addSeries: () => series(),
      removeSeries: vi.fn(),
      timeScale: () => ({
        getVisibleLogicalRange: () => c.range,
        setVisibleLogicalRange: (r: Range) => {
          c.range = r;
          c.setRanges.push(r);
          c.onRange?.(r);
        },
        subscribeVisibleLogicalRangeChange: (h: (r: Range | null) => void) => {
          c.onRange = h;
        },
        logicalToCoordinate: (l: number) => 10 + l * 20,
        width: () => 2000,
      }),
      subscribeCrosshairMove: (h: (p: Crosshair) => void) => {
        c.onCrosshair = h;
      },
      setCrosshairPosition: (price: number, time: number) => {
        c.crosshairs.push({ price, time });
        c.onCrosshair?.({ time });
      },
      clearCrosshairPosition: () => {
        c.cleared++;
        c.onCrosshair?.({});
      },
      applyOptions: vi.fn(),
      panes: () => [pane],
      remove: vi.fn(),
    };
  }
  return { charts, createChart };
});

vi.mock("lightweight-charts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("lightweight-charts")>()),
  createChart: (el: HTMLElement) => fake.createChart(el),
}));
vi.mock("../../lib/useLivePrice", () => ({
  useLivePrice: () => ({ data: undefined, error: null, dataUpdatedAt: 0 }),
}));

const HOUR = 3_600;
const DAY = 86_400;
const START = 1_700_006_400; // a UTC midnight
const day = (k: number) => START + k * DAY;
const candle = (time: number, close: number) => ({ time, open: close, high: close + 1, low: close - 1, close, volume: 1 });
/** 50 daily bars, days 0 to 49, closing at 100 + the day. */
const daily = Array.from({ length: 50 }, (_, k) => candle(day(k), 100 + k));
/** Days 20 to 49's 1h bars, seven a day from 14:30 UTC, closing at 1000 + the bar. */
const hourly = Array.from({ length: 30 * 7 }, (_, i) => candle(day(20 + Math.floor(i / 7)) + 14.5 * HOUR + (i % 7) * HOUR, 1000 + i));
/** One day's 5m bars, day 49's. */
const fiveMin = Array.from({ length: 78 }, (_, i) => candle(day(49) + 14.5 * HOUR + i * 300, 2000 + i));

const fetchMock = vi.fn(async (url: string) => {
  if (url.startsWith("/api/search")) return new Response("[]");
  if (url.startsWith("/api/drawings")) return new Response(JSON.stringify({ drawings: [] }));
  if (url.startsWith("/api/alerts")) return new Response(JSON.stringify({ alerts: [], allHours: false }));
  if (url === "/api/indicators") return new Response(JSON.stringify({ indicators: [] }));
  if (url === "/api/chart-overlays") return new Response(JSON.stringify({ overlays: [] }));
  const range = new URL(url, "http://x").searchParams.get("range");
  const bars = range === "1M" ? hourly : range === "1D" ? fiveMin : daily;
  return new Response(JSON.stringify(bars), { headers: { "x-window-start": String(bars[0].time) } });
});
const historyCalls = () => fetchMock.mock.calls.map(([url]) => url as string).filter((u) => u.startsWith("/api/history"));

/** No Indicators and no Overlays, so no warmup bars: what is served is what is drawn. */
const daily1D = { window: "6M", interval: "1D", indicators: [], overlays: [] };
const hourly1h = { window: "1M", interval: "1h", indicators: [], overlays: [] };

function Harness() {
  const widgets = useTerminal((s) => s.widgets);
  return (
    <>
      {widgets.map((w) => (
        <div key={w.id} data-testid={w.id}>
          <ChartWidget widget={w} />
        </div>
      ))}
    </>
  );
}

/** Charts A and B in the blue group (on NVDA), C outside it in amber (the active symbol, AAPL). */
async function show({ a = daily1D, b = hourly1h, c = hourly1h, groups }: { a?: object; b?: object; c?: object; groups?: LinkGroups } = {}) {
  const widgets: WidgetInstance[] = [
    { id: "w-a", type: "chart", link: "blue", state: { ...a } },
    { id: "w-b", type: "chart", link: "blue", state: { ...b } },
    { id: "w-c", type: "chart", linked: true, state: { ...c } },
  ];
  useTerminal.setState({
    widgets,
    activeSymbol: "AAPL",
    maximizedWidget: null,
    linkGroups: groups ?? { blue: { symbol: "NVDA", sync: { interval: false, crosshair: true, time: false } } },
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <Harness />
    </QueryClientProvider>
  );
  await waitFor(() => expect(["w-a", "w-b", "w-c"].every((id) => (chartOf(id)?.setRanges.length ?? 0) > 0)).toBe(true));
}
const chartOf = (id: string) => fake.charts.filter((c) => c.widget === id).at(-1);
const savedState = (id: string) => useTerminal.getState().widgets.find((w) => w.id === id)?.state ?? {};
/** The User moves the pointer over a chart, to a bar's time (undefined: off the chart). */
const canvasOf = (id: string) => screen.getByTestId(id).querySelector(".chart-canvas") as HTMLElement;
const hover = (id: string, time: number | undefined) => {
  fireEvent.pointerEnter(canvasOf(id));
  act(() => chartOf(id)!.onCrosshair!({ time, sourceEvent: {} }));
};

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fake.charts.length = 0;
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("a link group's symbol", () => {
  it("changes in every chart of the group when one changes it, and in no chart outside it", async () => {
    await show();
    expect(screen.getByLabelText("NVDA chart", { selector: "[data-testid=w-a] *" })).toBeTruthy();

    const a = within(screen.getByTestId("w-a"));
    fireEvent.keyDown(screen.getByTestId("w-a").querySelector(".chart-widget")!, { key: "t" });
    fireEvent.change(a.getByLabelText("Symbol"), { target: { value: "TSLA" } });
    fireEvent.keyDown(a.getByLabelText("Symbol"), { key: "Enter" });

    const label = (id: string) => screen.getByTestId(id).querySelector(".chart-widget")!.getAttribute("aria-label");
    await waitFor(() => expect([label("w-a"), label("w-b"), label("w-c")]).toEqual(["TSLA chart", "TSLA chart", "AAPL chart"]));
    await waitFor(() => expect(historyCalls().filter((u) => u.startsWith("/api/history/TSLA"))).toHaveLength(2));
    expect(useTerminal.getState().activeSymbol).toBe("AAPL");
  });
});

describe("a link group's crosshair", () => {
  it("tracks the same time across the group's charts at different Bar Intervals, and no others", async () => {
    await show();
    const a = chartOf("w-a")!;
    const b = chartOf("w-b")!;
    const c = chartOf("w-c")!;

    // On A's 1D bar of day 30, B's crosshair is on that day's first 1h bar.
    hover("w-a", day(30));
    expect(b.crosshairs).toEqual([{ price: 1000 + 70, time: day(30) + 14.5 * HOUR }]);
    expect(c.crosshairs).toEqual([]);
    // B's crosshair put there by code isn't told back to A.
    expect(a.crosshairs).toEqual([]);

    // On B's 1h bar at 16:30 of day 31, A's is on the 1D bar of day 31.
    hover("w-b", day(31) + 16.5 * HOUR);
    expect(a.crosshairs).toEqual([{ price: 131, time: day(31) }]);
    expect(b.crosshairs).toHaveLength(1);

    // A time B has no bar at (day 5, before its first) clears B's, as leaving A does.
    hover("w-a", day(5));
    expect(b.cleared).toBe(1);
    hover("w-a", undefined);
    expect(b.cleared).toBe(2);
    expect(c.cleared).toBe(0);
  });

  it("never tells back a crosshair put on a chart from another, even as its bars update", async () => {
    await show();
    hover("w-a", day(30));
    fireEvent.pointerLeave(canvasOf("w-a"));
    const a = chartOf("w-a")!;
    const cleared = a.cleared;
    // B's library reports the crosshair placed from A again, as a live tick would make it.
    act(() => chartOf("w-b")!.onCrosshair!({ time: day(30) + 14.5 * HOUR }));
    expect(a.crosshairs).toEqual([]);
    expect(a.cleared).toBe(cleared);
  });

  it("clears the group's crosshairs when the pointer leaves the chart, or the chart goes", async () => {
    await show();
    const b = chartOf("w-b")!;
    hover("w-a", day(30));
    fireEvent.pointerLeave(canvasOf("w-a"));
    expect(b.cleared).toBe(1);

    hover("w-a", day(31));
    act(() => useTerminal.getState().removeWidget("w-a"));
    expect(b.cleared).toBe(2);
  });

  it("shows the bar's values in the legend of the chart it is put on", async () => {
    await show();
    hover("w-a", day(30));
    const legend = () => screen.getByTestId("w-b").querySelector(".chart-legend")!.textContent;
    expect(legend()).toContain("C 1,070.00");
    hover("w-a", undefined);
    // Back on B's last bar.
    expect(legend()).toContain("C 1,209.00");
  });

  it("is left alone with the group's crosshair sync off", async () => {
    await show({ groups: { blue: { symbol: "NVDA", sync: { interval: false, crosshair: false, time: false } } } });
    hover("w-a", day(30));
    expect(chartOf("w-b")!.crosshairs).toEqual([]);
  });
});

describe("a link group's time scroll", () => {
  it("shows the span the User scrolled one chart to on the group's others, by time, and none outside it", async () => {
    await show({ groups: { blue: { symbol: "NVDA", sync: { interval: false, crosshair: true, time: true } } } });
    const a = chartOf("w-a")!;
    const b = chartOf("w-b")!;
    const c = chartOf("w-c")!;
    const before = { a: a.setRanges.length, c: c.setRanges.length };

    // The User drags A to days 40 to 49.
    fireEvent.pointerDown(screen.getByTestId("w-a").querySelector(".chart-canvas")!, { buttons: 1 });
    act(() => a.onRange!({ from: 40, to: 49 }));

    // B shows the same days' 1h bars: day 40's first (bar 140) through day 49's last (bar 209).
    expect(b.setRanges.at(-1)).toEqual({ from: 139.5, to: 209.5 });
    // What B was moved to by code isn't told back to A, and C is outside the group.
    expect(a.setRanges.length).toBe(before.a);
    expect(c.setRanges.length).toBe(before.c);
  });

  it("leaves the others alone while the group's time sync is off", async () => {
    await show();
    const b = chartOf("w-b")!;
    const count = b.setRanges.length;
    fireEvent.pointerDown(screen.getByTestId("w-a").querySelector(".chart-canvas")!, { buttons: 1 });
    act(() => chartOf("w-a")!.onRange!({ from: 40, to: 49 }));
    expect(b.setRanges.length).toBe(count);
  });
});

describe("a link group's Bar Interval", () => {
  const sharing: LinkGroups = { blue: { symbol: "NVDA", interval: "1h", sync: { interval: true, crosshair: true, time: false } } };

  it("is picked on every chart of the group when one picks it, and on none outside it", async () => {
    await show({ a: hourly1h, groups: sharing });
    fireEvent.click(within(screen.getByTestId("w-a")).getByRole("button", { name: "5m" }));

    await waitFor(() => expect(savedState("w-b")).toMatchObject({ interval: "5m", window: "1D" }));
    expect(savedState("w-a")).toMatchObject({ interval: "5m", window: "1D" });
    expect(savedState("w-c")).toMatchObject({ interval: "1h" });
    expect(useTerminal.getState().linkGroups.blue?.interval).toBe("5m");
  });

  it("is taken by a chart of the group at another one", async () => {
    await show({ groups: sharing });
    // A opened on 1D; the group's charts share 1h.
    await waitFor(() => expect(savedState("w-a")).toMatchObject({ interval: "1h", window: "1M" }));
  });
});
