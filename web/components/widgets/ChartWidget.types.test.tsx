// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AreaSeries, BarSeries, BaselineSeries, CandlestickSeries, LineSeries, LineType } from "lightweight-charts";
import { fmt, type Candle } from "../../lib/api";
import { CHART_TYPES, heikinAshi, nextHeikinAshi, priceSeriesData, type ChartType } from "../../lib/chartTypes";
import type { PriceAlert } from "../../lib/priceAlerts";
import { visibleBars, volumeProfile } from "../../lib/volumeProfile";
import { useTerminal, type WidgetInstance } from "../../store/terminal";
import { ColumnsSeries, HighLowSeries, VolumeCandlesSeries } from "./chartCustomSeries";
import { DrawingsLayer } from "./chartDrawingsLayer";
import { OverlayLayer } from "./chartOverlayLayer";
import { ProfileLayer } from "./chartProfileLayer";
import { TpoLayer } from "./chartTpoLayer";
import { tpoPlacements, tpoProfiles } from "../../lib/tpo";
import ChartWidget from "./ChartWidget";

// #169: the chart types and the visible-range volume profile. lightweight-charts is a fake that
// keeps each series' type (a custom series' pane view), options, data, updates, price lines and
// primitives, and the visible logical range; as the real one does, a change to the range is told
// to its handler.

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
const server = { alerts: [] as PriceAlert[], allHours: false };
/** AAPL's 30-minute bars of regular hours (#213) on the last two daily bars' days, 2024-01-02 and
 * 2024-01-03 (EST: 09:30 is 14:30 UTC), three half hours each. */
const halfHours: Candle[] = ["2024-01-02", "2024-01-03"].flatMap((date, d) =>
  [0, 1, 2].map((k) => {
    const low = 140 + d * 3 + k;
    return { time: Date.parse(`${date}T14:30:00Z`) / 1000 + k * 1800, open: low, high: low + 2, low, close: low + 1, volume: 100 };
  })
);
const tpoUrls: string[] = [];

const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  if (url.startsWith("/api/search")) return new Response("[]");
  if (url.startsWith("/api/drawings")) return new Response(JSON.stringify({ drawings: [] }));
  if (url.startsWith("/api/alerts")) return new Response(JSON.stringify({ alerts: server.alerts, allHours: server.allHours }));
  if (url === "/api/indicators") return new Response(JSON.stringify({ indicators: [SMA_INFO] }));
  if (url === "/api/chart-overlays") return new Response(JSON.stringify({ overlays: [] }));
  if (url === "/api/indicators/lookback") return new Response(JSON.stringify({ bars: 0 }));
  if (url === "/api/indicators/calculate") {
    const body = JSON.parse(String(init?.body)) as Calculation & { indicators: unknown[] };
    calculations.push(body);
    return new Response(JSON.stringify({ results: body.indicators.map(() => ({ values: { sma: body.bars.map((row) => row[4]) } })) }));
  }
  const u = new URL(url, "http://x");
  if (u.searchParams.has("before")) return new Response("[]");
  if (u.searchParams.get("interval") === "30m") {
    tpoUrls.push(url);
    return new Response(JSON.stringify(halfHours), { headers: { "x-window-start": String(halfHours[0].time) } });
  }
  const bars = u.pathname.endsWith("/SPY") ? spy : aapl;
  return new Response(JSON.stringify(bars), { headers: { "x-window-start": String(bars[0].time) } });
});

const alive = () => fake.state.series.filter((s) => !s.removed);
/** The price series: the first one added of those there now (the volume comes after it). */
const priceSeries = () => alive()[0];
const savedState = () => useTerminal.getState().widgets[0]?.state ?? {};
const profileLayer = () => priceSeries().primitives.find((p): p is ProfileLayer => p instanceof ProfileLayer);
const tpoLayer = () => priceSeries().primitives.find((p): p is TpoLayer => p instanceof TpoLayer);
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
const loaded = () => waitFor(() => expect(priceSeries()?.data.length).toBe(aapl.length));
/** The view scrolled to bars `from` to `to` (logical indexes), as a drag would. */
const scrollTo = (from: number, to: number) => {
  fireEvent.pointerDown(document.querySelector(".chart-canvas")!);
  act(() => fake.chart.timeScale().setVisibleLogicalRange({ from, to }));
};
const pickType = (type: ChartType) => fireEvent.change(screen.getByLabelText("Chart type"), { target: { value: type } });

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fake.state.range = null;
  fake.state.onRange = null;
  fake.state.series.length = 0;
  calculations.length = 0;
  server.alerts = [];
  server.allHours = false;
  tpoUrls.length = 0;
  live.price = undefined;
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("the chart types", () => {
  const SERIES: Record<ChartType, (s: FakeSeries) => boolean> = {
    candles: (s) => s.type === CandlestickSeries,
    hollow: (s) => s.type === CandlestickSeries,
    heikinAshi: (s) => s.type === CandlestickSeries,
    bars: (s) => s.type === BarSeries,
    line: (s) => s.type === LineSeries && s.options.lineType === undefined,
    step: (s) => s.type === LineSeries && s.options.lineType === LineType.WithSteps,
    area: (s) => s.type === AreaSeries,
    baseline: (s) => s.type === BaselineSeries,
    highLow: (s) => s.type instanceof HighLowSeries,
    columns: (s) => s.type instanceof ColumnsSeries,
    volumeCandles: (s) => s.type instanceof VolumeCandlesSeries,
  };

  it("offers every type in the top bar", () => {
    show({});
    const options = [...(screen.getByLabelText("Chart type") as HTMLSelectElement).options].map((o) => o.textContent);
    expect(options).toEqual(["Candles", "Hollow candles", "Heikin Ashi", "Bars", "Line", "Step line", "Area", "Baseline", "High-low", "Columns", "Volume candles"]);
  });

  for (const type of CHART_TYPES) {
    it(`draws ${type} with its own series and data, saved with the widget and read back`, async () => {
      const view = show({});
      await loaded();
      pickType(type);
      expect(savedState().chartType).toBe(type);
      await waitFor(() => expect(SERIES[type](priceSeries())).toBe(true));
      expect(priceSeries().data).toEqual(priceSeriesData(type, aapl, false));
      // The volume is the real bars' whatever the type.
      expect(alive()[1].data.map((d) => d.value)).toEqual(aapl.map((c) => c.volume));

      // Reloaded, the chart comes back as it was.
      view.unmount();
      fake.state.series.length = 0;
      show({ chartType: type });
      await loaded();
      expect(SERIES[type](priceSeries())).toBe(true);
      expect((screen.getByLabelText("Chart type") as HTMLSelectElement).value).toBe(type);
    });
  }

  it("labels the scale at the last close in its own colour on hollow candles, whose empty body would leave it clear", async () => {
    show({ chartType: "hollow" });
    await loaded();
    expect(priceSeries().options).toMatchObject({ lastValueVisible: false, priceLineVisible: false });
    // The last bar closes up on the one before.
    expect(priceSeries().lines.filter((l) => !l.removed).map((l) => [l.options.price, l.options.color])).toEqual([[aapl[49].close, "#00c853"]]);
  });

  it("puts a baseline's base at the close of the first bar in view, as the view scrolls", async () => {
    show({ chartType: "baseline" });
    await loaded();
    scrollTo(10, 40);
    expect(priceSeries().options.baseValue).toEqual({ type: "price", price: aapl[10].close });
    scrollTo(25, 49);
    expect(priceSeries().options.baseValue).toEqual({ type: "price", price: aapl[25].close });
  });

  it("keeps the comparison, the Drawings, the overlays, the profile and the alert lines on the new price series", async () => {
    server.alerts = [
      {
        id: "a1",
        symbol: "AAPL",
        conditions: [{ condition: "crossing", price: 120 }],
        firing: "once",
        interval: "1D",
        sessions: ["core"],
        note: "",
        status: "active",
        createdAt: "2026-12-29T15:00:00.000Z",
        updatedAt: "2026-12-29T15:00:00.000Z",
        triggeredAt: null,
        lastFiredAt: null,
        allHours: false,
      } as PriceAlert,
    ];
    show({ compare: ["SPY"], volumeProfile: { on: true, rows: 12 } });
    await loaded();
    await waitFor(() => expect(priceSeries().lines.some((l) => !l.removed && l.options.price === 120)).toBe(true));
    scrollTo(10, 40);

    for (const type of ["highLow", "heikinAshi", "columns", "volumeCandles"] as const) {
      const before = priceSeries();
      pickType(type);
      await waitFor(() => expect(priceSeries()).not.toBe(before));
      const price = priceSeries();
      expect(SERIES[type](price)).toBe(true);
      const kinds = price.primitives.map((p) => p?.constructor);
      expect(kinds).toEqual(expect.arrayContaining([DrawingsLayer, OverlayLayer, ProfileLayer]));
      await waitFor(() => expect(price.lines.some((l) => !l.removed && l.options.price === 120)).toBe(true));
      // The compared line is added again over it, and the scale still reads in percent.
      const spyLine = alive().find((s) => s.type === LineSeries && s.options.title === "SPY")!;
      expect(alive().indexOf(spyLine)).toBeGreaterThan(alive().indexOf(price));
      const format = price.options.priceFormat as { type: string; formatter: (p: number) => string };
      expect(format.type).toBe("custom");
      expect(format.formatter(aapl[10].close)).toBe("0.00%");
    }
  });
});

describe("Heikin Ashi", () => {
  const ha = heikinAshi(aapl);

  it("draws Heikin Ashi bars, with the real last close on the scale and the Heikin Ashi bar in the legend", async () => {
    show({ chartType: "heikinAshi" });
    await loaded();
    expect(priceSeries().data.map((d) => d.close)).toEqual(ha.map((h) => h.close));
    // The series' own last value is hidden for a price line at the real last close.
    expect(priceSeries().options).toMatchObject({ lastValueVisible: false, priceLineVisible: false });
    expect(priceSeries().lines.filter((l) => !l.removed).map((l) => l.options.price)).toEqual([aapl[49].close]);
    const last = ha[49];
    expect(legendText()).toContain(`O ${fmt(last.open)}`);
    expect(legendText()).toContain(`C ${fmt(last.close)}`);
    expect(legendText()).toContain("HA");
  });

  it("has the Indicators calculated over the real bars", async () => {
    show({ chartType: "heikinAshi", indicators: [{ id: "sma-1", indicator: "sma", params: {}, styles: {} }] });
    await loaded();
    await waitFor(() => expect(calculations.length).toBeGreaterThan(0));
    expect(calculations.at(-1)!.bars.map((row) => row[4])).toEqual(aapl.map((c) => c.close));
  });

  it("draws the live bar as Heikin Ashi from the bar before, and the real price on the scale", async () => {
    const view = show({ chartType: "heikinAshi", window: "1D", interval: "5m" });
    await loaded();
    live.price = 200;
    view.rerender(
      <QueryClientProvider client={client}>
        <Harness />
      </QueryClientProvider>
    );
    const merged = { ...aapl[49], close: 200, high: 200 };
    await waitFor(() => expect(priceSeries().updates.at(-1)).toMatchObject({ time: merged.time, close: nextHeikinAshi(ha[48], merged).close }));
    expect(priceSeries().lines.filter((l) => !l.removed).map((l) => l.options.price)).toEqual([200]);
  });
});

describe("the CSV download (#206)", () => {
  it("downloads the real bars of a Heikin Ashi chart and the Indicators' values from the top bar", async () => {
    const blobs: Blob[] = [];
    const created = vi.spyOn(URL, "createObjectURL").mockImplementation((b) => (blobs.push(b as Blob), "blob:csv"));
    const revoked = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const names: string[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download);
    });
    show({ chartType: "heikinAshi", indicators: [{ id: "sma-1", indicator: "sma", params: {}, styles: {} }] });
    await loaded();
    await waitFor(() => expect(calculations.length).toBeGreaterThan(0));
    // Downloaded once the values are in: the mock's SMA is each bar's close.
    let lines: string[] = [];
    await waitFor(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Download CSV" }));
      lines = (await blobs.at(-1)!.text()).split("\r\n");
      expect(lines[aapl.length]).toMatch(new RegExp(`,${aapl[49].close}$`));
    });
    expect(lines[0]).toBe("time,open,high,low,close,volume,SMA 20: SMA");
    expect(lines).toHaveLength(aapl.length + 2);
    const last = lines[aapl.length].split(",");
    const bar = aapl[49];
    expect(last.slice(1)).toEqual([bar.open, bar.high, bar.low, bar.close, bar.volume, bar.close].map(String));
    expect(last[0]).toMatch(/^\d{4}-\d{2}-\d{2}T00:00:00-0[45]:00$/);
    expect(names.at(-1)).toMatch(/^AAPL_1D_\d{4}-\d{2}-\d{2}\.csv$/);
    click.mockRestore();
    created.mockRestore();
    revoked.mockRestore();
  });
});

describe("the visible-range volume profile", () => {
  it("is turned on from the top bar and saved, profiling the bars in view, again as the view scrolls", async () => {
    show({});
    await loaded();
    expect(profileLayer()).toBeUndefined();

    fireEvent.click(screen.getByRole("button", { name: "Volume profile" }));
    expect(savedState().volumeProfile).toEqual({ on: true, rows: 24 });
    await waitFor(() => expect(profileLayer()).toBeDefined());

    scrollTo(10, 30);
    const first = profileLayer()!.profile()!;
    expect(first).toEqual(volumeProfile(aapl.slice(10, 31), 24));
    expect(first).toEqual(volumeProfile(visibleBars(aapl, { from: 10, to: 30 }), 24));

    // Scrolled on, its point of control and value area are those of the bars in view now.
    scrollTo(28, 49);
    const next = profileLayer()!.profile()!;
    expect(next).toEqual(volumeProfile(aapl.slice(28, 50), 24));
    expect(next.rows[next.poc].low).toBeGreaterThan(first.rows[first.poc].high);

    fireEvent.click(screen.getByRole("button", { name: "Volume profile" }));
    expect(savedState().volumeProfile).toEqual({ on: false, rows: 24 });
    await waitFor(() => expect(profileLayer()).toBeUndefined());
  });

  it("takes the row count typed, once it is a whole number in bounds, and keeps it per widget", async () => {
    const view = show({ volumeProfile: { on: true, rows: 24 } });
    await loaded();
    scrollTo(0, 49);
    const rows = screen.getByLabelText("Volume profile rows") as HTMLInputElement;
    fireEvent.change(rows, { target: { value: "1" } });
    expect(savedState().volumeProfile).toEqual({ on: true, rows: 24 });
    fireEvent.change(rows, { target: { value: "12" } });
    expect(savedState().volumeProfile).toEqual({ on: true, rows: 12 });
    await waitFor(() => expect(profileLayer()?.profile()?.rows).toHaveLength(12));
    expect(profileLayer()!.profile()).toEqual(volumeProfile(aapl, 12));

    view.unmount();
    fake.state.series.length = 0;
    show({ volumeProfile: savedState().volumeProfile });
    await loaded();
    expect((screen.getByLabelText("Volume profile rows") as HTMLInputElement).value).toBe("12");
    await waitFor(() => expect(profileLayer()?.profile()?.rows).toHaveLength(12));
  });

  it("takes in the live bar as the quote moves it", async () => {
    const view = show({ window: "1D", interval: "5m", volumeProfile: { on: true, rows: 8 } });
    await loaded();
    scrollTo(40, 49);
    live.price = 200;
    view.rerender(
      <QueryClientProvider client={client}>
        <Harness />
      </QueryClientProvider>
    );
    const merged = { ...aapl[49], close: 200, high: 200 };
    await waitFor(() => expect(profileLayer()?.profile()).toEqual(volumeProfile([...aapl.slice(40, 49), merged], 8)));
  });

  it("profiles the real bars on a Heikin Ashi chart", async () => {
    show({ chartType: "heikinAshi", volumeProfile: { on: true, rows: 10 } });
    await loaded();
    scrollTo(5, 25);
    await waitFor(() => expect(profileLayer()?.profile()).toEqual(volumeProfile(aapl.slice(5, 26), 10)));
  });
});

describe("the TPO", () => {
  it("is turned on from the top bar and saved, each day's profile placed at its daily bar, and off again", async () => {
    show({});
    await loaded();
    expect(tpoLayer()).toBeUndefined();
    fireEvent.click(screen.getByRole("button", { name: "TPO" }));
    expect(savedState().tpo).toBe(true);
    // The stored 30-minute bars of regular hours, whatever the chart's own interval.
    await waitFor(() => expect(tpoLayer()?.placements()).toHaveLength(2));
    expect(tpoUrls[0]).toBe("/api/history/AAPL?range=5D&interval=30m&warmup=78");
    expect(tpoLayer()!.placements()).toEqual(
      tpoPlacements(
        tpoProfiles(halfHours),
        aapl.map((c) => c.time)
      )
    );
    expect(tpoLayer()!.placements().map((p) => [p.profile.date, p.from])).toEqual([
      ["2024-01-02", 47.5],
      ["2024-01-03", 48.5],
    ]);

    fireEvent.click(screen.getByRole("button", { name: "TPO" }));
    expect(savedState().tpo).toBe(false);
    await waitFor(() => expect(tpoLayer()).toBeUndefined());
  });

  it("isn't offered for crypto, which has no regular hours", async () => {
    server.allHours = true;
    show({ tpo: true });
    await loaded();
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).startsWith("/api/alerts"))).toBe(true));
    await waitFor(() => expect(screen.queryByRole("button", { name: "TPO" })).toBeNull());
    expect(tpoLayer()).toBeUndefined();
  });
});
