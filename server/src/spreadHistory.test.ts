import { describe, expect, it, vi } from "vitest";
import type { HistoryResult, PriceHistoryService } from "./priceHistory.js";
import { withSpreads } from "./spreadHistory.js";
import { SpreadError } from "./spreads.js";

const bar = (time: number, close: number) => ({ time, open: close, high: close, low: close, close, volume: 10 });

/** A fake service: each symbol's bars at `bars`, its freshness at `meta`. */
function fakeService(bars: Record<string, number[][]>, meta: Record<string, Partial<HistoryResult>> = {}): PriceHistoryService {
  const candles = (s: string) => {
    const b = bars[s];
    if (!b) throw new Error(`no bars for ${s}`);
    return b.map(([t, c]) => bar(t, c));
  };
  return {
    getHistory: vi.fn(async (s: string) => candles(s)),
    getHistoryWithFreshness: vi.fn(async (s: string) => ({ candles: candles(s), asOf: 1000, stale: false, ...meta[s] })),
    getDailyHistory: vi.fn(async (s: string) => candles(s)),
    getFullDailyHistory: vi.fn(async (s: string) => ({ candles: candles(s), asOf: 1000, stale: false, ...meta[s] })),
    getBarsBefore: vi.fn(async (s: string) => candles(s)),
  };
}

describe("withSpreads", () => {
  const bars = {
    AAPL: [[1, 10], [2, 12], [3, 14]],
    SPY: [[1, 5], [3, 7], [4, 8]],
    "BRK-B": [[1, 1]],
  };

  it("passes a plain symbol straight through", async () => {
    const inner = fakeService(bars);
    const service = withSpreads(inner);
    await service.getHistoryWithFreshness("AAPL", "6M", "core", 20);
    expect(inner.getHistoryWithFreshness).toHaveBeenCalledWith("AAPL", "6M", "core", 20);
    await service.getBarsBefore("BRK-B", "1D", 100, 50, "all");
    expect(inner.getBarsBefore).toHaveBeenCalledWith("BRK-B", "1D", 100, 50, "all");
  });

  it("reads each of a Spread's symbols at the same window and works its bars out where all have one", async () => {
    const inner = fakeService(bars);
    const service = withSpreads(inner);
    const result = await service.getHistoryWithFreshness("aapl/spy", "1D@30m", "all", 5);
    expect(vi.mocked(inner.getHistoryWithFreshness).mock.calls).toEqual([
      ["AAPL", "1D@30m", "all", 5],
      ["SPY", "1D@30m", "all", 5],
    ]);
    expect(result.candles.map((c) => [c.time, c.close])).toEqual([
      [1, 2],
      [3, 2],
    ]);
    expect(await service.getHistory("AAPL - SPY", "6M")).toHaveLength(2);
    expect((await service.getBarsBefore("AAPL - SPY", "6M", 10, 5)).map((c) => c.close)).toEqual([5, 7]);
    expect((await service.getDailyHistory("AAPL + SPY", 0)).map((c) => c.close)).toEqual([15, 21]);
    expect((await service.getFullDailyHistory("2 * AAPL", 0)).candles.map((c) => c.close)).toEqual([20, 24, 28]);
  });

  it("is as fresh as its stalest symbol, and starts its window where every symbol's has started", async () => {
    const inner = fakeService(bars, {
      AAPL: { asOf: 500, stale: true, windowStart: 2 },
      SPY: { asOf: 900, windowStart: 3 },
    });
    const result = await withSpreads(inner).getHistoryWithFreshness("AAPL / SPY", "6M", "core", 2);
    expect(result).toMatchObject({ asOf: 500, stale: true, windowStart: 3 });
    expect(result.emptyWindow).toBeUndefined();
  });

  it("has no asOf when a symbol has none, and an empty window when one symbol's is", async () => {
    const inner = fakeService(bars, { AAPL: { asOf: null, emptyWindow: true, windowStart: 3 }, SPY: { windowStart: 3 } });
    const result = await withSpreads(inner).getHistoryWithFreshness("AAPL / SPY", "YTD", "core", 2);
    expect(result.asOf).toBeNull();
    expect(result.emptyWindow).toBe(true);
    // Only the warmup bars before the window.
    expect(result.candles.map((c) => c.time)).toEqual([1]);
  });

  it("throws a SpreadError for an expression it can't read, and a symbol's own failure as it is", async () => {
    const service = withSpreads(fakeService(bars));
    await expect(service.getHistoryWithFreshness("AAPL +", "6M")).rejects.toBeInstanceOf(SpreadError);
    await expect(service.getHistoryWithFreshness("AAPL / NOPE", "6M")).rejects.toThrow("no bars for NOPE");
  });
});

describe("withSpreads with a bracketed symbol", () => {
  it("reads the symbol it brackets", async () => {
    const inner = fakeService({ AAPL: [[1, 1]] });
    await withSpreads(inner).getHistoryWithFreshness("(aapl)", "6M");
    expect(inner.getHistoryWithFreshness).toHaveBeenCalledWith("AAPL", "6M", undefined, undefined);
  });
});
