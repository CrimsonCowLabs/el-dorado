import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import ChartWidget from "./ChartWidget";
import * as indicators from "../../lib/indicators";
import { asOfLabel, type HistoryResponse } from "../../lib/history";
import type { WidgetInstance } from "../../store/terminal";

// Issue eodgooch/OpenTerminal#162: when every provider fails, the server serves stored Price Bars
// and flags them stale; the chart then shows an "as of" label beside its
// freshness indicator, and hides it once a fresh response arrives. Rendered
// with renderToStaticMarkup like CongressTradesWidget.test.tsx (no DOM here):
// effects don't run, so lightweight-charts is never drawn, but everything the
// render itself computes (the label, the indicator series) is observable.

vi.mock("../../store/terminal", () => ({
  useWidgetSymbol: () => "AAPL",
  useTerminal: (select: (s: unknown) => unknown) =>
    select({
      maximizedWidget: null,
      setWidgetState: vi.fn(),
      setActiveSymbol: vi.fn(),
      setWidgetSymbol: vi.fn(),
      setMaximizedWidget: vi.fn(),
    }),
}));

vi.mock("../../lib/useLivePrice", () => ({
  useLivePrice: () => ({ data: undefined, error: null, dataUpdatedAt: 0 }),
}));

// No DOM here to click the zoom presets or EXT, so these tests start the widget on a chosen
// Chart Window and EXT state through its saved state (#158), as a reload does.
const initial = vi.hoisted(() => ({ range: "6M", ext: false }));

const historyQueryMock = vi.fn();
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[] }) =>
    // The symbol search's lookup, closed here, has no answer.
    options.queryKey[0] === "search" ? { data: undefined } : historyQueryMock(options),
}));

vi.mock("../../lib/indicators", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/indicators")>();
  return { ...actual, sma: vi.fn(actual.sma) };
});

const widget = (): WidgetInstance => ({
  id: "w-chart",
  type: "chart",
  linked: true,
  state: { window: initial.range, ext: initial.ext },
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
});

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

  it("computes the active indicator on the stored bars", () => {
    render({ candles: storedBars, asOf: AS_OF, stale: true });

    expect(indicators.sma).toHaveBeenCalledWith(storedBars, 20);
    const values = vi.mocked(indicators.sma).mock.results[0].value as indicators.Point[];
    expect(values.length).toBe(storedBars.length - 19);
    expect(values.every((p) => Number.isFinite(p.value))).toBe(true);
  });
});

// eodgooch/OpenTerminal#224: the chart asks for warmup bars on every Chart Window, and the server
// alone decides which windows serve them (eodgooch/OpenTerminal#232); indicators use them, drawing doesn't.
describe("ChartWidget warmup bars", () => {
  const queryFn = () => (historyQueryMock.mock.calls[0][0] as { queryFn: () => Promise<HistoryResponse> }).queryFn;

  it.each(["1D", "5D", "1M", "6M", "YTD", "1Y", "5Y", "MAX"])("on %s asks /history for 200 warmup bars", async (range) => {
    initial.range = range;
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(storedBars)));
    vi.stubGlobal("fetch", fetchMock);
    render(undefined);

    await queryFn()();

    expect(fetchMock).toHaveBeenCalledWith(`/api/history/AAPL?range=${range}&warmup=200`);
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

  // What is drawn from them is covered by chartIndicators.test.ts (no DOM here to draw).
  // MAX is served no warmup bars, so its window's bars alone (eodgooch/OpenTerminal#232).
  it.each([
    ["1Y", 20],
    ["MAX", 0],
  ])("on %s computes SMA20 over the warmup bars (%i) and the window together", (range, served) => {
    initial.range = range;
    const html = render({
      candles: storedBars.slice(served),
      warmup: storedBars.slice(0, served),
      asOf: AS_OF,
      stale: false,
    });

    expect(indicators.sma).toHaveBeenCalledWith(storedBars, 20);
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
    expect(indicators.sma).not.toHaveBeenCalled();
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
    expect(queryKey()).toEqual(["history", "AAPL", range, "core"]);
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
    expect(queryKey()).toEqual(["history", "AAPL", "1D", "all"]);
  });

  it("copes with a source that served no extended-hours bars", () => {
    initial.range = "5D";
    initial.ext = true;
    const html = render({ candles: storedBars, asOf: AS_OF, stale: false });

    expect(html).not.toContain("Error:");
    expect(html).toMatch(/● (LIVE|CLOSED|STALE)/);
  });
});
