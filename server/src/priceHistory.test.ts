import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheDeletePrefix } from "./cache.js";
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
} from "./priceHistory.js";

// Each test uses its own symbol: the service caches per symbol and window in
// the process-wide cache, so a reused symbol would be served from cache.

const bar = (close: number): Candle => ({ time: close, open: close, high: close, low: close, close, volume: 0 });

const failing = (name: string): EquityCandleSource =>
  vi.fn(async () => Promise.reject(new Error(`${name} down`)));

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

// ---- daily windows served from the Price Bar store (issue #158) ----

const DAY = 86_400;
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
    // Nothing stored yet: a full fetch, 400 days back.
    expect(s.nasdaq).toHaveBeenCalledWith("ONEFETCH", { dailyFrom: NOW.getTime() / 1000 - 400 * DAY });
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

  it.each(["1D", "5D", "1M"])("leaves window %s on the providers, not the store", async (window) => {
    const { sources: s } = storeSources({ yahoo: async () => [bar(1)], nasdaq: async () => [bar(1)] });
    const symbol = `OTHER${window}`;

    await expect(service(s).getHistory(symbol, window)).resolves.toEqual([bar(1)]);
    expect(store.fetchedAt(symbol, "1d")).toBeNull();
    expect(store.latestBarTime(symbol, "1d")).toBeNull();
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

// ---- incremental refresh of the stored daily series (issue #159) ----

describe("price-history service: incremental refresh of the stored daily series", () => {
  let store: PriceBarStore;
  beforeEach(() => {
    store = openPriceBarStore(":memory:");
  });
  afterEach(() => store.close());

  const TODAY = utc("2026-12-03");
  const YESTERDAY = utc("2026-12-02");

  /** Stores a year of daily bars through yesterday, fetched a minute before NOW: stale. */
  function seed(symbol: string) {
    store.upsertBars(symbol, "1d", dailySeries("2025-11-28", "2026-12-02"));
    store.recordFetch(symbol, "1d", NOW.getTime() - 60_000);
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
    // A provider that ignores the range (as Stooq does) and revises every close.
    const revised = dailySeries("2025-11-28", "2026-12-03").map((c) => ({ ...c, close: 9 }));
    const { sources: s } = sources({ nasdaq: async () => revised });

    await refresh(s, "INCFIX", NOW);

    expect(stored("INCFIX", fixedDay).close).toBe(9);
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

    expect(s.nasdaq).toHaveBeenCalledWith("INCOLD", { dailyFrom: NOW.getTime() / 1000 - 400 * DAY });
    // The old bars leave a gap before the new ones, so the series is only
    // known complete from where this fetch started.
    expect(store.coveredFrom("INCOLD", "1d")).toBe(NOW.getTime() / 1000 - 400 * DAY);
  });
});

// ---- weekly and monthly bars aggregated from the daily series (issue #160) ----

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
    expect(s.nasdaq).toHaveBeenLastCalledWith("AGGDEEPEN", { dailyFrom: NOW.getTime() / 1000 - 400 * DAY });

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
