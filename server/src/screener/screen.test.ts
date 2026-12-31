import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openPriceBarStore } from "../priceBarStore.js";
import { registerCoreIndicators } from "../indicators/builtins.js";
import type { ReadHistory } from "../indicators/forSymbol.js";
import { createIndicatorRegistry } from "../indicators/registry.js";
import { createPriceHistoryService, isDailyRange, NoPriceDataError, type Candle, type HistoryResult } from "../priceHistory.js";
import type { IndicatorLineRef } from "../priceAlerts/alerts.js";
import type { Condition } from "../priceAlerts/conditions.js";
import universe from "../data/sp500-nasdaq100.json" with { type: "json" };
import { runScreen, SCREEN_CONCURRENCY, SCREEN_TIME_BOUND_MS, screenInputOf, screenInputProblem, type ScreenRow } from "./screen.js";

// The Screener (#202): a condition list run over a universe on 1D Price Bars. The bars are a fake
// history, so no provider is called.

const DAY = 86_400;
const registry = createIndicatorRegistry();
registerCoreIndicators(registry);
const sma = (length: number): IndicatorLineRef => ({ indicator: "sma", params: { length }, output: "sma" });
const rsi: IndicatorLineRef = { indicator: "rsi", params: { length: 14 }, output: "rsi" };

/** A fake stored history: each symbol's closes, one a day, its last on 2026-12-30. */
function historyOf(closes: Record<string, number[]>, reads: string[] = []): ReadHistory {
  return async (symbol, window, sessions, warmup) => {
    reads.push(`${symbol}|${window}|${sessions}|${warmup}`);
    const series = closes[symbol];
    if (!series) throw new NoPriceDataError(symbol);
    const last = Date.parse("2026-12-30T00:00:00Z") / 1000;
    const candles = series.map((close, i) => ({ time: last - (series.length - 1 - i) * DAY, open: close, high: close, low: close, close, volume: 1000 }));
    const result: HistoryResult = { candles, asOf: 0, stale: false, windowStart: candles[Math.min(warmup, candles.length - 1)]?.time };
    return result;
  };
}

const rising = (n: number, from = 100) => Array.from({ length: n }, (_, i) => from + i);
const falling = (n: number, from = 300) => Array.from({ length: n }, (_, i) => from - i);
const rowOf = (rows: ScreenRow[], symbol: string) => rows.find((r) => r.symbol === symbol);

describe("screenInputProblem", () => {
  const above: Condition = { condition: "greater-than", price: 100 };
  it("takes a Watchlist or the S&P 500 and one to five conditions on the price or an Indicator", () => {
    expect(screenInputProblem({ universe: { kind: "sp500" }, conditions: [above] })).toBeNull();
    expect(
      screenInputProblem({
        universe: { kind: "watchlist", watchlistId: 3 },
        conditions: [{ condition: "greater-than", price: 0, target: { kind: "indicator", of: "price", against: sma(200) } }],
      })
    ).toBeNull();
  });

  it("refuses anything else, saying what is wrong", () => {
    expect(screenInputProblem({ universe: { kind: "nasdaq" }, conditions: [above] })).toMatch(/Watchlist .* or the S&P 500/);
    expect(screenInputProblem({ universe: { kind: "watchlist" }, conditions: [above] })).toMatch(/Watchlists by its id/);
    expect(screenInputProblem({ universe: { kind: "sp500" }, conditions: [] })).toMatch(/at least one/);
    expect(screenInputProblem({ universe: { kind: "sp500" }, conditions: Array(6).fill(above) })).toMatch(/at most 5/);
    expect(screenInputProblem({ universe: { kind: "sp500" }, conditions: [above, { condition: "crossing", price: 1, target: { kind: "drawing", drawingId: "d1" } }] })).toBe(
      "Condition 2: A screen's conditions are on the price or an Indicator: a line Drawing is on one symbol."
    );
    expect(screenInputProblem({ universe: { kind: "sp500" }, conditions: [{ ...above, symbol: "AAPL" }] })).toMatch(/name no symbol/);
    // The rest is a Price Alert's condition's own check.
    expect(screenInputProblem({ universe: { kind: "sp500" }, conditions: [{ condition: "above", price: 1 }] })).toMatch(/condition is one of/);
  });

  it("keeps only a screen's own fields", () => {
    const sent = { universe: { kind: "watchlist", watchlistId: 2, name: "x" }, conditions: [{ ...above, extra: 1 }], extra: true };
    expect(screenInputOf(sent as never)).toEqual({ universe: { kind: "watchlist", watchlistId: 2 }, conditions: [above] });
  });
});

describe("runScreen", () => {
  afterEach(() => vi.useRealTimers());

  it("answers each symbol matching or not, with each condition's values at its last 1D bar", async () => {
    const reads: string[] = [];
    const readHistory = historyOf({ UP: rising(250), DOWN: falling(250) }, reads);
    const conditions: Condition[] = [
      { condition: "greater-than", price: 0, target: { kind: "indicator", of: "price", against: sma(200) } },
      { condition: "greater-than", price: 150 },
    ];
    const { rows, timedOut } = await runScreen({ registry, readHistory }, conditions, ["UP", "DOWN"]);
    expect(timedOut).toBe(false);
    const up = rowOf(rows, "UP");
    expect(up).toMatchObject({ outcome: "match", barTime: Date.parse("2026-12-30T00:00:00Z") / 1000 });
    // The close 349 against its SMA 200 (the average of 150..349), then against the level.
    expect(up?.outcome !== "missing" && up?.values).toEqual([
      { value: 349, level: 249.5, met: true },
      { value: 349, level: 150, met: true },
    ]);
    expect(rowOf(rows, "DOWN")).toMatchObject({ outcome: "no-match" });
    // The 1Y window in core, with SMA 200's warmup for the Indicator and none for the price.
    expect(reads).toContain("UP|1Y|core|200");
    expect(reads).toContain("UP|1Y|core|0");
  });

  it("reads a crossing as crossed on the last bar", async () => {
    // RSI falls under 30 on the last bar only for DIP; it has been under it for a while for LOW.
    const dip = [...rising(60), 158, 150, 140, 125];
    const low = [...rising(60), ...falling(30, 159)];
    const readHistory = historyOf({ DIP: dip, LOW: low });
    const conditions: Condition[] = [{ condition: "crossing-down", price: 30, target: { kind: "indicator", of: rsi, against: "level" } }];
    const { rows } = await runScreen({ registry, readHistory }, conditions, ["DIP", "LOW"]);
    expect(rowOf(rows, "DIP")).toMatchObject({ outcome: "match" });
    expect(rowOf(rows, "LOW")).toMatchObject({ outcome: "no-match" });

    // The price crossing a level, too.
    const price: Condition[] = [{ condition: "crossing-up", price: 110 }];
    const crossed = await runScreen({ registry, readHistory: historyOf({ X: [105, 108, 112], Y: [111, 112, 113] }) }, price, ["X", "Y"]);
    expect(crossed.rows.map((r) => r.outcome)).toEqual(["match", "no-match"]);
  });

  it("reports missing history, never a non-match", async () => {
    const readHistory: ReadHistory = async (symbol, ...rest) => {
      if (symbol === "DOWN") throw new Error("every provider failed");
      return historyOf({ NEW: rising(30), ONE: [100], EMPTY: [] })(symbol, ...rest);
    };
    const conditions: Condition[] = [{ condition: "greater-than", price: 0, target: { kind: "indicator", of: "price", against: sma(200) } }];
    const { rows } = await runScreen({ registry, readHistory }, conditions, ["NEW", "GONE", "DOWN", "EMPTY"]);
    expect(rows).toEqual([
      { symbol: "NEW", outcome: "missing", reason: "too little history for SMA 200" },
      { symbol: "GONE", outcome: "missing", reason: "no Price Bars for GONE" },
      { symbol: "DOWN", outcome: "missing", reason: "couldn't be read: every provider failed" },
      { symbol: "EMPTY", outcome: "missing", reason: "no 1D Price Bars for EMPTY" },
    ]);
    // A crossing needs the bar before.
    const crossing = await runScreen({ registry, readHistory }, [{ condition: "crossing", price: 1 }, { condition: "greater-than", price: 1 }], ["ONE"]);
    expect(crossing.rows).toEqual([{ symbol: "ONE", outcome: "missing", reason: "Condition 1: too little history for the price" }]);
  });

  it("reads at most SCREEN_CONCURRENCY symbols at once", async () => {
    let running = 0;
    let most = 0;
    const base = historyOf(Object.fromEntries(universe.tickers.map((t) => [t, rising(5)])));
    const readHistory: ReadHistory = async (...args) => {
      running++;
      most = Math.max(most, running);
      await new Promise((r) => setTimeout(r, 1));
      running--;
      return base(...args);
    };
    await runScreen({ registry, readHistory }, [{ condition: "greater-than", price: 1 }], universe.tickers.slice(0, 40));
    expect(most).toBe(SCREEN_CONCURRENCY);
  });

  it("runs the S&P 500 list within its time bound when every symbol's bars must be fetched", async () => {
    vi.useFakeTimers();
    // None stored yet: a symbol's first read fetches its 1D series, taking a second; it is then
    // stored, so its other reads (another warmup) are served from the store at once.
    const base = historyOf(Object.fromEntries(universe.tickers.map((t) => [t, rising(250)])));
    const fetched = new Set<string>();
    const readHistory: ReadHistory = async (symbol, ...rest) => {
      if (!fetched.has(symbol)) {
        await new Promise((r) => setTimeout(r, 1000));
        fetched.add(symbol);
      }
      return base(symbol, ...rest);
    };
    const start = Date.now();
    const conditions: Condition[] = [
      { condition: "greater-than", price: 0, target: { kind: "indicator", of: "price", against: sma(50) } },
      { condition: "greater-than", price: 10 },
    ];
    let finishedAt = Infinity;
    const run = runScreen({ registry, readHistory }, conditions, universe.tickers).finally(() => (finishedAt = Date.now()));
    await vi.advanceTimersByTimeAsync(SCREEN_TIME_BOUND_MS);
    const { rows, timedOut } = await run;
    expect(universe.tickers.length).toBeGreaterThan(490);
    expect(timedOut).toBe(false);
    expect(rows.filter((r) => r.outcome === "match")).toHaveLength(universe.tickers.length);
    // It answered well inside the bound: a second for each SCREEN_CONCURRENCY symbols.
    expect(Date.now() - start).toBeLessThanOrEqual(SCREEN_TIME_BOUND_MS);
    expect(finishedAt - start).toBeLessThanOrEqual(Math.ceil(universe.tickers.length / SCREEN_CONCURRENCY) * 1000);
  });

  it("answers by its time bound, reporting the symbols it didn't read in time", async () => {
    vi.useFakeTimers();
    const base = historyOf({ FAST: rising(5), SLOW: rising(5), NEXT: rising(5) });
    let release = () => {};
    const slow = new Promise<void>((r) => (release = r));
    const readHistory: ReadHistory = async (symbol, ...rest) => {
      if (symbol === "SLOW") await slow;
      return base(symbol, ...rest);
    };
    const run = runScreen({ registry, readHistory, concurrency: 1, timeBoundMs: 5000 }, [{ condition: "greater-than", price: 1 }], ["FAST", "SLOW", "NEXT"]);
    await vi.advanceTimersByTimeAsync(5000);
    const { rows, timedOut, settled } = await run;
    expect(timedOut).toBe(true);
    // The slow read carries on past the bound, and the run says when it is done.
    let done = false;
    void settled.then(() => (done = true));
    await vi.advanceTimersByTimeAsync(1000);
    expect(done).toBe(false);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(true);
    expect(rows.map((r) => [r.symbol, r.outcome])).toEqual([
      ["FAST", "match"],
      ["SLOW", "missing"],
      ["NEXT", "missing"],
    ]);
    expect(rowOf(rows, "NEXT")).toMatchObject({ reason: expect.stringMatching(/^not read in time: a run answers within 5 seconds/) });
  });

  it("stores the bars a run fetched, so the next run reads them with no fetch", async () => {
    const dir = mkdtempSync(join(tmpdir(), "eldorado-screen-"));
    const store = openPriceBarStore(join(dir, "price-bars.db"));
    try {
      // A year and a half of weekday bars, to Thursday 3 December 2026, read after its close.
      const now = new Date("2026-12-03T22:00:00Z");
      const days: Candle[] = [];
      for (let t = Date.parse("2025-06-02T00:00:00Z") / 1000; t <= now.getTime() / 1000; t += DAY) {
        const weekday = new Date(t * 1000).getUTCDay();
        if (weekday !== 0 && weekday !== 6) days.push({ time: t, open: 1, high: 1, low: 1, close: 100 + days.length, volume: 1 });
      }
      const fetched: string[] = [];
      const failing = async () => Promise.reject(new Error("down"));
      const service = createPriceHistoryService(
        {
          nasdaq: async (symbol, request) => {
            fetched.push(symbol);
            return isDailyRange(request) ? days.filter((c) => c.time >= request.dailyFrom) : days;
          },
          yahoo: failing,
          stooq: failing,
          finnhub: failing,
          binance: failing,
          vix: failing,
          appendTodaysBar: async (_symbol, candles) => candles,
        },
        { store, now: () => now }
      );
      const readHistory: ReadHistory = (symbol, window, sessions, warmup) => service.getHistoryWithFreshness(symbol, window, sessions, warmup);
      const conditions: Condition[] = [
        { condition: "greater-than", price: 0, target: { kind: "indicator", of: "price", against: sma(50) } },
        { condition: "greater-than", price: 100 },
      ];
      const symbols = ["SCREENSTORE1", "SCREENSTORE2"];
      const first = await runScreen({ registry, readHistory, now: () => now.getTime() }, conditions, symbols);
      expect(first.rows.map((r) => r.outcome)).toEqual(["match", "match"]);
      expect(fetched).toEqual(symbols);
      expect(store.getBars("SCREENSTORE1", "1d", 0, Infinity).length).toBeGreaterThan(300);

      const second = await runScreen({ registry, readHistory, now: () => now.getTime() }, conditions, symbols);
      expect(second.rows).toEqual(first.rows);
      expect(fetched).toEqual(symbols);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
