import { describe, expect, it, vi } from "vitest";
import {
  createPriceHistoryService,
  type Candle,
  type CandleSource,
  type PriceHistorySources,
} from "./priceHistory.js";

// Each test uses its own symbol: the service caches per symbol and window in
// the process-wide cache, so a reused symbol would be served from cache.

const bar = (close: number): Candle => ({ time: close, open: close, high: close, low: close, close, volume: 0 });

const failing = (name: string): CandleSource => vi.fn(async () => Promise.reject(new Error(`${name} down`)));

/** Sources that all fail, recording call order; override the ones a test needs. */
function sources(overrides: Partial<PriceHistorySources> = {}) {
  const calls: string[] = [];
  const track = (name: string, src: CandleSource): CandleSource =>
    vi.fn(async (symbol: string, window: string) => {
      calls.push(name);
      return src(symbol, window);
    });
  const base: PriceHistorySources = {
    nasdaq: failing("nasdaq"),
    yahoo: failing("yahoo"),
    stooq: failing("stooq"),
    finnhub: failing("finnhub"),
    binance: failing("binance"),
    vix: failing("vix"),
    appendTodaysBar: vi.fn(async (_s: string, candles: Candle[]) => [...candles, bar(999)]),
    ...overrides,
  };
  const tracked: PriceHistorySources = {
    ...base,
    nasdaq: track("nasdaq", base.nasdaq),
    yahoo: track("yahoo", base.yahoo),
    stooq: track("stooq", base.stooq),
    finnhub: track("finnhub", base.finnhub),
    binance: track("binance", base.binance),
    vix: track("vix", base.vix),
  };
  return { sources: tracked, calls };
}

describe("price-history service: provider order per window", () => {
  it.each(["1D", "5D"])("tries yahoo, nasdaq, stooq, finnhub in that order for intraday window %s", async (window) => {
    const { sources: s, calls } = sources();
    const service = createPriceHistoryService(s);

    await expect(service.getHistory(`ORDERINTRA${window}`, window)).rejects.toThrow();

    expect(calls).toEqual(["yahoo", "nasdaq", "stooq", "finnhub"]);
  });

  it.each(["1M", "6M", "YTD", "1Y", "5Y", "MAX"])(
    "tries nasdaq, yahoo, stooq, finnhub in that order for daily window %s",
    async (window) => {
      const { sources: s, calls } = sources();
      const service = createPriceHistoryService(s);

      await expect(service.getHistory(`ORDERDAILY${window}`, window)).rejects.toThrow();

      expect(calls).toEqual(["nasdaq", "yahoo", "stooq", "finnhub"]);
    }
  );

  it("returns the first provider that succeeds without trying the rest", async () => {
    const { sources: s, calls } = sources({ yahoo: async () => [bar(1)] });
    const service = createPriceHistoryService(s);

    await expect(service.getHistory("FIRSTWINS", "6M")).resolves.toEqual([bar(1)]);
    expect(calls).toEqual(["nasdaq", "yahoo"]);
  });

  it("passes the requested window through to the provider", async () => {
    const yahoo = vi.fn(async () => [bar(1)]);
    const { sources: s } = sources({ yahoo });
    const service = createPriceHistoryService(s);

    await service.getHistory("WINDOWPASS", "1D");

    expect(yahoo).toHaveBeenCalledWith("WINDOWPASS", "1D");
  });
});

describe("price-history service: Nasdaq's synthetic today bar", () => {
  it("patches Nasdaq's daily-window result with the today bar", async () => {
    const { sources: s } = sources({ nasdaq: async () => [bar(1)] });
    const service = createPriceHistoryService(s);

    await expect(service.getHistory("TODAYDAILY", "1Y")).resolves.toEqual([bar(1), bar(999)]);
    expect(s.appendTodaysBar).toHaveBeenCalledWith("TODAYDAILY", [bar(1)]);
  });

  it("leaves Nasdaq's intraday-window result unpatched", async () => {
    const { sources: s } = sources({ nasdaq: async () => [bar(1)] });
    const service = createPriceHistoryService(s);

    await expect(service.getHistory("TODAYINTRA", "1D")).resolves.toEqual([bar(1)]);
    expect(s.appendTodaysBar).not.toHaveBeenCalled();
  });

  it("does not patch other providers' results", async () => {
    const { sources: s } = sources({ yahoo: async () => [bar(2)] });
    const service = createPriceHistoryService(s);

    await expect(service.getHistory("TODAYYAHOO", "6M")).resolves.toEqual([bar(2)]);
    expect(s.appendTodaysBar).not.toHaveBeenCalled();
  });
});

describe("price-history service: crypto and VIX routing", () => {
  it("routes a crypto symbol to Binance only", async () => {
    const { sources: s, calls } = sources({ binance: async () => [bar(3)] });
    const service = createPriceHistoryService(s);

    await expect(service.getHistory("BTC", "5D")).resolves.toEqual([bar(3)]);
    expect(calls).toEqual(["binance"]);
    expect(s.binance).toHaveBeenCalledWith("BTC", "5D");
  });

  it.each(["^VIX", "VIX", "vix"])("routes %s to the FRED VIX source only", async (symbol) => {
    const { sources: s, calls } = sources({ vix: async () => [bar(4)] });
    const service = createPriceHistoryService(s);

    // Distinct windows per case so the shared per-window cache can't answer.
    const window = { "^VIX": "1M", VIX: "YTD", vix: "MAX" }[symbol]!;
    await expect(service.getHistory(symbol, window)).resolves.toEqual([bar(4)]);
    expect(calls).toEqual(["vix"]);
  });

  it("does not fall back to equity providers when Binance fails", async () => {
    const { sources: s, calls } = sources();
    const service = createPriceHistoryService(s);

    await expect(service.getHistory("ETH", "1Y")).rejects.toThrow("binance down");
    expect(calls).toEqual(["binance"]);
  });
});

describe("price-history service: failures and caching", () => {
  it("throws an error naming every provider's failure when all of them fail", async () => {
    const { sources: s } = sources();
    const service = createPriceHistoryService(s);

    await expect(service.getHistory("ALLFAIL", "6M")).rejects.toThrow(
      "nasdaq: nasdaq down | yahoo: yahoo down | stooq: stooq down | finnhub: finnhub down"
    );
  });

  it("caches results per symbol and window", async () => {
    const yahoo = vi.fn(async () => [bar(5)]);
    const { sources: s } = sources({ yahoo });
    const service = createPriceHistoryService(s);

    await service.getHistory("CACHEPER", "1D");
    await service.getHistory("CACHEPER", "1D");
    expect(yahoo).toHaveBeenCalledTimes(1);

    await service.getHistory("CACHEPER", "5D");
    expect(yahoo).toHaveBeenCalledTimes(2);
  });
});
