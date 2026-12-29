import { afterEach, describe, expect, it, vi } from "vitest";

// FETCH_TIMEOUT_MS is read once at module load, so the env var must be set
// before the module is imported.
process.env.PROVIDER_FETCH_TIMEOUT_MS = "50";

const { dailyHistory, history, intradayHistory, quotes } = await import("./yahoo.js");

/** A fetch mock that never resolves on its own — only rejects once the caller's AbortSignal fires. */
function mockHangingFetch() {
  const fetchMock = vi.fn((_url: string, opts?: RequestInit) => {
    return new Promise((_resolve, reject) => {
      const signal = opts?.signal;
      if (!signal) return; // no signal means it would hang forever — the bug this guards against
      signal.addEventListener("abort", () => reject(new Error("aborted")));
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("yahoo provider fetch timeout", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("history() rejects quickly when the upstream fetch hangs, instead of hanging forever", async () => {
    mockHangingFetch();
    const start = Date.now();
    await expect(history("AAPL", "1mo", "1d")).rejects.toThrow();
    expect(Date.now() - start).toBeLessThan(1000);
  });

  it("history()'s fetch call carries an AbortSignal", async () => {
    const fetchMock = mockHangingFetch();
    await expect(history("AAPL", "1mo", "1d")).rejects.toThrow();
    const opts = fetchMock.mock.calls[0][1] as RequestInit;
    expect(opts.signal).toBeInstanceOf(AbortSignal);
  });

  it("quotes() (which first fetches a crumb/cookie session) rejects quickly when the upstream hangs", async () => {
    mockHangingFetch();
    const start = Date.now();
    await expect(quotes(["AAPL"])).rejects.toThrow();
    expect(Date.now() - start).toBeLessThan(1000);
  });
});

describe("yahoo dailyHistory", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("asks for an explicit daily period starting at the given time", async () => {
    const fetchMock = vi.fn(async (_url: string) => ({
      ok: true,
      status: 200,
      json: async () => ({
        chart: {
          result: [
            { timestamp: [1700000000], indicators: { quote: [{ open: [1], high: [2], low: [0.5], close: [1.5], volume: [10] }] } },
          ],
        },
      }),
    }));
    vi.stubGlobal("fetch", fetchMock);

    const candles = await dailyHistory("AAPL", 1699500000);

    const url = new URL(fetchMock.mock.calls[0][0]);
    expect(url.searchParams.get("period1")).toBe("1699500000");
    expect(Number(url.searchParams.get("period2"))).toBeGreaterThan(Date.now() / 1000);
    expect(url.searchParams.get("interval")).toBe("1d");
    expect(url.searchParams.has("range")).toBe(false);
    // Daily bars stay regular hours only (eodgooch/OpenTerminal#215).
    expect(url.searchParams.get("includePrePost")).toBe("false");
    expect(candles).toEqual([{ time: 1700000000, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 }]);
  });
});

describe("yahoo intradayHistory", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function mockChart() {
    const fetchMock = vi.fn(async (_url: string) => ({
      ok: true,
      status: 200,
      json: async () => ({ chart: { result: [{ timestamp: [], indicators: { quote: [{}] } }] } }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("asks for an explicit period at the given interval", async () => {
    const fetchMock = mockChart();

    await intradayHistory("AAPL", "5m", 1699500000, 1699600000);

    const url = new URL(fetchMock.mock.calls[0][0]);
    expect(url.searchParams.get("period1")).toBe("1699500000");
    expect(url.searchParams.get("period2")).toBe("1699600000");
    expect(url.searchParams.get("interval")).toBe("5m");
    expect(url.searchParams.has("range")).toBe(false);
  });

  it("asks for the early and late sessions' bars too (eodgooch/OpenTerminal#215)", async () => {
    const fetchMock = mockChart();

    await intradayHistory("AAPL", "1h", 1699500000);

    const url = new URL(fetchMock.mock.calls[0][0]);
    expect(url.searchParams.getAll("includePrePost")).toEqual(["true"]);
  });

  it("asks for 1m bars a week at a time, from no further back than Yahoo's 30 days (#159)", async () => {
    const fetchMock = mockChart();
    const now = Math.floor(Date.now() / 1000);
    const DAY = 86_400;

    await intradayHistory("AAPL", "1m", now - 40 * DAY, now);

    const periods = fetchMock.mock.calls.map(([u]) => {
      const url = new URL(u);
      expect(url.searchParams.get("interval")).toBe("1m");
      return [Number(url.searchParams.get("period1")), Number(url.searchParams.get("period2"))];
    });
    expect(periods).toHaveLength(5);
    expect(periods[0][0]).toBeGreaterThanOrEqual(now - 30 * DAY);
    expect(periods.every(([from, to]) => to - from <= 7 * DAY)).toBe(true);
    expect(periods.every(([from], i) => i === 0 || from === periods[i - 1][1])).toBe(true);
    expect(periods.at(-1)![1]).toBe(now);
  });

  it("runs an open-ended period past now, so the forming bar is inside it", async () => {
    const fetchMock = mockChart();

    await intradayHistory("AAPL", "1h", 1699500000);

    const url = new URL(fetchMock.mock.calls[0][0]);
    expect(url.searchParams.get("interval")).toBe("1h");
    expect(Number(url.searchParams.get("period2"))).toBeGreaterThan(Date.now() / 1000);
  });
});
