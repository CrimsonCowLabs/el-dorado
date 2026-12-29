import { afterEach, describe, expect, it, vi } from "vitest";
import { history, orderBook, quote } from "./binance.js";

function mockFetchOnce(body: unknown) {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => body,
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("binance provider URL encoding", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("encodes query-string-breaking characters in orderBook's symbol", async () => {
    const fetchMock = mockFetchOnce({ bids: [], asks: [] });
    await orderBook("AAA&limit=5000");
    const url = fetchMock.mock.calls[0][0] as string;
    expect(url).not.toContain("&limit=5000USDT");
    expect(url).toContain("symbol=" + encodeURIComponent("AAA&limit=5000".toUpperCase() + "USDT"));
    // exactly one `&` (the intended separator before &limit=20) survives unescaped
    expect(url.split("&").length).toBe(2);
  });

  it("encodes the symbol in quote()", async () => {
    const fetchMock = mockFetchOnce({
      lastPrice: "1", priceChange: "0", priceChangePercent: "0", openPrice: "1",
      highPrice: "1", lowPrice: "1", prevClosePrice: "1", bidPrice: "1", askPrice: "1", volume: "1",
    });
    await quote("AAA#bogus");
    const url = fetchMock.mock.calls[0][0] as string;
    expect(url).toContain(encodeURIComponent("AAA#bogus".toUpperCase() + "USDT"));
    expect(url).not.toContain("#bogus");
  });

  it("encodes the symbol in history()", async () => {
    const fetchMock = mockFetchOnce([]);
    await history("AAA&x=1", "6M");
    const url = fetchMock.mock.calls[0][0] as string;
    expect(url).toContain(encodeURIComponent("AAA&x=1".toUpperCase() + "USDT"));
    expect(url.split("&").length).toBe(3); // symbol, interval, limit only
  });

  it("asks history() for the klines before a window's first one, at its interval, for warmup bars (eodgooch/OpenTerminal#228)", async () => {
    const fetchMock = mockFetchOnce([]);
    await history("BTC", "1D", { before: 1_800_000_000, bars: 200 });
    const url = new URL(fetchMock.mock.calls[0][0] as string);
    expect(url.searchParams.get("interval")).toBe("5m");
    expect(url.searchParams.get("endTime")).toBe("1799999999999");
    expect(url.searchParams.get("limit")).toBe("200");
  });

  it("asks for a day of 1m klines in two requests, the latest then the ones before them (#159)", async () => {
    const row = (openMs: number) => [openMs, "1", "1", "1", "1", "1"];
    const latest = Array.from({ length: 1000 }, (_, i) => row(1_800_000_000_000 + i * 60_000));
    const earlier = Array.from({ length: 440 }, (_, i) => row(1_800_000_000_000 - (440 - i) * 60_000));
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, json: async () => latest })
      .mockResolvedValueOnce({ ok: true, json: async () => earlier });
    vi.stubGlobal("fetch", fetchMock);

    const candles = await history("BTC", "1D@1m");

    expect(candles).toHaveLength(1440);
    expect(candles.every((c, i) => i === 0 || c.time - candles[i - 1].time === 60)).toBe(true);
    const [first, second] = fetchMock.mock.calls.map(([u]) => new URL(u as string).searchParams);
    expect([first.get("interval"), first.get("limit"), first.get("endTime")]).toEqual(["1m", "1000", null]);
    expect([second.get("limit"), second.get("endTime")]).toEqual(["440", String(1_800_000_000_000 - 1)]);
  });

  it("fails fast when a request hangs past PROVIDER_FETCH_TIMEOUT_MS instead of hanging forever", async () => {
    const ORIGINAL_TIMEOUT = process.env.PROVIDER_FETCH_TIMEOUT_MS;
    process.env.PROVIDER_FETCH_TIMEOUT_MS = "50";
    vi.resetModules();
    try {
      const fetchMock = vi.fn((_url: string, opts?: { signal?: AbortSignal }) => {
        // Never resolves on its own — only rejects once the timeout's AbortSignal fires.
        return new Promise((_resolve, reject) => {
          opts?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        });
      });
      vi.stubGlobal("fetch", fetchMock);
      const { quote: quoteFresh } = await import("./binance.js");
      await expect(quoteFresh("BTC")).rejects.toThrow();
    } finally {
      if (ORIGINAL_TIMEOUT === undefined) delete process.env.PROVIDER_FETCH_TIMEOUT_MS;
      else process.env.PROVIDER_FETCH_TIMEOUT_MS = ORIGINAL_TIMEOUT;
      vi.resetModules();
    }
  });
});
