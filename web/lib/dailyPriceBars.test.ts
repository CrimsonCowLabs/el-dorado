import { describe, expect, it, vi } from "vitest";
import { createDailyPriceBarsReader } from "./dailyPriceBars";

const bar = { time: 1_458_000_000, open: 1, high: 2, low: 0.5, close: 1.5, volume: 100 };

function answer(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers });
}

describe("dailyPriceBars (Plugin API 2.12.0, #147)", () => {
  it("asks for a symbol's whole history and answers its bars with their freshness", async () => {
    const fetch = vi.fn(async () => answer(200, [bar], { "X-Data-As-Of": "2026-12-03T14:50:00.000Z", "X-Data-Stale": "true" }));
    const read = createDailyPriceBarsReader({ fetch, spacingMs: 0 });

    const result = await read("aapl");

    expect(fetch).toHaveBeenCalledWith("/api/daily-history/AAPL");
    expect(result).toEqual({ status: "ok", symbol: "AAPL", bars: [bar], asOf: Date.UTC(2026, 11, 3, 14, 50), stale: true });
  });

  it("passes `from` on as a date or as epoch seconds", async () => {
    const fetch = vi.fn(async () => answer(200, []));
    const read = createDailyPriceBarsReader({ fetch, spacingMs: 0 });

    await read("SPY", { from: "2016-03-15" });
    await read("SPY", { from: 1_458_000_000.7 });

    expect(fetch.mock.calls.map((c) => (c as unknown[])[0])).toEqual([
      "/api/daily-history/SPY?from=2016-03-15",
      "/api/daily-history/SPY?from=1458000000",
    ]);
  });

  it("tells a symbol with no price data apart from the providers failing", async () => {
    const fetch = vi.fn(async (url: string) =>
      url.includes("NOSUCH")
        ? answer(404, { error: "No price data for NOSUCH.", code: "no_price_data" })
        : answer(502, { error: "All data providers are temporarily unavailable. Try again shortly.", code: "unavailable" })
    );
    const read = createDailyPriceBarsReader({ fetch: fetch as unknown as typeof globalThis.fetch, spacingMs: 0 });

    await expect(read("NOSUCH")).resolves.toEqual({ status: "no_price_data", symbol: "NOSUCH" });
    await expect(read("DOWN")).resolves.toEqual({
      status: "unavailable",
      symbol: "DOWN",
      message: "All data providers are temporarily unavailable. Try again shortly.",
    });
  });

  it("never rejects: a network failure or a bad argument is unavailable", async () => {
    const read = createDailyPriceBarsReader({ fetch: vi.fn(async () => Promise.reject(new Error("offline"))), spacingMs: 0 });

    await expect(read("SPY")).resolves.toEqual({ status: "unavailable", symbol: "SPY", message: "offline" });
    await expect(read("SPY", { from: "last year" })).resolves.toMatchObject({ status: "unavailable" });
    await expect(read("")).resolves.toMatchObject({ status: "unavailable" });
  });

  it("sends many symbols' requests a few at a time, spaced apart, so the quotes on screen keep their share", async () => {
    let clock = 0;
    let active = 0;
    let maxActive = 0;
    const startedAt: number[] = [];
    const fetch = vi.fn(async () => {
      startedAt.push(clock);
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 1));
      active--;
      return answer(200, [bar]);
    });
    const read = createDailyPriceBarsReader({
      fetch,
      concurrency: 2,
      spacingMs: 500,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
    });

    const results = await Promise.all(["A", "B", "C", "D", "E", "F"].map((s) => read(s)));

    expect(results.every((r) => r.status === "ok")).toBe(true);
    expect(maxActive).toBeLessThanOrEqual(2);
    expect(startedAt.every((t, i) => i === 0 || t - startedAt[i - 1] >= 500)).toBe(true);
  });

  it("shares one request between the same asks while it waits", async () => {
    const fetch = vi.fn(async () => answer(200, [bar]));
    const read = createDailyPriceBarsReader({ fetch, spacingMs: 0 });

    const [a, b] = await Promise.all([read("SPY"), read("spy")]);

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(a).toEqual(b);
  });
});
