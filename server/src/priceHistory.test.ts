import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheDeletePrefix } from "./cache.js";
import { openPriceBarStore, type PriceBarStore } from "./priceBarStore.js";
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

  /** Sources where Nasdaq serves a year of daily bars; `calls` counts upstream fetches. */
  function storeSources(overrides: Partial<PriceHistorySources> = {}) {
    return sources({
      nasdaq: async () => dailySeries("2025-11-28", "2026-12-02"),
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
    expect(s.nasdaq).toHaveBeenCalledWith("ONEFETCH", "1Y");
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
    expect((await days("6M")).at(-1)).toBe("2026-12-02");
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

    expect(calls).toEqual(["nasdaq", "yahoo", "stooq"]);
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

  it("refetches the whole series once the stored one is older than the history TTL", async () => {
    let now = NOW;
    const { sources: s, calls } = storeSources();
    const svc = service(s, () => now);

    await svc.getHistory("STALE", "6M");
    cacheDeletePrefix("history:STALE:");
    now = new Date(NOW.getTime() + 21_000);
    await svc.getHistory("STALE", "6M");

    expect(calls).toEqual(["nasdaq", "nasdaq"]);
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

  it.each(["1D", "5D", "1M", "5Y", "MAX"])("leaves window %s on the providers, not the store", async (window) => {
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
