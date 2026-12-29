import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import ChartWidget from "./ChartWidget";
import { asOfLabel, type HistoryResponse } from "../../lib/history";
import type { WidgetInstance } from "../../store/terminal";

// Issue eodgooch/OpenTerminal#162: when every provider fails, the server serves stored Price Bars
// and flags them stale; the chart then shows an "as of" label beside its
// freshness indicator, and hides it once a fresh response arrives. Rendered
// with renderToStaticMarkup like CongressTradesWidget.test.tsx (no DOM here):
// effects don't run, so lightweight-charts is never drawn, but everything the
// render itself computes (the label, the Indicators' request) is observable.

vi.mock("../../store/terminal", () => ({
  useWidgetSymbol: () => "AAPL",
  useTerminal: (select: (s: unknown) => unknown) =>
    select({
      maximizedWidget: null,
      linkGroups: {},
      setWidgetState: vi.fn(),
      pickWidgetSymbol: vi.fn(),
      setLinkInterval: vi.fn(),
      setMaximizedWidget: vi.fn(),
    }),
}));

vi.mock("../../lib/useLivePrice", () => ({
  useLivePrice: () => ({ data: undefined, error: null, dataUpdatedAt: 0 }),
}));

// No DOM here to click the zoom presets or EXT, so these tests start the widget on a chosen
// Chart Window and EXT state through its saved state (#158), as a reload does.
const initial = vi.hoisted(() => ({ range: "6M", ext: false, indicators: undefined as unknown[] | undefined }));

const historyQueryMock = vi.fn();
/** The Indicators' values query (#162), as the widget last asked for it. */
const valuesQueryMock = vi.fn();
/** What the server answers for how many warmup bars the chart's Indicators need (#162). */
const lookback = vi.hoisted(() => ({ bars: 200 }));
const SMA_INFO = {
  key: "sma",
  name: "Simple Moving Average",
  shortName: "SMA",
  placement: "price",
  parameters: [{ key: "length", label: "Length", type: "integer", default: 20 }],
  outputs: [{ key: "sma", label: "SMA", kind: "line", color: "#ffd966" }],
};
vi.mock("@tanstack/react-query", () => ({
  keepPreviousData: (previous: unknown) => previous,
  useQuery: (options: { queryKey: unknown[] }) => {
    // The symbol search's lookup, closed here, has no answer.
    if (options.queryKey[0] === "search") return { data: undefined };
    if (options.queryKey[0] === "indicators") return { data: [SMA_INFO], error: null };
    if (options.queryKey[0] === "indicator-lookback") return { data: lookback.bars, isError: false };
    if (options.queryKey[0] === "indicator-values") return valuesQueryMock(options) ?? { data: undefined };
    // Chart Overlays (#164): none listed here; ChartWidget.interaction.test.tsx marks them.
    if (options.queryKey[0] === "chart-overlays") return { data: [], error: null };
    // Price Alerts (#165): none here; ChartWidget.interaction.test.tsx draws them.
    if (options.queryKey[0] === "price-alerts") return { data: undefined };
    return historyQueryMock(options);
  },
  useQueryClient: () => ({ invalidateQueries: () => Promise.resolve() }),
  useMutation: () => ({ mutate: () => {}, reset: () => {}, isPending: false, error: null }),
  useQueries: (options: { queries: unknown[]; combine: (results: unknown[]) => unknown }) =>
    options.combine(options.queries.map(() => ({ data: undefined, error: null }))),
}));

const widget = (): WidgetInstance => ({
  id: "w-chart",
  type: "chart",
  linked: true,
  state: { window: initial.range, ext: initial.ext, ...(initial.indicators && { indicators: initial.indicators }) },
});

const DAY = 86_400;
const storedBars = Array.from({ length: 60 }, (_, i) => {
  const close = 100 + Math.sin(i / 3) * 5;
  return { time: 1_780_000_000 + i * DAY, open: close - 1, high: close + 2, low: close - 2, close, volume: 1000 };
});
const AS_OF = Date.UTC(2026, 11, 3, 14, 50);

function render(history: HistoryResponse | undefined, error: unknown = null) {
  historyQueryMock.mockReturnValue({ data: history, error });
  return renderToStaticMarkup(<ChartWidget widget={widget()} />);
}

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  initial.range = "6M";
  initial.ext = false;
  initial.indicators = undefined;
  lookback.bars = 200;
});

/** The Indicators' values query the widget made, and what its request posts (#162). */
function valuesRequest() {
  const options = valuesQueryMock.mock.calls.at(-1)?.[0] as { enabled: boolean; queryFn: () => Promise<unknown> } | undefined;
  return options;
}
async function postedCalculation() {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ results: [{ values: { sma: [] } }] })));
  vi.stubGlobal("fetch", fetchMock);
  await valuesRequest()!.queryFn();
  const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  return { url, body: JSON.parse(String(init.body)) as { bars: number[][]; anchor: number; indicators: unknown[] } };
}

describe("ChartWidget as-of label", () => {
  const label = asOfLabel({ asOf: AS_OF, stale: true })!;

  it("shows when the served bars are stale", () => {
    const html = render({ candles: storedBars, asOf: AS_OF, stale: true });

    expect(label).toMatch(/^AS OF /);
    expect(html).toContain(label);
    expect(html).not.toContain("Error:");
  });

  it("hides once fresh data arrives", () => {
    render({ candles: storedBars, asOf: AS_OF, stale: true });
    const html = render({ candles: storedBars, asOf: AS_OF + 60_000, stale: false });

    expect(html).not.toContain("AS OF");
  });

  it("is not shown while there is no history yet, or on an error", () => {
    expect(render(undefined)).not.toContain("AS OF");
    expect(render(undefined, new Error("All data providers are temporarily unavailable."))).toContain(
      "Error: All data providers are temporarily unavailable."
    );
  });

  it("has the server calculate the active Indicator on the stored bars", async () => {
    render({ candles: storedBars, asOf: AS_OF, stale: true });

    expect(valuesRequest()?.enabled).toBe(true);
    const { url, body } = await postedCalculation();
    expect(url).toBe("/api/indicators/calculate");
    expect(body.bars.map((row) => row[0])).toEqual(storedBars.map((b) => b.time));
    expect(body.indicators).toEqual([{ indicator: "sma", params: { length: 20 } }]);
  });
});

// eodgooch/OpenTerminal#224: the chart asks for warmup bars on every Chart Window, and the server
// alone decides which windows serve them (eodgooch/OpenTerminal#232); indicators use them, drawing doesn't.
// #162: as many as the longest lookback among its Indicators, which the server answers.
describe("ChartWidget warmup bars", () => {
  const queryFn = () => (historyQueryMock.mock.calls[0][0] as { queryFn: () => Promise<HistoryResponse> }).queryFn;

  it.each(["1D", "5D", "1M", "6M", "YTD", "1Y", "5Y", "MAX"])("on %s asks /history for the 200 warmup bars SMA 200 needs", async (range) => {
    initial.range = range;
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(storedBars)));
    vi.stubGlobal("fetch", fetchMock);
    render(undefined);

    await queryFn()();

    expect(fetchMock).toHaveBeenCalledWith(`/api/history/AAPL?range=${range}&warmup=200`);
  });

  it("asks for as many warmup bars as the chart's Indicators look back, and none without Indicators", async () => {
    lookback.bars = 20;
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(storedBars)));
    vi.stubGlobal("fetch", fetchMock);
    render(undefined);
    await queryFn()();
    expect(fetchMock).toHaveBeenCalledWith("/api/history/AAPL?range=6M&warmup=20");
    expect((historyQueryMock.mock.calls[0][0] as { queryKey: unknown[] }).queryKey.at(-1)).toBe(20);

    historyQueryMock.mockClear();
    fetchMock.mockClear();
    initial.indicators = [];
    render(undefined);
    await queryFn()();
    expect(fetchMock).toHaveBeenCalledWith("/api/history/AAPL?range=6M");
  });

  // The server answers MAX with no warmup bars, its first bar marked as the
  // window's start, so MAX draws every bar it is served, as before (eodgooch/OpenTerminal#232).
  it("on MAX draws every bar served, with no warmup bars", async () => {
    initial.range = "MAX";
    const headers = { "x-window-start": String(storedBars[0].time) };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(storedBars), { headers })));
    render(undefined);

    const history = await queryFn()();

    expect(history.candles).toEqual(storedBars);
    expect(history.warmup).toEqual([]);
  });

  it.each(["1D", "5D", "1M"])("on %s with EXT on asks for every session's warmup bars (eodgooch/OpenTerminal#226, eodgooch/OpenTerminal#227)", async (range) => {
    initial.range = range;
    initial.ext = true;
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(storedBars)));
    vi.stubGlobal("fetch", fetchMock);
    render(undefined);

    await queryFn()();

    expect(fetchMock).toHaveBeenCalledWith(`/api/history/AAPL?range=${range}&sessions=all&warmup=200`);
  });

  // What is drawn from them is covered by ChartWidget.interaction.test.tsx.
  // MAX is served no warmup bars, so its window's bars alone (eodgooch/OpenTerminal#232).
  it.each([
    ["1Y", 20],
    ["MAX", 0],
  ])("on %s has SMA20 calculated over the warmup bars (%i) and the window together", async (range, served) => {
    initial.range = range;
    const html = render({
      candles: storedBars.slice(served),
      warmup: storedBars.slice(0, served),
      asOf: AS_OF,
      stale: false,
    });

    const { body } = await postedCalculation();
    expect(body.bars.map((row) => row[0])).toEqual(storedBars.map((b) => b.time));
    // VWAP's anchor: the Chart Window's own first bar.
    expect(body.anchor).toBe(storedBars[served].time);
    expect(html).not.toContain("Error:");
  });
});

// eodgooch/OpenTerminal#230: YTD between January 1 and the year's first trading bar has no bars.
describe("ChartWidget empty window", () => {
  it("shows an empty-state message on YTD, not an error, and computes no indicators", () => {
    initial.range = "YTD";

    const html = render({ candles: [], warmup: [], asOf: AS_OF, stale: false });

    expect(html).toContain("No trading yet this year");
    expect(html).not.toContain("Error:");
    // No legend: nothing to describe.
    expect(html).not.toMatch(/>O </);
    expect(valuesRequest()?.enabled).toBe(false);
  });

  it("parses an empty /history answer with warmup asked for as an empty window", async () => {
    initial.range = "YTD";
    vi.stubGlobal("fetch", vi.fn(async () => new Response("[]")));
    render(undefined);
    const { queryFn } = historyQueryMock.mock.calls[0][0] as { queryFn: () => Promise<HistoryResponse> };

    const history = await queryFn();

    expect(history.candles).toEqual([]);
    expect(history.warmup).toEqual([]);
  });

  it("shows no message while YTD has bars, or before the first answer", () => {
    initial.range = "YTD";
    expect(render({ candles: storedBars, asOf: AS_OF, stale: false })).not.toContain("No trading yet");
    expect(render(undefined)).not.toContain("No trading yet");
  });

  it("is never confused with an error", () => {
    initial.range = "YTD";
    const html = render(undefined, new Error("empty history from all providers"));

    expect(html).toContain("Error: empty history from all providers");
    expect(html).not.toContain("No trading yet");
  });
});

// eodgooch/OpenTerminal#216: the EXT toggle on the intraday Chart Windows.
describe("ChartWidget EXT toggle", () => {
  const extButton = /<button[^>]*>EXT<\/button>/;
  const queryKey = () => (historyQueryMock.mock.calls[0][0] as { queryKey: unknown[] }).queryKey;

  it.each(["1D", "5D", "1M"])("is offered on %s, off by default, asking for core bars", (range) => {
    initial.range = range;
    const html = render({ candles: storedBars, asOf: AS_OF, stale: false });

    expect(html).toMatch(extButton);
    expect(html.match(extButton)![0]).toContain('aria-pressed="false"');
    expect(queryKey()).toEqual(["history", "AAPL", range, "core", 200]);
  });

  it.each(["6M", "YTD", "1Y"])("is not offered on %s", (range) => {
    initial.range = range;
    expect(render({ candles: storedBars, asOf: AS_OF, stale: false })).not.toMatch(extButton);
  });

  it("asks for every session when on", () => {
    initial.range = "1D";
    initial.ext = true;
    const html = render({ candles: storedBars, asOf: AS_OF, stale: false });

    expect(html.match(extButton)![0]).toContain('aria-pressed="true"');
    expect(queryKey()).toEqual(["history", "AAPL", "1D", "all", 200]);
  });

  it("copes with a source that served no extended-hours bars", () => {
    initial.range = "5D";
    initial.ext = true;
    const html = render({ candles: storedBars, asOf: AS_OF, stale: false });

    expect(html).not.toContain("Error:");
    expect(html).toMatch(/● (LIVE|CLOSED|STALE)/);
  });
});
