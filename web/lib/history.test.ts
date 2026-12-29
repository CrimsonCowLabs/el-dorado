import { afterEach, describe, expect, it, vi } from "vitest";
import { asOfLabel, fetchBarsBefore, fetchHistory, HistoryError, NO_INTERVAL_BARS_CODE, readFreshness } from "./history";
import { bollinger, macd, rsi, sma } from "./indicators";

const DAY = 86_400;
const storedBars = Array.from({ length: 80 }, (_, i) => {
  const close = 100 + Math.sin(i / 4) * 8 + i * 0.1;
  return { time: 1_780_000_000 + i * DAY, open: close - 1, high: close + 2, low: close - 2, close, volume: 1000 };
});

function stubFetch(status: number, body: unknown, headers: Record<string, string> = {}) {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), { status, headers }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("readFreshness", () => {
  it("reads the as-of time and the stale flag", () => {
    const headers = new Headers({ "X-Data-As-Of": "2026-12-03T14:50:00.000Z", "X-Data-Stale": "true" });
    expect(readFreshness(headers)).toEqual({ asOf: Date.UTC(2026, 11, 3, 14, 50), stale: true });
  });

  it("treats missing or unreadable headers as unknown and not stale", () => {
    expect(readFreshness(new Headers())).toEqual({ asOf: null, stale: false });
    expect(readFreshness(new Headers({ "X-Data-As-Of": "soon" }))).toEqual({ asOf: null, stale: false });
  });
});

describe("fetchHistory", () => {
  it("returns stored bars with their freshness when every provider failed", async () => {
    const fetchMock = stubFetch(200, storedBars, {
      "content-type": "application/json",
      "X-Data-As-Of": "2026-12-03T14:50:00.000Z",
      "X-Data-Stale": "true",
    });

    const history = await fetchHistory("AAPL", "6M");

    expect(fetchMock).toHaveBeenCalledWith("/api/history/AAPL?range=6M");
    expect(history).toEqual({ candles: storedBars, asOf: Date.UTC(2026, 11, 3, 14, 50), stale: true });
  });

  // eodgooch/OpenTerminal#216: the EXT toggle asks for every Market Session; the default URL is unchanged.
  it("asks for sessions=all only when told to", async () => {
    const fetchMock = stubFetch(200, storedBars);

    await fetchHistory("AAPL", "1D");
    await fetchHistory("AAPL", "1D", "core");
    await fetchHistory("AAPL", "1D", "all");

    expect(fetchMock.mock.calls.map((c: unknown[]) => c[0])).toEqual([
      "/api/history/AAPL?range=1D",
      "/api/history/AAPL?range=1D",
      "/api/history/AAPL?range=1D&sessions=all",
    ]);
  });

  // eodgooch/OpenTerminal#224: warmup bars come before the window, marked by X-Window-Start.
  it("asks for warmup bars only when told to, and splits them off the window", async () => {
    const windowStart = storedBars[30].time;
    const fetchMock = stubFetch(200, storedBars, { "X-Window-Start": String(windowStart) });

    const history = await fetchHistory("AAPL", "1Y", "core", 200);

    expect(fetchMock).toHaveBeenCalledWith("/api/history/AAPL?range=1Y&warmup=200");
    expect(history.warmup).toEqual(storedBars.slice(0, 30));
    expect(history.candles).toEqual(storedBars.slice(30));
  });

  it("treats every bar as the window when the window start is missing", async () => {
    stubFetch(200, storedBars);

    const history = await fetchHistory("AAPL", "1Y", "core", 200);

    expect(history.warmup).toEqual([]);
    expect(history.candles).toEqual(storedBars);
  });

  it("sends warmup alongside sessions=all, and nothing with warmup 0", async () => {
    const fetchMock = stubFetch(200, storedBars);

    await fetchHistory("AAPL", "1D", "all", 50);
    const plain = await fetchHistory("AAPL", "6M", "core", 0);

    expect(fetchMock.mock.calls.map((c: unknown[]) => c[0])).toEqual([
      "/api/history/AAPL?range=1D&sessions=all&warmup=50",
      "/api/history/AAPL?range=6M",
    ]);
    expect(plain).not.toHaveProperty("warmup");
  });

  it("throws the server's error when nothing is stored", async () => {
    stubFetch(502, { error: "All data providers are temporarily unavailable. Try again shortly." });

    await expect(fetchHistory("NONE", "6M")).rejects.toThrow("All data providers are temporarily unavailable");
  });

  // Indicators run on whatever candles the response carries, stored or fresh.
  it("feeds stored bars to the BOLL/RSI/MACD/SMA indicators", async () => {
    stubFetch(200, storedBars, { "X-Data-As-Of": "2026-12-03T14:50:00.000Z", "X-Data-Stale": "true" });
    const { candles } = await fetchHistory("AAPL", "1Y");

    const boll = bollinger(candles);
    const finite = (pts: { value: number }[]) => pts.length > 0 && pts.every((p) => Number.isFinite(p.value));
    expect(finite(sma(candles, 20))).toBe(true);
    expect(finite(rsi(candles))).toBe(true);
    expect(finite(boll.upper) && finite(boll.middle) && finite(boll.lower)).toBe(true);
    const m = macd(candles);
    expect(finite(m.macd) && finite(m.signal) && finite(m.histogram)).toBe(true);
  });
});

// #158: the page of older bars a chart scrolled left asks for.
describe("fetchBarsBefore", () => {
  it("asks for the bars before a time at the window's Bar Interval, in the chart's sessions", async () => {
    const fetchMock = stubFetch(200, storedBars.slice(0, 3));

    const older = await fetchBarsBefore("BRK-B", "1D", "all", 1_780_000_000, 500);
    await fetchBarsBefore("AAPL", "6M", "core", 1_780_000_000, 500);

    expect(older).toEqual(storedBars.slice(0, 3));
    expect(fetchMock.mock.calls.map((c) => (c as unknown[])[0])).toEqual([
      "/api/history/BRK-B?range=1D&sessions=all&before=1780000000&bars=500",
      "/api/history/AAPL?range=6M&before=1780000000&bars=500",
    ]);
  });

  it("throws the server's error", async () => {
    stubFetch(502, { error: "All data providers are temporarily unavailable." });

    await expect(fetchBarsBefore("AAPL", "6M", "core", 1, 500)).rejects.toThrow("All data providers");
  });

  it("asks for the bars before a time at another Bar Interval (#159)", async () => {
    const fetchMock = stubFetch(200, []);

    await fetchBarsBefore("AAPL", "1M", "core", 1_780_000_000, 500, "4h");

    expect((fetchMock.mock.calls[0] as unknown[])[0]).toBe("/api/history/AAPL?range=1M&interval=4h&before=1780000000&bars=500");
  });
});

// #159: a Chart Window at a Bar Interval other than its own.
describe("fetchHistory at another Bar Interval", () => {
  it("names the interval, and leaves it out otherwise", async () => {
    const fetchMock = stubFetch(200, []);

    await fetchHistory("AAPL", "1D", "all", 200, "1m");
    await fetchHistory("AAPL", "1D", "core", 200);

    expect(fetchMock.mock.calls.map((c) => (c as unknown[])[0])).toEqual([
      "/api/history/AAPL?range=1D&sessions=all&interval=1m&warmup=200",
      "/api/history/AAPL?range=1D&warmup=200",
    ]);
  });

  it("throws a HistoryError carrying the server's code", async () => {
    stubFetch(404, { error: "None of the Market Data Sources serves 1m Price Bars for X.", code: NO_INTERVAL_BARS_CODE });

    const err = await fetchHistory("X", "1D", "core", 0, "1m").catch((e: unknown) => e);

    expect(err).toBeInstanceOf(HistoryError);
    expect(err).toMatchObject({ code: "no_interval_bars", message: "None of the Market Data Sources serves 1m Price Bars for X." });
  });
});

describe("asOfLabel", () => {
  it("labels stale bars with their as-of time", () => {
    expect(asOfLabel({ asOf: Date.UTC(2026, 11, 3, 14, 50), stale: true })).toMatch(/^AS OF Dec \d+, \d\d:\d\d$/);
  });

  it("is null for fresh bars, an unknown time, or no response", () => {
    expect(asOfLabel({ asOf: Date.UTC(2026, 11, 3, 14, 50), stale: false })).toBeNull();
    expect(asOfLabel({ asOf: null, stale: true })).toBeNull();
    expect(asOfLabel(undefined)).toBeNull();
  });
});
