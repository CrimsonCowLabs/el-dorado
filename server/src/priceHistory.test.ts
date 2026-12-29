import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheDeletePrefix } from "./cache.js";
import { allStats } from "./providers/registry.js";
import { openPriceBarStore, type PriceBarStore } from "./priceBarStore.js";
import {
  createPriceHistoryService,
  type Candle,
  type CandleRequest,
  type EquityCandleSource,
  type PriceHistorySources,
  CORRECTION_DAYS,
  aggregateBars,
  isDailyRange,
  isIntradayRange,
  MAX_BARS_BEFORE,
  MAX_WARMUP_BARS,
  NoPriceDataError,
  sliceWithWarmup,
  splitFactor,
} from "./priceHistory.js";
import { createPacer, type Pacer } from "./concurrency.js";
import type { PriceBarSource } from "./plugins/marketDataSources.js";
import type { MarketDataBarsRequest } from "@crimsoncowlabs/el-dorado-plugin-api";
import { marketSession } from "@crimsoncowlabs/el-dorado-market-calendar";

// Each test uses its own symbol: the service caches per symbol and window in
// the process-wide cache, so a reused symbol would be served from cache.

const bar = (close: number): Candle => ({ time: close, open: close, high: close, low: close, close, volume: 0 });

/** A source of any kind (equity, Binance, VIX) that always fails. */
const failing = (name: string) =>
  vi.fn(async (_symbol: string, _request: unknown): Promise<Candle[]> => Promise.reject(new Error(`${name} down`)));

/** Sources that all fail, recording call order; override the ones a test needs. */
function sources(overrides: Partial<PriceHistorySources> = {}) {
  const calls: string[] = [];
  const track = <R,>(name: string, src: (symbol: string, request: R) => Promise<Candle[]>) =>
    vi.fn(async (symbol: string, request: R) => {
      calls.push(name);
      return src(symbol, request);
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
  // Nasdaq and Stooq serve daily bars only, so (issue eodgooch/OpenTerminal#161) an intraday
  // window never asks them, store or no store.
  it.each(["1D", "5D", "1M"])("tries only yahoo, then finnhub, for intraday window %s", async (window) => {
    const { sources: s, calls } = sources();
    const service = createPriceHistoryService(s);

    await expect(service.getHistory(`ORDERINTRA${window}`, window)).rejects.toThrow();

    expect(calls).toEqual(["yahoo", "finnhub"]);
  });

  it("refuses an intraday-window answer spaced like daily bars", async () => {
    const daily = [0, 1, 2].map((d) => ({ ...bar(1), time: 1_800_000_000 + d * 86_400 }));
    const { sources: s } = sources({ yahoo: async () => daily });

    await expect(createPriceHistoryService(s).getHistory("DAILYINTRA", "1D")).rejects.toThrow(
      "yahoo returned daily bars"
    );
  });

  it.each(["6M", "YTD", "1Y", "5Y", "MAX"])(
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

  it("serves a daily range as the 1Y window when there is no store", async () => {
    const nasdaq = vi.fn(async () => [bar(7)]);
    const { sources: s } = sources({ nasdaq, appendTodaysBar: vi.fn(async (_s: string, c: Candle[]) => c) });

    const candles = await createPriceHistoryService(s).getDailyHistory("NOSTORERANGE", 0);

    expect(nasdaq).toHaveBeenCalledWith("NOSTORERANGE", "1Y");
    expect(candles).toEqual([bar(7)]);
  });
});

// ---- daily windows served from the Price Bar store (issue eodgooch/OpenTerminal#158) ----

const DAY = 86_400;
/** How far back a first fetch of the daily series reaches: 1Y plus 200 trading days, with margin (eodgooch/OpenTerminal#224). */
const FULL_FETCH_DAYS = 664;
const NOW = new Date("2026-12-03T15:00:00Z"); // a Thursday, 10:00 ET
const utc = (date: string) => Date.parse(`${date}T00:00:00Z`) / 1000;
const isoDay = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);

/** Weekday bars from `from` through `to` (inclusive), skipping `holidays`,
 * stamped `offsetSec` after UTC midnight (Yahoo stamps the session open). */
function dailySeries(from: string, to: string, offsetSec = 0, holidays: string[] = ["2026-01-01"]): Candle[] {
  const out: Candle[] = [];
  for (let t = utc(from); t <= utc(to); t += DAY) {
    const wd = new Date(t * 1000).getUTCDay();
    if (wd === 0 || wd === 6 || holidays.includes(isoDay(t))) continue;
    out.push({ time: t + offsetSec, open: 1, high: 2, low: 0.5, close: 1.5, volume: 100 });
  }
  return out;
}

/** A source serving `series`, honouring a daily range the way the live
 * range-capable providers do (bars from `dailyFrom` on). */
const ranged =
  (series: Candle[]): EquityCandleSource =>
  async (_symbol, request) =>
    isDailyRange(request) ? series.filter((c) => c.time >= request.dailyFrom) : series;

describe("price-history service: daily windows from the Price Bar store", () => {
  let dir: string;
  let file: string;
  let store: PriceBarStore;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ot-price-history-"));
    file = join(dir, "price-bars.db");
    store = openPriceBarStore(file);
  });
  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** Sources where Nasdaq serves a year of daily bars, today's included (so
   * no separate today-bar fetch is needed); `calls` counts upstream fetches. */
  function storeSources(overrides: Partial<PriceHistorySources> = {}) {
    return sources({
      nasdaq: ranged(dailySeries("2025-11-28", "2026-12-03")),
      appendTodaysBar: vi.fn(async (_s: string, candles: Candle[]) => candles),
      ...overrides,
    });
  }

  const service = (s: PriceHistorySources, now: () => Date = () => NOW) =>
    createPriceHistoryService(s, { store, now });

  it("serves 6M, YTD and 1Y from one upstream fetch", async () => {
    const { sources: s, calls } = storeSources();
    const svc = service(s);

    const sixMonths = await svc.getHistory("ONEFETCH", "6M");
    const ytd = await svc.getHistory("ONEFETCH", "YTD");
    const oneYear = await svc.getHistory("ONEFETCH", "1Y");

    expect(calls).toEqual(["nasdaq"]);
    // Nothing stored yet: a full fetch, FULL_FETCH_DAYS back.
    expect(s.nasdaq).toHaveBeenCalledWith("ONEFETCH", { dailyFrom: NOW.getTime() / 1000 - FULL_FETCH_DAYS * DAY });
    expect(sixMonths.length).toBeGreaterThan(100);
    expect(ytd.length).toBeGreaterThan(sixMonths.length);
    expect(oneYear.length).toBeGreaterThan(ytd.length);
  });

  it("fetches once when the windows are requested at the same time", async () => {
    const { sources: s, calls } = storeSources();
    const svc = service(s);

    await Promise.all(["6M", "YTD", "1Y"].map((w) => svc.getHistory("CONCURRENT", w)));

    expect(calls).toEqual(["nasdaq"]);
  });

  it("starts each window's slice at the right date", async () => {
    const { sources: s } = storeSources();
    const svc = service(s);
    const days = async (w: string) => (await svc.getHistory("SLICES", w)).map((b) => isoDay(b.time));

    // 6 months before Thu 2026-12-03 is Wed 2026-06-03.
    expect((await days("6M"))[0]).toBe("2026-06-03");
    // Jan 1 2026 is a holiday, so YTD starts on the year's first trading day.
    expect((await days("YTD"))[0]).toBe("2026-01-02");
    // 12 months back is Wed 2025-12-03.
    expect((await days("1Y"))[0]).toBe("2025-12-03");
    expect((await days("6M")).at(-1)).toBe("2026-12-03");
  });

  it("keys daily bars to UTC midnight, whatever time of day the provider stamps", async () => {
    const { sources: s } = storeSources({
      nasdaq: failing("nasdaq"),
      yahoo: async () => dailySeries("2025-11-28", "2026-12-02", 14.5 * 3600),
    });

    const bars = await service(s).getHistory("YAHOOSTAMP", "6M");

    expect(bars[0].time).toBe(utc("2026-06-03"));
    expect(bars.every((b) => b.time % DAY === 0)).toBe(true);
  });

  it("falls back to Stooq's full daily series and slices it", async () => {
    const { sources: s, calls } = storeSources({
      nasdaq: failing("nasdaq"),
      stooq: async () => dailySeries("2015-01-01", "2026-12-02"),
    });
    const svc = service(s);

    const oneYear = await svc.getHistory("STOOQFULL", "1Y");
    const sixMonths = await svc.getHistory("STOOQFULL", "6M");

    // Stooq is end-of-day, so Yahoo and then Finnhub are asked for today's bar.
    expect(calls).toEqual(["nasdaq", "yahoo", "stooq", "yahoo", "finnhub"]);
    expect(isoDay(oneYear[0].time)).toBe("2025-12-03");
    expect(isoDay(sixMonths[0].time)).toBe("2026-06-03");
  });

  it("serves the stored series after a restart without an upstream call while it is fresh", async () => {
    const first = storeSources();
    await service(first.sources).getHistory("RESTART", "6M");
    expect(first.calls).toEqual(["nasdaq"]);

    // A fresh process: the store reopened from the same file, an empty memory cache.
    store.close();
    store = openPriceBarStore(file);
    cacheDeletePrefix("history:RESTART:");
    const second = storeSources();
    const svc = service(second.sources, () => new Date(NOW.getTime() + 5_000));

    for (const w of ["6M", "YTD", "1Y"]) expect((await svc.getHistory("RESTART", w)).length).toBeGreaterThan(100);
    expect(second.calls).toEqual([]);
  });

  it("refreshes only the recent bars once the stored series is older than the history TTL", async () => {
    let now = NOW;
    const { sources: s, calls } = storeSources();
    const svc = service(s, () => now);

    await svc.getHistory("STALE", "6M");
    cacheDeletePrefix("history:STALE:");
    now = new Date(NOW.getTime() + 21_000);
    await svc.getHistory("STALE", "6M");

    expect(calls).toEqual(["nasdaq", "nasdaq"]);
    // The newest stored bar is today's, so the refresh starts CORRECTION_DAYS before it.
    expect(s.nasdaq).toHaveBeenLastCalledWith("STALE", { dailyFrom: utc("2026-12-03") - CORRECTION_DAYS * DAY });
    expect(store.fetchedAt("STALE", "1d")).toBe(now.getTime());
  });

  it("refetches after the store's data is deleted", async () => {
    await service(storeSources().sources).getHistory("RESET", "6M");

    store.close();
    for (const f of [file, `${file}-wal`, `${file}-shm`]) rmSync(f, { force: true });
    store = openPriceBarStore(file);
    cacheDeletePrefix("history:RESET:");
    const second = storeSources();

    expect((await service(second.sources).getHistory("RESET", "6M")).length).toBeGreaterThan(100);
    expect(second.calls).toEqual(["nasdaq"]);
  });

  it("records no fetch when every provider fails", async () => {
    const { sources: s } = storeSources({ nasdaq: failing("nasdaq") });

    await expect(service(s).getHistory("FAILSTORE", "6M")).rejects.toThrow("nasdaq down");
    expect(store.fetchedAt("FAILSTORE", "1d")).toBeNull();
  });

  it("leaves crypto and VIX on their own sources", async () => {
    const { sources: s, calls } = storeSources({ binance: async () => [bar(3)], vix: async () => [bar(4)] });
    const svc = service(s);

    await expect(svc.getHistory("SOL", "6M")).resolves.toEqual([bar(3)]);
    await expect(svc.getHistory("^VIX", "6M")).resolves.toEqual([bar(4)]);
    expect(calls).toEqual(["binance", "vix"]);
    expect(store.fetchedAt("SOL", "1d")).toBeNull();
  });
});

// ---- incremental refresh of the stored daily series (issue eodgooch/OpenTerminal#159) ----

describe("price-history service: incremental refresh of the stored daily series", () => {
  let store: PriceBarStore;
  beforeEach(() => {
    store = openPriceBarStore(":memory:");
  });
  afterEach(() => store.close());

  const TODAY = utc("2026-12-03");
  const YESTERDAY = utc("2026-12-02");

  /** Stores a year of daily bars through yesterday, fetched a minute before NOW: stale.
   * Recorded as the symbol's whole history, as a full fetch records it, so a
   * refresh is incremental (a series with no coverage recorded is fetched in
   * full once, eodgooch/OpenTerminal#229). */
  function seed(symbol: string) {
    store.upsertBars(symbol, "1d", dailySeries("2025-11-28", "2026-12-02"));
    store.recordFetch(symbol, "1d", NOW.getTime() - 60_000);
    store.recordCoveredFrom(symbol, "1d", 0);
  }

  /** A bar for one day with a given close. */
  const dayBar = (time: number, close: number): Candle => ({ time, open: 1, high: close + 1, low: 0.5, close, volume: 10 });

  const stored = (symbol: string, time: number) => store.getBars(symbol, "1d", time, time + 1)[0];

  /** One refresh at `at`: the memory cache is cleared first, so the store decides. */
  async function refresh(s: PriceHistorySources, symbol: string, at: Date) {
    cacheDeletePrefix(`history:${symbol}:`);
    return createPriceHistoryService(s, { store, now: () => at }).getHistory(symbol, "6M");
  }

  it("asks the provider only for the bars since a few days before the last stored bar", async () => {
    seed("INCRANGE");
    const { sources: s, calls } = sources({
      nasdaq: ranged([...dailySeries("2025-11-28", "2026-12-02"), dayBar(TODAY, 7)]),
    });

    const bars = await refresh(s, "INCRANGE", NOW);

    expect(calls).toEqual(["nasdaq"]);
    expect(s.nasdaq).toHaveBeenCalledTimes(1);
    expect(s.nasdaq).toHaveBeenCalledWith("INCRANGE", { dailyFrom: YESTERDAY - CORRECTION_DAYS * DAY });
    expect(bars.at(-1)).toMatchObject({ time: TODAY, close: 7 });
    expect(store.latestBarTime("INCRANGE", "1d")).toBe(TODAY);
    expect(store.fetchedAt("INCRANGE", "1d")).toBe(NOW.getTime());
  });

  it("replaces recent stored bars inside the correction window, and leaves older ones alone", async () => {
    seed("INCFIX");
    const fixedDay = utc("2026-11-30");
    const olderDay = utc("2026-11-20");
    // A provider that ignores the range (as Stooq does) and revises every close by a
    // correction's few cents (a change of scale, as after a split, is rescaled instead: #147).
    const revised = dailySeries("2025-11-28", "2026-12-03").map((c) => ({ ...c, close: 1.52 }));
    const { sources: s } = sources({ nasdaq: async () => revised });

    await refresh(s, "INCFIX", NOW);

    expect(stored("INCFIX", fixedDay).close).toBe(1.52);
    expect(stored("INCFIX", olderDay).close).toBe(1.5);
  });

  it("updates today's bar from a live provider on each refresh during market hours", async () => {
    seed("INCLIVE");
    let price = 10;
    const yahoo = vi.fn(async (_s: string, req: CandleRequest) => {
      if (!isDailyRange(req)) throw new Error("expected a daily range");
      return [dayBar(TODAY + 14.5 * 3600, price)]; // Yahoo stamps the session open
    });
    // Nasdaq is end-of-day: no bar for today during the session.
    const { sources: s } = sources({ nasdaq: ranged(dailySeries("2025-11-28", "2026-12-02")), yahoo });

    await refresh(s, "INCLIVE", NOW);
    expect(yahoo).toHaveBeenCalledWith("INCLIVE", { dailyFrom: TODAY });
    expect(stored("INCLIVE", TODAY).close).toBe(10);

    price = 11;
    const later = await refresh(s, "INCLIVE", new Date(NOW.getTime() + 21_000));
    expect(stored("INCLIVE", TODAY).close).toBe(11);
    expect(later.at(-1)).toMatchObject({ time: TODAY, close: 11 });
    expect(s.appendTodaysBar).not.toHaveBeenCalled();
  });

  it("ends up with the final daily bar once the session is over", async () => {
    seed("INCFINAL");
    let nasdaqSeries = dailySeries("2025-11-28", "2026-12-02");
    const { sources: s } = sources({
      nasdaq: (symbol, req) => ranged(nasdaqSeries)(symbol, req),
      yahoo: ranged([dayBar(TODAY, 10)]),
    });
    await refresh(s, "INCFINAL", NOW);
    expect(stored("INCFINAL", TODAY).close).toBe(10);

    // After the close Nasdaq posts the final bar, which replaces the in-progress one.
    nasdaqSeries = [...nasdaqSeries, dayBar(TODAY, 12)];
    await refresh(s, "INCFINAL", new Date("2026-12-03T22:00:00Z"));
    expect(stored("INCFINAL", TODAY)).toMatchObject({ close: 12, high: 13 });
    expect(store.getBars("INCFINAL", "1d", TODAY, TODAY + 7 * DAY)).toHaveLength(1);
  });

  describe("when no provider returns today's bar", () => {
    const nasdaqToYesterday = ranged(dailySeries("2025-11-28", "2026-12-02"));

    it("falls back to the quote-built bar only when the live providers fail", async () => {
      seed("INCQUOTE");
      const { sources: s, calls } = sources({
        nasdaq: nasdaqToYesterday,
        appendTodaysBar: vi.fn(async (_s: string, candles: Candle[]) => [...candles, dayBar(TODAY, 20)]),
      });

      const bars = await refresh(s, "INCQUOTE", NOW);

      expect(calls).toEqual(["nasdaq", "yahoo", "finnhub"]);
      expect(s.appendTodaysBar).toHaveBeenCalledTimes(1);
      expect(stored("INCQUOTE", TODAY).close).toBe(20);
      expect(bars.at(-1)).toMatchObject({ time: TODAY, close: 20 });
    });

    // #102: a mutual fund's only price a day is its NAV, which Nasdaq's series carries once it
    // posts. Another provider's or a quote's "today" bar could be yesterday's NAV, taken by the
    // Daily Valuation job for today's close.
    it("asks for no today bar for a symbol priced at a NAV", async () => {
      seed("INCFUND");
      const yahoo = vi.fn(async () => [dayBar(TODAY, 20)]);
      const { sources: s, calls } = sources({ nasdaq: nasdaqToYesterday, yahoo, navPriced: (symbol) => symbol === "INCFUND" });

      const bars = await refresh(s, "INCFUND", NOW);

      expect(calls).toEqual(["nasdaq"]);
      expect(s.appendTodaysBar).not.toHaveBeenCalled();
      expect(bars.at(-1)!.time).toBe(YESTERDAY);
    });

    it("stores no today bar when a live provider answers without one (a market holiday)", async () => {
      seed("INCHOLIDAY");
      const { sources: s } = sources({ nasdaq: nasdaqToYesterday, yahoo: async () => [] });

      const bars = await refresh(s, "INCHOLIDAY", NOW);

      expect(s.appendTodaysBar).not.toHaveBeenCalled();
      expect(store.latestBarTime("INCHOLIDAY", "1d")).toBe(YESTERDAY);
      expect(bars.at(-1)!.time).toBe(YESTERDAY);
    });

    it("still serves the series when the quote fallback has nothing either", async () => {
      seed("INCNOQUOTE");
      const { sources: s } = sources({
        nasdaq: nasdaqToYesterday,
        appendTodaysBar: vi.fn(async (_s: string, candles: Candle[]) => candles),
      });

      const bars = await refresh(s, "INCNOQUOTE", NOW);

      expect(bars.at(-1)!.time).toBe(YESTERDAY);
      expect(store.fetchedAt("INCNOQUOTE", "1d")).toBe(NOW.getTime());
    });

    it("rejects a quote-built bar stamped for another day", async () => {
      seed("INCWRONGDAY");
      const { sources: s } = sources({
        nasdaq: nasdaqToYesterday,
        appendTodaysBar: vi.fn(async (_s: string, candles: Candle[]) => [...candles, dayBar(TODAY + DAY, 20)]),
      });

      await refresh(s, "INCWRONGDAY", NOW);

      expect(store.latestBarTime("INCWRONGDAY", "1d")).toBe(YESTERDAY);
    });
  });

  it("asks for no today bar before the market opens", async () => {
    const preOpen = new Date("2026-12-03T13:00:00Z"); // 08:00 ET
    seed("INCPREOPEN");
    store.recordFetch("INCPREOPEN", "1d", preOpen.getTime() - 60_000);
    const { sources: s, calls } = sources({ nasdaq: ranged(dailySeries("2025-11-28", "2026-12-02")) });

    await refresh(s, "INCPREOPEN", preOpen);

    expect(calls).toEqual(["nasdaq"]);
    expect(s.appendTodaysBar).not.toHaveBeenCalled();
  });

  it("serves the stored bars, without an error, when every provider fails during an incremental refresh", async () => {
    seed("INCFAIL");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { sources: s } = sources();

    const bars = await refresh(s, "INCFAIL", NOW);

    expect(bars.length).toBeGreaterThan(100);
    expect(bars.at(-1)!.time).toBe(YESTERDAY);
    // Not marked fresh, so the next request after the cache expires tries again.
    expect(store.fetchedAt("INCFAIL", "1d")).toBe(NOW.getTime() - 60_000);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("does a full fetch when the stored bars are older than a full fetch reaches", async () => {
    store.upsertBars("INCOLD", "1d", dailySeries("2024-01-02", "2024-06-28"));
    store.recordFetch("INCOLD", "1d", NOW.getTime() - 60_000);
    const { sources: s } = sources({ nasdaq: ranged(dailySeries("2025-11-28", "2026-12-03")) });

    await refresh(s, "INCOLD", NOW);

    expect(s.nasdaq).toHaveBeenCalledWith("INCOLD", { dailyFrom: NOW.getTime() / 1000 - FULL_FETCH_DAYS * DAY });
    // The old bars leave a gap before the new ones, so the series is only
    // known complete from where this fetch started.
    expect(store.coveredFrom("INCOLD", "1d")).toBe(NOW.getTime() / 1000 - FULL_FETCH_DAYS * DAY);
  });
});

// ---- weekly and monthly bars aggregated from the daily series (issue eodgooch/OpenTerminal#160) ----

describe("aggregateBars", () => {
  const d = (date: string, open: number, high: number, low: number, close: number, volume: number): Candle => ({
    time: utc(date),
    open,
    high,
    low,
    close,
    volume,
  });

  it("returns no bars for no bars", () => {
    expect(aggregateBars([], "1wk")).toEqual([]);
    expect(aggregateBars([], "1mo")).toEqual([]);
  });

  it("builds a Monday-start week: first open, max high, min low, last close, summed volume", () => {
    const week = [
      d("2026-11-23", 10, 12, 9, 11, 100), // Mon
      d("2026-11-24", 11, 15, 10, 14, 200),
      d("2026-11-25", 14, 14, 7, 8, 300),
      d("2026-11-27", 8, 9, 8, 9, 50), // Fri (Thu is a holiday)
    ];

    expect(aggregateBars(week, "1wk")).toEqual([
      { time: utc("2026-11-23"), open: 10, high: 15, low: 7, close: 9, volume: 650 },
    ]);
  });

  it("splits weeks on Monday and keys each to its Monday, even when Monday was a holiday", () => {
    const bars = [
      d("2026-11-27", 1, 1, 1, 1, 1), // Fri
      d("2026-12-01", 2, 2, 2, 2, 1), // Tue (Mon 2026-11-30 a holiday)
      d("2026-12-03", 3, 3, 3, 3, 1), // Thu: the current, partial week
    ];

    const weeks = aggregateBars(bars, "1wk");

    expect(weeks.map((b) => isoDay(b.time))).toEqual(["2026-11-23", "2026-11-30"]);
    // The partial current week shows the latest data.
    expect(weeks[1]).toEqual({ time: utc("2026-11-30"), open: 2, high: 3, low: 2, close: 3, volume: 2 });
  });

  it("follows calendar months, keyed to the 1st even when it isn't a trading day", () => {
    const bars = [
      d("2026-10-30", 1, 5, 1, 4, 10), // Fri
      d("2026-11-02", 4, 6, 3, 5, 20), // Mon (Nov 1 is a Sunday)
      d("2026-11-30", 5, 9, 2, 7, 30),
      d("2026-12-01", 7, 8, 6, 8, 40),
      d("2026-12-03", 8, 10, 7, 9, 50), // the current, partial month
    ];

    expect(aggregateBars(bars, "1mo")).toEqual([
      { time: utc("2026-10-01"), open: 1, high: 5, low: 1, close: 4, volume: 10 },
      { time: utc("2026-11-01"), open: 4, high: 9, low: 2, close: 7, volume: 50 },
      { time: utc("2026-12-01"), open: 7, high: 10, low: 6, close: 9, volume: 90 },
    ]);
  });

  it("builds 15-minute bars from 5-minute ones, starting on clock quarters (09:30 ET = 14:30 UTC in December)", () => {
    const at = (hhmm: string, close: number): Candle => ({
      time: Date.parse(`2026-12-03T${hhmm}:00Z`) / 1000,
      open: close,
      high: close + 1,
      low: close - 1,
      close,
      volume: 10,
    });
    const bars = [at("14:30", 1), at("14:35", 2), at("14:40", 3), at("14:45", 4), at("14:55", 5)];

    expect(aggregateBars(bars, "15m")).toEqual([
      { time: Date.parse("2026-12-03T14:30:00Z") / 1000, open: 1, high: 4, low: 0, close: 3, volume: 30 },
      { time: Date.parse("2026-12-03T14:45:00Z") / 1000, open: 4, high: 6, low: 3, close: 5, volume: 20 },
    ]);
  });

  it("handles a year boundary", () => {
    const bars = [d("2025-12-31", 1, 1, 1, 1, 1), d("2026-01-02", 2, 2, 2, 2, 1)];
    // Wed Dec 31 and Fri Jan 2 are the same Monday-start week.
    expect(aggregateBars(bars, "1wk").map((b) => isoDay(b.time))).toEqual(["2025-12-29"]);
    expect(aggregateBars(bars, "1mo").map((b) => isoDay(b.time))).toEqual(["2025-12-01", "2026-01-01"]);
  });
});

describe("price-history service: 5Y and MAX from the stored daily series", () => {
  let store: PriceBarStore;
  beforeEach(() => {
    store = openPriceBarStore(":memory:");
  });
  afterEach(() => store.close());

  /** Nasdaq serving daily bars since 2015, today's included. */
  const fullHistory = () =>
    sources({
      nasdaq: ranged(dailySeries("2015-01-05", "2026-12-03")),
      appendTodaysBar: vi.fn(async (_s: string, candles: Candle[]) => candles),
    });

  const service = (s: PriceHistorySources, now: () => Date = () => NOW) =>
    createPriceHistoryService(s, { store, now });

  it("backfills full history once, then serves 5Y, MAX, 1Y, 6M and YTD without an upstream call", async () => {
    const { sources: s, calls } = fullHistory();
    const svc = service(s);

    const fiveYears = await svc.getHistory("AGGONCE", "5Y");
    expect(calls).toEqual(["nasdaq"]);
    expect(s.nasdaq).toHaveBeenCalledWith("AGGONCE", { dailyFrom: 0 });
    expect(store.coveredFrom("AGGONCE", "1d")).toBe(0);

    // Switching windows, also after the per-window memory cache has expired.
    for (const w of ["MAX", "1Y", "5Y", "6M", "YTD", "MAX"]) {
      cacheDeletePrefix("history:AGGONCE:");
      expect((await svc.getHistory("AGGONCE", w)).length).toBeGreaterThan(0);
    }
    expect(calls).toEqual(["nasdaq"]);
    expect(fiveYears.length).toBeGreaterThan(250);
  });

  it("serves 5Y as weekly bars from the Monday of the week five years back", async () => {
    const weeks = await service(fullHistory().sources).getHistory("AGG5Y", "5Y");

    // Five years before Thu 2026-12-03 is Fri 2021-12-03, in the week of Mon 2021-11-29.
    expect(isoDay(weeks[0].time)).toBe("2021-11-29");
    expect(isoDay(weeks.at(-1)!.time)).toBe("2026-11-30");
    expect(weeks.every((b) => new Date(b.time * 1000).getUTCDay() === 1)).toBe(true);
    expect(weeks.every((b) => b.time % DAY === 0)).toBe(true);
    // Five whole weekdays in a full week: volume is summed.
    expect(weeks[1].volume).toBe(500);
    // The current week holds Mon-Thu so far.
    expect(weeks.at(-1)!.volume).toBe(400);
  });

  it("serves MAX as monthly bars over the whole stored history", async () => {
    const months = await service(fullHistory().sources).getHistory("AGGMAX", "MAX");

    expect(isoDay(months[0].time)).toBe("2015-01-01");
    expect(isoDay(months.at(-1)!.time)).toBe("2026-12-01");
    expect(months).toHaveLength(12 * 12);
    expect(months.every((b) => new Date(b.time * 1000).getUTCDate() === 1)).toBe(true);
  });

  it("backfills once after the daily windows stored only a year, then serves both from the store", async () => {
    const { sources: s, calls } = fullHistory();
    const svc = service(s);

    await svc.getHistory("AGGDEEPEN", "1Y");
    expect(s.nasdaq).toHaveBeenLastCalledWith("AGGDEEPEN", { dailyFrom: NOW.getTime() / 1000 - FULL_FETCH_DAYS * DAY });

    const max = await svc.getHistory("AGGDEEPEN", "MAX");
    await svc.getHistory("AGGDEEPEN", "5Y");

    expect(calls).toEqual(["nasdaq", "nasdaq"]);
    expect(s.nasdaq).toHaveBeenLastCalledWith("AGGDEEPEN", { dailyFrom: 0 });
    expect(isoDay(max[0].time)).toBe("2015-01-01");
  });

  it("does not backfill again for a symbol whose history is shorter than the window", async () => {
    let now = NOW;
    const { sources: s, calls } = sources({
      nasdaq: ranged(dailySeries("2025-03-03", "2026-12-03")), // listed in 2025
      appendTodaysBar: vi.fn(async (_s: string, candles: Candle[]) => candles),
    });
    const svc = service(s, () => now);

    const max = await svc.getHistory("AGGIPO", "MAX");
    expect(isoDay(max[0].time)).toBe("2025-03-01");

    // Stale later on: an incremental refresh, not another full-history fetch.
    cacheDeletePrefix("history:AGGIPO:");
    now = new Date(NOW.getTime() + 21_000);
    await svc.getHistory("AGGIPO", "5Y");

    expect(calls).toEqual(["nasdaq", "nasdaq"]);
    expect(s.nasdaq).toHaveBeenLastCalledWith("AGGIPO", { dailyFrom: utc("2026-12-03") - CORRECTION_DAYS * DAY });
  });

  it("runs a backfill after a shallower refresh already in flight, so MAX gets full history", async () => {
    const { sources: s, calls } = fullHistory();
    const svc = service(s);

    const [, max] = await Promise.all([svc.getHistory("AGGRACE", "1Y"), svc.getHistory("AGGRACE", "MAX")]);

    expect(calls).toEqual(["nasdaq", "nasdaq"]);
    expect(isoDay(max[0].time)).toBe("2015-01-01");
    expect(store.coveredFrom("AGGRACE", "1d")).toBe(0);
  });

  it("serves the stored bars, aggregated, when a backfill fails", async () => {
    store.upsertBars("AGGFAIL", "1d", dailySeries("2025-11-28", "2026-12-02"));
    store.recordFetch("AGGFAIL", "1d", NOW.getTime() - 1_000); // fresh, but not deep enough
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { sources: s } = sources();

    const max = await service(s).getHistory("AGGFAIL", "MAX");

    expect(s.nasdaq).toHaveBeenCalledWith("AGGFAIL", { dailyFrom: 0 });
    expect(isoDay(max[0].time)).toBe("2025-11-01");
    // Not marked as backfilled, so a later request tries again.
    expect(store.coveredFrom("AGGFAIL", "1d")).toBeNull();
    warn.mockRestore();
  });

  it("throws when a backfill fails with nothing stored", async () => {
    const { sources: s } = sources();
    await expect(service(s).getHistory("AGGNONE", "5Y")).rejects.toThrow("nasdaq down");
  });
});

// ---- intraday windows from stored 5m and 1h bars (issue eodgooch/OpenTerminal#161) ----

describe("price-history service: intraday windows from the Price Bar store", () => {
  let store: PriceBarStore;
  beforeEach(() => {
    store = openPriceBarStore(":memory:");
  });
  afterEach(() => store.close());

  const NOW_S = NOW.getTime() / 1000; // Thu 2026-12-03 15:00 UTC, 10:00 ET
  const MIN = 60;
  const at = (iso: string) => Date.parse(iso) / 1000;
  const HOLIDAYS = ["2026-11-26"]; // Thanksgiving

  /** Weekday session bars (14:30-21:00 UTC, December's 09:30-16:00 ET) from
   * `fromDay` up to `until` (exclusive): 5m bars, or 1h bars on the half
   * hour as Yahoo stamps them. Each bar's open and close are its time, so
   * tests can tell which bar ended up where. */
  function session(interval: "5m" | "1h", fromDay: string, until: number): Candle[] {
    const step = interval === "5m" ? 5 * MIN : 60 * MIN;
    const out: Candle[] = [];
    for (let day = utc(fromDay); day < until; day += DAY) {
      const wd = new Date(day * 1000).getUTCDay();
      if (wd === 0 || wd === 6 || HOLIDAYS.includes(isoDay(day))) continue;
      for (let t = day + 14.5 * 3600; t < day + 21 * 3600 && t < until; t += step) {
        out.push({ time: t, open: t, high: t + 1, low: t - 1, close: t, volume: 1 });
      }
    }
    return out;
  }

  /** An intraday source that honours range requests, serving the bars that
   * exist by `clock()`; it refuses anything else. */
  const intradaySource =
    (clock: () => Date = () => NOW): EquityCandleSource =>
    async (_symbol, req) => {
      if (!isIntradayRange(req) || req.interval === "1m") throw new Error("expected a 5m or 1h range");
      const all = session(req.interval, "2026-10-01", clock().getTime() / 1000);
      return all.filter((c) => c.time >= req.from && c.time < (req.to ?? Infinity));
    };

  const svc = (s: PriceHistorySources, now: () => Date = () => NOW) => createPriceHistoryService(s, { store, now });

  /** One request with the memory cache cleared first, so the store decides. */
  async function fresh(service: ReturnType<typeof svc>, symbol: string, window: string, sessions?: "all") {
    cacheDeletePrefix(`history:${symbol}:`);
    return sessions ? service.getHistory(symbol, window, sessions) : service.getHistory(symbol, window);
  }

  it("serves 1D as the latest session's 5m bars from one range request, and stores them", async () => {
    const { sources: s, calls } = sources({ yahoo: intradaySource() });

    const bars = await fresh(svc(s), "INTRA1D", "1D");

    expect(calls).toEqual(["yahoo"]);
    expect(s.yahoo).toHaveBeenCalledWith("INTRA1D", { interval: "5m", from: NOW_S - 4 * DAY });
    // Today's session so far: 14:30 through 14:55.
    expect(bars.map((b) => b.time)).toEqual([0, 5, 10, 15, 20, 25].map((m) => at("2026-12-03T14:30:00Z") + m * MIN));
    expect(store.latestBarTime("INTRA1D", "5m")).toBe(at("2026-12-03T14:55:00Z"));
    expect(store.fetchedAt("INTRA1D", "5m")).toBe(NOW.getTime());
  });

  it("serves 5D after 1D from the stored 5m bars plus one fetch of only the missing older part", async () => {
    const { sources: s, calls } = sources({ yahoo: intradaySource() });
    const service = svc(s);

    await fresh(service, "INTRA5D", "1D");
    const fiveDay = await fresh(service, "INTRA5D", "5D");

    expect(calls).toEqual(["yahoo", "yahoo"]);
    expect(s.yahoo).toHaveBeenLastCalledWith("INTRA5D", {
      interval: "5m",
      from: NOW_S - 10 * DAY,
      to: NOW_S - 4 * DAY,
    });
    // The last five sessions (Thanksgiving skipped), as 15m bars on clock quarters.
    const days = [...new Set(fiveDay.map((b) => isoDay(b.time)))];
    expect(days).toEqual(["2026-11-27", "2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03"]);
    expect(fiveDay.every((b) => b.time % (15 * MIN) === 0)).toBe(true);
    expect(fiveDay.filter((b) => isoDay(b.time) === "2026-12-02")).toHaveLength(26);
    // Each 15m bar is built from its three 5m bars: first open, last close.
    expect(fiveDay[0]).toMatchObject({
      time: at("2026-11-27T14:30:00Z"),
      open: at("2026-11-27T14:30:00Z"),
      close: at("2026-11-27T14:40:00Z"),
      volume: 3,
    });

    // Both windows are now served from the store.
    await fresh(service, "INTRA5D", "5D");
    await fresh(service, "INTRA5D", "1D");
    expect(calls).toHaveLength(2);
  });

  it("fetches 1D and 5D asked at once with one request each, never the same part twice", async () => {
    const { sources: s, calls } = sources({ yahoo: intradaySource() });
    const service = svc(s);

    await Promise.all([
      service.getHistory("INTRACONC", "1D"),
      service.getHistory("INTRACONC", "1D"),
      service.getHistory("INTRACONC", "5D"),
    ]);

    expect(calls).toEqual(["yahoo", "yahoo"]);
    expect(s.yahoo).toHaveBeenLastCalledWith("INTRACONC", {
      interval: "5m",
      from: NOW_S - 10 * DAY,
      to: NOW_S - 4 * DAY,
    });
  });

  it("polls 1D by fetching only the bars since shortly before the newest stored one", async () => {
    let now = NOW;
    const { sources: s, calls } = sources({ yahoo: intradaySource(() => now) });
    const service = svc(s, () => now);
    await fresh(service, "INTRAPOLL", "1D");

    // Within the 5s TTL: served from the store.
    now = new Date(NOW.getTime() + 3_000);
    await fresh(service, "INTRAPOLL", "1D");
    expect(calls).toEqual(["yahoo"]);

    // A new 5m bar later: only the recent range is asked for.
    now = new Date(NOW.getTime() + 4 * MIN * 1000); // the 15:00 bar has started forming
    const bars = await fresh(service, "INTRAPOLL", "1D");

    expect(calls).toEqual(["yahoo", "yahoo"]);
    expect(s.yahoo).toHaveBeenLastCalledWith("INTRAPOLL", {
      interval: "5m",
      from: at("2026-12-03T14:55:00Z") - 6 * 5 * MIN,
    });
    expect(bars.at(-1)!.time).toBe(at("2026-12-03T15:00:00Z"));
    expect(bars).toHaveLength(7);
    expect(store.fetchedAt("INTRAPOLL", "5m")).toBe(now.getTime());
  });

  it("replaces the forming bar and Yahoo's off-grid live point with the settled bars", async () => {
    let live = true;
    const settled = intradaySource();
    // Yahoo appends its latest trade as a point of its own, stamped off the grid.
    const livePoint = { time: at("2026-12-03T14:57:13Z"), open: 7, high: 7, low: 7, close: 7, volume: 0 };
    const yahoo: EquityCandleSource = async (symbol, req) => {
      const bars = await settled(symbol, req);
      return live ? [...bars, livePoint] : bars;
    };
    let now = NOW;
    const { sources: s } = sources({ yahoo });
    const service = svc(s, () => now);

    const during = await fresh(service, "INTRALIVE", "1D");
    expect(during.at(-1)).toMatchObject({ time: at("2026-12-03T14:55:00Z"), close: 7 });
    expect(during).toHaveLength(6);

    live = false;
    now = new Date(NOW.getTime() + 6_000);
    const after = await fresh(service, "INTRALIVE", "1D");
    expect(after.at(-1)).toMatchObject({ time: at("2026-12-03T14:55:00Z"), close: at("2026-12-03T14:55:00Z") });
    expect(store.getBars("INTRALIVE", "5m", 0, Infinity).every((b) => b.time % 300 === 0)).toBe(true);
  });

  // These bars run outside `core`, so they are read with every session shown
  // (eodgooch/OpenTerminal#215); the default `core` view's days are tested with the extended-hours bars below.
  describe("23/5 bars, grouped by trading day (eodgooch/OpenTerminal#213)", () => {
    /** 5m bars on every 23/5 trading day `days` (December, so ET is UTC-5):
     * from 21:00 ET the evening before (02:00 UTC) to 20:00 ET (01:00 UTC the
     * next day), with the 20:00-21:00 pause between days. Only bars before
     * `until` exist. */
    function barsAroundTheWeek(days: string[], until: number): Candle[] {
      const out: Candle[] = [];
      for (const day of days) {
        for (let t = utc(day) + 2 * 3600; t < utc(day) + 25 * 3600 && t < until; t += 5 * MIN) {
          out.push({ time: t, open: t, high: t + 1, low: t - 1, close: t, volume: 1 });
        }
      }
      return out;
    }

    const TRADING_DAYS = ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-14", "2026-12-15"];
    /** An intraday source that honours range requests, serving the 23/5 bars
     * of `days` that exist by `clock()`. */
    const aroundTheWeekSource =
      (clock: () => Date, days = TRADING_DAYS): EquityCandleSource =>
      async (_symbol, req) => {
        if (!isIntradayRange(req)) throw new Error("expected an intraday range");
        const all = barsAroundTheWeek(days, clock().getTime() / 1000);
        return all.filter((c) => c.time >= req.from && c.time < (req.to ?? Infinity));
      };
    const span = (bars: Candle[]) => ({ first: bars[0].time, last: bars.at(-1)!.time, count: bars.length });

    it("splits a week of 23/5 bars into one trading day per weekday", async () => {
      let now = new Date("2026-12-09T01:30:00Z"); // Tue 20:30 ET
      const { sources: s } = sources({ yahoo: aroundTheWeekSource(() => now) });
      const service = svc(s, () => now);

      // In the pause, 1D is the trading day that just ended: Monday 21:00 to Tuesday 20:00 ET.
      expect(span(await fresh(service, "WEEK235", "1D", "all"))).toEqual({
        first: at("2026-12-08T02:00:00Z"),
        last: at("2026-12-09T00:55:00Z"),
        count: 23 * 12,
      });
      // By default (core), it is Tuesday's regular session alone.
      expect(span(await fresh(service, "WEEK235", "1D"))).toEqual({
        first: at("2026-12-08T14:30:00Z"),
        last: at("2026-12-08T20:55:00Z"),
        count: 78,
      });

      // Wednesday's 1D starts at Tuesday 21:00 ET, after the pause.
      now = new Date("2026-12-09T17:00:00Z"); // Wed 12:00 ET
      expect(span(await fresh(service, "WEEK235", "1D", "all"))).toEqual({
        first: at("2026-12-09T02:00:00Z"),
        last: at("2026-12-09T16:55:00Z"),
        count: 15 * 12,
      });

      // On Saturday, 1D is Friday's trading day alone, not the whole week.
      now = new Date("2026-12-12T17:00:00Z");
      expect(span(await fresh(service, "WEEK235", "1D", "all"))).toEqual({
        first: at("2026-12-11T02:00:00Z"),
        last: at("2026-12-12T00:55:00Z"),
        count: 23 * 12,
      });
      expect(span(await fresh(service, "WEEK235", "1D"))).toEqual({
        first: at("2026-12-11T14:30:00Z"),
        last: at("2026-12-11T20:55:00Z"),
        count: 78,
      });

      // 5D the following Tuesday: the latest five trading days (Wed to Tue), as 15m bars.
      now = new Date("2026-12-15T17:00:00Z"); // Tue 12:00 ET
      const fiveDay = await fresh(service, "WEEK235", "5D", "all");
      expect(span(fiveDay)).toEqual({
        first: at("2026-12-09T02:00:00Z"),
        last: at("2026-12-15T16:45:00Z"),
        count: (4 * 23 + 15) * 4,
      });
      // Each trading day starts after a one-hour pause.
      const gaps = fiveDay.flatMap((b, i) => (i > 0 && b.time - fiveDay[i - 1].time > 15 * MIN ? [b.time] : []));
      expect(gaps).toEqual(
        ["2026-12-10T02:00:00Z", "2026-12-11T02:00:00Z", "2026-12-14T02:00:00Z", "2026-12-15T02:00:00Z"].map(at)
      );
      // By default (core), the same five trading days' regular sessions.
      expect(span(await fresh(service, "WEEK235", "5D"))).toEqual({
        first: at("2026-12-09T14:30:00Z"),
        last: at("2026-12-15T16:45:00Z"),
        count: 4 * 26 + 10,
      });
    });

    it("puts Sunday 21:00-04:00 ET bars in Monday's 1D", async () => {
      let now = new Date("2026-12-14T09:00:00Z"); // Mon 04:00 ET
      const { sources: s } = sources({ yahoo: aroundTheWeekSource(() => now) });
      const service = svc(s, () => now);

      expect(span(await fresh(service, "SUNDAY", "1D", "all"))).toEqual({
        first: at("2026-12-14T02:00:00Z"), // Sun 21:00 ET
        last: at("2026-12-14T08:55:00Z"), // Mon 03:55 ET
        count: 7 * 12,
      });
      // By default (core), Monday has no bars yet: 1D is still Friday's regular session.
      expect(span(await fresh(service, "SUNDAY", "1D"))).toEqual({
        first: at("2026-12-11T14:30:00Z"),
        last: at("2026-12-11T20:55:00Z"),
        count: 78,
      });

      // Monday's core session joins the same trading day.
      now = new Date("2026-12-14T15:00:00Z"); // Mon 10:00 ET
      expect(span(await fresh(service, "SUNDAY", "1D", "all"))).toEqual({
        first: at("2026-12-14T02:00:00Z"),
        last: at("2026-12-14T14:55:00Z"),
        count: 13 * 12,
      });
    });

    it("drops bars that belong to no trading day", async () => {
      // Overnight bars before OVERNIGHT_LAUNCH (2026-12-06): no session ran then.
      const now = new Date("2026-12-03T15:00:00Z"); // Thu 10:00 ET
      const { sources: s } = sources({ yahoo: aroundTheWeekSource(() => now, ["2026-12-02", "2026-12-03"]) });

      const bars = await fresh(svc(s, () => now), "PRELAUNCH", "1D", "all");

      // Thursday from 04:00 ET: Wednesday evening's 21:00-24:00 and Thursday's 00:00-04:00 are gone.
      expect(span(bars)).toEqual({ first: at("2026-12-03T09:00:00Z"), last: at("2026-12-03T14:55:00Z"), count: 6 * 12 });
      // By default (core), Thursday's regular session so far.
      expect(span(await fresh(svc(s, () => now), "PRELAUNCH", "1D"))).toEqual({
        first: at("2026-12-03T14:30:00Z"),
        last: at("2026-12-03T14:55:00Z"),
        count: 6,
      });
    });
  });

  it("serves 1M from stored 1h bars from one calendar month back, refreshed after the history TTL", async () => {
    let now = NOW;
    const { sources: s, calls } = sources({ yahoo: intradaySource(() => now) });
    const service = svc(s, () => now);

    const month = await fresh(service, "INTRA1M", "1M");

    expect(s.yahoo).toHaveBeenCalledWith("INTRA1M", { interval: "1h", from: utc("2026-11-03") });
    expect(month[0].time).toBe(at("2026-11-03T14:30:00Z"));
    expect(month.filter((b) => isoDay(b.time) === "2026-12-02")).toHaveLength(7);
    expect(store.latestBarTime("INTRA1M", "1h")).toBe(at("2026-12-03T14:30:00Z"));

    now = new Date(NOW.getTime() + 10_000);
    await fresh(service, "INTRA1M", "1M");
    expect(calls).toEqual(["yahoo"]);

    now = new Date(NOW.getTime() + 21_000);
    await fresh(service, "INTRA1M", "1M");
    expect(s.yahoo).toHaveBeenLastCalledWith("INTRA1M", {
      interval: "1h",
      from: at("2026-12-03T14:30:00Z") - 6 * 3600,
    });
  });

  describe("never fills an intraday interval from a daily-only source", () => {
    const daily = ranged(dailySeries("2026-10-01", "2026-12-03"));
    // Yahoo's own daily bars, stamped at the session open, from a source asked for intraday ones.
    const dailyAnswer: EquityCandleSource = async () => dailySeries("2026-11-20", "2026-12-03", 14.5 * 3600);

    it.each(["1D", "5D", "1M"])("never asks Nasdaq or Stooq for %s, even when the intraday sources fail", async (window) => {
      const symbol = `NODAILY${window}`;
      const { sources: s, calls } = sources({ nasdaq: daily, stooq: daily });

      await expect(fresh(svc(s), symbol, window)).rejects.toThrow();

      expect(calls).toEqual(["yahoo", "finnhub"]);
      expect(store.latestBarTime(symbol, "5m")).toBeNull();
      expect(store.latestBarTime(symbol, "1h")).toBeNull();
    });

    it("refuses daily-spaced bars from an intraday source and moves on to the next", async () => {
      const { sources: s, calls } = sources({ yahoo: dailyAnswer, finnhub: intradaySource() });

      const bars = await fresh(svc(s), "DAILYSPACED", "1D");

      expect(calls).toEqual(["yahoo", "finnhub"]);
      expect(bars).toHaveLength(6);
      const expected = session("5m", "2026-10-01", NOW_S).filter((c) => c.time >= NOW_S - 4 * DAY);
      expect(store.getBars("DAILYSPACED", "5m", 0, Infinity)).toEqual(expected);
    });

    it("stores nothing when the only answer is daily-spaced", async () => {
      const { sources: s } = sources({ yahoo: dailyAnswer });

      await expect(fresh(svc(s), "DAILYONLY", "5D")).rejects.toThrow("yahoo returned daily bars");
      expect(store.latestBarTime("DAILYONLY", "5m")).toBeNull();
    });
  });

  it("prunes stored intraday bars older than any window reads", async () => {
    store.upsertBars("INTRAPRUNE", "5m", session("5m", "2026-10-10", NOW_S - 60 * MIN));
    store.recordCoveredFrom("INTRAPRUNE", "5m", utc("2026-10-10"));
    store.recordFetch("INTRAPRUNE", "5m", NOW.getTime() - 60_000);
    store.upsertBars("INTRAPRUNE", "1h", session("1h", "2026-05-01", NOW_S - 60 * MIN));
    store.recordCoveredFrom("INTRAPRUNE", "1h", utc("2026-05-01"));
    store.recordFetch("INTRAPRUNE", "1h", NOW.getTime() - 60_000);
    const { sources: s } = sources({ yahoo: intradaySource() });
    const service = svc(s);

    await fresh(service, "INTRAPRUNE", "1D");
    await fresh(service, "INTRAPRUNE", "1M");

    // 5m is kept back to 30m's warmup reach (#159), the furthest of the windows that read it: 10
    // days, then 16 trading days' worth of calendar days (37) for 200 core 30m bars. 1h back to
    // 4h's (#159): a calendar month, then 100 trading days' worth of calendar days (154) for 200
    // core 4h bars.
    expect(store.getBars("INTRAPRUNE", "5m", 0, NOW_S - 47 * DAY)).toEqual([]);
    expect(store.getBars("INTRAPRUNE", "5m", NOW_S - 47 * DAY, NOW_S).length).toBeGreaterThan(2400);
    expect(store.coveredFrom("INTRAPRUNE", "5m")).toBe(NOW_S - 47 * DAY);
    expect(store.getBars("INTRAPRUNE", "1h", 0, utc("2026-06-02"))).toEqual([]);
    expect(store.getBars("INTRAPRUNE", "1h", utc("2026-06-02"), NOW_S).length).toBeGreaterThan(800);
    expect(store.coveredFrom("INTRAPRUNE", "1h")).toBe(utc("2026-06-02"));
  });

  it("serves the stored bars, without an error, when every intraday source fails during a refresh", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await fresh(svc(sources({ yahoo: intradaySource() }).sources), "INTRAFAIL", "1D");

    const later = new Date(NOW.getTime() + 60_000);
    const bars = await fresh(svc(sources().sources, () => later), "INTRAFAIL", "1D");

    expect(bars).toHaveLength(6);
    // Not marked fresh, so the next poll tries again.
    expect(store.fetchedAt("INTRAFAIL", "5m")).toBe(NOW.getTime());
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

// ---- freshness of the served bars when every provider fails (issue eodgooch/OpenTerminal#162) ----

describe("price-history service: freshness of served bars", () => {
  let store: PriceBarStore;
  beforeEach(() => {
    store = openPriceBarStore(":memory:");
  });
  afterEach(() => store.close());

  const NOW_S = NOW.getTime() / 1000;
  const FETCHED_AT = NOW.getTime() - 10 * 60_000; // ten minutes before NOW: stale for every series

  /** Weekday session bars (14:30-21:00 UTC) every `step` seconds, before `until`. */
  function intraday(step: number, fromDay: string, until: number): Candle[] {
    const out: Candle[] = [];
    for (let day = utc(fromDay); day < until; day += DAY) {
      const wd = new Date(day * 1000).getUTCDay();
      if (wd === 0 || wd === 6) continue;
      for (let t = day + 14.5 * 3600; t < day + 21 * 3600 && t < until; t += step) {
        out.push({ time: t, open: 1, high: 2, low: 0.5, close: 1.5, volume: 1 });
      }
    }
    return out;
  }

  /** Stores every series the equity windows read, complete and fetched at FETCHED_AT. */
  function seedAll(symbol: string) {
    store.upsertBars(symbol, "1d", dailySeries("2020-01-01", "2026-12-02"));
    store.recordFetch(symbol, "1d", FETCHED_AT);
    store.recordCoveredFrom(symbol, "1d", 0);
    store.upsertBars(symbol, "5m", intraday(300, "2026-11-23", NOW_S));
    store.recordFetch(symbol, "5m", FETCHED_AT);
    store.recordCoveredFrom(symbol, "5m", NOW_S - 10 * DAY);
    store.upsertBars(symbol, "1h", intraday(3600, "2026-11-02", NOW_S));
    store.recordFetch(symbol, "1h", FETCHED_AT);
    store.recordCoveredFrom(symbol, "1h", utc("2026-11-03"));
  }

  const svc = (s: PriceHistorySources) => createPriceHistoryService(s, { store, now: () => NOW });

  it.each(["1D", "5D", "1M", "6M", "YTD", "1Y", "5Y", "MAX"])(
    "serves the stored bars for %s, marked stale as of their last fetch, when every provider fails",
    async (window) => {
      seedAll(`ASOF${window}`);
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const { sources: s, calls } = sources();

      const result = await svc(s).getHistoryWithFreshness(`ASOF${window}`, window);

      expect(calls.length).toBeGreaterThan(0); // a refresh was tried, and failed
      expect(result.candles.length).toBeGreaterThan(0);
      expect(result.asOf).toBe(FETCHED_AT);
      expect(result.stale).toBe(true);
      warn.mockRestore();
    }
  );

  it.each(["1D", "6M", "MAX"])("still throws for %s when every provider fails and nothing is stored", async (window) => {
    await expect(svc(sources().sources).getHistoryWithFreshness(`ASOFNONE${window}`, window)).rejects.toThrow(
      /down/
    );
  });

  it("is fresh, as of the fetch just made, once a provider answers again", async () => {
    seedAll("ASOFBACK");
    const { sources: s } = sources({ nasdaq: ranged(dailySeries("2025-11-28", "2026-12-03")) });

    const result = await svc(s).getHistoryWithFreshness("ASOFBACK", "6M");

    expect(result).toMatchObject({ asOf: NOW.getTime(), stale: false });
    expect(result.candles.at(-1)!.time).toBe(utc("2026-12-03"));
  });

  it("is fresh while the stored series is within its TTL, as of when it was fetched", async () => {
    store.upsertBars("ASOFFRESH", "1d", dailySeries("2025-11-28", "2026-12-03"));
    store.recordFetch("ASOFFRESH", "1d", NOW.getTime() - 5_000);
    const { sources: s, calls } = sources();

    const result = await svc(s).getHistoryWithFreshness("ASOFFRESH", "1Y");

    expect(calls).toEqual([]);
    expect(result).toMatchObject({ asOf: NOW.getTime() - 5_000, stale: false });
  });

  it("getHistory still returns the bare candles", async () => {
    seedAll("ASOFCOMPAT");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const service = svc(sources().sources);

    const candles = await service.getHistory("ASOFCOMPAT", "6M");

    expect(Array.isArray(candles)).toBe(true);
    expect(candles).toEqual((await service.getHistoryWithFreshness("ASOFCOMPAT", "6M")).candles);
    warn.mockRestore();
  });

  it("marks provider-loaded candles (crypto) fresh, as of when they were loaded", async () => {
    const { sources: s } = sources({ binance: async () => [bar(3)] });

    await expect(svc(s).getHistoryWithFreshness("LTC", "1Y")).resolves.toEqual({
      candles: [bar(3)],
      asOf: NOW.getTime(),
      stale: false,
    });
  });

  it("marks a last-known value stale once it has outlived its freshness", async () => {
    const { sources: s } = sources({ binance: async () => [bar(4)] });
    let now = NOW;
    const service = createPriceHistoryService(s, { now: () => now });
    await service.getHistoryWithFreshness("DOGE", "1Y");

    // Still in the memory cache (which runs on real time), but by the
    // service's clock it was loaded an hour ago: it stood in for failed loads.
    now = new Date(NOW.getTime() + 60 * 60_000);
    const result = await service.getHistoryWithFreshness("DOGE", "1Y");

    expect(result).toEqual({ candles: [bar(4)], asOf: NOW.getTime(), stale: true });
  });
});

// ---- a plugin's Market Data Source for Price Bars (Plugin API 1.2.0, ADR-0011, eodgooch/OpenTerminal#194) ----

describe("price-history service: a plugin's Price Bar source", () => {
  let store: PriceBarStore;
  beforeEach(() => {
    store = openPriceBarStore(":memory:");
  });
  afterEach(() => store.close());

  type Request = { symbol: string; interval: string; from: number; to?: number };
  /** A plugin source answering with `bars(request)`, recording what it was asked. */
  function plugin(name: string, bars: (req: Request) => Candle[] | Promise<Candle[]>) {
    const priceBars = vi.fn(async (req: Request) => bars(req));
    return { source: { name: `plugin:${name}`, priceBars }, priceBars };
  }
  const svc = (s: PriceHistorySources, plugins: ReturnType<typeof plugin>[], withStore = true) =>
    createPriceHistoryService(s, {
      store: withStore ? store : undefined,
      now: () => NOW,
      priceBarSources: () => plugins.map((p) => p.source),
    });
  const year = dailySeries("2025-11-28", "2026-12-03");
  const pluginStats = (name: string) => allStats().find((s) => s.name === `plugin:${name}`);

  it("asks the plugin first for a daily window, and stores its bars like any other Price Bars", async () => {
    const { sources: s, calls } = sources({ nasdaq: ranged(year) });
    const p = plugin("barsfirst", (req) => year.filter((c) => c.time >= req.from).map((c) => ({ ...c, close: 7 })));

    const bars = await svc(s, [p]).getHistory("PBFIRST", "6M");

    expect(calls).toEqual([]);
    expect(p.priceBars).toHaveBeenCalledWith({ symbol: "PBFIRST", interval: "1d", from: NOW.getTime() / 1000 - FULL_FETCH_DAYS * DAY });
    expect(bars.length).toBeGreaterThan(100);
    expect(bars.every((b) => b.close === 7)).toBe(true);
    // Stored: a later window is sliced from the same series with no new fetch.
    expect(store.getBars("PBFIRST", "1d", 0, Infinity)).toHaveLength(year.length);
    cacheDeletePrefix("history:PBFIRST:");
    expect((await svc(s, [p]).getHistory("PBFIRST", "1Y")).length).toBeGreaterThan(bars.length);
    expect(p.priceBars).toHaveBeenCalledTimes(1);
    expect(pluginStats("barsfirst")).toMatchObject({ ok: 1, failed: 0 });
  });

  it("falls back to the built-in sources when the plugin throws, recording the failure", async () => {
    const { sources: s, calls } = sources({ nasdaq: ranged(year), appendTodaysBar: vi.fn(async (_s, c) => c) });
    const p = plugin("barsbroken", () => {
      throw new Error("feed down");
    });

    const bars = await svc(s, [p]).getHistory("PBBROKEN", "6M");

    expect(calls).toEqual(["nasdaq"]);
    expect(bars.length).toBeGreaterThan(100);
    expect(pluginStats("barsbroken")).toMatchObject({ failed: 1, lastError: "feed down" });
  });

  it("falls back when the plugin has no usable bars for the symbol, and asks the next plugin first", async () => {
    const { sources: s, calls } = sources({ nasdaq: ranged(year) });
    const empty = plugin("barsempty", () => []);
    const junk = plugin("barsjunk", () => [{ time: 1, open: Number.NaN, high: 1, low: 1, close: 1, volume: 0 }]);

    await svc(s, [empty, junk]).getHistory("PBEMPTY", "6M");

    expect(empty.priceBars).toHaveBeenCalledTimes(1);
    expect(junk.priceBars).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(["nasdaq"]);
  });

  it("refuses a plugin's intraday bars as a daily series, so they are never stored as 1d bars", async () => {
    const { sources: s, calls } = sources({ nasdaq: ranged(year) });
    const intraday = plugin("barsnotdaily", (req) =>
      Array.from({ length: 10 }, (_, i) => ({ time: req.from + i * 300, open: 1, high: 1, low: 1, close: 1, volume: 1 }))
    );

    await svc(s, [intraday]).getHistory("PBNOTDAILY", "6M");

    expect(calls).toEqual(["nasdaq"]);
    expect(pluginStats("barsnotdaily")).toMatchObject({ failed: 1 });
    expect(store.getBars("PBNOTDAILY", "1d", 0, Infinity)).toHaveLength(year.length);
  });

  it("asks the plugin for an intraday window's 5m bars by range, and stores them", async () => {
    const { sources: s, calls } = sources();
    const fiveMin = (from: number) =>
      Array.from({ length: 12 }, (_, i) => from + 4 * DAY - 300 * 12 + i * 300).map((t) => ({
        time: t,
        open: 1,
        high: 1,
        low: 1,
        close: 1,
        volume: 1,
      }));
    const p = plugin("barsintra", (req) => (req.interval === "5m" ? fiveMin(req.from) : []));

    const bars = await svc(s, [p]).getHistory("PBINTRA", "1D");

    expect(calls).toEqual([]);
    expect(p.priceBars).toHaveBeenCalledWith(expect.objectContaining({ symbol: "PBINTRA", interval: "5m" }));
    expect(bars.length).toBeGreaterThan(0);
    expect(store.getBars("PBINTRA", "5m", 0, Infinity).length).toBeGreaterThan(0);
  });

  it("keeps a plugin's crypto bars off the equity calendar: weekends and 20:00-21:00 ET stay", async () => {
    const { sources: s } = sources();
    // Round-the-clock 5m bars, Sat 2026-11-28 through now (Thu 15:00 UTC).
    const allDay = (req: Request) => {
      const out: Candle[] = [];
      for (let t = Math.max(req.from, utc("2026-11-28")); t < NOW.getTime() / 1000; t += 300) {
        out.push({ time: t, open: 1, high: 2, low: 0.5, close: 1.5, volume: 1 });
      }
      return out;
    };
    const service = svc(s, [plugin("crypto", allDay)], false);
    cacheDeletePrefix("history:BTC:"); // an earlier test cached BTC's 5D

    const oneDay = await service.getHistory("BTC", "1D");
    const fiveDay = await service.getHistory("BTC", "5D");

    // Every bar from the window's start on: Sunday, and each evening's 20:00-21:00 ET, included.
    expect(oneDay).toHaveLength(4 * 288);
    expect(oneDay.some((b) => isoDay(b.time) === "2026-11-29")).toBe(true);
    expect(oneDay.some((b) => b.time === Date.parse("2026-12-02T01:30:00Z") / 1000)).toBe(true); // Tue 20:30 ET
    expect(fiveDay[0].time).toBe(utc("2026-11-28")); // Saturday
    expect(fiveDay.at(-1)!.time).toBe(Date.parse("2026-12-03T14:45:00Z") / 1000);
  });

  it("asks the plugin first without a store too, for the window's own range", async () => {
    const { sources: s, calls } = sources();
    const p = plugin("barsnostore", (req) => year.filter((c) => c.time >= req.from));

    const bars = await svc(s, [p], false).getHistory("PBNOSTORE", "6M");

    expect(calls).toEqual([]);
    expect(p.priceBars).toHaveBeenCalledWith(expect.objectContaining({ symbol: "PBNOSTORE", interval: "1d" }));
    expect(bars.length).toBeGreaterThan(100);
    expect(bars.length).toBeLessThan(year.length);
  });
});

// ---- extended-hours Price Bars: all sessions stored, filtered on read (eodgooch/OpenTerminal#215, ADR-0009) ----

describe("price-history service: extended-hours bars (eodgooch/OpenTerminal#215)", () => {
  let store: PriceBarStore;
  beforeEach(() => {
    store = openPriceBarStore(":memory:");
  });
  afterEach(() => store.close());

  const MIN = 60;
  const at = (iso: string) => Date.parse(iso) / 1000;
  const HOLIDAYS = ["2026-11-26"]; // Thanksgiving
  type Session = "early" | "core" | "late";
  // December, so ET is UTC-5: early 04:00-09:30 ET, core 09:30-16:00, late 16:00-20:00.
  const HOURS: Record<Session, [number, number]> = { early: [9, 14.5], core: [14.5, 21], late: [21, 25] };
  const ALL: Session[] = ["early", "core", "late"];

  /** Weekday bars in `sessions` from `fromDay` up to `until` (exclusive): 5m
   * bars, or 1h bars as Yahoo stamps them with includePrePost (on the hour in
   * early and late, on the half hour from 09:30 ET in core). Each bar's open
   * and close are its time; volume tells the sessions apart: 1 in core, 0 in
   * early and late, as Yahoo's extended-hours bars have on past days. */
  function bars(interval: "5m" | "1h", sessions: Session[], fromDay: string, until: number): Candle[] {
    const out: Candle[] = [];
    for (let day = utc(fromDay); day < until; day += DAY) {
      const wd = new Date(day * 1000).getUTCDay();
      if (wd === 0 || wd === 6 || HOLIDAYS.includes(isoDay(day))) continue;
      for (const s of sessions) {
        // The day after Thanksgiving closes early: core to 13:00 ET, late to 17:00.
        const [startH, endH] =
          isoDay(day) === "2026-11-27" ? { early: HOURS.early, core: [14.5, 18], late: [18, 22] }[s] : HOURS[s];
        const step = interval === "5m" ? 5 * MIN : 3600;
        for (let t = day + startH * 3600; t < day + endH * 3600 && t < until; t += step) {
          out.push({ time: t, open: t, high: t + 1, low: t - 1, close: t, volume: s === "core" ? 1 : 0 });
        }
      }
    }
    return out.sort((a, b) => a.time - b.time);
  }

  /** A range-honouring intraday source serving `sessions`' bars that exist by
   * `clock()`, each closing at `close` when one is given. */
  const sourceOf =
    (sessions: Session[], clock: () => Date = () => NOW, close?: number): EquityCandleSource =>
    async (_symbol, req) => {
      if (!isIntradayRange(req) || req.interval === "1m") throw new Error("expected a 5m or 1h range");
      return bars(req.interval, sessions, "2026-10-01", clock().getTime() / 1000)
        .filter((c) => c.time >= req.from && c.time < (req.to ?? Infinity))
        .map((c) => (close === undefined ? c : { ...c, close }));
    };

  const svc = (s: PriceHistorySources, now: () => Date = () => NOW, plugins: PriceBarSource[] = []) =>
    createPriceHistoryService(s, { store, now, priceBarSources: () => plugins });
  async function fresh(service: ReturnType<typeof svc>, symbol: string, window: string, sessions?: "core" | "all") {
    cacheDeletePrefix(`history:${symbol}:`);
    return sessions ? service.getHistory(symbol, window, sessions) : service.getHistory(symbol, window);
  }
  const etTime = (t: number) =>
    new Date(t * 1000).toLocaleTimeString("en-GB", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit" });

  it("stores every session in one 5m series, and serves 1D as core only by default", async () => {
    const { sources: s } = sources({ yahoo: sourceOf(ALL) });

    const core = await fresh(svc(s), "EXT1D", "1D");

    // Thursday 10:00 ET: today's core bars only, 09:30 through 09:55.
    expect(core.map((b) => etTime(b.time))).toEqual(["09:30", "09:35", "09:40", "09:45", "09:50", "09:55"]);
    // The store holds Wednesday's late bars and Thursday's early ones too.
    const stored = store.getBars("EXT1D", "5m", 0, Infinity);
    expect(stored.some((b) => b.time === at("2026-12-03T00:55:00Z"))).toBe(true); // Wed 19:55 ET
    expect(stored.some((b) => b.time === at("2026-12-03T09:00:00Z"))).toBe(true); // Thu 04:00 ET
  });

  it("serves 1D with every session on request, from the same stored series, cached apart from core", async () => {
    const { sources: s, calls } = sources({ yahoo: sourceOf(ALL) });
    const service = svc(s);

    const core = await service.getHistory("EXTALL", "1D");
    const all = await service.getHistory("EXTALL", "1D", "all");

    expect(calls).toEqual(["yahoo"]);
    // From 04:00 ET (early) through 09:55 (core): the trading day so far.
    expect(all[0].time).toBe(at("2026-12-03T09:00:00Z"));
    expect(all.at(-1)!.time).toBe(at("2026-12-03T14:55:00Z"));
    expect(all).toHaveLength(6 * 12);
    expect(core).toHaveLength(6);
    // Core again is still core, not the all-sessions value cached beside it.
    expect(await service.getHistory("EXTALL", "1D")).toHaveLength(6);
  });

  it("keeps 1D on the latest core session before the open, while all sessions show today's early bars", async () => {
    const now = new Date("2026-12-03T10:00:00Z"); // Thu 05:00 ET
    const { sources: s } = sources({ yahoo: sourceOf(ALL, () => now) });
    const service = svc(s, () => now);

    const core = await fresh(service, "EXTPRE", "1D");
    const all = await fresh(service, "EXTPRE", "1D", "all");

    // Core: Wednesday's whole core session, as before extended-hours bars were stored.
    expect(core[0].time).toBe(at("2026-12-02T14:30:00Z"));
    expect(core.at(-1)!.time).toBe(at("2026-12-02T20:55:00Z"));
    expect(core).toHaveLength(78);
    // All sessions: Thursday's trading day so far, 04:00 to 04:55 ET.
    expect(all.map((b) => etTime(b.time))).toEqual(
      ["04:00", "04:05", "04:10", "04:15", "04:20", "04:25", "04:30", "04:35", "04:40", "04:45", "04:50", "04:55"]
    );
  });

  it.each([
    ["1D", "2026-12-03T15:00:00Z"], // Thu 10:00 ET, core
    ["1D", "2026-12-04T00:30:00Z"], // Thu 19:30 ET, late
    ["1D", "2026-12-07T10:00:00Z"], // Mon 05:00 ET, early
    ["5D", "2026-12-03T15:00:00Z"],
    ["5D", "2026-12-07T10:00:00Z"],
    ["1M", "2026-12-03T15:00:00Z"],
    ["1M", "2026-12-04T00:30:00Z"],
  ])("serves %s at %s exactly as a core-only series does, by default", async (window, iso) => {
    const now = new Date(iso);
    const symbol = `EXTSAME${window}${now.getTime()}`;
    const mixed = await fresh(svc(sources({ yahoo: sourceOf(ALL, () => now) }).sources, () => now), symbol, window);
    store.close();
    store = openPriceBarStore(":memory:");
    const coreOnly = await fresh(svc(sources({ yahoo: sourceOf(["core"], () => now) }).sources, () => now), symbol, window);

    expect(mixed.length).toBeGreaterThan(0);
    expect(mixed).toEqual(coreOnly);
  });

  it("serves 5D and 1M with every session on request", async () => {
    const { sources: s } = sources({ yahoo: sourceOf(ALL) });
    const service = svc(s);

    const fiveDay = await fresh(service, "EXTWIDE", "5D", "all");
    const month = await fresh(service, "EXTWIDE", "1M", "all");

    // 5D: five trading days of 04:00-20:00 ET as 15m bars.
    expect(fiveDay[0].time).toBe(at("2026-11-27T09:00:00Z"));
    const tuesday5D = fiveDay.filter((b) => b.time >= at("2026-12-01T09:00:00Z") && b.time < at("2026-12-02T02:00:00Z"));
    expect(tuesday5D).toHaveLength(16 * 4);
    // 1M: Yahoo's early and late 1h bars around the half-hour core ones.
    const tuesday1M = month.filter((b) => b.time >= at("2026-12-01T09:00:00Z") && b.time < at("2026-12-02T02:00:00Z"));
    expect(tuesday1M.map((b) => etTime(b.time))).toEqual([
      "04:00", "05:00", "06:00", "07:00", "08:00", "09:00",
      "09:30", "10:30", "11:30", "12:30", "13:30", "14:30", "15:30",
      "16:00", "17:00", "18:00", "19:00",
    ]);
  });

  describe("a source that answers only core", () => {
    /** Stores a mixed 5m series fetched a minute ago, so the next read
     * refreshes it, and returns its extended-hours bars. */
    async function storeMixed(symbol: string) {
      await fresh(svc(sources({ yahoo: sourceOf(ALL) }).sources), symbol, "5D");
      store.recordFetch(symbol, "5m", NOW.getTime() - 60_000);
      return store.getBars(symbol, "5m", 0, Infinity).filter((b) => b.volume === 0);
    }
    const asked = (fn: ReturnType<typeof vi.fn>) => fn.mock.calls[0][0] as MarketDataBarsRequest;
    const coreAt7 = (symbol: string, req: MarketDataBarsRequest) =>
      sourceOf(["core"], () => NOW, 7)(symbol, { interval: req.interval as "5m", from: req.from, to: req.to });

    it("never erases stored extended-hours bars: a plugin that doesn't declare sessions", async () => {
      const extended = await storeMixed("EXTKEEP");
      expect(extended.length).toBeGreaterThan(100);
      // Force a refetch of the whole 5D range, so the answer covers every stored bar.
      store.recordCoveredFrom("EXTKEEP", "5m", NOW.getTime() / 1000);
      const priceBars = vi.fn(async (req: MarketDataBarsRequest) => coreAt7("EXTKEEP", req));
      const { sources: s, calls } = sources({ yahoo: sourceOf(ALL) });

      const all = await fresh(svc(s, () => NOW, [{ name: "plugin:coreonly", priceBars }]), "EXTKEEP", "5D", "all");

      expect(calls).toEqual([]);
      // Asked just as before eodgooch/OpenTerminal#215, with no sessions.
      expect(asked(priceBars)).not.toHaveProperty("sessions");
      const stored = store.getBars("EXTKEEP", "5m", 0, Infinity);
      expect(stored.filter((b) => b.volume === 0)).toEqual(extended);
      // Its core bars did replace the stored core bars.
      expect(stored.filter((b) => b.volume !== 0).every((b) => b.close === 7)).toBe(true);
      expect(all.some((b) => etTime(b.time) === "04:00")).toBe(true);
    });

    it("never erases stored extended-hours bars: Finnhub, the built-in fallback", async () => {
      const extended = await storeMixed("EXTFINN");
      const early = at("2026-12-03T14:25:00Z"); // Thu 09:25 ET, inside the refresh's range
      // Finnhub's answer even carries an extended-hours bar of its own; it is not stored.
      const finnhub: EquityCandleSource = async (symbol, req) => [
        ...(await sourceOf(["core"], () => NOW, 7)(symbol, req)),
        { time: early, open: 5, high: 5, low: 5, close: 5, volume: 9 },
      ];
      const { sources: s, calls } = sources({ finnhub });

      await fresh(svc(s), "EXTFINN", "1D");

      expect(calls).toEqual(["yahoo", "finnhub"]);
      const stored = store.getBars("EXTFINN", "5m", 0, Infinity);
      expect(stored.filter((b) => b.volume === 0)).toEqual(extended);
      expect(stored.find((b) => b.time === early)).toMatchObject({ close: early, volume: 0 });
      expect(stored.find((b) => b.time === at("2026-12-03T14:30:00Z"))).toMatchObject({ close: 7 });
    });

    it("asks a plugin that declares all sessions for them, and lets its answer replace every session", async () => {
      await storeMixed("EXTDECL");
      const priceBars = vi.fn(async (req: MarketDataBarsRequest) => coreAt7("EXTDECL", req));

      await fresh(svc(sources().sources, () => NOW, [{ name: "plugin:allsessions", priceBars, sessions: "all" }]), "EXTDECL", "1D");

      expect(asked(priceBars)).toMatchObject({ interval: "5m", sessions: "all" });
      // It answered no extended-hours bars in the range it was asked for, so none are left there.
      const inRange = store.getBars("EXTDECL", "5m", asked(priceBars).from, Infinity);
      expect(inRange.length).toBeGreaterThan(0);
      expect(inRange.every((b) => b.close === 7)).toBe(true);
    });

    it("asks a plugin that declares all sessions for daily bars without them", async () => {
      const year = dailySeries("2025-11-28", "2026-12-03");
      const priceBars = vi.fn(async (req: MarketDataBarsRequest) => year.filter((c) => c.time >= req.from));

      await fresh(svc(sources().sources, () => NOW, [{ name: "plugin:dailydecl", priceBars, sessions: "all" }]), "EXTDAILY", "6M");

      expect(asked(priceBars)).toEqual({ symbol: "EXTDAILY", interval: "1d", from: NOW.getTime() / 1000 - FULL_FETCH_DAYS * DAY });
    });
  });
});

// ---- warmup bars before a daily Chart Window (eodgooch/OpenTerminal#224) ----

describe("price-history service: warmup bars for the daily windows (eodgooch/OpenTerminal#224) and 5Y (eodgooch/OpenTerminal#225)", () => {
  let dir: string;
  let store: PriceBarStore;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ot-price-history-warmup-"));
    store = openPriceBarStore(join(dir, "price-bars.db"));
  });
  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** Nasdaq serves daily bars back to 2015, today's included. */
  function deepSources(series = dailySeries("2015-01-01", "2026-12-03")) {
    return sources({ nasdaq: ranged(series), appendTodaysBar: vi.fn(async (_s: string, c: Candle[]) => c) });
  }
  const service = (s: PriceHistorySources, now: () => Date = () => NOW) =>
    createPriceHistoryService(s, { store, now });

  it.each([
    ["6M", "2026-06-03"],
    ["YTD", "2026-01-02"],
    ["1Y", "2025-12-03"],
  ])("serves %s with 200 bars before the window and marks where the window starts", async (window, first) => {
    const svc = service(deepSources().sources);
    const symbol = `WARM${window}`;

    const plain = await svc.getHistoryWithFreshness(symbol, window);
    const warmed = await svc.getHistoryWithFreshness(symbol, window, "core", 200);

    expect(warmed.windowStart).toBe(utc(first));
    const startIdx = warmed.candles.findIndex((c) => c.time === utc(first));
    expect(startIdx).toBe(200);
    // The window itself is exactly what a request without warmup serves.
    expect(warmed.candles.slice(startIdx)).toEqual(plain.candles);
    expect(plain.windowStart).toBeUndefined();
  });

  it("serves YTD in early January with the previous year's bars as warmup", async () => {
    const jan5 = new Date("2027-01-05T15:00:00Z");
    const svc = service(deepSources(dailySeries("2015-01-01", "2027-01-05", 0, ["2026-01-01", "2027-01-01"])).sources, () => jan5);

    const warmed = await svc.getHistoryWithFreshness("WARMJAN", "YTD", "core", 200);

    expect(isoDay(warmed.windowStart!)).toBe("2027-01-04");
    expect(warmed.candles.findIndex((c) => c.time === warmed.windowStart)).toBe(200);
  });

  it("serves fewer warmup bars, without an error, when the symbol has less history", async () => {
    const svc = service(deepSources(dailySeries("2026-03-02", "2026-12-03")).sources);

    const warmed = await svc.getHistoryWithFreshness("WARMSHORT", "6M", "core", 200);

    expect(warmed.windowStart).toBe(utc("2026-06-03"));
    expect(isoDay(warmed.candles[0].time)).toBe("2026-03-02");
    expect(warmed.candles.findIndex((c) => c.time === utc("2026-06-03"))).toBeLessThan(200);
  });

  it("caches a warmed window apart from the plain one", async () => {
    const svc = service(deepSources().sources);

    const plain = await svc.getHistory("WARMKEY", "6M");
    const warmed = await svc.getHistory("WARMKEY", "6M", "core", 50);
    const plainAgain = await svc.getHistory("WARMKEY", "6M");

    expect(warmed.length).toBe(plain.length + 50);
    expect(plainAgain).toEqual(plain);
  });

  it("caps the warmup at the longest supported lookback", async () => {
    const svc = service(deepSources().sources);

    const warmed = await svc.getHistoryWithFreshness("WARMCAP", "6M", "core", 10_000);

    expect(warmed.candles.findIndex((c) => c.time === warmed.windowStart)).toBe(MAX_WARMUP_BARS);
  });

  it("first fetches the daily series far enough back for 1Y plus 200 trading days", async () => {
    const { sources: s } = deepSources();

    await service(s).getHistory("WARMREACH", "1Y");

    const from = (vi.mocked(s.nasdaq).mock.calls[0][1] as { dailyFrom: number }).dailyFrom;
    expect(dailySeries(isoDay(from), "2025-12-02").length).toBeGreaterThanOrEqual(200);
  });

  it("deepens, once, a series an older and shallower first fetch stored", async () => {
    const shallowFrom = NOW.getTime() / 1000 - 400 * DAY;
    store.upsertBars("WARMDEEP", "1d", dailySeries(isoDay(shallowFrom), "2026-12-02"));
    store.recordFetch("WARMDEEP", "1d", NOW.getTime() - 60_000);
    store.recordCoveredFrom("WARMDEEP", "1d", shallowFrom);
    const { sources: s, calls } = deepSources();
    let now = NOW;
    const svc = service(s, () => now);

    const warmed = await svc.getHistoryWithFreshness("WARMDEEP", "1Y", "core", 200);

    expect(warmed.candles.findIndex((c) => c.time === warmed.windowStart)).toBe(200);
    expect((vi.mocked(s.nasdaq).mock.calls[0][1] as { dailyFrom: number }).dailyFrom).toBeLessThan(shallowFrom);
    // The next refresh is incremental again.
    cacheDeletePrefix("history:WARMDEEP:");
    now = new Date(NOW.getTime() + 21_000);
    await svc.getHistory("WARMDEEP", "1Y", "core", 200);
    expect(calls).toEqual(["nasdaq", "nasdaq"]);
    expect(s.nasdaq).toHaveBeenLastCalledWith("WARMDEEP", { dailyFrom: utc("2026-12-03") - CORRECTION_DAYS * DAY });
  });

  it("serves a warmed daily window from the stored and fetched bars when saving the deeper fetch fails (eodgooch/OpenTerminal#231)", async () => {
    const shallowFrom = NOW.getTime() / 1000 - 400 * DAY;
    for (const symbol of ["WARMDSAVED", "WARMDUNSAVED"]) {
      store.upsertBars(symbol, "1d", dailySeries(isoDay(shallowFrom), "2026-12-02"));
      store.recordFetch(symbol, "1d", NOW.getTime() - 60_000);
      store.recordCoveredFrom(symbol, "1d", shallowFrom);
    }
    const { sources: s } = deepSources();
    const svc = service(s);
    const saved = await svc.getHistoryWithFreshness("WARMDSAVED", "1Y", "core", 200);
    vi.spyOn(store, "upsertBars").mockImplementation(() => {
      throw new Error("disk full");
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      const result = await svc.getHistoryWithFreshness("WARMDUNSAVED", "1Y", "core", 200);

      expect(error).toHaveBeenCalledWith("[price-bars] save failed:", "disk full");
      expect(result.candles.findIndex((c) => c.time === result.windowStart)).toBe(200);
      expect(result.candles).toEqual(saved.candles);
      expect(result.stale).toBe(false);
    } finally {
      error.mockRestore();
    }
  });

  it("deepens, once, a series stored before its coverage date was recorded (eodgooch/OpenTerminal#229)", async () => {
    const shallowFrom = NOW.getTime() / 1000 - 400 * DAY;
    store.upsertBars("WARMNOCOV", "1d", dailySeries(isoDay(shallowFrom), "2026-12-02"));
    store.recordFetch("WARMNOCOV", "1d", NOW.getTime() - 60_000);
    const { sources: s, calls } = deepSources();
    let now = NOW;
    const svc = service(s, () => now);

    const warmed = await svc.getHistoryWithFreshness("WARMNOCOV", "1Y", "core", 200);

    expect(warmed.candles.findIndex((c) => c.time === warmed.windowStart)).toBe(200);
    const fullFrom = (vi.mocked(s.nasdaq).mock.calls[0][1] as { dailyFrom: number }).dailyFrom;
    expect(fullFrom).toBeLessThan(shallowFrom);
    expect(store.coveredFrom("WARMNOCOV", "1d")).toBe(fullFrom);
    // The next refreshes are incremental again.
    for (const later of [21_000, 42_000]) {
      cacheDeletePrefix("history:WARMNOCOV:");
      now = new Date(NOW.getTime() + later);
      await svc.getHistory("WARMNOCOV", "1Y", "core", 200);
      expect(s.nasdaq).toHaveBeenLastCalledWith("WARMNOCOV", { dailyFrom: utc("2026-12-03") - CORRECTION_DAYS * DAY });
    }
    expect(calls).toEqual(["nasdaq", "nasdaq", "nasdaq"]);
  });

  it("fetches a recently listed symbol stored before coverage tracking in full only once (eodgooch/OpenTerminal#229)", async () => {
    store.upsertBars("WARMNEW", "1d", dailySeries("2026-09-01", "2026-12-02"));
    store.recordFetch("WARMNEW", "1d", NOW.getTime() - 60_000);
    const { sources: s, calls } = deepSources(dailySeries("2026-09-01", "2026-12-03"));
    let now = NOW;
    const svc = service(s, () => now);

    const first = await svc.getHistoryWithFreshness("WARMNEW", "1Y", "core", 200);

    expect(isoDay(first.candles[0].time)).toBe("2026-09-01");
    const fullFrom = (vi.mocked(s.nasdaq).mock.calls[0][1] as { dailyFrom: number }).dailyFrom;
    expect(fullFrom).toBeLessThan(utc("2026-09-01"));
    expect(store.coveredFrom("WARMNEW", "1d")).toBe(fullFrom);
    for (const later of [21_000, 42_000]) {
      cacheDeletePrefix("history:WARMNEW:");
      now = new Date(NOW.getTime() + later);
      await svc.getHistory("WARMNEW", "1Y", "core", 200);
      expect(s.nasdaq).toHaveBeenLastCalledWith("WARMNEW", { dailyFrom: utc("2026-12-03") - CORRECTION_DAYS * DAY });
    }
    expect(calls).toEqual(["nasdaq", "nasdaq", "nasdaq"]);
  });

  it("serves 5Y with 200 whole weekly bars before the window, aggregated from the daily series (eodgooch/OpenTerminal#225)", async () => {
    const svc = service(deepSources().sources);

    const plain = await svc.getHistoryWithFreshness("WARM5Y", "5Y");
    const warmed = await svc.getHistoryWithFreshness("WARM5Y", "5Y", "core", 200);

    // The window's first week is that of Mon 2021-11-29; 200 weeks before it is Mon 2018-01-29.
    expect(isoDay(warmed.windowStart!)).toBe("2021-11-29");
    const startIdx = warmed.candles.findIndex((c) => c.time === warmed.windowStart);
    expect(startIdx).toBe(200);
    expect(isoDay(warmed.candles[0].time)).toBe("2018-01-29");
    expect(warmed.candles.every((b) => new Date(b.time * 1000).getUTCDay() === 1)).toBe(true);
    // The first warmup bar is a whole week (five weekdays), like the window's own first bar.
    expect(warmed.candles[0].volume).toBe(500);
    expect(warmed.candles[startIdx].volume).toBe(500);
    // The window itself is exactly what a request without warmup serves.
    expect(warmed.candles.slice(startIdx)).toEqual(plain.candles);
  });

  it("serves fewer 5Y warmup bars, without an error, when the symbol has less history", async () => {
    const svc = service(deepSources(dailySeries("2020-06-01", "2026-12-03")).sources);

    const warmed = await svc.getHistoryWithFreshness("WARM5YSHORT", "5Y", "core", 200);

    expect(isoDay(warmed.windowStart!)).toBe("2021-11-29");
    expect(isoDay(warmed.candles[0].time)).toBe("2020-06-01");
    expect(warmed.candles.findIndex((c) => c.time === warmed.windowStart)).toBeLessThan(200);
  });

  it("deepens a 5Y series stored by the daily windows' shallower fetch to serve its warmup", async () => {
    const { sources: s } = deepSources();
    const svc = service(s);
    await svc.getHistory("WARM5YDEEP", "1Y");

    const warmed = await svc.getHistoryWithFreshness("WARM5YDEEP", "5Y", "core", 200);

    expect(s.nasdaq).toHaveBeenLastCalledWith("WARM5YDEEP", { dailyFrom: 0 });
    expect(warmed.candles.findIndex((c) => c.time === warmed.windowStart)).toBe(200);
  });

  it("serves MAX with warmup asked for as it does without, its first bar marking the window's start", async () => {
    const svc = service(deepSources().sources);

    const plain = await svc.getHistoryWithFreshness("WARMMAX", "MAX");
    const warmed = await svc.getHistoryWithFreshness("WARMMAX", "MAX", "core", 200);

    expect(warmed.candles).toEqual(plain.candles);
    expect(isoDay(warmed.windowStart!)).toBe("2015-01-01");
    expect(warmed.windowStart).toBe(warmed.candles[0].time);
  });

  it("marks the first bar as the window's start on a window it has no warmup for", async () => {
    const { sources: s } = sources({ binance: async () => [bar(3), bar(4)] });

    const warmed = await service(s).getHistoryWithFreshness("ETH", "6M", "core", 200);

    expect(warmed.candles).toEqual([bar(3), bar(4)]);
    expect(warmed.windowStart).toBe(3);
  });
});

describe("sliceWithWarmup", () => {
  const bars = [1, 2, 3, 4, 5].map(bar);

  it("keeps up to `warmup` bars before the window and names its first bar", () => {
    expect(sliceWithWarmup(bars, 4, 2)).toEqual({ candles: [2, 3, 4, 5].map(bar), windowStart: 4 });
    expect(sliceWithWarmup(bars, 2, 5)).toEqual({ candles: bars, windowStart: 2 });
    expect(sliceWithWarmup(bars, 3, 0)).toEqual({ candles: [3, 4, 5].map(bar), windowStart: 3 });
  });

  it("serves nothing when the window holds no bars", () => {
    expect(sliceWithWarmup(bars, 6, 2)).toEqual({ candles: [], windowStart: null });
  });
});

// ---- warmup bars before 1M's 1h window (eodgooch/OpenTerminal#226) ----

describe("price-history service: warmup bars for 1M (eodgooch/OpenTerminal#226)", () => {
  let store: PriceBarStore;
  beforeEach(() => {
    store = openPriceBarStore(":memory:");
  });
  afterEach(() => store.close());

  const at = (iso: string) => Date.parse(iso) / 1000;
  const HOLIDAYS = ["2026-09-07", "2026-11-26"]; // Labor Day, Thanksgiving
  // 1h bars as Yahoo stamps them with includePrePost, in ET hours: early and
  // late on the hour, core on the half hour from 09:30 (7 a day).
  const ET_HOURS = {
    early: [4, 5, 6, 7, 8, 9],
    core: [9.5, 10.5, 11.5, 12.5, 13.5, 14.5, 15.5],
    late: [16, 17, 18, 19],
  };
  type Session = keyof typeof ET_HOURS;
  const ALL: Session[] = ["early", "core", "late"];

  /** Weekday 1h bars in `sessions` from `fromDay` up to `until` (exclusive),
   * in ET (EDT until 2026-11-01). Volume tells the sessions apart: 1 in core,
   * 0 in early and late. */
  function hourly(sessions: Session[], fromDay: string, until: number): Candle[] {
    const out: Candle[] = [];
    for (let day = utc(fromDay); day < until; day += DAY) {
      const wd = new Date(day * 1000).getUTCDay();
      if (wd === 0 || wd === 6 || HOLIDAYS.includes(isoDay(day))) continue;
      const offset = day < utc("2026-11-01") ? 4 : 5;
      for (const s of sessions) {
        for (const h of ET_HOURS[s]) {
          const t = day + (h + offset) * 3600;
          if (t < until) out.push({ time: t, open: t, high: t + 1, low: t - 1, close: t, volume: s === "core" ? 1 : 0 });
        }
      }
    }
    return out.sort((a, b) => a.time - b.time);
  }

  /** A range-honouring 1h source with bars from `fromDay` on, as they exist by `clock()`. */
  const hourlySource =
    (sessions: Session[], fromDay = "2026-06-01", clock: () => Date = () => NOW): EquityCandleSource =>
    async (_symbol, req) => {
      if (!isIntradayRange(req)) throw new Error("expected an intraday range");
      return hourly(sessions, fromDay, clock().getTime() / 1000).filter(
        (c) => c.time >= req.from && c.time < (req.to ?? Infinity)
      );
    };

  const svc = (s: PriceHistorySources, now: () => Date = () => NOW) => createPriceHistoryService(s, { store, now });
  const warmed = (service: ReturnType<typeof svc>, symbol: string, sessions: "core" | "all") => {
    cacheDeletePrefix(`history:${symbol}:`);
    return service.getHistoryWithFreshness(symbol, "1M", sessions, 200);
  };
  const plain = (service: ReturnType<typeof svc>, symbol: string, sessions: "core" | "all") => {
    cacheDeletePrefix(`history:${symbol}:`);
    return service.getHistoryWithFreshness(symbol, "1M", sessions);
  };

  it("serves 1M with 200 core 1h bars before the window, from its first fetch", async () => {
    const { sources: s, calls } = sources({ yahoo: hourlySource(ALL) });
    const service = svc(s);

    const result = await warmed(service, "WARM1M", "core");

    expect(calls).toEqual(["yahoo"]);
    // The window is still one calendar month: its first core bar is Tue 2026-11-03 09:30 ET.
    expect(result.windowStart).toBe(at("2026-11-03T14:30:00Z"));
    const startIdx = result.candles.findIndex((c) => c.time === result.windowStart);
    expect(startIdx).toBe(200);
    // 28 whole trading days of 7 core bars back to Thu 2026-09-24, then Wed 09-23's last four.
    expect(result.candles[0].time).toBe(at("2026-09-23T16:30:00Z"));
    expect(result.candles.every((b) => b.volume === 1)).toBe(true);
    // The window itself is exactly what a request without warmup serves.
    expect(result.candles.slice(startIdx)).toEqual((await plain(service, "WARM1M", "core")).candles);
  });

  it("counts the warmup in every session's bars with EXT on", async () => {
    const { sources: s } = sources({ yahoo: hourlySource(ALL) });
    const service = svc(s);

    const result = await warmed(service, "WARM1MEXT", "all");

    // One calendar month back is Mon 2026-11-02 19:00 ET, a late bar.
    expect(result.windowStart).toBe(at("2026-11-03T00:00:00Z"));
    const startIdx = result.candles.findIndex((c) => c.time === result.windowStart);
    expect(startIdx).toBe(200);
    // Mon 11-02's 16 bars before 19:00, ten whole days of 17, then Fri 10-16's last 14 (from 07:00 ET).
    expect(result.candles[0].time).toBe(at("2026-10-16T11:00:00Z"));
    expect(result.candles.slice(0, startIdx).some((b) => b.volume === 0)).toBe(true);
    expect(result.candles.slice(startIdx)).toEqual((await plain(service, "WARM1MEXT", "all")).candles);
  });

  it("keeps the warmup bars stored through later, incremental refreshes", async () => {
    let now = NOW;
    const { sources: s } = sources({ yahoo: hourlySource(ALL, "2026-06-01", () => now) });
    const service = svc(s, () => now);
    await warmed(service, "WARM1MKEEP", "core");

    now = new Date(NOW.getTime() + 21_000);
    const core = await warmed(service, "WARM1MKEEP", "core");
    const all = await warmed(service, "WARM1MKEEP", "all");

    // The refresh asked only for the latest bars, and pruning kept the warmup.
    expect(s.yahoo).toHaveBeenCalledTimes(2);
    expect(s.yahoo).toHaveBeenLastCalledWith("WARM1MKEEP", { interval: "1h", from: at("2026-12-03T14:30:00Z") - 6 * 3600 });
    expect(core.candles.findIndex((c) => c.time === core.windowStart)).toBe(200);
    expect(all.candles.findIndex((c) => c.time === all.windowStart)).toBe(200);
  });

  it("serves a warmed 1M from the stored and fetched bars when saving the missing older part fails (eodgooch/OpenTerminal#231)", async () => {
    const { sources: s } = sources({ yahoo: hourlySource(ALL) });
    const service = svc(s);
    await plain(service, "WARM1MSAVED", "core");
    const saved = await warmed(service, "WARM1MSAVED", "core");
    const plainResult = await plain(service, "WARM1MUNSAVED", "core");
    vi.spyOn(store, "replaceBars").mockImplementation(() => {
      throw new Error("disk full");
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      const result = await warmed(service, "WARM1MUNSAVED", "core");

      expect(s.yahoo).toHaveBeenLastCalledWith("WARM1MUNSAVED", expect.objectContaining({ to: utc("2026-11-03") }));
      expect(error).toHaveBeenCalledWith("[price-bars] save failed:", "disk full");
      const startIdx = result.candles.findIndex((c) => c.time === result.windowStart);
      expect(startIdx).toBe(200);
      expect(result.candles.slice(startIdx)).toEqual(plainResult.candles);
      expect(result.candles).toEqual(saved.candles);
    } finally {
      error.mockRestore();
    }
  });

  it("fetches just the missing older part of a series stored before warmup bars", async () => {
    const { sources: s } = sources({ yahoo: hourlySource(ALL) });
    const service = svc(s);
    await plain(service, "WARM1MDEEP", "core");
    expect(s.yahoo).toHaveBeenLastCalledWith("WARM1MDEEP", { interval: "1h", from: utc("2026-11-03") });

    const result = await warmed(service, "WARM1MDEEP", "core");

    const last = vi.mocked(s.yahoo).mock.calls.at(-1)![1] as { from: number; to: number };
    expect(last.to).toBe(utc("2026-11-03"));
    expect(last.from).toBeLessThan(at("2026-09-23T16:30:00Z"));
    expect(result.candles.findIndex((c) => c.time === result.windowStart)).toBe(200);
  });

  it("never fills a warmup bar with a daily one: a short intraday history serves fewer", async () => {
    const daily = ranged(dailySeries("2015-01-01", "2026-12-03"));
    const { sources: s, calls } = sources({ nasdaq: daily, stooq: daily, yahoo: hourlySource(ALL, "2026-10-26") });

    const result = await warmed(svc(s), "WARM1MSHORT", "core");

    expect(calls).toEqual(["yahoo"]);
    expect(result.windowStart).toBe(at("2026-11-03T14:30:00Z"));
    // Six trading days of core 1h bars (10-26 to 11-02), and nothing older.
    expect(result.candles.findIndex((c) => c.time === result.windowStart)).toBe(42);
    expect(result.candles[0].time).toBe(at("2026-10-26T13:30:00Z"));
  });

  // The same bars served straight from the sources, with no store to read (eodgooch/OpenTerminal#228, eodgooch/OpenTerminal#233).
  describe("with no store attached", () => {
    const noStore = (s: PriceHistorySources) =>
      createPriceHistoryService(s, { now: () => NOW, priceBarSources: () => [] });

    it("serves 1M with 200 core 1h bars before the window, as the store serves them", async () => {
      const { sources: s, calls } = sources({ yahoo: hourlySource(ALL) });

      const result = await warmed(noStore(s), "NOSTORE1M", "core");

      expect(calls).toEqual(["yahoo"]);
      // One fetch reaching 34 trading days (200 bars at 6 a full core day) of calendar days (62)
      // before 1M's start, one calendar month back.
      expect(s.yahoo).toHaveBeenCalledWith("NOSTORE1M", { interval: "1h", from: utc("2026-11-03") - 62 * DAY });
      expect(result.windowStart).toBe(at("2026-11-03T14:30:00Z"));
      const startIdx = result.candles.findIndex((c) => c.time === result.windowStart);
      expect(startIdx).toBe(200);
      // 28 whole trading days of 7 core bars back to Thu 2026-09-24, then Wed 09-23's last four.
      expect(result.candles[0].time).toBe(at("2026-09-23T16:30:00Z"));
      expect(result.candles.every((b) => b.volume === 1)).toBe(true);
      expect(result.candles).toEqual((await warmed(svc(s), "NOSTORE1M", "core")).candles);
    });

    it("counts 1M's warmup in every session's bars with EXT on", async () => {
      const { sources: s, calls } = sources({ yahoo: hourlySource(ALL) });

      const result = await warmed(noStore(s), "NOSTORE1MEXT", "all");

      // One fetch, reaching back as far as for core: its reach is sized in core bars.
      expect(calls).toEqual(["yahoo"]);
      expect(s.yahoo).toHaveBeenCalledWith("NOSTORE1MEXT", { interval: "1h", from: utc("2026-11-03") - 62 * DAY });

      // One calendar month back is Mon 2026-11-02 19:00 ET, a late bar.
      expect(result.windowStart).toBe(at("2026-11-03T00:00:00Z"));
      const startIdx = result.candles.findIndex((c) => c.time === result.windowStart);
      expect(startIdx).toBe(200);
      // Mon 11-02's 16 bars before 19:00, ten whole days of 17, then Fri 10-16's last 14 (from 07:00 ET).
      expect(result.candles[0].time).toBe(at("2026-10-16T11:00:00Z"));
      expect(result.candles.slice(0, startIdx).some((b) => b.volume === 0)).toBe(true);
      expect(result.candles).toEqual((await warmed(svc(s), "NOSTORE1MEXT", "all")).candles);
    });
  });
});

// ---- warmup bars before 1D's and 5D's 5m windows (eodgooch/OpenTerminal#227) ----

describe("price-history service: warmup bars for 1D and 5D (eodgooch/OpenTerminal#227)", () => {
  let store: PriceBarStore;
  beforeEach(() => {
    store = openPriceBarStore(":memory:");
  });
  afterEach(() => store.close());

  const at = (iso: string) => Date.parse(iso) / 1000;
  // Mon 2026-11-30, 10:00 ET: after the Thanksgiving weekend (Thu 11-26 closed, Fri 11-27 an
  // early close at 13:00, late session to 17:00).
  const MONDAY = new Date("2026-11-30T15:00:00Z");
  const MONDAY_S = MONDAY.getTime() / 1000;

  /** 5m bars as Yahoo serves them with includePrePost: every 5 minutes the market calendar puts
   * in the early, core or late session, from `fromDay` up to `until` (exclusive). Volume tells
   * the sessions apart: 1 in core, 0 in early and late. */
  function fiveMinute(fromDay: string, until: number): Candle[] {
    const out: Candle[] = [];
    for (let t = utc(fromDay); t < until; t += 300) {
      const equity = marketSession(new Date(t * 1000)).equity;
      if (equity === "closed" || equity === "overnight") continue;
      out.push({ time: t, open: t, high: t + 1, low: t - 1, close: t, volume: equity === "core" ? 1 : 0 });
    }
    return out;
  }

  /** A range-honouring 5m source with bars from `fromDay` on, as they exist by `clock()`. */
  const fiveMinuteSource =
    (fromDay = "2026-09-01", clock: () => Date = () => MONDAY): EquityCandleSource =>
    async (_symbol, req) => {
      if (!isIntradayRange(req)) throw new Error("expected an intraday range");
      return fiveMinute(fromDay, clock().getTime() / 1000).filter(
        (c) => c.time >= req.from && c.time < (req.to ?? Infinity)
      );
    };

  const svc = (s: PriceHistorySources, now: () => Date = () => MONDAY) =>
    createPriceHistoryService(s, { store, now });
  const warmed = (service: ReturnType<typeof svc>, symbol: string, window: "1D" | "5D", sessions: "core" | "all") => {
    cacheDeletePrefix(`history:${symbol}:`);
    return service.getHistoryWithFreshness(symbol, window, sessions, 200);
  };
  const plain = (service: ReturnType<typeof svc>, symbol: string, window: "1D" | "5D", sessions: "core" | "all") => {
    cacheDeletePrefix(`history:${symbol}:`);
    return service.getHistoryWithFreshness(symbol, window, sessions);
  };
  const windowIndex = (result: { candles: Candle[]; windowStart?: number }) =>
    result.candles.findIndex((c) => c.time === result.windowStart);

  it("serves 1D with 200 core 5m bars before its trading day, across a long weekend", async () => {
    const { sources: s, calls } = sources({ yahoo: fiveMinuteSource() });
    const service = svc(s);

    const result = await warmed(service, "WARM1D", "1D", "core");

    expect(calls).toEqual(["yahoo"]);
    // One fetch reaching 3 trading days' worth of calendar days (19) before 1D's 4-day start.
    expect(s.yahoo).toHaveBeenCalledWith("WARM1D", { interval: "5m", from: MONDAY_S - 23 * DAY });
    // The window is still today's session so far: 09:30 through 09:55 ET.
    expect(result.windowStart).toBe(at("2026-11-30T14:30:00Z"));
    expect(windowIndex(result)).toBe(200);
    // Fri 11-27's 42 early-close bars, Wed 11-25's and Tue 11-24's 78, then Mon 11-23's last two.
    expect(result.candles[0].time).toBe(at("2026-11-23T20:50:00Z"));
    expect(result.candles.every((b) => b.volume === 1)).toBe(true);
    expect(result.candles.slice(windowIndex(result))).toEqual((await plain(service, "WARM1D", "1D", "core")).candles);
  });

  it("counts 1D's warmup in every session's 5m bars with EXT on", async () => {
    const { sources: s } = sources({ yahoo: fiveMinuteSource() });
    const service = svc(s);

    const result = await warmed(service, "WARM1DEXT", "1D", "all");

    // Today's session starts at 04:00 ET.
    expect(result.windowStart).toBe(at("2026-11-30T09:00:00Z"));
    expect(windowIndex(result)).toBe(200);
    // Fri 11-27's 156 bars (04:00 to its 17:00 late close), then Wed 11-25's last 44 (from 16:20 ET).
    expect(result.candles[0].time).toBe(at("2026-11-25T21:20:00Z"));
    expect(result.candles.slice(0, 200).some((b) => b.volume === 0)).toBe(true);
    expect(result.candles.slice(windowIndex(result))).toEqual((await plain(service, "WARM1DEXT", "1D", "all")).candles);
  });

  it("serves 5D with 200 core 15m bars before its five trading days, on the window's quarters", async () => {
    const { sources: s, calls } = sources({ yahoo: fiveMinuteSource() });
    const service = svc(s);

    const result = await warmed(service, "WARM5D", "5D", "core");

    expect(calls).toEqual(["yahoo"]);
    // 8 trading days' worth of calendar days (26) before 5D's 10-day start.
    expect(s.yahoo).toHaveBeenCalledWith("WARM5D", { interval: "5m", from: MONDAY_S - 36 * DAY });
    // The five trading days are still 11-23 to 11-30, Thanksgiving skipped.
    expect(result.windowStart).toBe(at("2026-11-23T14:30:00Z"));
    expect(windowIndex(result)).toBe(200);
    // Seven whole days of 26 bars (11-12 to 11-20), then Wed 11-11's last 18 (from 11:30 ET).
    expect(result.candles[0].time).toBe(at("2026-11-11T16:30:00Z"));
    const warmup = result.candles.slice(0, 200);
    expect(warmup.every((b) => b.time % 900 === 0 && b.volume === 3)).toBe(true);
    expect(result.candles.slice(windowIndex(result))).toEqual((await plain(service, "WARM5D", "5D", "core")).candles);
  });

  it("serves 5D's warmup bars across a long weekend between them and the window", async () => {
    // Thu 2026-12-03, 10:00 ET: the five trading days start on Fri 11-27, after Thanksgiving.
    const { sources: s } = sources({ yahoo: fiveMinuteSource("2026-09-01", () => NOW) });
    const service = svc(s, () => NOW);

    const result = await warmed(service, "WARM5DLONG", "5D", "core");

    expect(result.windowStart).toBe(at("2026-11-27T14:30:00Z"));
    expect(windowIndex(result)).toBe(200);
    // 11-25 back to 11-17 (seven whole days of 26), then Mon 11-16's last 18 (from 11:30 ET).
    expect(result.candles[199].time).toBe(at("2026-11-25T20:45:00Z"));
    expect(result.candles[0].time).toBe(at("2026-11-16T16:30:00Z"));
    expect(result.candles.slice(windowIndex(result))).toEqual((await plain(service, "WARM5DLONG", "5D", "core")).candles);
  });

  it("counts 5D's warmup in every session's 15m bars with EXT on", async () => {
    const { sources: s } = sources({ yahoo: fiveMinuteSource() });
    const service = svc(s);

    const result = await warmed(service, "WARM5DEXT", "5D", "all");

    // The five trading days start at 04:00 ET on 11-23.
    expect(result.windowStart).toBe(at("2026-11-23T09:00:00Z"));
    expect(windowIndex(result)).toBe(200);
    // 11-18 to 11-20's 64 bars a day, then Tue 11-17's last 8 (from 18:00 ET).
    expect(result.candles[0].time).toBe(at("2026-11-17T23:00:00Z"));
    expect(result.candles.slice(0, 200).every((b) => b.time % 900 === 0)).toBe(true);
    expect(result.candles.slice(windowIndex(result))).toEqual((await plain(service, "WARM5DEXT", "5D", "all")).candles);
  });

  it("keeps the warmup bars stored through later, incremental refreshes, and prunes beyond them", async () => {
    let now = MONDAY;
    const { sources: s } = sources({ yahoo: fiveMinuteSource("2026-09-01", () => now) });
    const service = svc(s, () => now);
    await warmed(service, "WARM5MKEEP", "5D", "core");

    now = new Date(MONDAY.getTime() + 6_000);
    const fiveDay = await warmed(service, "WARM5MKEEP", "5D", "all");
    const oneDay = await warmed(service, "WARM5MKEEP", "1D", "core");

    // The 5s-stale refresh asked only for the latest bars; 1D needed no fetch of its own.
    expect(s.yahoo).toHaveBeenCalledTimes(2);
    expect(s.yahoo).toHaveBeenLastCalledWith("WARM5MKEEP", {
      interval: "5m",
      from: at("2026-11-30T14:55:00Z") - 6 * 300,
    });
    expect(windowIndex(fiveDay)).toBe(200);
    expect(windowIndex(oneDay)).toBe(200);
    // 5m is kept back to 5D's warmup reach and no further.
    expect(store.getBars("WARM5MKEEP", "5m", 0, MONDAY_S - 36 * DAY)).toEqual([]);
    expect(store.coveredFrom("WARM5MKEEP", "5m")).toBe(MONDAY_S - 36 * DAY);
  });

  it("fetches just the missing older part of a 5m series stored before warmup bars", async () => {
    const { sources: s } = sources({ yahoo: fiveMinuteSource() });
    const service = svc(s);
    await plain(service, "WARM5DDEEP", "5D", "core");
    expect(s.yahoo).toHaveBeenLastCalledWith("WARM5DDEEP", { interval: "5m", from: MONDAY_S - 10 * DAY });

    const result = await warmed(service, "WARM5DDEEP", "5D", "core");

    expect(s.yahoo).toHaveBeenLastCalledWith("WARM5DDEEP", {
      interval: "5m",
      from: MONDAY_S - 36 * DAY,
      to: MONDAY_S - 10 * DAY,
    });
    expect(windowIndex(result)).toBe(200);
  });

  it.each(["1D", "5D"] as const)(
    "serves a warmed %s from the stored and fetched bars when saving the missing older part fails (eodgooch/OpenTerminal#231)",
    async (window) => {
      const { sources: s } = sources({ yahoo: fiveMinuteSource() });
      const service = svc(s);
      // The same requests with the save succeeding, for comparison.
      await plain(service, `WARMSAVED${window}`, window, "core");
      const saved = await warmed(service, `WARMSAVED${window}`, window, "core");
      const symbol = `WARMUNSAVED${window}`;
      const plainResult = await plain(service, symbol, window, "core");
      vi.spyOn(store, "replaceBars").mockImplementation(() => {
        throw new Error("disk full");
      });
      const error = vi.spyOn(console, "error").mockImplementation(() => {});

      try {
        const result = await warmed(service, symbol, window, "core");

        // Only the missing older part was fetched, and its save failed.
        expect(s.yahoo).toHaveBeenLastCalledWith(symbol, expect.objectContaining({ to: expect.any(Number) }));
        expect(error).toHaveBeenCalledWith("[price-bars] save failed:", "disk full");
        expect(windowIndex(result)).toBe(200);
        expect(result.candles.slice(windowIndex(result))).toEqual(plainResult.candles);
        expect(result.candles).toEqual(saved.candles);
        expect(result.stale).toBe(false);
      } finally {
        error.mockRestore();
      }
    }
  );

  it("drops a stored bar a failed-to-save refresh no longer has, as a saved one would (eodgooch/OpenTerminal#231)", async () => {
    let now = MONDAY;
    const dropped = at("2026-11-30T14:45:00Z");
    const yahoo = fiveMinuteSource("2026-09-01", () => now);
    // After the first fetch, the source no longer has the 09:45 ET bar.
    const { sources: s } = sources({
      yahoo: async (symbol, req) =>
        (await yahoo(symbol, req)).filter((c) => now === MONDAY || c.time !== dropped),
    });
    const service = svc(s, () => now);
    await warmed(service, "WARMSAVEDFIX", "1D", "core");
    await warmed(service, "WARMUNSAVEDFIX", "1D", "core");
    now = new Date(MONDAY.getTime() + 6_000);
    const saved = await warmed(service, "WARMSAVEDFIX", "1D", "core");
    vi.spyOn(store, "replaceBars").mockImplementation(() => {
      throw new Error("disk full");
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      const result = await warmed(service, "WARMUNSAVEDFIX", "1D", "core");

      expect(error).toHaveBeenCalledWith("[price-bars] save failed:", "disk full");
      expect(saved.candles.some((c) => c.time === dropped)).toBe(false);
      expect(result.candles).toEqual(saved.candles);
    } finally {
      error.mockRestore();
    }
  });

  it("serves fewer warmup bars when the 5m history is short", async () => {
    const { sources: s } = sources({ yahoo: fiveMinuteSource("2026-11-24") });

    const result = await warmed(svc(s), "WARM1DSHORT", "1D", "core");

    // Tue 11-24 and Wed 11-25 (78 each) and Fri 11-27 (42), and nothing older.
    expect(windowIndex(result)).toBe(198);
    expect(result.candles[0].time).toBe(at("2026-11-24T14:30:00Z"));
  });

  // The same bars served straight from the sources, with no store to read (eodgooch/OpenTerminal#228, eodgooch/OpenTerminal#233).
  // 1D in core is covered with the other no-store windows below.
  describe("with no store attached", () => {
    const noStore = (s: PriceHistorySources) =>
      createPriceHistoryService(s, { now: () => MONDAY, priceBarSources: () => [] });

    it("serves 5D with 200 core 15m bars before its five trading days, on the window's quarters", async () => {
      const { sources: s, calls } = sources({ yahoo: fiveMinuteSource() });

      const result = await warmed(noStore(s), "NOSTORE5D", "5D", "core");

      expect(calls).toEqual(["yahoo"]);
      // One fetch reaching 8 trading days' worth of calendar days (26) before 5D's 10-day start.
      expect(s.yahoo).toHaveBeenCalledWith("NOSTORE5D", { interval: "5m", from: MONDAY_S - 36 * DAY });
      expect(result.windowStart).toBe(at("2026-11-23T14:30:00Z"));
      expect(windowIndex(result)).toBe(200);
      // Seven whole days of 26 bars (11-12 to 11-20), then Wed 11-11's last 18 (from 11:30 ET).
      expect(result.candles[0].time).toBe(at("2026-11-11T16:30:00Z"));
      // Every bar, warmup and window alike, starts on a 15m clock quarter; each warmup bar
      // aggregates that quarter's three core 5m bars.
      expect(result.candles.every((b) => b.time % 900 === 0)).toBe(true);
      const warmup = result.candles.slice(0, 200);
      expect(warmup.every((b) => b.volume === 3)).toBe(true);
      expect(warmup.at(-1)!.time).toBe(at("2026-11-20T20:45:00Z"));
      expect(result.candles).toEqual((await warmed(svc(s), "NOSTORE5D", "5D", "core")).candles);
    });

    it("counts 5D's warmup in every session's 15m bars with EXT on", async () => {
      const { sources: s, calls } = sources({ yahoo: fiveMinuteSource() });

      const result = await warmed(noStore(s), "NOSTORE5DEXT", "5D", "all");

      // One fetch, reaching back as far as for core: its reach is sized in core bars.
      expect(calls).toEqual(["yahoo"]);
      expect(s.yahoo).toHaveBeenCalledWith("NOSTORE5DEXT", { interval: "5m", from: MONDAY_S - 36 * DAY });

      // The five trading days start at 04:00 ET on 11-23.
      expect(result.windowStart).toBe(at("2026-11-23T09:00:00Z"));
      expect(windowIndex(result)).toBe(200);
      // 11-18 to 11-20's 64 bars a day, then Tue 11-17's last 8 (from 18:00 ET).
      expect(result.candles[0].time).toBe(at("2026-11-17T23:00:00Z"));
      const warmup = result.candles.slice(0, 200);
      expect(warmup.every((b) => b.time % 900 === 0)).toBe(true);
      expect(warmup.some((b) => b.volume === 0)).toBe(true);
      // Aggregated, not just filtered: each warmup bar closes on its quarter's last 5m bar.
      expect(warmup.every((b) => b.close === b.time + 600)).toBe(true);
      expect(result.candles).toEqual((await warmed(svc(s), "NOSTORE5DEXT", "5D", "all")).candles);
    });

    it("counts 1D's warmup in every session's 5m bars with EXT on", async () => {
      const { sources: s, calls } = sources({ yahoo: fiveMinuteSource() });

      const result = await warmed(noStore(s), "NOSTORE1DEXT", "1D", "all");

      // One fetch, reaching back as far as for core: its reach is sized in core bars.
      expect(calls).toEqual(["yahoo"]);
      expect(s.yahoo).toHaveBeenCalledWith("NOSTORE1DEXT", { interval: "5m", from: MONDAY_S - 23 * DAY });

      // Today's session starts at 04:00 ET.
      expect(result.windowStart).toBe(at("2026-11-30T09:00:00Z"));
      expect(windowIndex(result)).toBe(200);
      // Fri 11-27's 156 bars (04:00 to its 17:00 late close), then Wed 11-25's last 44 (from 16:20 ET).
      expect(result.candles[0].time).toBe(at("2026-11-25T21:20:00Z"));
      expect(result.candles.slice(0, 200).some((b) => b.volume === 0)).toBe(true);
      expect(result.candles).toEqual((await warmed(svc(s), "NOSTORE1DEXT", "1D", "all")).candles);
    });
  });
});

// ---- warmup bars on the paths that don't read the store: crypto, VIX, no store (eodgooch/OpenTerminal#228) ----

describe("price-history service: warmup bars for crypto, VIX and store-less windows (eodgooch/OpenTerminal#228)", () => {
  /** `n` bars `step` seconds apart, the last one starting `step` before `end`. */
  const spaced = (n: number, step: number, end: number): Candle[] =>
    Array.from({ length: n }, (_, i) => end - (n - i) * step).map((t) => ({
      time: t,
      open: 1,
      high: 2,
      low: 0.5,
      close: 1.5,
      volume: 1,
    }));
  const WINDOW_END = 1_800_000_000;
  const windowIndex = (result: { candles: Candle[]; windowStart?: number }) =>
    result.candles.findIndex((c) => c.time === result.windowStart);

  /** A count-based source (Binance, FRED's VIX): the latest `n` bars for a window, and up
   * to `bars` bars before `before` for its warmup, from `history` bars `step` apart. */
  const byCount =
    (n: number, step: number, history = 1000): PriceHistorySources["binance"] =>
    async (_symbol, request) => {
      const all = spaced(history, step, WINDOW_END);
      if (typeof request === "string") return all.slice(-n);
      return all.filter((c) => c.time < request.before).slice(-request.bars);
    };

  describe("crypto through Binance", () => {
    it("serves a window with 200 bars before its first one, at the window's Bar Interval", async () => {
      const { sources: s } = sources({ binance: byCount(288, 300) });
      cacheDeletePrefix("history:SOL:");
      const service = createPriceHistoryService(s);

      const plain = await service.getHistoryWithFreshness("SOL", "1D");
      const warmed = await service.getHistoryWithFreshness("SOL", "1D", "core", 200);

      expect(s.binance).toHaveBeenCalledWith("SOL", { window: "1D", before: plain.candles[0].time, bars: 200 });
      expect(warmed.windowStart).toBe(plain.candles[0].time);
      expect(windowIndex(warmed)).toBe(200);
      expect(warmed.candles.slice(200)).toEqual(plain.candles);
      expect(warmed.candles[0].time).toBe(plain.candles[0].time - 200 * 300);
      expect(plain.windowStart).toBeUndefined();
    });

    it("serves the window alone, without an error, when Binance can't serve the bars before it", async () => {
      const window = byCount(52, 7 * DAY);
      const { sources: s } = sources({
        binance: async (symbol, request) => {
          if (typeof request !== "string") throw new Error("binance klines 400");
          return window(symbol, request);
        },
      });
      cacheDeletePrefix("history:ADA:");

      const result = await createPriceHistoryService(s).getHistoryWithFreshness("ADA", "5Y", "core", 200);

      expect(result.candles).toHaveLength(52);
      expect(result.windowStart).toBe(result.candles[0].time);
    });

    it("serves fewer warmup bars, without an error, when Binance has less history", async () => {
      const { sources: s } = sources({ binance: byCount(365, DAY, 400) });
      cacheDeletePrefix("history:DOT:");

      const result = await createPriceHistoryService(s).getHistoryWithFreshness("DOT", "1Y", "core", 200);

      expect(windowIndex(result)).toBe(35);
      expect(result.candles).toHaveLength(400);
    });

    it("asks for no bars before MAX, which holds all the history there is", async () => {
      const { sources: s } = sources({ binance: byCount(100, 30 * DAY) });
      cacheDeletePrefix("history:LTC:");

      const result = await createPriceHistoryService(s).getHistoryWithFreshness("LTC", "MAX", "core", 200);

      expect(s.binance).toHaveBeenCalledTimes(1);
      expect(result.windowStart).toBe(result.candles[0].time);
    });
  });

  describe("VIX through FRED", () => {
    it.each(["1M", "6M", "1Y", "5Y"])("serves %s with 200 daily closes before its first one", async (window) => {
      const { sources: s } = sources({ vix: byCount(130, DAY, 2000) });
      cacheDeletePrefix("history:^VIX:");
      const service = createPriceHistoryService(s);

      const plain = await service.getHistoryWithFreshness("^VIX", window);
      const warmed = await service.getHistoryWithFreshness("^VIX", window, "core", 200);

      expect(s.vix).toHaveBeenCalledWith("^VIX", { window, before: plain.candles[0].time, bars: 200 });
      expect(warmed.windowStart).toBe(plain.candles[0].time);
      expect(windowIndex(warmed)).toBe(200);
      expect(warmed.candles.slice(200)).toEqual(plain.candles);
    });

    it("serves the window alone, without an error, when FRED can't serve the closes before it", async () => {
      const window = byCount(252, DAY);
      const { sources: s } = sources({
        vix: async (symbol, request) => {
          if (typeof request !== "string") throw new Error("fred 503 for VIXCLS");
          return window(symbol, request);
        },
      });
      cacheDeletePrefix("history:VIX:");

      const result = await createPriceHistoryService(s).getHistoryWithFreshness("VIX", "1Y", "core", 200);

      expect(result.candles).toHaveLength(252);
      expect(result.windowStart).toBe(result.candles[0].time);
    });
  });

  describe("equities with no store attached", () => {
    const deep = dailySeries("2015-01-01", "2026-12-03");
    const service = (s: PriceHistorySources, plugins: PriceBarSource[] = []) =>
      createPriceHistoryService(s, { now: () => NOW, priceBarSources: () => plugins });

    it.each([
      ["6M", "2026-06-03"],
      ["YTD", "2026-01-02"],
      ["1Y", "2025-12-03"],
    ])("serves %s with 200 daily bars before the window, from one longer range", async (window, first) => {
      const { sources: s, calls } = sources({ nasdaq: ranged(deep), appendTodaysBar: vi.fn(async (_s, c) => c) });
      const symbol = `NOSTORE${window}`;

      const result = await service(s).getHistoryWithFreshness(symbol, window, "core", 200);

      expect(calls).toEqual(["nasdaq"]);
      expect(s.nasdaq).toHaveBeenCalledWith(symbol, { dailyFrom: expect.any(Number) });
      expect(result.windowStart).toBe(utc(first));
      expect(windowIndex(result)).toBe(200);
      expect(result.candles.at(-1)!.time).toBe(utc("2026-12-03"));
      expect(s.appendTodaysBar).toHaveBeenCalledTimes(1);
    });

    it("serves 5Y with 200 whole weekly bars before the window", async () => {
      const { sources: s } = sources({ nasdaq: ranged(deep), appendTodaysBar: vi.fn(async (_s, c) => c) });

      const result = await service(s).getHistoryWithFreshness("NOSTORE5Y", "5Y", "core", 200);

      // 5Y starts on the Monday of the week five years back; its warmup on the Monday 200 weeks before.
      expect(result.windowStart).toBe(utc("2021-11-29"));
      expect(windowIndex(result)).toBe(200);
      expect(result.candles[0].time).toBe(utc("2021-11-29") - 200 * 7 * DAY);
    });

    it("serves 1D with 200 core 5m bars before its trading day, from the intraday sources", async () => {
      // Core 5m bars, Mon 2026-11-02 up to Thu 2026-12-03 15:00 UTC (10:00 ET).
      const core: Candle[] = [];
      for (let t = utc("2026-11-02"); t < NOW.getTime() / 1000; t += 300) {
        if (marketSession(new Date(t * 1000)).equity === "core") core.push({ ...bar(t), volume: 1 });
      }
      const yahoo: EquityCandleSource = async (_symbol, req) => {
        if (!isIntradayRange(req)) throw new Error("expected an intraday range");
        return core.filter((c) => c.time >= req.from);
      };
      const { sources: s, calls } = sources({ yahoo });

      const result = await service(s).getHistoryWithFreshness("NOSTORE1D", "1D", "core", 200);

      expect(calls).toEqual(["yahoo"]);
      // 1D's 4-day start, less 19 calendar days: enough trading days for 200 core 5m bars.
      expect(s.yahoo).toHaveBeenCalledWith("NOSTORE1D", { interval: "5m", from: NOW.getTime() / 1000 - 23 * DAY });
      expect(result.windowStart).toBe(Date.parse("2026-12-03T14:30:00Z") / 1000);
      expect(windowIndex(result)).toBe(200);
      expect(result.candles.slice(200)).toHaveLength(6); // 09:30 through 09:55 ET
    });

    it("serves today's window without warmup, and without an error, when no source serves the longer range", async () => {
      const window = byCount(126, DAY);
      // Answers its window, but refuses a range.
      const yahoo: EquityCandleSource = async (symbol, req) => {
        if (typeof req !== "string") throw new Error("range not supported");
        return window(symbol, req);
      };
      const { sources: s, calls } = sources({ yahoo });

      const result = await service(s).getHistoryWithFreshness("NOSTOREFALL", "6M", "core", 200);

      expect(calls).toEqual(["nasdaq", "yahoo", "stooq", "finnhub", "nasdaq", "yahoo"]);
      expect(result.candles).toHaveLength(126);
      expect(result.windowStart).toBe(result.candles[0].time);
    });

    it("asks a plugin's Price Bar source first for the same longer range", async () => {
      const { sources: s, calls } = sources();
      const priceBars = vi.fn(async (req: MarketDataBarsRequest) => deep.filter((c) => c.time >= req.from));

      const result = await service(s, [{ name: "plugin:warm", priceBars } as PriceBarSource]).getHistoryWithFreshness(
        "NOSTOREPLUGIN",
        "6M",
        "core",
        200
      );

      expect(calls).toEqual([]);
      expect(priceBars).toHaveBeenCalledTimes(1);
      expect(priceBars.mock.calls[0][0]).toMatchObject({ interval: "1d" });
      expect(priceBars.mock.calls[0][0].from).toBeLessThan(utc("2026-06-03") - 280 * DAY);
      expect(result.windowStart).toBe(utc("2026-06-03"));
      expect(windowIndex(result)).toBe(200);
    });
  });

  describe("crypto through a plugin's Price Bar source", () => {
    /** Round-the-clock 5m bars up to now. */
    const allDay = async (req: MarketDataBarsRequest): Promise<Candle[]> => {
      const out: Candle[] = [];
      for (let t = req.from; t < NOW.getTime() / 1000; t += 300) out.push({ ...bar(t), volume: 1 });
      return out;
    };

    it("asks for 200 more 5m bars around the clock, not trading days' worth", async () => {
      const { sources: s, calls } = sources();
      const priceBars = vi.fn(allDay);
      cacheDeletePrefix("history:XRP:");
      const service = createPriceHistoryService(s, {
        now: () => NOW,
        priceBarSources: () => [{ name: "plugin:cryptowarm", priceBars } as PriceBarSource],
      });

      const result = await service.getHistoryWithFreshness("XRP", "1D", "core", 200);

      const start = NOW.getTime() / 1000 - 4 * DAY; // crypto's 1D: every bar from 4 days back
      expect(calls).toEqual([]);
      expect(priceBars).toHaveBeenCalledWith(expect.objectContaining({ interval: "5m", from: start - 201 * 300 }));
      expect(result.windowStart).toBe(start);
      expect(windowIndex(result)).toBe(200);
      expect(result.candles[0].time).toBe(start - 200 * 300);
    });
  });
});

// eodgooch/OpenTerminal#230: between January 1 and the year's first trading bar, YTD has no bars.
// That's expected, so it's served as an empty window rather than an error.
describe("price-history service: YTD before the year's first trading bar (eodgooch/OpenTerminal#230)", () => {
  let dir: string;
  let store: PriceBarStore;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ot-price-history-ytd-empty-"));
    store = openPriceBarStore(join(dir, "price-bars.db"));
  });
  afterEach(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const JAN1 = new Date("2027-01-01T15:00:00Z"); // New Year's Day, a Friday
  const FIRST_TRADING_DAY = new Date("2027-01-04T15:00:00Z"); // the Monday after
  const HOLIDAYS = ["2026-01-01", "2027-01-01"];
  const untilNewYear = dailySeries("2015-01-01", "2026-12-31", 0, HOLIDAYS);
  const service = (series: Candle[], now: Date) =>
    createPriceHistoryService(
      sources({ nasdaq: ranged(series), appendTodaysBar: vi.fn(async (_s: string, c: Candle[]) => c) }).sources,
      { store, now: () => now }
    );

  it.each([0, 200])("on January 1 serves YTD as an empty window (warmup %i)", async (warmup) => {
    const result = await service(untilNewYear, JAN1).getHistoryWithFreshness(`YTDJAN1W${warmup}`, "YTD", "core", warmup);

    expect(result.candles).toEqual([]);
    expect(result.emptyWindow).toBe(true);
    expect(result.windowStart).toBeUndefined();
    expect(result.stale).toBe(false);
  });

  it("on the year's first trading day serves YTD as usual", async () => {
    const svc = service(dailySeries("2015-01-01", "2027-01-04", 0, HOLIDAYS), FIRST_TRADING_DAY);

    const plain = await svc.getHistoryWithFreshness("YTDFIRST", "YTD");
    const warmed = await svc.getHistoryWithFreshness("YTDFIRST", "YTD", "core", 200);

    expect(plain.candles.map((c) => isoDay(c.time))).toEqual(["2027-01-04"]);
    expect(plain.emptyWindow).toBeUndefined();
    expect(isoDay(warmed.windowStart!)).toBe("2027-01-04");
    expect(warmed.candles.findIndex((c) => c.time === warmed.windowStart)).toBe(200);
    expect(warmed.emptyWindow).toBeUndefined();
  });

  it.each([0, 200])("leaves a symbol with no history at all an empty result, not an empty window (warmup %i)", async (warmup) => {
    const result = await service([], JAN1).getHistoryWithFreshness(`YTDNOHIST${warmup}`, "YTD", "core", warmup);

    expect(result.candles).toEqual([]);
    expect(result.emptyWindow).toBeUndefined();
  });

  it.each(["6M", "1Y", "5Y", "MAX"])("leaves %s on January 1 as it was", async (window) => {
    const result = await service(untilNewYear, JAN1).getHistoryWithFreshness(`YTDOTHER${window}`, window);

    expect(result.candles.length).toBeGreaterThan(0);
    expect(result.emptyWindow).toBeUndefined();
  });

  it("serves YTD as an empty window with no store attached too", async () => {
    // Nasdaq's YTD window has no bars yet; its 1Y window has last year's.
    const nasdaq: EquityCandleSource = async (symbol, request) =>
      request === "YTD" ? [] : ranged(untilNewYear)(symbol, request);
    const { sources: s } = sources({ nasdaq, appendTodaysBar: vi.fn(async (_s: string, c: Candle[]) => c) });
    const svc = createPriceHistoryService(s, { now: () => JAN1 });

    const result = await svc.getHistoryWithFreshness("YTDNOSTORE", "YTD");

    expect(result.candles).toEqual([]);
    expect(result.emptyWindow).toBe(true);
  });

  it("leaves an empty YTD later in the year, beside this year's bars, an empty result", async () => {
    // A provider answering YTD with nothing in June, while its 1Y window has this year's bars.
    const june = new Date("2027-06-15T15:00:00Z");
    const series = dailySeries("2015-01-01", "2027-06-15", 0, HOLIDAYS);
    const nasdaq: EquityCandleSource = async (symbol, request) =>
      request === "YTD" ? [] : ranged(series)(symbol, request);
    const { sources: s } = sources({ nasdaq, appendTodaysBar: vi.fn(async (_s: string, c: Candle[]) => c) });
    const svc = createPriceHistoryService(s, { now: () => june });

    const result = await svc.getHistoryWithFreshness("YTDWRONG", "YTD");

    expect(result.candles).toEqual([]);
    expect(result.emptyWindow).toBeUndefined();
  });
});

// ---- #147: full daily history, and stock splits in the stored daily series ----

describe("splitFactor", () => {
  const at = (day: number, close: number) => ({ time: day * DAY, open: close, high: close, low: close, close, volume: 0 });
  const series = (closes: number[]) => closes.map((c, i) => at(i, c));

  it("is null when the provider answers the stored bars on the same scale", () => {
    expect(splitFactor(series([100, 101, 102]), series([100, 101, 102]))).toBeNull();
  });

  it("is null for a late correction of a close or two", () => {
    expect(splitFactor(series([100, 101, 102]), series([100.5, 101, 102]))).toBeNull();
    expect(splitFactor(series([100, 101, 102]), series([100, 104, 102]))).toBeNull();
  });

  it("is the split's factor when every overlapping bar is on the new scale", () => {
    expect(splitFactor(series([100, 102, 104]), series([50, 51, 52]))).toBe(0.5);
    expect(splitFactor(series([3, 3.3, 3.6]), series([30, 33, 36]))).toBe(10);
    expect(splitFactor(series([90, 93, 96]), series([60, 62, 64]))).toBe(2 / 3);
  });

  it("goes by the oldest overlapping bars, for a provider that adjusted its history late", () => {
    // The newest stored bar, the split day, was stored already on the new scale.
    expect(splitFactor(series([100, 102, 51]), series([50, 51, 51]))).toBe(0.5);
  });

  it("is null when the oldest bar alone disagrees", () => {
    expect(splitFactor(series([100, 102, 104]), series([50, 102, 104]))).toBeNull();
  });

  it("is null with no overlapping bars", () => {
    expect(splitFactor(series([100]), [at(5, 50)])).toBeNull();
  });
});

describe("price-history service: a stock split in the stored daily series (#147)", () => {
  let store: PriceBarStore;
  beforeEach(() => {
    store = openPriceBarStore(":memory:");
  });
  afterEach(() => store.close());

  /** Weekday bars on a price scale: close `close`, the rest around it. */
  const scaled = (from: string, to: string, close: number, volume = 1000): Candle[] =>
    dailySeries(from, to).map((c) => ({ ...c, open: close * 0.98, high: close * 1.01, low: close * 0.97, close, volume }));

  /** Stores the series through `to` at the old scale, fetched a minute before NOW (stale)
   * and recorded as full history, so the next refresh is incremental. */
  function seed(symbol: string, bars: Candle[]) {
    store.upsertBars(symbol, "1d", bars);
    store.recordFetch(symbol, "1d", NOW.getTime() - 60_000);
    store.recordCoveredFrom(symbol, "1d", 0);
  }

  const closes = (symbol: string) => store.getBars(symbol, "1d", 0, Number.MAX_SAFE_INTEGER).map((b) => b.close);

  it("puts the whole stored series on the provider's new scale after a 2-for-1 split", async () => {
    seed("SPLITTWO", scaled("2024-01-01", "2026-12-02", 100));
    // After the split the provider answers every day, the old ones included, at half the price.
    const { sources: s } = sources({ nasdaq: ranged(scaled("2024-01-01", "2026-12-03", 50, 2000)) });
    const svc = createPriceHistoryService(s, { store, now: () => NOW });

    const { candles } = await svc.getFullDailyHistory("SPLITTWO");

    expect(new Set(closes("SPLITTWO"))).toEqual(new Set([50]));
    expect(new Set(candles.map((c) => c.close))).toEqual(new Set([50]));
    const oldest = store.getBars("SPLITTWO", "1d", 0, Number.MAX_SAFE_INTEGER)[0];
    expect(oldest).toMatchObject({ open: 49, high: 50.5, low: 48.5, close: 50, volume: 2000 });
    // Only the recent bars were fetched: the older ones were rescaled, not refetched.
    expect(s.nasdaq).toHaveBeenCalledTimes(1);
    expect(s.nasdaq).toHaveBeenCalledWith("SPLITTWO", { dailyFrom: utc("2026-12-02") - CORRECTION_DAYS * DAY });
  });

  it("does so through a Chart Window's refresh too, so 5Y and MAX don't jump at the split", async () => {
    seed("SPLITWIN", scaled("2020-01-01", "2026-12-02", 30));
    const { sources: s } = sources({ nasdaq: ranged(scaled("2020-01-01", "2026-12-03", 90, 333)) }); // 1-for-3 reverse
    const svc = createPriceHistoryService(s, { store, now: () => NOW });

    await svc.getHistory("SPLITWIN", "6M");
    cacheDeletePrefix("history:SPLITWIN:");
    const max = await svc.getHistory("SPLITWIN", "MAX");

    expect(new Set(closes("SPLITWIN"))).toEqual(new Set([90]));
    expect(new Set(max.map((c) => c.close))).toEqual(new Set([90]));
  });

  it("rescales by the oldest overlapping bars when the split day was stored already on the new scale", async () => {
    // Stored through Wed 2026-12-02, the split day, which a live provider already had at 50.
    seed("SPLITLATE", [...scaled("2025-01-01", "2026-12-01", 100), ...scaled("2026-12-02", "2026-12-02", 50)]);
    const { sources: s } = sources({ nasdaq: ranged(scaled("2025-01-01", "2026-12-03", 50)) });

    await createPriceHistoryService(s, { store, now: () => NOW }).getFullDailyHistory("SPLITLATE");

    expect(new Set(closes("SPLITLATE"))).toEqual(new Set([50]));
  });

  it("leaves the stored series alone when the provider answers on the same scale", async () => {
    seed("NOSPLIT", scaled("2025-01-01", "2026-12-02", 100));
    const { sources: s } = sources({ nasdaq: ranged(scaled("2025-01-01", "2026-12-03", 100)) });

    await createPriceHistoryService(s, { store, now: () => NOW }).getFullDailyHistory("NOSPLIT");

    expect(new Set(closes("NOSPLIT"))).toEqual(new Set([100]));
    expect(store.getBars("NOSPLIT", "1d", 0, utc("2025-01-02"))[0].volume).toBe(1000);
  });
});

describe("price-history service: a symbol's full daily history (#147)", () => {
  let store: PriceBarStore;
  beforeEach(() => {
    store = openPriceBarStore(":memory:");
  });
  afterEach(() => store.close());

  const history = dailySeries("2015-01-05", "2026-12-03");
  const fullHistory = (overrides: Partial<PriceHistorySources> = {}) =>
    sources({
      nasdaq: ranged(history),
      appendTodaysBar: vi.fn(async (_s: string, candles: Candle[]) => candles),
      ...overrides,
    });
  const service = (s: PriceHistorySources, now: () => Date = () => NOW, fullHistoryPacer?: Pacer) =>
    createPriceHistoryService(s, { store, now, ...(fullHistoryPacer && { fullHistoryPacer }) });

  it("serves every daily bar since the listing, backfilled once and then from the store", async () => {
    const { sources: s, calls } = fullHistory();
    const svc = service(s);

    const first = await svc.getFullDailyHistory("FULLDAILY");
    const second = await svc.getFullDailyHistory("FULLDAILY");

    expect(s.nasdaq).toHaveBeenCalledWith("FULLDAILY", { dailyFrom: 0 });
    expect(calls).toEqual(["nasdaq"]);
    // One bar per trading day, never aggregated into weeks or months.
    expect(first.candles).toHaveLength(history.length);
    expect(first.candles.map((c) => c.time)).toEqual(history.map((c) => c.time));
    expect(second.candles).toEqual(first.candles);
    expect(second).toMatchObject({ stale: false, asOf: NOW.getTime() });
  });

  it("answers what a stock closed on a given day years ago", async () => {
    const { sources: s } = fullHistory({
      nasdaq: ranged(history.map((c) => (isoDay(c.time) === "2016-03-15" ? { ...c, close: 42 } : c))),
    });

    const { candles } = await service(s).getFullDailyHistory("ONADAY");

    expect(candles.find((c) => isoDay(c.time) === "2016-03-15")?.close).toBe(42);
  });

  it("serves from a given date, from the store once it covers that far back", async () => {
    const { sources: s, calls } = fullHistory();
    const svc = service(s);
    await svc.getFullDailyHistory("FROMDATE");

    const { candles } = await svc.getFullDailyHistory("FROMDATE", utc("2020-03-16"));

    expect(calls).toEqual(["nasdaq"]);
    expect(isoDay(candles[0].time)).toBe("2020-03-16");
    expect(isoDay(candles.at(-1)!.time)).toBe("2026-12-03");
  });

  it("shares the stored series with the Chart Windows, which answer as before", async () => {
    const { sources: s, calls } = fullHistory();
    const svc = service(s);
    await svc.getFullDailyHistory("SHARED");

    const max = await svc.getHistory("SHARED", "MAX");
    const oneYear = await svc.getHistory("SHARED", "1Y");

    expect(calls).toEqual(["nasdaq"]);
    expect(max.every((b) => new Date(b.time * 1000).getUTCDate() === 1)).toBe(true);
    expect(isoDay(oneYear[0].time)).toBe("2025-12-03");
  });

  it("refreshes a stale stored series incrementally, not with another backfill", async () => {
    const { sources: s } = fullHistory();
    await service(s).getFullDailyHistory("STALEFULL");

    await service(s, () => new Date(NOW.getTime() + 60_000)).getFullDailyHistory("STALEFULL");

    expect(s.nasdaq).toHaveBeenCalledTimes(2);
    expect(s.nasdaq).toHaveBeenLastCalledWith("STALEFULL", { dailyFrom: utc("2026-12-03") - CORRECTION_DAYS * DAY });
  });

  describe("a symbol with no history", () => {
    const noData = (name: string) => async () => Promise.reject(new Error(`${name}: no data for NOSUCH`));

    it("is a NoPriceDataError when every provider says it has no data", async () => {
      const { sources: s } = sources({
        nasdaq: async () => Promise.reject(new Error("nasdaq: no data in response for https://api.nasdaq.com/...")),
        yahoo: async () => Promise.reject(new Error("yahoo 404 for https://query1.finance.yahoo.com/...")),
        stooq: noData("stooq"),
        finnhub: async () => Promise.reject(new Error("finnhub: FINNHUB_API_KEY not set")),
      });

      await expect(service(s).getFullDailyHistory("NOSUCH")).rejects.toBeInstanceOf(NoPriceDataError);
    });

    it("is a NoPriceDataError when a provider answers with no bars", async () => {
      const { sources: s } = sources({ nasdaq: async () => [] });

      await expect(service(s).getFullDailyHistory("EMPTYSYM")).rejects.toBeInstanceOf(NoPriceDataError);
    });

    it("isn't asked of the providers again straight away", async () => {
      const { sources: s, calls } = sources({ nasdaq: async () => [] });
      const svc = service(s);
      await expect(svc.getFullDailyHistory("ASKONCE")).rejects.toBeInstanceOf(NoPriceDataError);
      const asked = calls.length;

      await expect(svc.getFullDailyHistory("ASKONCE")).rejects.toBeInstanceOf(NoPriceDataError);

      expect(calls).toHaveLength(asked);
    });

    it("isn't one provider's 'no data' alone, which can be a hiccup", async () => {
      const { sources: s } = sources({
        stooq: noData("stooq"),
        nasdaq: async () => Promise.reject(new Error("nasdaq: no data in response")),
        yahoo: async () => Promise.reject(new Error("yahoo rate-limited (cooling down)")),
        finnhub: async () => Promise.reject(new Error("finnhub: FINNHUB_API_KEY not set")),
      });
      const err = await service(s).getFullDailyHistory("ONEHICCUP").catch((e: unknown) => e);
      expect(err).not.toBeInstanceOf(NoPriceDataError);
    });

    it("is told apart from every provider failing, which is a plain error", async () => {
      const { sources: s } = sources({ stooq: noData("stooq") }); // the rest are "down"

      const err = await service(s).getFullDailyHistory("PROVDOWN").catch((e: unknown) => e);

      expect(err).toBeInstanceOf(Error);
      expect(err).not.toBeInstanceOf(NoPriceDataError);
      expect((err as Error).message).toContain("nasdaq down");
    });

    it("is a NoPriceDataError with no store attached too", async () => {
      const { sources: s } = fullHistory({ nasdaq: async () => [] });

      await expect(createPriceHistoryService(s, { now: () => NOW }).getFullDailyHistory("NOSTORENONE")).rejects.toBeInstanceOf(
        NoPriceDataError
      );
    });
  });

  it("with no store attached, asks the providers for the daily range and keys each bar to UTC midnight", async () => {
    const { sources: s } = fullHistory({ nasdaq: ranged(dailySeries("2015-01-05", "2026-12-03", 14.5 * 3600)) });

    const { candles } = await createPriceHistoryService(s, { now: () => NOW }).getFullDailyHistory("NOSTOREFULL", utc("2026-01-05"));

    expect(s.nasdaq).toHaveBeenCalledWith("NOSTOREFULL", { dailyFrom: utc("2026-01-05") });
    expect(isoDay(candles[0].time)).toBe("2026-01-05");
    expect(candles.every((c) => c.time % DAY === 0)).toBe(true);
  });

  describe("pacing (#147)", () => {
    it("fetches many symbols' histories one at a time", async () => {
      let active = 0;
      let maxActive = 0;
      const nasdaq: EquityCandleSource = async (_symbol, request) => {
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise((r) => setTimeout(r, 2));
        active--;
        return ranged(history)(_symbol, request);
      };
      const { sources: s } = fullHistory({ nasdaq });
      const svc = service(s, () => NOW, createPacer({ concurrency: 1, spacingMs: 0 }));

      const results = await Promise.all(["PACEA", "PACEB", "PACEC", "PACED", "PACEE"].map((sym) => svc.getFullDailyHistory(sym)));

      expect(results.every((r) => r.candles.length === history.length)).toBe(true);
      expect(maxActive).toBe(1);
    });

    it("doesn't pace a read the stored series serves fresh", async () => {
      const run = vi.fn((fn: () => Promise<unknown>) => fn());
      const pacer = { run } as unknown as Pacer;
      const { sources: s } = fullHistory();
      const svc = service(s, () => NOW, pacer);

      await svc.getFullDailyHistory("PACEFRESH");
      await svc.getFullDailyHistory("PACEFRESH");
      await svc.getFullDailyHistory("PACEFRESH", utc("2024-01-02"));

      expect(run).toHaveBeenCalledTimes(1);
    });
  });
});

// ---- older Price Bars for a chart scrolled left (#158) ----

describe("price-history service: the bars before a time (#158)", () => {
  let store: PriceBarStore;
  beforeEach(() => {
    store = openPriceBarStore(":memory:");
  });
  afterEach(() => store.close());

  const history = dailySeries("2015-01-05", "2026-12-03");
  const deep = (overrides: Partial<PriceHistorySources> = {}) =>
    sources({ nasdaq: ranged(history), appendTodaysBar: vi.fn(async (_s: string, c: Candle[]) => c), ...overrides });
  const service = (s: PriceHistorySources) => createPriceHistoryService(s, { store, now: () => NOW });

  it("serves the daily bars before the first loaded one, backfilled once and then from the store", async () => {
    const { sources: s, calls } = deep();
    const svc = service(s);
    const warmed = await svc.getHistoryWithFreshness("OLDDAILY", "6M", "core", 200);
    const first = warmed.candles[0].time;

    const older = await svc.getBarsBefore("OLDDAILY", "6M", first, 300);
    const oldest = await svc.getBarsBefore("OLDDAILY", "6M", older[0].time, 300);

    expect(older).toHaveLength(300);
    expect(older.at(-1)!.time).toBe(history[history.findIndex((c) => c.time === first) - 1].time);
    expect(older.every((b) => b.time < first)).toBe(true);
    expect(oldest.at(-1)!.time).toBeLessThan(older[0].time);
    // One full-history backfill serves every later page.
    expect(s.nasdaq).toHaveBeenCalledWith("OLDDAILY", { dailyFrom: 0 });
    expect(calls.filter((c) => c === "nasdaq")).toHaveLength(2);
  });

  it("serves fewer bars than asked at the start of the symbol's history, then none", async () => {
    const svc = service(deep().sources);
    const second = history[1].time;

    const atStart = await svc.getBarsBefore("OLDSTART", "1Y", second, 300);
    const beyond = await svc.getBarsBefore("OLDSTART", "1Y", history[0].time, 300);

    expect(atStart).toEqual([{ ...history[0] }]);
    expect(beyond).toEqual([]);
  });

  it.each([
    ["5Y", "1wk"],
    ["MAX", "1mo"],
  ] as const)("serves %s's older bars as %s bars aggregated from the stored daily series", async (window, interval) => {
    const svc = service(deep().sources);
    const loaded = await svc.getHistory(`OLDAGG${window}`, window);
    const first = loaded[0].time;

    const older = await svc.getBarsBefore(`OLDAGG${window}`, window, first, 10);

    const daily = history.filter((c) => c.time < first).map((c) => ({ ...c }));
    expect(older).toEqual(aggregateBars(daily, interval).slice(-10));
  });

  it("serves none for a symbol with no Price Bars at all", async () => {
    const { sources: s } = sources({ nasdaq: async () => [], yahoo: async () => [] });

    await expect(service(s).getBarsBefore("OLDNONE", "6M", utc("2026-01-05"), 300)).resolves.toEqual([]);
  });

  it("caps a request at MAX_BARS_BEFORE bars and serves none for an unknown window", async () => {
    const svc = service(deep().sources);

    await expect(svc.getBarsBefore("OLDCAP", "6M", utc("2026-01-05"), 5000)).resolves.toHaveLength(MAX_BARS_BEFORE);
    await expect(svc.getBarsBefore("OLDCAP", "2W", utc("2026-01-05"), 10)).resolves.toEqual([]);
  });

  describe("intraday windows", () => {
    const MONDAY = new Date("2026-11-30T15:00:00Z");

    /** 5m bars in early, core and late from `fromDay` until `until`; volume 1 in core, 0 outside. */
    function fiveMinute(fromDay: string, until: number): Candle[] {
      const out: Candle[] = [];
      for (let t = utc(fromDay); t < until; t += 300) {
        const equity = marketSession(new Date(t * 1000)).equity;
        if (equity === "closed" || equity === "overnight") continue;
        out.push({ time: t, open: t, high: t + 1, low: t - 1, close: t, volume: equity === "core" ? 1 : 0 });
      }
      return out;
    }
    const fiveMinuteSource: EquityCandleSource = async (_symbol, req) => {
      if (!isIntradayRange(req)) throw new Error("expected an intraday range");
      return fiveMinute("2026-09-01", MONDAY.getTime() / 1000).filter((c) => c.time >= req.from && c.time < (req.to ?? Infinity));
    };
    const svc = (s: PriceHistorySources) => createPriceHistoryService(s, { store, now: () => MONDAY });

    it("serves 1D's older 5m bars in core, fetched back as far as the store keeps them", async () => {
      const { sources: s } = sources({ yahoo: fiveMinuteSource });
      const service5m = svc(s);
      const warmed = await service5m.getHistoryWithFreshness("OLD1D", "1D", "core", 200);
      const first = warmed.candles[0].time;

      const older = await service5m.getBarsBefore("OLD1D", "1D", first, 300);

      expect(older).toHaveLength(300);
      expect(older.every((b) => b.volume === 1 && b.time < first)).toBe(true);
      // Contiguous with the loaded bars: the newest older bar is the core bar just before them.
      const allCore = fiveMinute("2026-09-01", MONDAY.getTime() / 1000).filter((c) => c.volume === 1);
      const firstIdx = allCore.findIndex((c) => c.time === first);
      expect(older.at(-1)!.time).toBe(allCore[firstIdx - 1].time);
      // The series is fetched back from where it was complete to how far the store keeps it.
      expect(s.yahoo).toHaveBeenLastCalledWith("OLD1D", expect.objectContaining({ interval: "5m", to: expect.any(Number) }));
    });

    it("runs out where the store stops keeping 5m bars", async () => {
      const { sources: s } = sources({ yahoo: fiveMinuteSource });
      const service5m = svc(s);
      let before = (await service5m.getHistoryWithFreshness("OLDRUN", "1D", "core", 200)).candles[0].time;
      const pages: number[] = [];
      for (let i = 0; i < 20; i++) {
        const page = await service5m.getBarsBefore("OLDRUN", "1D", before, 1000);
        pages.push(page.length);
        if (page.length < 1000) break;
        before = page[0].time;
      }

      expect(pages.at(-1)!).toBeLessThan(1000);
      expect(pages.length).toBeLessThan(20);
    });

    it("serves 5D's older bars as 15m bars on the clock quarters, every session with EXT on", async () => {
      const { sources: s } = sources({ yahoo: fiveMinuteSource });
      const service5m = svc(s);
      const first = (await service5m.getHistoryWithFreshness("OLD5D", "5D", "all", 200)).candles[0].time;

      const older = await service5m.getBarsBefore("OLD5D", "5D", first, 100, "all");

      expect(older).toHaveLength(100);
      expect(older.every((b) => b.time % 900 === 0 && b.time < first)).toBe(true);
      expect(older.some((b) => b.volume === 0)).toBe(true);
      // Contiguous with the loaded bars: the newest older bar is the quarter just before them.
      const quarters = aggregateBars(fiveMinute("2026-09-01", MONDAY.getTime() / 1000), "15m");
      expect(older.at(-1)!.time).toBe(quarters[quarters.findIndex((q) => q.time === first) - 1].time);
    });
  });

  it("asks Binance for crypto's bars before, at the window's own interval", async () => {
    const binance = vi.fn(async (_symbol: string, request: unknown) => {
      const { before } = request as { before: number };
      return [1, 2, 3].map((i) => ({ ...bar(1), time: before - i * 300 })).reverse();
    });
    const { sources: s } = sources({ binance });

    const older = await createPriceHistoryService(s).getBarsBefore("BTC", "1D", 1_800_000_000, 3);

    expect(binance).toHaveBeenCalledWith("BTC", { window: "1D", before: 1_800_000_000, bars: 3 });
    expect(older.map((b) => b.time)).toEqual([1_800_000_000 - 900, 1_800_000_000 - 600, 1_800_000_000 - 300]);
  });

  it("serves VIX's closes before, from FRED's series", async () => {
    const vix = vi.fn(async () => [{ ...bar(20), time: 100 }]);
    const { sources: s } = sources({ vix });

    await expect(createPriceHistoryService(s).getBarsBefore("^VIX", "1Y", 1000, 5)).resolves.toEqual([{ ...bar(20), time: 100 }]);
    expect(vix).toHaveBeenCalledWith("^VIX", { window: "1Y", before: 1000, bars: 5 });
  });

  it("asks the range providers with no store attached", async () => {
    const { sources: s } = sources({ nasdaq: ranged(history) });
    const svc = createPriceHistoryService(s, { now: () => NOW, priceBarSources: () => [] });
    const before = utc("2026-06-01");

    const older = await svc.getBarsBefore("OLDNOSTORE", "6M", before, 50);

    expect(older).toHaveLength(50);
    expect(older.at(-1)!.time).toBe(utc("2026-05-29"));
    expect(s.nasdaq).toHaveBeenCalledWith("OLDNOSTORE", { dailyFrom: before - (Math.ceil((50 * 7) / 5) + 14) * DAY });
  });
});

describe("price-history service: the bars before a time, a source that can't reach back (#158)", () => {
  // The series is recorded complete from where it was asked, so a young listing isn't asked again.
  it("asks the sources to reach back once, not on every page", async () => {
    const store = openPriceBarStore(":memory:");
    const MONDAY = new Date("2026-11-30T15:00:00Z");
    // Only the last 3 days exist upstream, so the series is never complete back to where the store keeps it.
    const yahoo = vi.fn(async (_s: string, req: CandleRequest) => {
      if (!isIntradayRange(req)) throw new Error("expected an intraday range");
      const out: Candle[] = [];
      for (let t = MONDAY.getTime() / 1000 - 3 * DAY; t < MONDAY.getTime() / 1000; t += 300) {
        if (t >= req.from && t < (req.to ?? Infinity)) out.push({ time: t, open: 1, high: 1, low: 1, close: 1, volume: 1 });
      }
      return out;
    });
    const { sources: s } = sources({ yahoo });
    const svc = createPriceHistoryService(s, { store, now: () => MONDAY });
    await svc.getHistoryWithFreshness("YOUNG", "1D", "all", 200);
    const before = yahoo.mock.calls.length;

    await svc.getBarsBefore("YOUNG", "1D", MONDAY.getTime() / 1000 - DAY, 10, "all");
    await svc.getBarsBefore("YOUNG", "1D", MONDAY.getTime() / 1000 - 2 * DAY, 10, "all");

    expect(yahoo.mock.calls.length - before).toBeLessThanOrEqual(1);
    store.close();
  });
});
