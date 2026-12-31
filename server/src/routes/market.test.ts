import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";
import { readFileSync } from "node:fs";
import {
  marketRouter,
  missingTodaysBar,
  marketLikelyOpenedToday,
  appendTodaysBar,
  scanUniverse,
  scanSymbolForCandidates,
  getOptionChain,
  getQuotes,
  earningsHistory,
  type Candidate,
} from "./market.js";
import * as cacheModule from "../cache.js";
import * as nasdaqModule from "../providers/nasdaq.js";
import * as yahooModule from "../providers/yahoo.js";
import * as tradingviewModule from "../providers/tradingview.js";
import {
  priceHistory,
  createPriceHistoryService,
  NoIntervalBarsError,
  NoPriceDataError,
  isDailyRange,
  type Candle,
  type PriceHistorySources,
} from "../priceHistory.js";
import { openPriceBarStore, type PriceBarStore } from "../priceBarStore.js";
import { actAs, requireApiKey } from "../auth.js";
import { UNIVERSE_SCAN_CACHE_KEY } from "../universeScanCache.js";
import { allStats } from "../providers/registry.js";
import { marketDataSourceRegistry, quotesFromSources } from "../plugins/marketDataSources.js";

// issue eodgooch/OpenTerminal#90's bulk scan calls into positions.js's heldCreditSpreadPairs, which
// queries the real sqlite db -- mocked here so the market.test.ts route-level tests
// below never touch a db, matching marketTools.test.ts's existing vi.mock pattern for
// cross-route-file reuse (see that file's own comment on why: it isolates this file's
// tests to the one seam they actually exercise).
const { heldCreditSpreadPairsMock } = vi.hoisted(() => ({
  heldCreditSpreadPairsMock: vi.fn(() => new Set<string>()),
}));
vi.mock("../positions.js", () => ({ heldCreditSpreadPairs: heldCreditSpreadPairsMock }));

function fakeRes(): Response {
  return {
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
    set: vi.fn().mockReturnThis(),
  } as unknown as Response;
}

function getHandler(path: string) {
  const layer = (marketRouter as any).stack.find((l: any) => l.route?.path === path);
  if (!layer) throw new Error(`no route registered for ${path}`);
  return layer.route.stack[0].handle as (req: Request, res: Response, next: () => void) => unknown;
}

function futureDate(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

function rssXml(items: Array<{ title: string; link: string; pubDate?: string }>): string {
  const itemsXml = items
    .map(
      (i) =>
        `<item><title>${i.title}</title><link>${i.link}</link>${
          i.pubDate ? `<pubDate>${i.pubDate}</pubDate>` : ""
        }</item>`
    )
    .join("");
  return `<?xml version="1.0"?><rss><channel>${itemsXml}</channel></rss>`;
}

function mockHistoryFetch() {
  const fetchMock = vi.fn().mockImplementation((url: string) => {
    if (url.includes("api.nasdaq.com/api/autocomplete")) {
      return Promise.resolve({ ok: true, json: async () => ({ data: [] }) });
    }
    if (url.includes("api.nasdaq.com")) {
      return Promise.resolve({
        ok: true,
        json: async () => ({
          data: {
            chart: [
              { x: Date.now(), z: { open: "1", high: "2", low: "0.5", close: "1.5", volume: "100" } },
            ],
          },
        }),
      });
    }
    if (url.includes("query1.finance.yahoo.com/v8/finance/chart")) {
      return Promise.resolve({
        ok: true,
        json: async () => ({
          chart: {
            result: [
              {
                timestamp: [Math.floor(Date.now() / 1000)],
                indicators: { quote: [{ open: [10], high: [11], low: [9], close: [10.5], volume: [200] }] },
              },
            ],
          },
        }),
      });
    }
    return Promise.resolve({ ok: false, status: 404 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

// Nasdaq chart data dated to a past day, plus working quote endpoints
// (info/summary) so appendTodaysBar can patch in a "today" bar from them.
function mockStaleNasdaqWithQuote(lastBarIso: string, price: number) {
  const fetchMock = vi.fn().mockImplementation((url: string) => {
    if (url.includes("api.nasdaq.com/api/autocomplete")) {
      return Promise.resolve({ ok: true, json: async () => ({ data: [] }) });
    }
    if (url.includes("api.nasdaq.com/api/quote") && url.includes("/info")) {
      return Promise.resolve({
        ok: true,
        json: async () => ({
          data: {
            primaryData: { lastSalePrice: `$${price}`, netChange: "0.00", percentageChange: "0.00%", volume: "1,000" },
            keyStats: { dayrange: { value: `${price - 1} - ${price + 1}` }, fiftyTwoWeekHighLow: { value: "1 - 2" } },
            companyName: "Test Co",
            exchange: "NASDAQ",
            marketStatus: "Open",
          },
        }),
      });
    }
    if (url.includes("api.nasdaq.com/api/quote") && url.includes("/summary")) {
      return Promise.resolve({ ok: true, json: async () => ({ data: { summaryData: {} } }) });
    }
    if (url.includes("api.nasdaq.com")) {
      return Promise.resolve({
        ok: true,
        json: async () => ({
          data: {
            chart: [
              {
                x: new Date(lastBarIso).getTime(),
                z: { open: "1", high: "2", low: "0.5", close: "1.5", volume: "100" },
              },
            ],
          },
        }),
      });
    }
    return Promise.resolve({ ok: false, status: 404 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("missingTodaysBar / marketLikelyOpenedToday", () => {
  const candleOn = (iso: string) => [
    { time: Math.floor(new Date(iso).getTime() / 1000), open: 1, high: 1, low: 1, close: 1, volume: 0 },
  ];

  it("is not stale before the market has opened today, even with yesterday's bar", () => {
    const now = new Date("2026-10-16T13:00:00Z"); // 09:00 ET, Friday
    expect(missingTodaysBar(candleOn("2026-10-15T00:00:00Z"), now)).toBe(false);
  });

  it("flags a stale last bar once the market has opened today", () => {
    const now = new Date("2026-10-16T15:00:00Z"); // 11:00 ET, Friday
    expect(missingTodaysBar(candleOn("2026-10-15T00:00:00Z"), now)).toBe(true);
  });

  it("is not stale once the last bar is dated today", () => {
    const now = new Date("2026-10-16T15:00:00Z");
    expect(missingTodaysBar(candleOn("2026-10-16T00:00:00Z"), now)).toBe(false);
  });

  it("treats an empty candle list as stale once the market has opened", () => {
    const now = new Date("2026-10-16T15:00:00Z");
    expect(missingTodaysBar([], now)).toBe(true);
  });

  it("never flags staleness on a weekend", () => {
    const now = new Date("2026-10-17T15:00:00Z"); // Saturday
    expect(marketLikelyOpenedToday(now)).toBe(false);
    expect(missingTodaysBar(candleOn("2026-10-09T00:00:00Z"), now)).toBe(false);
  });

  it("never flags staleness on an NYSE holiday (Thanksgiving 2026)", () => {
    const now = new Date("2026-11-26T16:00:00Z"); // 11:00 ET, Thursday
    expect(marketLikelyOpenedToday(now)).toBe(false);
    expect(missingTodaysBar(candleOn("2026-11-25T00:00:00Z"), now)).toBe(false);
  });

  // Issue eodgooch/OpenTerminal#214: after 19:00 EST / 20:00 EDT the UTC date is already tomorrow,
  // but the trading day is still today's ET date.
  it("is not stale at 19:30 EST when today's bar is present", () => {
    const now = new Date("2026-12-05T00:30:00Z"); // Friday Dec 4, 19:30 EST
    expect(missingTodaysBar(candleOn("2026-12-04T00:00:00Z"), now)).toBe(false);
  });

  it("is not stale at 20:30 EDT when today's bar is present", () => {
    const now = new Date("2026-07-18T00:30:00Z"); // Friday Jul 17, 20:30 EDT
    expect(missingTodaysBar(candleOn("2026-07-17T00:00:00Z"), now)).toBe(false);
  });
});

describe("appendTodaysBar", () => {
  const dayBar = (iso: string) => ({
    time: Math.floor(new Date(iso).getTime() / 1000),
    open: 1,
    high: 2,
    low: 0.5,
    close: 1.5,
    volume: 100,
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("patches in a synthetic today bar from Nasdaq's quote when the chart is a session stale", async () => {
    mockStaleNasdaqWithQuote("2026-10-15T00:00:00Z", 150);
    const now = new Date("2026-10-16T15:00:00Z"); // Friday, market open
    const stale = [{ time: Math.floor(new Date("2026-10-15T00:00:00Z").getTime() / 1000), open: 1, high: 2, low: 0.5, close: 1.5, volume: 100 }];

    const patched = await appendTodaysBar("TODAYBAR", stale, now);

    expect(patched).toHaveLength(2);
    expect(patched[1]).toMatchObject({ close: 150 });
    expect(patched[1].time).toBeGreaterThan(patched[0].time);
  });

  it("leaves the candles untouched when the last bar is already today's", async () => {
    const now = new Date("2026-10-16T15:00:00Z");
    const fresh = [{ time: Math.floor(new Date("2026-10-16T00:00:00Z").getTime() / 1000), open: 1, high: 2, low: 0.5, close: 1.5, volume: 100 }];

    const patched = await appendTodaysBar("FRESHBAR", fresh, now);

    expect(patched).toBe(fresh);
  });

  // Issue eodgooch/OpenTerminal#214: after 19:00 EST / 20:00 EDT the UTC date is already tomorrow,
  // so the quote-built bar must be dated by the ET trading day instead.
  it("appends nothing on a trading day at 19:30 EST when today's bar is present", async () => {
    const fetchMock = mockStaleNasdaqWithQuote("2026-12-04T00:00:00Z", 150);
    const now = new Date("2026-12-05T00:30:00Z"); // Friday Dec 4, 19:30 EST
    const fresh = [dayBar("2026-12-03T00:00:00Z"), dayBar("2026-12-04T00:00:00Z")];

    const patched = await appendTodaysBar("EVENINGFRESH", fresh, now);

    expect(patched).toBe(fresh);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("stamps the bar at today's UTC midnight, not tomorrow's, at 19:30 EST", async () => {
    mockStaleNasdaqWithQuote("2026-12-03T00:00:00Z", 150);
    const now = new Date("2026-12-05T00:30:00Z"); // Friday Dec 4, 19:30 EST

    const patched = await appendTodaysBar("EVENINGSTALEEST", [dayBar("2026-12-03T00:00:00Z")], now);

    expect(patched).toHaveLength(2);
    expect(patched[1]).toMatchObject({ time: Date.UTC(2026, 11, 4) / 1000, close: 150 });
  });

  it("stamps the bar at today's UTC midnight, not tomorrow's, at 20:30 EDT", async () => {
    mockStaleNasdaqWithQuote("2026-07-16T00:00:00Z", 150);
    const now = new Date("2026-07-18T00:30:00Z"); // Friday Jul 17, 20:30 EDT

    const patched = await appendTodaysBar("EVENINGSTALEEDT", [dayBar("2026-07-16T00:00:00Z")], now);

    expect(patched).toHaveLength(2);
    expect(patched[1]).toMatchObject({ time: Date.UTC(2026, 6, 17) / 1000, close: 150 });
  });

  // #102: a mutual fund's quote is its NAV, which posts after the close. Until today's has, the
  // quote is still yesterday's, and must not be stored as today's bar.
  describe("for a mutual fund, from Nasdaq's recorded NAV dated Dec 15", () => {
    const fixtures = new URL("../providers/__fixtures__/nasdaq/", import.meta.url);
    const read = (name: string) => JSON.parse(readFileSync(new URL(name, fixtures), "utf8"));
    beforeEach(() => {
      cacheModule.cacheDeletePrefix("quote:FXAIX");
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) => ({
          ok: true,
          status: 200,
          json: async () =>
            url.includes("/autocomplete/") ? read("slookup-FXAIX.json")
            : url.includes("/info") ? read("info-FXAIX-mutualfunds.json")
            : read("summary-FXAIX-mutualfunds.json"),
        }))
      );
    });

    it("appends nothing while the NAV is still yesterday's", async () => {
      const now = new Date("2026-12-16T21:30:00Z"); // Wednesday Dec 16, 16:30 EST
      const bars = [dayBar("2026-12-15T00:00:00Z")];
      expect(await appendTodaysBar("FXAIX", bars, now)).toBe(bars);
    });

    it("appends today's bar at the NAV once it is today's", async () => {
      const now = new Date("2026-12-15T23:30:00Z"); // Tuesday Dec 15, 18:30 EST
      const patched = await appendTodaysBar("FXAIX", [dayBar("2026-12-14T00:00:00Z")], now);
      expect(patched[1]).toEqual({ time: Date.UTC(2026, 11, 15) / 1000, open: 231.47, high: 231.47, low: 231.47, close: 231.47, volume: 0 });
    });
  });

  it("appends nothing on a trading day at 20:30 EDT when today's bar is present", async () => {
    const fetchMock = mockStaleNasdaqWithQuote("2026-07-17T00:00:00Z", 150);
    const now = new Date("2026-07-18T00:30:00Z"); // Friday Jul 17, 20:30 EDT
    const fresh = [dayBar("2026-07-16T00:00:00Z"), dayBar("2026-07-17T00:00:00Z")];

    const patched = await appendTodaysBar("EVENINGFRESHEDT", fresh, now);

    expect(patched).toBe(fresh);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("GET /history/:symbol", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("prefers Yahoo (intraday-capable) over Nasdaq for the 1D range", async () => {
    const fetchMock = mockHistoryFetch();
    const handler = getHandler("/history/:symbol");
    const req = { params: { symbol: "INTRADAYONE" }, query: { range: "1D" } } as unknown as Request;
    const res = fakeRes();

    await handler(req, res, () => {});

    expect(res.json).toHaveBeenCalledWith([
      expect.objectContaining({ close: 10.5, volume: 200 }),
    ]);
    const urls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(urls.some((u) => u.includes("api.nasdaq.com"))).toBe(false);
  });

  it("prefers Yahoo (intraday-capable) over Nasdaq for the 5D range", async () => {
    const fetchMock = mockHistoryFetch();
    const handler = getHandler("/history/:symbol");
    const req = { params: { symbol: "INTRADAYFIVE" }, query: { range: "5D" } } as unknown as Request;
    const res = fakeRes();

    await handler(req, res, () => {});

    expect(res.json).toHaveBeenCalledWith([
      expect.objectContaining({ close: 10.5, volume: 200 }),
    ]);
    const urls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(urls.some((u) => u.includes("api.nasdaq.com"))).toBe(false);
  });

  // Issue eodgooch/OpenTerminal#161: an intraday range is never filled with daily bars, so with
  // Yahoo down (and no Finnhub key) 1D is an error, not Nasdaq's daily data.
  it("does not fall back to Nasdaq's daily-only data when Yahoo fails outright for an intraday range", async () => {
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.includes("query1.finance.yahoo.com")) return Promise.resolve({ ok: false, status: 503 });
      if (url.includes("api.nasdaq.com/api/autocomplete")) {
        return Promise.resolve({ ok: true, json: async () => ({ data: [] }) });
      }
      if (url.includes("api.nasdaq.com")) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            data: { chart: [{ x: Date.now(), z: { open: "1", high: "2", low: "0.5", close: "1.5", volume: "100" } }] },
          }),
        });
      }
      return Promise.resolve({ ok: false, status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const handler = getHandler("/history/:symbol");
    const req = { params: { symbol: "INTRADAYFALLBACK" }, query: { range: "1D" } } as unknown as Request;
    const res = fakeRes();

    await handler(req, res, () => {});

    expect(res.status).toHaveBeenCalledWith(502);
    const urls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(urls.some((u) => u.includes("api.nasdaq.com"))).toBe(false);
  });

  it("keeps Nasdaq first for daily/weekly/monthly ranges (e.g. 6M), unaffected by the intraday fix", async () => {
    const fetchMock = mockHistoryFetch();
    const handler = getHandler("/history/:symbol");
    const req = { params: { symbol: "DAILYRANGE" }, query: { range: "6M" } } as unknown as Request;
    const res = fakeRes();

    await handler(req, res, () => {});

    expect(res.json).toHaveBeenCalledWith([expect.objectContaining({ close: 1.5, volume: 100 })]);
    const urls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(urls.some((u) => u.includes("query1.finance.yahoo.com"))).toBe(false);
  });
});

// Issue eodgooch/OpenTerminal#162: freshness travels in headers, so the body stays a bare candle array.
describe("GET /history/:symbol freshness headers", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const candle = { time: 1, open: 1, high: 1, low: 1, close: 1, volume: 0 };

  it("returns stored bars with their as-of time and a stale flag when every provider failed", async () => {
    const asOf = Date.UTC(2026, 11, 3, 14, 50);
    vi.spyOn(priceHistory, "getHistoryWithFreshness").mockResolvedValue({ candles: [candle], asOf, stale: true });
    const res = fakeRes();

    await getHandler("/history/:symbol")(
      { params: { symbol: "asofstale" }, query: { range: "6M" } } as unknown as Request,
      res,
      () => {}
    );

    expect(priceHistory.getHistoryWithFreshness).toHaveBeenCalledWith("ASOFSTALE", "6M");
    expect(res.status).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith([candle]);
    expect(res.set).toHaveBeenCalledWith("X-Data-As-Of", "2026-12-03T14:50:00.000Z");
    expect(res.set).toHaveBeenCalledWith("X-Data-Stale", "true");
  });

  it("marks fresh bars not stale", async () => {
    vi.spyOn(priceHistory, "getHistoryWithFreshness").mockResolvedValue({ candles: [candle], asOf: 0, stale: false });
    const res = fakeRes();

    await getHandler("/history/:symbol")(
      { params: { symbol: "asoffresh" }, query: { range: "1D" } } as unknown as Request,
      res,
      () => {}
    );

    expect(res.set).toHaveBeenCalledWith("X-Data-Stale", "false");
    expect(res.json).toHaveBeenCalledWith([candle]);
  });

  it("still returns the providers-unavailable error when nothing is stored", async () => {
    vi.spyOn(priceHistory, "getHistoryWithFreshness").mockRejectedValue(new Error("nasdaq: down | yahoo: down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = fakeRes();

    await getHandler("/history/:symbol")(
      { params: { symbol: "asofnone" }, query: { range: "6M" } } as unknown as Request,
      res,
      () => {}
    );

    expect(res.status).toHaveBeenCalledWith(502);
    expect(res.json).toHaveBeenCalledWith({
      error: "All data providers are temporarily unavailable. Try again shortly.",
    });
  });
});

// #147: a symbol's daily Price Bars for its whole history, opt-in beside /history.
describe("GET /daily-history/:symbol", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const candle = { time: 86_400, open: 1, high: 1, low: 1, close: 1, volume: 0 };
  const call = async (query: Record<string, string>) => {
    const res = fakeRes();
    await getHandler("/daily-history/:symbol")({ params: { symbol: "dly" }, query } as unknown as Request, res, () => {});
    return res;
  };

  it("serves the whole history by default, as a bare array with the freshness headers", async () => {
    vi.spyOn(priceHistory, "getFullDailyHistory").mockResolvedValue({ candles: [candle], asOf: 0, stale: false });

    const res = await call({});

    expect(priceHistory.getFullDailyHistory).toHaveBeenCalledWith("DLY", 0);
    expect(res.status).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith([candle]);
    expect(res.set).toHaveBeenCalledWith("X-Data-Stale", "false");
  });

  it("takes `from` as a date or as epoch seconds", async () => {
    vi.spyOn(priceHistory, "getFullDailyHistory").mockResolvedValue({ candles: [candle], asOf: 0, stale: false });

    await call({ from: "2020-03-16" });
    await call({ from: "1584316800" });

    expect(vi.mocked(priceHistory.getFullDailyHistory).mock.calls).toEqual([
      ["DLY", 1584316800],
      ["DLY", 1584316800],
    ]);
  });

  it("refuses a `from` that is neither", async () => {
    vi.spyOn(priceHistory, "getFullDailyHistory");
    for (const from of ["yesterday", "2020-02-30", "-5"]) {
      const res = await call({ from });
      expect(res.status).toHaveBeenCalledWith(400);
    }
    expect(priceHistory.getFullDailyHistory).not.toHaveBeenCalled();
  });

  it("answers a symbol with no Price Bars with a 404 a caller can tell from a provider failure", async () => {
    vi.spyOn(priceHistory, "getFullDailyHistory").mockRejectedValue(new NoPriceDataError("DLY"));

    const res = await call({});

    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({ error: "No price data for DLY.", code: "no_price_data" });
  });

  it("answers every provider failing with a 502 coded unavailable", async () => {
    vi.spyOn(priceHistory, "getFullDailyHistory").mockRejectedValue(new Error("nasdaq: down | yahoo: down"));
    vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await call({});

    expect(res.status).toHaveBeenCalledWith(502);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: "unavailable" }));
  });
});

describe("GET /history/:symbol sessions (eodgooch/OpenTerminal#215)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const candle = { time: 1, open: 1, high: 1, low: 1, close: 1, volume: 0 };
  const ask = async (query: Record<string, string>) => {
    const res = fakeRes();
    await getHandler("/history/:symbol")({ params: { symbol: "ext" }, query } as unknown as Request, res, () => {});
    return res;
  };

  it("asks for every session's bars with sessions=all", async () => {
    vi.spyOn(priceHistory, "getHistoryWithFreshness").mockResolvedValue({ candles: [candle], asOf: 0, stale: false });

    const res = await ask({ range: "1D", sessions: "all" });

    expect(priceHistory.getHistoryWithFreshness).toHaveBeenCalledWith("EXT", "1D", "all");
    expect(res.json).toHaveBeenCalledWith([candle]);
  });

  it("asks for core bars, as before, with sessions=core or none", async () => {
    vi.spyOn(priceHistory, "getHistoryWithFreshness").mockResolvedValue({ candles: [candle], asOf: 0, stale: false });

    await ask({ range: "1D", sessions: "core" });
    await ask({ range: "1D" });

    expect(vi.mocked(priceHistory.getHistoryWithFreshness).mock.calls).toEqual([
      ["EXT", "1D"],
      ["EXT", "1D"],
    ]);
  });

  it("refuses any other sessions value", async () => {
    vi.spyOn(priceHistory, "getHistoryWithFreshness");

    const res = await ask({ range: "1D", sessions: "extended" });

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: 'sessions must be "core" or "all"' });
    expect(priceHistory.getHistoryWithFreshness).not.toHaveBeenCalled();
  });
});

describe("GET /history/:symbol warmup (eodgooch/OpenTerminal#224)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const at = (time: number) => ({ time, open: 1, high: 1, low: 1, close: 1, volume: 0 });
  const ask = async (query: Record<string, string>) => {
    const res = fakeRes();
    await getHandler("/history/:symbol")({ params: { symbol: "warm" }, query } as unknown as Request, res, () => {});
    return res;
  };

  it("asks for warmup bars and marks the window's first bar in a header", async () => {
    const candles = [at(1), at(2), at(3)];
    vi.spyOn(priceHistory, "getHistoryWithFreshness").mockResolvedValue({ candles, asOf: 0, stale: false, windowStart: 3 });

    const res = await ask({ range: "1Y", warmup: "200" });

    expect(priceHistory.getHistoryWithFreshness).toHaveBeenCalledWith("WARM", "1Y", "core", 200);
    expect(res.set).toHaveBeenCalledWith("X-Window-Start", "3");
    expect(res.json).toHaveBeenCalledWith(candles);
  });

  it("serves exactly what it did before without warmup, or with warmup=0", async () => {
    vi.spyOn(priceHistory, "getHistoryWithFreshness").mockResolvedValue({ candles: [at(1)], asOf: 0, stale: false });

    const plain = await ask({ range: "6M" });
    await ask({ range: "6M", warmup: "0" });

    expect(vi.mocked(priceHistory.getHistoryWithFreshness).mock.calls).toEqual([
      ["WARM", "6M"],
      ["WARM", "6M"],
    ]);
    expect(plain.set).not.toHaveBeenCalledWith("X-Window-Start", expect.anything());
  });

  it("passes sessions=all along with warmup", async () => {
    vi.spyOn(priceHistory, "getHistoryWithFreshness").mockResolvedValue({ candles: [at(1)], asOf: 0, stale: false, windowStart: 1 });

    await ask({ range: "1D", sessions: "all", warmup: "50" });

    expect(priceHistory.getHistoryWithFreshness).toHaveBeenCalledWith("WARM", "1D", "all", 50);
  });

  // eodgooch/OpenTerminal#230: YTD between January 1 and the year's first trading bar.
  it.each<Record<string, string>>([{ range: "YTD" }, { range: "YTD", warmup: "200" }])(
    "serves an empty window as an empty array, not an error (%o)",
    async (query) => {
      vi.spyOn(priceHistory, "getHistoryWithFreshness").mockResolvedValue({
        candles: [],
        asOf: 0,
        stale: false,
        emptyWindow: true,
      });

      const res = await ask(query);

      expect(res.status).not.toHaveBeenCalled();
      expect(res.json).toHaveBeenCalledWith([]);
      expect(res.set).not.toHaveBeenCalledWith("X-Window-Start", expect.anything());
    }
  );

  it("still fails a symbol with no history at all", async () => {
    vi.spyOn(priceHistory, "getHistoryWithFreshness").mockResolvedValue({ candles: [], asOf: 0, stale: false });

    const res = await ask({ range: "YTD", warmup: "200" });

    expect(res.status).toHaveBeenCalledWith(502);
    expect(res.json).not.toHaveBeenCalledWith([]);
  });

  it.each(["-1", "abc", "1.5"])("refuses warmup=%s", async (warmup) => {
    vi.spyOn(priceHistory, "getHistoryWithFreshness");

    const res = await ask({ range: "6M", warmup });

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: "warmup must be a whole number of bars, 0 or more" });
    expect(priceHistory.getHistoryWithFreshness).not.toHaveBeenCalled();
  });
});

// #158: a chart scrolled left past its loaded Price Bars asks for the ones before them.
describe("GET /history/:symbol before (#158)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const at = (time: number) => ({ time, open: 1, high: 1, low: 1, close: 1, volume: 0 });
  const ask = async (query: Record<string, string>) => {
    const res = fakeRes();
    await getHandler("/history/:symbol")({ params: { symbol: "old" }, query } as unknown as Request, res, () => {});
    return res;
  };

  it("serves the bars before a time at the window's Bar Interval as a bare array", async () => {
    vi.spyOn(priceHistory, "getBarsBefore").mockResolvedValue([at(1), at(2)]);
    vi.spyOn(priceHistory, "getHistoryWithFreshness");

    const res = await ask({ range: "1D", before: "1800000000", bars: "300", sessions: "all" });

    expect(priceHistory.getBarsBefore).toHaveBeenCalledWith("OLD", "1D", 1_800_000_000, 300, "all");
    expect(priceHistory.getHistoryWithFreshness).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith([at(1), at(2)]);
  });

  it("asks for 500 bars in core when neither is given, and serves an empty answer as one", async () => {
    vi.spyOn(priceHistory, "getBarsBefore").mockResolvedValue([]);

    const res = await ask({ range: "MAX", before: "100" });

    expect(priceHistory.getBarsBefore).toHaveBeenCalledWith("OLD", "MAX", 100, 500, "core");
    expect(res.status).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith([]);
  });

  it.each<[Record<string, string>, string]>([
    [{ range: "1Y", before: "abc" }, "before must be UTC epoch seconds"],
    [{ range: "1Y", before: "-5" }, "before must be UTC epoch seconds"],
    [{ range: "1Y", before: "100", bars: "0" }, "bars must be a whole number of bars, 1 or more"],
    [{ range: "1Y", before: "100", bars: "2.5" }, "bars must be a whole number of bars, 1 or more"],
    [{ range: "2W", before: "100" }, "unknown range 2W"],
  ])("refuses %o", async (query, error) => {
    vi.spyOn(priceHistory, "getBarsBefore");

    const res = await ask(query);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error });
    expect(priceHistory.getBarsBefore).not.toHaveBeenCalled();
  });

  it("answers 502 when every provider fails", async () => {
    vi.spyOn(priceHistory, "getBarsBefore").mockRejectedValue(new Error("all down"));

    const res = await ask({ range: "6M", before: "100" });

    expect(res.status).toHaveBeenCalledWith(502);
  });
});

// #159: a Chart Window at a Bar Interval other than its own.
describe("GET /history/:symbol interval (#159)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const at = (time: number) => ({ time, open: 1, high: 1, low: 1, close: 1, volume: 0 });
  const ask = async (query: Record<string, string>) => {
    const res = fakeRes();
    await getHandler("/history/:symbol")({ params: { symbol: "ivl" }, query } as unknown as Request, res, () => {});
    return res;
  };

  it.each([
    ["1D", "1m", "1D@1m"],
    ["5D", "30m", "5D@30m"],
    ["1M", "4h", "1M@4h"],
    ["1D", "5m", "1D"],
    // Custom intervals (#207), on the window each loads.
    ["1D", "3m", "1D@3m"],
    ["1M", "2h", "1M@2h"],
    ["1Y", "2D", "1Y@2D"],
    ["5Y", "3W", "5Y@3W"],
  ])("serves %s at %s as the window %s", async (range, interval, window) => {
    vi.spyOn(priceHistory, "getHistoryWithFreshness").mockResolvedValue({ candles: [at(1)], asOf: 1, stale: false });

    const res = await ask({ range, interval });

    expect(priceHistory.getHistoryWithFreshness).toHaveBeenCalledWith("IVL", window);
    expect(res.json).toHaveBeenCalledWith([at(1)]);
  });

  it("serves the bars before a time at the interval asked for", async () => {
    vi.spyOn(priceHistory, "getBarsBefore").mockResolvedValue([at(1)]);

    await ask({ range: "1M", interval: "4h", before: "100", bars: "10" });

    expect(priceHistory.getBarsBefore).toHaveBeenCalledWith("IVL", "1M@4h", 100, 10, "core");
  });

  it.each([
    [{ range: "1M", interval: "1m" }, "interval 1m isn't served on range 1M"],
    [{ range: "6M", interval: "2h" }, "interval 2h isn't served on range 6M"],
    [{ range: "1M", interval: "13h" }, "interval 13h isn't served on range 1M"],
    [{ range: "1D", interval: "2m5" }, "interval 2m5 isn't served on range 1D"],
  ])("refuses %o", async (query, error) => {
    vi.spyOn(priceHistory, "getHistoryWithFreshness");

    const res = await ask(query);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error });
    expect(priceHistory.getHistoryWithFreshness).not.toHaveBeenCalled();
  });

  it("answers 404 with code no_interval_bars when no source serves a symbol's 1m bars", async () => {
    vi.spyOn(priceHistory, "getHistoryWithFreshness").mockRejectedValue(new NoIntervalBarsError("IVL", "1m"));

    const res = await ask({ range: "1D", interval: "1m" });

    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({
      error: "None of IVL's sources serves 1m Price Bars.",
      code: "no_interval_bars",
    });
  });
});

describe("GET /history/:symbol cache TTL", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("uses a tighter cache TTL for an intraday range (1D) than for a non-intraday range (6M)", async () => {
    mockHistoryFetch();
    const cachedSpy = vi.spyOn(cacheModule, "cached");
    const handler = getHandler("/history/:symbol");

    await handler(
      { params: { symbol: "TTLINTRADAY" }, query: { range: "1D" } } as unknown as Request,
      fakeRes(),
      () => {}
    );
    await handler(
      { params: { symbol: "TTLDAILY" }, query: { range: "6M" } } as unknown as Request,
      fakeRes(),
      () => {}
    );

    const intradayTtl = cachedSpy.mock.calls.find((c) => String(c[0]).includes("TTLINTRADAY"))?.[1];
    const dailyTtl = cachedSpy.mock.calls.find((c) => String(c[0]).includes("TTLDAILY"))?.[1];

    expect(intradayTtl).toBeDefined();
    expect(dailyTtl).toBeDefined();
    expect(intradayTtl as number).toBeLessThan(dailyTtl as number);
    // Daily/weekly/monthly TTL is unchanged from its pre-eodgooch/OpenTerminal#9 value.
    expect(dailyTtl).toBe(20_000);
  });

  it("applies the same tightened TTL to 5D as to 1D (both are INTRADAY_RANGES)", async () => {
    mockHistoryFetch();
    const cachedSpy = vi.spyOn(cacheModule, "cached");
    const handler = getHandler("/history/:symbol");

    await handler(
      { params: { symbol: "TTL1D" }, query: { range: "1D" } } as unknown as Request,
      fakeRes(),
      () => {}
    );
    await handler(
      { params: { symbol: "TTL5D" }, query: { range: "5D" } } as unknown as Request,
      fakeRes(),
      () => {}
    );

    const ttl1d = cachedSpy.mock.calls.find((c) => String(c[0]).includes("TTL1D"))?.[1];
    const ttl5d = cachedSpy.mock.calls.find((c) => String(c[0]).includes("TTL5D"))?.[1];

    expect(ttl1d).toBe(ttl5d);
  });
});

describe("GET /options/:symbol", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // ~45 days out (not a fixed calendar date) so the implied-vol solve always
  // sees a plausible, in-range time-to-expiry regardless of when this runs.
  const nearExpiry = new Date(Date.now() + 45 * 86_400_000).toISOString().slice(0, 10);

  function mockOptionChainFetch() {
    return vi.fn().mockImplementation((url: string) => {
      if (url.includes("api.nasdaq.com/api/autocomplete")) {
        return Promise.resolve({ ok: true, json: async () => ({ data: [] }) });
      }
      if (url.includes("api.nasdaq.com/api/quote") && url.includes("option-chain")) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            data: {
              lastTrade: "$100.00",
              table: {
                rows: [
                  {
                    strike: "100.00",
                    expiryDate: nearExpiry,
                    c_Last: "10.00", c_Bid: "9.80", c_Ask: "10.20", c_Volume: "5", c_Openinterest: "50", c_colour: "",
                    p_Last: "8.00", p_Bid: "7.80", p_Ask: "8.20", p_Volume: "3", p_Openinterest: "30", p_colour: "",
                  },
                ],
              },
            },
          }),
        });
      }
      if (url.includes("fred.stlouisfed.org")) {
        return Promise.resolve({ ok: true, text: async () => "DATE,DGS3MO\n2024-01-01,5.25\n" });
      }
      return Promise.resolve({ ok: false, status: 404 });
    });
  }

  it("annotates every call/put row with a locally computed delta", async () => {
    vi.stubGlobal("fetch", mockOptionChainFetch());
    const handler = getHandler("/options/:symbol");
    const req = { params: { symbol: "DELTATEST" }, query: {} } as unknown as Request;
    const res = fakeRes();

    await handler(req, res, () => {});

    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        calls: [expect.objectContaining({ strike: 100, delta: expect.any(Number) })],
        puts: [expect.objectContaining({ strike: 100, delta: expect.any(Number) })],
      })
    );
    const [response] = (res.json as any).mock.calls[0];
    expect(response.calls[0].delta).toBeGreaterThan(0);
    expect(response.calls[0].delta).toBeLessThanOrEqual(1);
    expect(response.puts[0].delta).toBeLessThan(0);
    expect(response.puts[0].delta).toBeGreaterThanOrEqual(-1);
  });

  it("serves the requested expiry from Nasdaq's real shape: a 'December 18, 2026' group row, then 'Dec 18' rows", async () => {
    // Nasdaq dates its rows "Dec 18", with no year, under a header row per expiry. A chain keyed by
    // that never matched an ISO expiry, so every dated lookup got the front month back.
    const at = (days: number) => new Date(Date.now() + days * 86_400_000);
    const iso = (d: Date) => d.toISOString().slice(0, 10);
    const long = (d: Date) => d.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
    const short = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
    const [front, wanted] = [at(10), at(40)];
    const group = (d: Date, strike: string) => [
      { expirygroup: long(d), expiryDate: null, strike: null },
      { expirygroup: "", expiryDate: short(d), strike, c_Last: "1.00", c_Bid: "0.90", c_Ask: "1.10", p_Last: "1.00", p_Bid: "0.90", p_Ask: "1.10" },
    ];
    vi.stubGlobal("fetch", vi.fn().mockImplementation((url: string) => {
      if (url.includes("option-chain")) {
        return Promise.resolve({ ok: true, json: async () => ({ data: { lastTrade: "$100.00", table: { rows: [...group(front, "90.00"), ...group(wanted, "110.00")] } } }) });
      }
      return Promise.resolve({ ok: false, status: 404 });
    }));

    const chain = await getOptionChain("NASDAQSHAPE", iso(wanted));

    expect(chain.selectedDate).toBe(iso(wanted));
    expect(chain.expirationDates).toEqual([iso(front), iso(wanted)]);
    expect(chain.calls.map((r) => r.strike)).toEqual([110]);
  });

  it("asks Nasdaq for an ETF's chain as an ETF, which it doesn't serve as a stock", async () => {
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.includes("api/autocomplete")) return Promise.resolve({ ok: true, json: async () => ({ data: [{ symbol: "ETFCHAIN", asset: "ETF" }] }) });
      if (url.includes("option-chain") && url.includes("assetclass=etf")) return mockOptionChainFetch()(url);
      if (url.includes("option-chain")) return Promise.resolve({ ok: true, json: async () => ({ data: null, status: { rCode: 400 } }) });
      return Promise.resolve({ ok: false, status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const chain = await getOptionChain("ETFCHAIN", nearExpiry);

    expect(chain.selectedDate).toBe(nearExpiry);
    expect(chain.calls.map((r) => r.strike)).toEqual([100]);
  });

  it("falls back to a default risk-free rate (still annotating delta) when FRED is unavailable", async () => {
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.includes("fred.stlouisfed.org")) return Promise.resolve({ ok: false, status: 503 });
      return mockOptionChainFetch()(url);
    });
    vi.stubGlobal("fetch", fetchMock);
    const handler = getHandler("/options/:symbol");
    const req = { params: { symbol: "DELTATESTNOFRED" }, query: {} } as unknown as Request;
    const res = fakeRes();

    await handler(req, res, () => {});

    const [response] = (res.json as any).mock.calls[0];
    expect(response.calls[0].delta).not.toBeNull();
    expect(typeof response.calls[0].delta).toBe("number");
  });
});

describe("GET /options/:symbol/credit-spread-candidates", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  // Each row carries its own impliedVolatility, so annotateChainWithDelta (run
  // by getOptionChain) derives delta from (strike, vol, time) via Black-Scholes
  // rather than solving it from price -- which frees bid/ask here to be chosen
  // purely for exercising the liquidity/credit-width filters, independent of
  // the delta those strikes actually land on.
  function row(strike: number, bid: number, ask: number, openInterest = 300) {
    return {
      strike,
      lastPrice: bid,
      bid,
      ask,
      volume: 10,
      openInterest,
      inTheMoney: false,
      delta: null,
      impliedVolatility: 0.5,
    };
  }

  // Builds an optionChainSet mock whose every date in `dates` carries the same
  // `calls`/`puts` -- mirroring real nasdaq.optionChainSet's "one call returns
  // every expiration" behavior (see providers/nasdaq.ts).
  function mockOptionChain(dates: string[], calls: any[], puts: any[]) {
    return vi.spyOn(nasdaqModule, "optionChainSet").mockImplementation(async (symbol: string) => ({
      symbol,
      underlyingPrice: 100,
      expirationDates: dates,
      defaultDate: dates[0] ?? null,
      chains: Object.fromEntries(dates.map((d) => [d, { calls, puts }])),
    }));
  }

  function mockEarnings(nextEarningsDate: number | null) {
    return vi
      .spyOn(tradingviewModule, "earningsCalendar")
      .mockResolvedValue([{ symbol: "X", nextEarningsDate, lastEarningsDate: null, epsForecast: null }]);
  }

  function stubFailingFetch() {
    // Only fred.riskFreeRate() goes through real fetch in this flow (nasdaq
    // and tradingview calls are spied directly above); fail it so
    // getOptionChain falls back to its default risk-free rate.
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 503 }));
  }

  // At spot=100, vol=0.5 (impliedVolatility above), ~38 DTE: strike 118 is the
  // call nearest 18delta (~0.179), with 122 nearest 13delta (~0.130) and 128
  // nearest 8delta (~0.077); strike 88 is the put nearest 18delta (~-0.184),
  // with 84 nearest 13delta (~-0.118) and 82 nearest 8delta (~-0.091). Bid/ask
  // are chosen only to clear the liquidity and credit/width filters.
  const callsIn = [row(118, 3.95, 4.05), row(122, 0.95, 1.05), row(128, 0.47, 0.53)];
  const putsIn = [row(88, 3.95, 4.05), row(84, 0.95, 1.05), row(82, 0.47, 0.53)];

  it("returns both put- and call-credit candidates for both the 13delta and 8delta variant at a qualifying expiration", async () => {
    stubFailingFetch();
    const dateIn = futureDate(38); // inside the 30-45 DTE window
    mockOptionChain([dateIn], callsIn, putsIn);
    mockEarnings(null);

    const handler = getHandler("/options/:symbol/credit-spread-candidates");
    const req = { params: { symbol: "CSCANHAPPY" }, query: {} } as unknown as Request;
    const res = fakeRes();

    await handler(req, res, () => {});

    const [candidates] = (res.json as any).mock.calls[0];
    expect(candidates).toHaveLength(4);
    expect(candidates.filter((c: any) => c.side === "call")).toHaveLength(2);
    expect(candidates.filter((c: any) => c.side === "put")).toHaveLength(2);
    expect(candidates.filter((c: any) => c.longTargetDelta === 0.13)).toHaveLength(2);
    expect(candidates.filter((c: any) => c.longTargetDelta === 0.08)).toHaveLength(2);
    for (const c of candidates) {
      expect(c.symbol).toBe("CSCANHAPPY");
      expect(c.expiration).toBe(dateIn);
    }
  });

  it("only scans expirations inside the 30-45 DTE window, skipping ones outside it", async () => {
    stubFailingFetch();
    const dateIn = futureDate(38);
    const dateOut = futureDate(10); // too soon -- outside the window
    mockOptionChain([dateIn, dateOut], callsIn, putsIn);
    mockEarnings(null);

    const handler = getHandler("/options/:symbol/credit-spread-candidates");
    const req = { params: { symbol: "CSCANDTE" }, query: {} } as unknown as Request;
    const res = fakeRes();

    await handler(req, res, () => {});

    const [candidates] = (res.json as any).mock.calls[0];
    expect(candidates.length).toBeGreaterThan(0);
    expect(candidates.every((c: any) => c.expiration === dateIn)).toBe(true);
  });

  it("excludes a candidate's whole expiration when the next known earnings date falls before it", async () => {
    stubFailingFetch();
    const dateIn = futureDate(38);
    mockOptionChain([dateIn], callsIn, putsIn);
    // Earnings five days from now -- before the 38-DTE expiration.
    mockEarnings(Math.floor((Date.now() + 5 * 86_400_000) / 1000));

    const handler = getHandler("/options/:symbol/credit-spread-candidates");
    const req = { params: { symbol: "CSCANEARNINGS" }, query: {} } as unknown as Request;
    const res = fakeRes();

    await handler(req, res, () => {});

    const [candidates] = (res.json as any).mock.calls[0];
    expect(candidates).toHaveLength(0);
  });

  it("does not exclude on an unknown (null) next earnings date", async () => {
    stubFailingFetch();
    const dateIn = futureDate(38);
    mockOptionChain([dateIn], callsIn, putsIn);
    mockEarnings(null);

    const handler = getHandler("/options/:symbol/credit-spread-candidates");
    const req = { params: { symbol: "CSCANNOEARN" }, query: {} } as unknown as Request;
    const res = fakeRes();

    await handler(req, res, () => {});

    const [candidates] = (res.json as any).mock.calls[0];
    expect(candidates.length).toBeGreaterThan(0);
  });

  it("does not exclude on a stale next-earnings-date that's already in the past", async () => {
    stubFailingFetch();
    const dateIn = futureDate(38);
    mockOptionChain([dateIn], callsIn, putsIn);
    // Earnings five days ago -- a stale "next" earnings date the provider hasn't
    // rolled forward yet. It must not be treated as upcoming and block every
    // future expiration.
    mockEarnings(Math.floor((Date.now() - 5 * 86_400_000) / 1000));

    const handler = getHandler("/options/:symbol/credit-spread-candidates");
    const req = { params: { symbol: "CSCANSTALEEARN" }, query: {} } as unknown as Request;
    const res = fakeRes();

    await handler(req, res, () => {});

    const [candidates] = (res.json as any).mock.calls[0];
    expect(candidates.length).toBeGreaterThan(0);
  });

  it("reuses the front-month chain instead of re-fetching when it's also a qualifying expiration", async () => {
    stubFailingFetch();
    const dateIn = futureDate(38);
    const spy = mockOptionChain([dateIn], callsIn, putsIn);
    mockEarnings(null);

    const handler = getHandler("/options/:symbol/credit-spread-candidates");
    const req = { params: { symbol: "CSCANREUSE" }, query: {} } as unknown as Request;
    const res = fakeRes();

    await handler(req, res, () => {});

    // Exactly one provider call: the front-month fetch. Since dateIn is the same
    // expiration as the front chain, it must be reused rather than fetched again.
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("skips (without throwing) an expiration whose returned chain doesn't match the requested expiry", async () => {
    stubFailingFetch();
    const dateIn = futureDate(38);
    // The known yahoo-fallback gap: Nasdaq is down, and Yahoo only ever returns
    // its front month (40 DTE here), whatever expiry was requested. dateIn is
    // listed as an expiration, so the scan asks for it and gets 40 DTE back.
    vi.spyOn(nasdaqModule, "optionChainSet").mockRejectedValue(new Error("nasdaq down"));
    const yahooFront = futureDate(40);
    const unix = (d: string) => Math.floor(new Date(`${d}T00:00:00Z`).getTime() / 1000);
    vi.spyOn(yahooModule, "options").mockResolvedValue({
      symbol: "CSCANMISMATCH",
      underlyingPrice: 100,
      expirationDates: [unix(dateIn)],
      selectedDate: unix(yahooFront),
      calls: callsIn,
      puts: putsIn,
    });
    mockEarnings(null);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const handler = getHandler("/options/:symbol/credit-spread-candidates");
    const req = { params: { symbol: "CSCANMISMATCH" }, query: {} } as unknown as Request;
    const res = fakeRes();

    await handler(req, res, () => {});

    const [candidates] = (res.json as any).mock.calls[0];
    expect(candidates).toHaveLength(0);
    expect(warnSpy).toHaveBeenCalled();
  });
});

// Pure orchestration over a caller-supplied `scanOne` (issue eodgooch/OpenTerminal#90): keeps these tests
// independent of the nasdaq/tradingview provider mocking the single-ticker describe
// block above needs, since the behavior under test here -- aggregation, per-ticker
// failure isolation, and skip-set filtering -- doesn't depend on what scanOne does
// internally. The real route (tested separately below) passes the real
// scanSymbolForCandidates as scanOne's default. scanUniverse still looks up the
// universe's earnings up front (issue eodgooch/OpenTerminal#127) before calling scanOne, so that
// lookup is stubbed here to keep these tests off the network.
describe("scanUniverse (issue eodgooch/OpenTerminal#90: bulk universe scan orchestration)", () => {
  beforeEach(() => {
    vi.spyOn(tradingviewModule, "earningsCalendar").mockResolvedValue([]);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function candidate(symbol: string, expiration: string, creditToWidthRatio = 0.2): Candidate {
    return {
      symbol,
      side: "call",
      expiration,
      shortStrike: 100,
      longStrike: 110,
      longTargetDelta: 0.13,
      width: 10,
      credit: 10 * creditToWidthRatio,
      creditToWidthRatio,
      shortDelta: 0.18,
      longDelta: 0.13,
    };
  }

  it("aggregates candidates returned across every ticker", async () => {
    const scanOne = vi.fn(async (symbol: string) => [candidate(symbol, "2026-02-15")]);

    const result = await scanUniverse(["AAA", "BBB", "CCC"], new Set(), scanOne);

    expect(result.map((c) => c.symbol).sort()).toEqual(["AAA", "BBB", "CCC"]);
  });

  it("isolates one ticker's thrown error from the rest of the batch instead of failing it", async () => {
    const scanOne = vi.fn(async (symbol: string) => {
      if (symbol === "BAD") throw new Error("provider down");
      return [candidate(symbol, "2026-02-15")];
    });

    const result = await scanUniverse(["AAA", "BAD", "CCC"], new Set(), scanOne);

    expect(result.map((c) => c.symbol).sort()).toEqual(["AAA", "CCC"]);
  });

  it("filters out a candidate whose (symbol, expiration) pair is already held, pair-level not whole-ticker", async () => {
    const scanOne = vi.fn(async (symbol: string) => [
      candidate(symbol, "2026-02-15"),
      candidate(symbol, "2026-03-20"),
    ]);
    const held = new Set(["AAA:2026-02-15"]);

    const result = await scanUniverse(["AAA"], held, scanOne);

    expect(result).toHaveLength(1);
    expect(result[0].expiration).toBe("2026-03-20");
  });

  it("sorts the aggregated candidates by creditToWidthRatio descending", async () => {
    const scanOne = vi.fn(async (symbol: string) => [
      candidate(symbol, "2026-02-15", symbol === "LOW" ? 0.1 : 0.3),
    ]);

    const result = await scanUniverse(["LOW", "HIGH"], new Set(), scanOne);

    expect(result.map((c) => c.symbol)).toEqual(["HIGH", "LOW"]);
  });
});

describe("GET /credit-spread-candidates (bulk universe scan route, issue eodgooch/OpenTerminal#90)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    heldCreditSpreadPairsMock.mockReset().mockReturnValue(new Set());
  });

  it("is gated by requireApiKey as per-route middleware (not applied to the whole router)", () => {
    const layer = (marketRouter as any).stack.find((l: any) => l.route?.path === "/credit-spread-candidates");
    expect(layer).toBeTruthy();
    expect(layer.route.stack).toHaveLength(2);
    expect(layer.route.stack[0].handle).toBe(requireApiKey);
  });

  it("scans the real universe, skips a failing ticker, and excludes a held pair, end to end", async () => {
    // fred.riskFreeRate() is the only real fetch in this flow -- fail it so
    // getOptionChain falls back to its default risk-free rate (same trick the
    // single-ticker describe block above uses via stubFailingFetch()).
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 503 }));
    const dateIn = new Date(Date.now() + 38 * 86_400_000).toISOString().slice(0, 10);
    const row = (strike: number, bid: number, ask: number) => ({
      strike,
      lastPrice: bid,
      bid,
      ask,
      volume: 10,
      openInterest: 300,
      inTheMoney: false,
      delta: null,
      impliedVolatility: 0.5,
    });
    const callsIn = [row(118, 3.95, 4.05), row(122, 0.95, 1.05), row(128, 0.47, 0.53)];
    const putsIn = [row(88, 3.95, 4.05), row(84, 0.95, 1.05), row(82, 0.47, 0.53)];

    vi.spyOn(nasdaqModule, "optionChainSet").mockImplementation(async (symbol: string) => {
      if (symbol === "AAPL") throw new Error("provider outage for this one ticker");
      return {
        symbol,
        underlyingPrice: 100,
        expirationDates: [dateIn],
        defaultDate: dateIn,
        chains: { [dateIn]: { calls: callsIn, puts: putsIn } },
      };
    });
    vi.spyOn(tradingviewModule, "earningsCalendar").mockResolvedValue([
      { symbol: "X", nextEarningsDate: null, lastEarningsDate: null, epsForecast: null },
    ]);
    // MSFT already has an open Credit Spread Position at this exact expiration/side's
    // short+long strikes -- its candidates at dateIn must be filtered out, while a
    // different symbol's candidates at the same date survive.
    heldCreditSpreadPairsMock.mockReturnValue(new Set([`MSFT:${dateIn}`]));

    const layer = (marketRouter as any).stack.find((l: any) => l.route?.path === "/credit-spread-candidates");
    const handler = layer.route.stack[1].handle as (req: Request, res: Response, next: () => void) => unknown;
    const req = { query: {} } as unknown as Request;
    const res = fakeRes();
    // As requireApiKey (stack[0]) would for the first Admin's Web Session or API Token.
    actAs()(req, res, () => {});

    await handler(req, res, () => {});

    expect(res.status).not.toHaveBeenCalled();
    // Only the User's own Credit Spread Positions are skipped (ADR-0021, #61).
    expect(heldCreditSpreadPairsMock).toHaveBeenCalledWith(1);
    const [candidates] = (res.json as any).mock.calls[0] as [Candidate[]];
    expect(candidates.length).toBeGreaterThan(0);
    // AAPL's provider error must not fail the whole scan, nor appear in results.
    expect(candidates.some((c) => c.symbol === "AAPL")).toBe(false);
    // MSFT's held pair is excluded, but other symbols at the same expiration survive.
    expect(candidates.some((c) => c.symbol === "MSFT")).toBe(false);
    expect(candidates.some((c) => c.symbol === "GOOGL")).toBe(true);
  }, 20_000);
});

// Issue eodgooch/OpenTerminal#126: Nasdaq's option-chain request returns every expiry from today to
// +60 days in one response, so a scan must not re-request it per expiry. These
// tests stub `fetch` itself (not nasdaq.optionChainSet) so they count the real
// upstream requests the scan makes.
describe("option-chain fetching (issue eodgooch/OpenTerminal#126: one Nasdaq request per ticker)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  // A front-month expiry outside the 30-45 DTE window plus three inside it:
  // before the fix this cost one front request + one per qualifying expiry.
  const FRONT = futureDate(10);
  const QUALIFYING = [futureDate(32), futureDate(38), futureDate(44)];
  const DATES = [FRONT, ...QUALIFYING];

  // Fixture pricing only: a plain Black-Scholes price (vol 50%, r 4%) so the
  // scan's implied-vol/delta solve lands candidates on realistic strikes.
  function normCdf(x: number): number {
    // Abramowitz-Stegun 7.1.26
    const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2);
    const erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(x * x) / 2);
    return x >= 0 ? (1 + erf) / 2 : (1 - erf) / 2;
  }
  function bsPrice(kind: "call" | "put", strike: number, dte: number): number {
    const [spot, vol, r, t] = [100, 0.5, 0.04, dte / 365];
    const d1 = (Math.log(spot / strike) + (r + (vol * vol) / 2) * t) / (vol * Math.sqrt(t));
    const d2 = d1 - vol * Math.sqrt(t);
    const df = Math.exp(-r * t);
    return kind === "call"
      ? spot * normCdf(d1) - strike * df * normCdf(d2)
      : strike * df * normCdf(-d2) - spot * normCdf(-d1);
  }

  // Raw Nasdaq option-chain rows (strings, as the API sends them). Each expiry
  // index i shifts its strikes by i/4, so every strike identifies its expiry
  // and a wrongly-selected expiry is detectable.
  const DTES = [10, 32, 38, 44];
  function strikesFor(i: number): number[] {
    return Array.from({ length: 41 }, (_, k) => 60 + 2 * k + i / 4);
  }
  function nasdaqRows(): any[] {
    const quote = (p: number) => ({ last: p.toFixed(2), bid: (p * 0.97).toFixed(2), ask: (p * 1.03).toFixed(2) });
    return DATES.flatMap((expiryDate, i) =>
      strikesFor(i).map((strike) => {
        const c = quote(bsPrice("call", strike, DTES[i]));
        const p = quote(bsPrice("put", strike, DTES[i]));
        return {
          expiryDate,
          strike: strike.toFixed(2),
          c_Last: c.last, c_Bid: c.bid, c_Ask: c.ask, c_Volume: "10", c_Openinterest: "300", c_colour: false,
          p_Last: p.last, p_Bid: p.bid, p_Ask: p.ask, p_Volume: "10", p_Openinterest: "300", p_colour: false,
        };
      })
    );
  }

  /** Stubs fetch: Nasdaq option-chain requests get `nasdaqRows()`, everything else (fred, yahoo) fails. */
  function stubFetch() {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("api.nasdaq.com") && url.includes("/option-chain")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: { lastTrade: "LAST TRADE: $100.00 (AS OF ...)", table: { rows: nasdaqRows() } } }),
        };
      }
      return { ok: false, status: 503, json: async () => ({}) };
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(tradingviewModule, "earningsCalendar").mockResolvedValue([
      { symbol: "X", nextEarningsDate: null, lastEarningsDate: null, epsForecast: null },
    ]);
    return {
      nasdaqOptionChainRequests: () =>
        fetchMock.mock.calls.filter(([url]) => url.includes("api.nasdaq.com") && url.includes("/option-chain"))
          .length,
    };
  }

  it("a scan over N tickers makes N Nasdaq option-chain requests", async () => {
    const { nasdaqOptionChainRequests } = stubFetch();
    const tickers = Array.from({ length: 10 }, (_, i) => `ONCE${i}`);

    await scanUniverse(tickers, new Set());

    expect(nasdaqOptionChainRequests()).toBe(tickers.length);
  });

  it("produces candidates at every qualifying expiry, each built from that expiry's own strikes", async () => {
    stubFetch();

    const candidates = await scanSymbolForCandidates("ONCECANDS");

    // Candidates at each of the three qualifying expiries -- and never at the
    // out-of-window front month.
    expect(new Set(candidates.map((c) => c.expiration))).toEqual(new Set(QUALIFYING));
    for (const date of QUALIFYING) {
      const atDate = candidates.filter((c) => c.expiration === date);
      expect(new Set(atDate.map((c) => c.side))).toEqual(new Set(["call", "put"]));
      const strikes = strikesFor(DATES.indexOf(date));
      for (const c of atDate) {
        expect(strikes).toContain(c.shortStrike);
        expect(strikes).toContain(c.longStrike);
      }
    }
    // Ranked by credit-to-width when aggregated by scanUniverse.
    const ranked = await scanUniverse(["ONCECANDS"], new Set());
    const ratios = ranked.map((c) => c.creditToWidthRatio);
    expect(ratios).toEqual([...ratios].sort((a, b) => b - a));
  });

  it("serves the front month and each dated lookup on the option-chain route from one cached request", async () => {
    const { nasdaqOptionChainRequests } = stubFetch();
    const handler = getHandler("/options/:symbol");

    const responses: any[] = [];
    for (const expiry of [undefined, ...QUALIFYING]) {
      const res = fakeRes();
      await handler({ params: { symbol: "ONCEROUTE" }, query: expiry ? { expiry } : {} } as unknown as Request, res, () => {});
      responses.push((res.json as any).mock.calls[0][0]);
    }

    expect(responses.map((r) => r.selectedDate)).toEqual(DATES);
    responses.forEach((r, i) => expect(r.puts.map((p: any) => p.strike)).toEqual(strikesFor(i)));
    expect(nasdaqOptionChainRequests()).toBe(1);
  });

  it("keeps the cached 60-day response for 60s, then fetches it again", async () => {
    const { nasdaqOptionChainRequests } = stubFetch();
    const start = Date.now();
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(start);

    await getOptionChain("ONCETTL");
    nowSpy.mockReturnValue(start + 59_000);
    await getOptionChain("ONCETTL", QUALIFYING[0]);
    expect(nasdaqOptionChainRequests()).toBe(1);

    nowSpy.mockReturnValue(start + 61_000);
    await getOptionChain("ONCETTL", QUALIFYING[0]);
    expect(nasdaqOptionChainRequests()).toBe(2);
  });
});

// Issue eodgooch/OpenTerminal#127: the universe scan looks up earnings for the whole universe in
// chunked TradingView requests up front, instead of one request per ticker.
// These tests stub `fetch` itself (not tradingview.earningsCalendar) so they
// count the real TradingView requests the scan makes.
describe("earnings lookups (issue eodgooch/OpenTerminal#127: batched across the universe scan)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const TRADINGVIEW_HOST = "scanner.tradingview.com";
  const daysFromNow = (days: number) => Math.floor((Date.now() + days * 86_400_000) / 1000);

  /**
   * Stubs fetch: TradingView scanner requests answer with `nextEarnings`'s
   * dates for whichever requested symbols it lists (under their NASDAQ
   * prefix, as TradingView would); everything else fails. `failRequest(n)`
   * makes the n-th TradingView request (1-based) fail with a 503.
   */
  function stubTradingView(nextEarnings: Record<string, number> = {}, failRequest?: (n: number) => boolean) {
    const requestedSymbols: string[][] = [];
    const fetchMock = vi.fn(async (url: string, init?: { body?: string }) => {
      if (!url.includes(TRADINGVIEW_HOST)) return { ok: false, status: 503, json: async () => ({}) };
      const tickers: string[] = JSON.parse(init?.body ?? "{}").symbols?.tickers ?? [];
      const symbols = [...new Set(tickers.map((t) => t.split(":")[1]))];
      requestedSymbols.push(symbols);
      if (failRequest?.(requestedSymbols.length)) return { ok: false, status: 503, json: async () => ({}) };
      const data = symbols
        .filter((s) => s in nextEarnings)
        .map((s) => ({ s: `NASDAQ:${s}`, d: [nextEarnings[s], null, null] }));
      return { ok: true, status: 200, json: async () => ({ data }) };
    });
    vi.stubGlobal("fetch", fetchMock);
    return {
      tradingViewRequests: () => requestedSymbols.length,
      requestedSymbols: () => requestedSymbols.flat(),
    };
  }

  function stubOptionChains() {
    const dateIn = futureDate(38);
    const row = (strike: number, bid: number, ask: number) => ({
      strike, lastPrice: bid, bid, ask, volume: 10, openInterest: 300, inTheMoney: false, delta: null, impliedVolatility: 0.5,
    });
    const calls = [row(118, 3.95, 4.05), row(122, 0.95, 1.05), row(128, 0.47, 0.53)];
    const puts = [row(88, 3.95, 4.05), row(84, 0.95, 1.05), row(82, 0.47, 0.53)];
    vi.spyOn(nasdaqModule, "optionChainSet").mockImplementation(async (symbol: string) => ({
      symbol,
      underlyingPrice: 100,
      expirationDates: [dateIn],
      defaultDate: dateIn,
      chains: { [dateIn]: { calls, puts } },
    }));
  }

  it("a scan of N tickers makes ceil(N/chunk) earnings requests, not N", async () => {
    const { tradingViewRequests } = stubTradingView();
    stubOptionChains();
    const tickers = Array.from({ length: 250 }, (_, i) => `BATCH${i}`);

    await scanUniverse(tickers, new Set());

    expect(tradingViewRequests()).toBe(Math.ceil(250 / 100));
  });

  it("excludes expirations after a ticker's batched upcoming earnings date, and only that ticker's", async () => {
    stubTradingView({ BATCHEARN: daysFromNow(5), BATCHPAST: daysFromNow(-5) });
    stubOptionChains();

    const candidates = await scanUniverse(["BATCHEARN", "BATCHNOEARN", "BATCHPAST"], new Set());

    expect(new Set(candidates.map((c) => c.symbol))).toEqual(new Set(["BATCHNOEARN", "BATCHPAST"]));
  });

  it("skips only a failed chunk's tickers, without failing the scan, and uses a last-known value where one exists", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    // The first chunk's request fails; the second succeeds.
    stubTradingView({}, (n) => n === 1);
    stubOptionChains();
    const tickers = Array.from({ length: 150 }, (_, i) => `CHUNKFAIL${i}`);
    // CHUNKFAIL1 (in the failed chunk) has a last-known earnings value with no
    // upcoming earnings, just as the per-ticker lookup fell back to before.
    cacheModule.staleSet("earnings:CHUNKFAIL1", [
      { symbol: "CHUNKFAIL1", nextEarningsDate: null, lastEarningsDate: null, epsForecast: null },
    ]);

    const candidates = await scanUniverse(tickers, new Set());

    const scanned = new Set(candidates.map((c) => c.symbol));
    expect(scanned).toEqual(new Set(["CHUNKFAIL1", ...tickers.slice(100)]));
  });

  it("populates the per-symbol earnings cache, so a later single-symbol scan makes no earnings request", async () => {
    const { tradingViewRequests } = stubTradingView({ CACHEEARN: daysFromNow(5) });
    stubOptionChains();

    await scanUniverse(["CACHEEARN", "CACHENOEARN"], new Set());
    const before = tradingViewRequests();
    const withEarnings = await scanSymbolForCandidates("CACHEEARN");
    const withoutEarnings = await scanSymbolForCandidates("CACHENOEARN");

    expect(tradingViewRequests()).toBe(before);
    expect(withEarnings).toHaveLength(0);
    expect(withoutEarnings.length).toBeGreaterThan(0);
  });

  it("doesn't re-request earnings for tickers already in the per-symbol cache", async () => {
    const { requestedSymbols } = stubTradingView();
    stubOptionChains();
    await scanSymbolForCandidates("SKIPCACHED");

    await scanUniverse(["SKIPCACHED", "SKIPNEW"], new Set());

    expect(requestedSymbols()).toEqual(["SKIPCACHED", "SKIPNEW"]);
  });
});

describe("GET /credit-spread-candidates/latest (scheduled-scan read route, issue eodgooch/OpenTerminal#91)", () => {
  afterEach(() => {
    // Reset the shared cache entry so these tests don't leak state into each
    // other or into other describe blocks in this file.
    cacheModule.cacheStore(UNIVERSE_SCAN_CACHE_KEY, undefined, 1);
  });

  it("is keyless (not gated by requireApiKey), unlike the live bulk-scan route above", () => {
    const layer = (marketRouter as any).stack.find(
      (l: any) => l.route?.path === "/credit-spread-candidates/latest"
    );
    expect(layer).toBeTruthy();
    expect(layer.route.stack).toHaveLength(1);
    expect(layer.route.stack[0].handle).not.toBe(requireApiKey);
  });

  it("returns an empty 'no scan yet' shape before any scheduled run has written to the cache", async () => {
    const handler = getHandler("/credit-spread-candidates/latest");
    const req = {} as unknown as Request;
    const res = fakeRes();

    await handler(req, res, () => {});

    expect(res.json).toHaveBeenCalledWith({ candidates: [], scannedAt: null, lastError: null });
  });

  it("returns whatever the scheduler last wrote into the shared cache entry", async () => {
    const entry = {
      candidates: [{ symbol: "AAPL" }],
      scannedAt: "2026-12-01T14:35:00.000Z",
      lastError: null,
    };
    cacheModule.cacheStore(UNIVERSE_SCAN_CACHE_KEY, entry, 60_000);

    const handler = getHandler("/credit-spread-candidates/latest");
    const req = {} as unknown as Request;
    const res = fakeRes();

    await handler(req, res, () => {});

    expect(res.json).toHaveBeenCalledWith(entry);
  });
});

describe("GET /crypto/orderbook/:symbol", () => {
  it("rejects a symbol outside the supported crypto whitelist with 400, before touching the network", async () => {
    const handler = getHandler("/crypto/orderbook/:symbol");
    const req = { params: { symbol: "AAA&limit=5000" } } as unknown as Request;
    const res = fakeRes();

    await handler(req, res, () => {});

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: "unsupported crypto symbol" });
  });

  it("accepts a whitelisted symbol (case-insensitive) and proceeds past validation", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ bids: [], asks: [] }) })
    );
    try {
      const handler = getHandler("/crypto/orderbook/:symbol");
      const req = { params: { symbol: "btc" } } as unknown as Request;
      const res = fakeRes();

      await handler(req, res, () => {});

      expect(res.status).not.toHaveBeenCalledWith(400);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("GET /news", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("only invokes symbol-scope sources for a symbol-scoped request", async () => {
    const calledUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        calledUrls.push(String(url));
        if (String(url).includes("company_tickers.json")) {
          // secedgar.ts's ticker->CIK map is cached for the process lifetime once fetched
          // successfully, so whichever test populates it first fixes every symbol later
          // tests in this file can resolve — include ZZZZ3 here for the 502 test below.
          return {
            ok: true,
            json: async () => ({
              0: { cik_str: 320193, ticker: "ZZZZ1", title: "ZZZZ1" },
              1: { cik_str: 3, ticker: "ZZZZ3", title: "ZZZZ3" },
            }),
          };
        }
        if (String(url).includes("browse-edgar")) {
          return {
            ok: true,
            text: async () =>
              `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><entry><title>8-K filing</title><link href="https://www.sec.gov/Archives/edgar/data/320193/x-index.htm" rel="alternate" type="text/html" /><updated>2026-10-16T16:29:07-04:00</updated></entry></feed>`,
          };
        }
        return {
          ok: true,
          text: async () => rssXml([{ title: `Headline for ${url}`, link: "https://example.com/a" }]),
        };
      })
    );

    const handler = getHandler("/news");
    const req = { query: { symbol: "ZZZZ1" } } as unknown as Request;
    const res = fakeRes();

    await handler(req, res, () => {});

    expect(calledUrls).toHaveLength(5);
    expect(calledUrls.some((u) => u.includes("feeds.finance.yahoo.com") && u.includes("ZZZZ1"))).toBe(true);
    expect(calledUrls.some((u) => u.includes("news.google.com") && u.includes("ZZZZ1"))).toBe(true);
    expect(calledUrls.some((u) => u.includes("nasdaq.com") && u.includes("ZZZZ1"))).toBe(true);
    expect(calledUrls.some((u) => u.includes("company_tickers.json"))).toBe(true);
    expect(calledUrls.some((u) => u.includes("browse-edgar") && u.includes("CIK=0000320193"))).toBe(true);
    expect(calledUrls.some((u) => u.toLowerCase().includes("federal"))).toBe(false);
    expect(calledUrls.some((u) => u.includes("federalreserve.gov"))).toBe(false);
    expect(calledUrls.some((u) => u.includes("feeds.content.dowjones.io"))).toBe(false);
    expect(calledUrls.some((u) => u.includes("cnbc.com"))).toBe(false);
    expect(res.json).toHaveBeenCalled();
  });

  it("only invokes global-scope sources for a non-symbol request", async () => {
    const calledUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        calledUrls.push(String(url));
        return {
          ok: true,
          text: async () => rssXml([{ title: `Headline for ${url}`, link: "https://example.com/a" }]),
        };
      })
    );

    const handler = getHandler("/news");
    const req = { query: {} } as unknown as Request;
    const res = fakeRes();

    await handler(req, res, () => {});

    expect(calledUrls).toHaveLength(5);
    expect(calledUrls.every((u) => !u.includes("feeds.finance.yahoo.com"))).toBe(true);
    expect(calledUrls.every((u) => !u.includes("nasdaq.com"))).toBe(true);
    expect(calledUrls.some((u) => u.toLowerCase().includes("stock"))).toBe(true);
    expect(calledUrls.some((u) => u.toLowerCase().includes("federal"))).toBe(true);
    expect(calledUrls.some((u) => u.includes("federalreserve.gov"))).toBe(true);
    expect(calledUrls.some((u) => u.includes("feeds.content.dowjones.io"))).toBe(true);
    expect(calledUrls.some((u) => u.includes("cnbc.com"))).toBe(true);
    expect(res.json).toHaveBeenCalled();
  });

  it("dedupes merged results across sources and caps at 40", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Promise.resolve({
          ok: true,
          text: async () =>
            rssXml(
              Array.from({ length: 45 }, (_, i) => ({
                title: "Duplicate headline",
                link: `https://example.com/${i}`,
                pubDate: new Date(2024, 0, 1 + i).toUTCString(),
              }))
            ),
        })
      )
    );

    const handler = getHandler("/news");
    const req = { query: { symbol: "ZZZZ2" } } as unknown as Request;
    const res = fakeRes();

    await handler(req, res, () => {});

    const payload = (res.json as any).mock.calls[0][0];
    expect(payload).toHaveLength(1);
    expect(payload.length).toBeLessThanOrEqual(40);
  });

  it("fails with 502 when every source rejects", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, status: 503, text: async () => "" }))
    );

    // ZZZZ3 is resolvable (see the ticker map seeded in the first test above), so the
    // SEC EDGAR source actually attempts its filing-feed fetch and fails too, instead
    // of short-circuiting on an unresolvable ticker to an empty, "successful" result —
    // and it's a symbol no earlier test used, so there's no stale cached response to
    // fall back to when every source rejects.
    const handler = getHandler("/news");
    const req = { query: { symbol: "ZZZZ3" } } as unknown as Request;
    const res = fakeRes();

    await handler(req, res, () => {});

    expect(res.status).toHaveBeenCalledWith(502);
  });
});

describe("GET /recap", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("fetches news via the NEWS_SOURCES registry's global scope, not a hardcoded two-call list", async () => {
    // "recap:full" and "news:recap" are fixed, symbol-less cache keys, so bypass the
    // real module-level cache (as the GET /history/:symbol cache-TTL tests above do
    // with cachedSpy) to keep this test isolated from the real one.
    vi.spyOn(cacheModule, "cached").mockImplementation((_key, _ttl, fn) => fn());

    const calledUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        calledUrls.push(String(url));
        return {
          ok: true,
          json: async () => ({ data: [] }),
          text: async () => rssXml([{ title: `Headline for ${url}`, link: "https://example.com/a" }]),
        };
      })
    );

    const handler = getHandler("/recap");
    const req = { query: {} } as unknown as Request;
    const res = fakeRes();

    await handler(req, res, () => {});

    expect(calledUrls.filter((u) => u.includes("news.google.com"))).toHaveLength(2);
    expect(calledUrls.some((u) => u.includes("federalreserve.gov"))).toBe(true);
    expect(calledUrls.some((u) => u.includes("feeds.content.dowjones.io"))).toBe(true);
    expect(calledUrls.some((u) => u.includes("cnbc.com"))).toBe(true);
    expect(calledUrls.every((u) => !u.includes("feeds.finance.yahoo.com"))).toBe(true);
    expect(calledUrls.every((u) => !u.includes("nasdaq.com/feed/rssoutbound"))).toBe(true);
  });
});

// Every quote consumer (watchlist, portfolio, macro, recap, live-price hooks,
// the AI's get_quote tool) funnels through getQuotes. Concurrent requests for
// overlapping symbols must share one upstream fetch per symbol, not one per
// widget/endpoint.
describe("getQuotes in-flight coalescing", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("fetches a symbol requested by two concurrent callers only once", async () => {
    const quoteSpy = vi.spyOn(nasdaqModule, "quote").mockImplementation(async (symbol: string) => {
      await new Promise((r) => setTimeout(r, 20));
      return { symbol, price: 1, pe: 1 } as any;
    });
    const [a, b] = await Promise.all([
      getQuotes(["COALA", "COALSHARED"]),
      getQuotes(["COALSHARED", "COALB"]),
    ]);
    expect(a.map((q) => q.symbol)).toEqual(["COALA", "COALSHARED"]);
    expect(b.map((q) => q.symbol)).toEqual(["COALSHARED", "COALB"]);
    const calls = quoteSpy.mock.calls.map((c) => c[0]);
    expect(calls.filter((s) => s === "COALSHARED")).toHaveLength(1);
    expect(calls.sort()).toEqual(["COALA", "COALB", "COALSHARED"]);
  });

  it("starts a fresh fetch once the earlier in-flight fetch has settled", async () => {
    const quoteSpy = vi.spyOn(nasdaqModule, "quote").mockImplementation(async (symbol: string) => {
      return { symbol, price: 1, pe: 1 } as any;
    });
    await getQuotes(["COALAGAIN"]);
    await new Promise((r) => setTimeout(r, 1_100)); // past QUOTE_TTL
    await getQuotes(["COALAGAIN"]);
    expect(quoteSpy).toHaveBeenCalledTimes(2);
  });
});

// The client QuoteHub batches many widgets' symbols into one /quotes call and
// must map each result back to the symbol it asked for, even when a provider
// reports a different symbol string (e.g. VIX resolves to "^VIX").
describe("GET /quotes?keyed=1", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("keys each quote by the requested symbol and omits unresolved ones", async () => {
    vi.spyOn(nasdaqModule, "quote").mockImplementation(async (symbol: string) => {
      if (symbol === "KEYEDMISSING") throw new Error("no such symbol");
      return { symbol: symbol === "KEYEDALIAS" ? "^KEYEDALIAS" : symbol, price: 2, pe: 1 } as any;
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 503 }));
    const handler = getHandler("/quotes");
    const res = fakeRes();
    await handler(
      { query: { symbols: "KEYEDONE,KEYEDALIAS,KEYEDMISSING", keyed: "1" } } as unknown as Request,
      res,
      () => {}
    );
    const body = (res.json as any).mock.calls[0][0];
    expect(Object.keys(body).sort()).toEqual(["KEYEDALIAS", "KEYEDONE"]);
    expect(body.KEYEDALIAS.symbol).toBe("^KEYEDALIAS");
    vi.unstubAllGlobals();
  });
});

describe("GET /earnings-history/:symbol", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reads daily bars from the price-history service back to the oldest quarter", async () => {
    const day = 86_400;
    const reported = Math.round(Date.UTC(2026, 6, 15) / 1000);
    vi.spyOn(nasdaqModule, "earningsSurprise").mockResolvedValue([
      { fiscalQtrEnd: "Jun 2026", dateReported: reported, eps: 1, consensusForecast: 0.9, surprisePercent: 11 },
    ]);
    const getDailyHistory = vi.spyOn(priceHistory, "getDailyHistory").mockResolvedValue([
      { time: reported, open: 100, high: 100, low: 100, close: 100, volume: 0 },
      { time: reported + day, open: 110, high: 110, low: 110, close: 110, volume: 0 },
    ]);
    const handler = getHandler("/earnings-history/:symbol");
    const res = fakeRes();

    await handler({ params: { symbol: "earnsvc" } } as unknown as Request, res, () => {});

    expect(getDailyHistory).toHaveBeenCalledWith("EARNSVC", reported - 3 * day);
    expect(res.json).toHaveBeenCalledWith([expect.objectContaining({ dayAfterChangePercent: 10 })]);
  });
});

// Issue eodgooch/OpenTerminal#163: earnings history reads its daily bars from the shared Price Bar
// store through the price-history service.
describe("earningsHistory with the Price Bar store", () => {
  const DAY = 86_400;
  const NOW = new Date("2026-12-03T21:00:00Z");
  const utc = (date: string) => Date.parse(`${date}T00:00:00Z`) / 1000;

  /** Weekday bars with varying closes, from `from` through `to`. */
  function fixtureSeries(from: string, to: string): Candle[] {
    const out: Candle[] = [];
    let i = 0;
    for (let t = utc(from); t <= utc(to); t += DAY) {
      const wd = new Date(t * 1000).getUTCDay();
      if (wd === 0 || wd === 6) continue;
      const close = 100 + ((i * 37) % 23) - i * 0.05;
      i++;
      out.push({ time: t, open: close, high: close + 1, low: close - 1, close, volume: 1000 });
    }
    return out;
  }
  const FIXTURE = fixtureSeries("2025-10-01", "2026-12-03");
  // Four quarters inside the 1Y window, plus one reported just before it starts.
  const REPORTED = ["2025-12-04", "2026-01-29", "2026-04-30", "2026-07-30", "2026-10-29"];

  /** Equity sources where Nasdaq serves FIXTURE by range and the rest fail
   * (or all fail); `calls` counts every upstream price-history call. */
  function countingSources(up = true) {
    const calls: string[] = [];
    const fail = async () => {
      throw new Error("down");
    };
    const count =
      (name: string, src: (symbol: string, request: any) => Promise<Candle[]>) =>
      (symbol: string, request: any) => {
        calls.push(name);
        return src(symbol, request);
      };
    const nasdaqSource = async (_s: string, r: any) =>
      isDailyRange(r) ? FIXTURE.filter((c) => c.time >= r.dailyFrom) : FIXTURE;
    const sources: PriceHistorySources = {
      nasdaq: count("nasdaq", up ? nasdaqSource : fail),
      yahoo: count("yahoo", fail),
      stooq: count("stooq", fail),
      finnhub: count("finnhub", fail),
      binance: count("binance", fail),
      vix: count("vix", fail),
      appendTodaysBar: async (_s, candles) => candles,
    };
    return { sources, calls };
  }

  let store: PriceBarStore;
  beforeEach(() => {
    store = openPriceBarStore(":memory:");
    vi.spyOn(nasdaqModule, "earningsSurprise").mockResolvedValue(
      REPORTED.map((d) => ({ fiscalQtrEnd: d, dateReported: utc(d), eps: 1, consensusForecast: 1, surprisePercent: 0 }))
    );
  });
  afterEach(() => {
    store.close();
    vi.restoreAllMocks();
  });

  const service = (sources: PriceHistorySources, now: () => Date = () => NOW) =>
    createPriceHistoryService(sources, { store, now });
  const moves = (rows: Array<{ dayAfterChangePercent: number | null }>) => rows.map((r) => r.dayAfterChangePercent);
  const closeOn = (date: string) => FIXTURE.find((c) => c.time === utc(date))!.close;

  it("keeps the next-day moves the 1Y-window implementation gave, and measures the oldest quarter from its own report", async () => {
    const { sources } = countingSources();

    const rows = await earningsHistory("EARNFIXTURE", service(sources));

    // Captured from the implementation before eodgooch/OpenTerminal#163 (1Y window) for the four
    // quarters inside the window.
    expect(moves(rows).slice(1)).toEqual([
      -8.391284191006026, 14.746300211416493, -8.672735984666984, 15.312843029637765,
    ]);
    // The 1Y window started after 2025-12-04's report, so that quarter used
    // to get the window's first two days (-8.477751756440279); it now gets
    // the close three days before the report to the next close, like the rest.
    expect(rows[0].dayAfterChangePercent).toBeCloseTo(
      ((closeOn("2025-12-02") - closeOn("2025-12-01")) / closeOn("2025-12-01")) * 100,
      10
    );
  });

  it("makes no upstream price-history call when the symbol's daily bars are stored", async () => {
    const { sources, calls } = countingSources();
    const svc = service(sources);
    await svc.getHistory("EARNSTORED", "1Y"); // the chart loads first
    calls.length = 0;

    const rows = await earningsHistory("EARNSTORED", svc);

    expect(calls).toEqual([]);
    expect(moves(rows).every((m) => typeof m === "number")).toBe(true);
  });

  it("fills the store when nothing is stored, so a chart opened afterwards is a cache hit", async () => {
    const { sources, calls } = countingSources();
    const svc = service(sources);

    await earningsHistory("EARNFILL", svc);
    expect(calls).toEqual(["nasdaq"]);
    expect(store.latestBarTime("EARNFILL", "1d")).toBe(utc("2026-12-03"));
    calls.length = 0;

    const oneYear = await svc.getHistory("EARNFILL", "1Y");
    const sixMonths = await svc.getHistory("EARNFILL", "6M");

    expect(calls).toEqual([]);
    expect(oneYear.length).toBeGreaterThan(sixMonths.length);
    expect(sixMonths.length).toBeGreaterThan(100);
  });

  it("serves stored bars when every provider fails", async () => {
    const { sources: upSources } = countingSources();
    await service(upSources).getHistory("EARNDOWN", "1Y");
    const { sources: downSources, calls } = countingSources(false);
    const later = new Date(NOW.getTime() + 3_600_000); // the stored series is stale by now
    vi.spyOn(console, "warn").mockImplementation(() => {});

    const rows = await earningsHistory("EARNDOWN", service(downSources, () => later));

    expect(calls).toContain("nasdaq"); // a refresh was tried
    expect(moves(rows).slice(1)).toEqual([
      -8.391284191006026, 14.746300211416493, -8.672735984666984, 15.312843029637765,
    ]);
  });
});

// Plugin API 1.2.0 (ADR-0011, eodgooch/OpenTerminal#193): a switched-on plugin's Market Data Source is asked for
// quotes before the built-in sources, which take over for whatever it doesn't serve.
describe("getQuotes with a plugin's Market Data Source", () => {
  // The registry is the server's shared one; each test's source is switched off afterwards.
  const switches: Array<{ on: boolean }> = [];
  function pluginSource(pluginId: string, quotes: (symbols: readonly string[]) => Promise<unknown[]>) {
    const state = { on: true };
    switches.push(state);
    const spy = vi.fn(quotes);
    marketDataSourceRegistry.register({
      pluginId,
      enabled: () => state.on,
      source: { quotes: spy as never, optionChains: async () => null },
    });
    return { spy, state };
  }
  function nasdaqServesEverything() {
    return vi
      .spyOn(nasdaqModule, "quote")
      .mockImplementation(async (symbol: string) => ({ symbol, price: 2, pe: 1, source: "nasdaq" }) as any);
  }
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 503 }));
  });
  afterEach(() => {
    for (const s of switches.splice(0)) s.on = false;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("serves a quote from the plugin first, without asking the built-ins, and records its health", async () => {
    const nasdaq = nasdaqServesEverything();
    const { spy } = pluginSource("first", async (symbols) => symbols.map((symbol) => ({ symbol, price: 101.5, currency: "USD" })));
    const [q] = await getQuotes(["MDSFIRST"]);
    expect(spy).toHaveBeenCalledWith(["MDSFIRST"]);
    expect(q).toMatchObject({ symbol: "MDSFIRST", price: 101.5, currency: "USD", bid: null, pe: null, source: "plugin:first" });
    expect(nasdaq).not.toHaveBeenCalled();
    expect(allStats().find((s) => s.name === "plugin:first")).toMatchObject({ ok: 1, failed: 0 });
  });

  it("falls through to the built-ins for a symbol the plugin leaves out or answers without a price", async () => {
    const nasdaq = nasdaqServesEverything();
    pluginSource("partial", async () => [
      { symbol: "MDSSERVED", price: 5 },
      { symbol: "MDSNOPRICE", price: null },
      { symbol: "MDSNOTASKED", price: 9 },
    ]);
    const quotes = await getQuotes(["MDSSERVED", "MDSNOPRICE", "MDSLEFTOUT"]);
    expect(quotes.map((q) => [q.symbol, q.source])).toEqual([
      ["MDSSERVED", "plugin:partial"],
      ["MDSNOPRICE", "nasdaq"],
      ["MDSLEFTOUT", "nasdaq"],
    ]);
    expect(nasdaq.mock.calls.map((c) => c[0]).sort()).toEqual(["MDSLEFTOUT", "MDSNOPRICE"]);
  });

  it("falls through to the built-ins when the plugin throws, recording the failure in its health stats", async () => {
    nasdaqServesEverything();
    pluginSource("broken", async () => {
      throw new Error("stream down");
    });
    const [q] = await getQuotes(["MDSTHROWS"]);
    expect(q).toMatchObject({ symbol: "MDSTHROWS", source: "nasdaq" });
    expect(allStats().find((s) => s.name === "plugin:broken")).toMatchObject({ failed: 1, lastError: "stream down" });
  });

  it("asks the next plugin, in registration order, for what the first one didn't serve", async () => {
    const nasdaq = nasdaqServesEverything();
    pluginSource("one", async () => [{ symbol: "MDSONE", price: 1 }]);
    const two = pluginSource("two", async (symbols) => symbols.map((symbol) => ({ symbol, price: 2 })));
    const quotes = await getQuotes(["MDSONE", "MDSTWO"]);
    expect(quotes.map((q) => q.source)).toEqual(["plugin:one", "plugin:two"]);
    expect(two.spy).toHaveBeenCalledWith(["MDSTWO"]);
    expect(nasdaq).not.toHaveBeenCalled();
  });

  it("never asks a switched-off plugin's source, and asks it again once switched back on", async () => {
    nasdaqServesEverything();
    const { spy, state } = pluginSource("toggled", async (symbols) => symbols.map((symbol) => ({ symbol, price: 3 })));
    state.on = false;
    expect((await getQuotes(["MDSOFF"]))[0].source).toBe("nasdaq");
    expect(spy).not.toHaveBeenCalled();
    state.on = true;
    expect((await getQuotes(["MDSON"]))[0].source).toBe("plugin:toggled");
  });
});

describe("quotesFromSources", () => {
  it("gives up on a source that takes too long, and counts it as a failure", async () => {
    const slow = { name: "plugin:slowtest", quotes: () => new Promise<never>(() => {}) };
    const out = await quotesFromSources([slow], ["MDSSLOW"], { timeoutMs: 10 });
    expect(out.size).toBe(0);
    expect(allStats().find((s) => s.name === "plugin:slowtest")).toMatchObject({
      failed: 1,
      lastError: expect.stringMatching(/timed out/),
    });
  });
});

// Plugin API 1.2.0 (ADR-0011, eodgooch/OpenTerminal#194): a switched-on plugin's Market Data Source is asked for
// an option chain before the built-in sources, which take over when it doesn't serve one.
// Bulk features (the credit-spread universe scan) never ask it.
describe("getOptionChain with a plugin's Market Data Source", () => {
  const switches: Array<{ on: boolean }> = [];
  function pluginChains(pluginId: string, optionChains: (req: { symbol: string; expiry?: string }) => Promise<unknown>) {
    const state = { on: true };
    switches.push(state);
    const spy = vi.fn(optionChains);
    marketDataSourceRegistry.register({ pluginId, enabled: () => state.on, source: { optionChains: spy as never } });
    return { spy, state };
  }
  const expiry = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10);
  const later = new Date(Date.now() + 70 * 86_400_000).toISOString().slice(0, 10);
  const builtInRow = { strike: 100, lastPrice: 5, bid: 4.9, ask: 5.1, volume: 1, openInterest: 1, inTheMoney: false, delta: null };
  function nasdaqServes() {
    return vi.spyOn(nasdaqModule, "optionChainSet").mockImplementation(async (symbol: string) => ({
      symbol,
      underlyingPrice: 100,
      expirationDates: [expiry],
      defaultDate: expiry,
      chains: { [expiry]: { calls: [builtInRow], puts: [builtInRow] } },
    }));
  }
  const greekChain = (symbol: string, expiration = expiry) => ({
    symbol,
    underlyingPrice: 101,
    expirationDates: [expiration, later],
    expiration,
    calls: [{ strike: 100, bid: 5, ask: 5.2, delta: 0.55, gamma: 0.04, theta: -0.06, vega: 0.12, impliedVolatility: 0.31 }],
    puts: [{ strike: 100, bid: 4, ask: 4.2 }, { strike: Number.NaN, bid: 1 }],
  });
  const stats = (id: string) => allStats().find((s) => s.name === `plugin:${id}`);
  beforeEach(() => {
    // FRED (the risk-free rate) and every other real upstream fail.
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 503 }));
  });
  afterEach(() => {
    for (const s of switches.splice(0)) s.on = false;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("serves the plugin's chain first, keeping its greeks, and works out a missing delta", async () => {
    const nasdaq = nasdaqServes();
    const { spy } = pluginChains("chainsfirst", async (req) => greekChain(req.symbol));

    const chain = await getOptionChain("OCFIRST");

    expect(spy).toHaveBeenCalledWith({ symbol: "OCFIRST" });
    expect(nasdaq).not.toHaveBeenCalled();
    expect(chain).toMatchObject({ symbol: "OCFIRST", underlyingPrice: 101, selectedDate: expiry, expirationDates: [expiry, later] });
    expect(chain.calls).toEqual([
      expect.objectContaining({ strike: 100, delta: 0.55, gamma: 0.04, theta: -0.06, vega: 0.12, impliedVolatility: 0.31 }),
    ]);
    // The put came without greeks; the contract without a finite strike is dropped.
    expect(chain.puts).toHaveLength(1);
    expect(chain.puts[0]).toMatchObject({ strike: 100, gamma: null, vega: null });
    expect(chain.puts[0].delta).toBeLessThan(0);
    expect(stats("chainsfirst")).toMatchObject({ ok: 1, failed: 0 });
  });

  it("passes the expiration asked for, and reuses the chain it served for that expiration", async () => {
    nasdaqServes();
    const { spy } = pluginChains("chainsdated", async (req) => greekChain(req.symbol, req.expiry));
    expect((await getOptionChain("OCDATED", later)).selectedDate).toBe(later);
    expect((await getOptionChain("OCDATED", later)).selectedDate).toBe(later);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith({ symbol: "OCDATED", expiry: later });
  });

  it("falls back to the built-in sources when the plugin throws, recording the failure", async () => {
    const nasdaq = nasdaqServes();
    pluginChains("chainsbroken", async () => {
      throw new Error("chain feed down");
    });
    const chain = await getOptionChain("OCBROKEN");
    expect(nasdaq).toHaveBeenCalledWith("OCBROKEN");
    expect(chain.calls[0]).toMatchObject({ strike: 100, bid: 4.9 });
    expect(stats("chainsbroken")).toMatchObject({ failed: 1, lastError: "chain feed down" });
  });

  it("works out in-the-money from the strike when the plugin leaves it out", async () => {
    nasdaqServes();
    pluginChains("chainsitm", async (req) => greekChain(req.symbol)); // underlying 101, strike 100
    const chain = await getOptionChain("OCITM");
    expect(chain.calls[0].inTheMoney).toBe(true);
    expect(chain.puts[0].inTheMoney).toBe(false);
  });

  it("serves a later plugin's cached chain without waiting on an earlier one that fails", async () => {
    nasdaqServes();
    const flaky = { fail: false };
    const first = pluginChains("chainsflaky", async (req) => {
      if (flaky.fail) throw new Error("down");
      return null;
    });
    const second = pluginChains("chainscached", async (req) => greekChain(req.symbol));
    expect((await getOptionChain("OCCACHED")).underlyingPrice).toBe(101);
    flaky.fail = true;
    expect((await getOptionChain("OCCACHED")).underlyingPrice).toBe(101);
    expect(first.spy).toHaveBeenCalledTimes(1);
    expect(second.spy).toHaveBeenCalledTimes(1);
  });

  it("falls back when the plugin has no chain for the symbol, or not for the expiration asked for", async () => {
    const nasdaq = nasdaqServes();
    pluginChains("chainsnone", async () => null);
    pluginChains("chainswrongdate", async (req) => greekChain(req.symbol, later));
    expect((await getOptionChain("OCNONE", expiry)).calls[0]).toMatchObject({ bid: 4.9 });
    expect(nasdaq).toHaveBeenCalledTimes(1);
  });

  it("never asks a switched-off plugin", async () => {
    const nasdaq = nasdaqServes();
    const { spy, state } = pluginChains("chainsoff", async (req) => greekChain(req.symbol));
    state.on = false;
    await getOptionChain("OCOFF");
    expect(spy).not.toHaveBeenCalled();
    expect(nasdaq).toHaveBeenCalled();
  });

  it("is never asked by the bulk universe scan", async () => {
    nasdaqServes();
    vi.spyOn(tradingviewModule, "earningsCalendar").mockResolvedValue([]);
    const { spy } = pluginChains("chainsbulk", async (req) => greekChain(req.symbol));
    await scanUniverse(["OCBULK"], new Set());
    expect(spy).not.toHaveBeenCalled();
    // A single-symbol scan does ask it.
    await scanSymbolForCandidates("OCSINGLE");
    expect(spy).toHaveBeenCalledWith({ symbol: "OCSINGLE" });
  });

  it("is never asked, for any kind, by the screener or heatmap: the market scan behind them and the movers stays built-in", async () => {
    const asked = vi.fn(async () => []);
    const state = { on: true };
    switches.push(state);
    marketDataSourceRegistry.register({
      pluginId: "bulkall",
      enabled: () => state.on,
      source: { quotes: asked, priceBars: asked, optionChains: asked as never },
    });
    cacheModule.cacheDeletePrefix("marketscan:");
    const row = { symbol: "BULKROW", name: "Bulk", price: 1, changePercent: 1, volume: 1, marketCap: 1, sector: "Tech" };
    vi.spyOn(tradingviewModule, "marketScan").mockResolvedValue([row] as never);
    for (const path of ["/screener", "/heatmap"]) {
      const res = fakeRes();
      await getHandler(path)({ query: {} } as unknown as Request, res, () => {});
      expect((res.json as any).mock.calls[0][0]).toEqual([expect.objectContaining({ symbol: "BULKROW" })]);
    }
    expect(asked).not.toHaveBeenCalled();
  });
});

describe("Spread Charts (#210)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("GET /spread normalizes an expression, and says a plain symbol is one", async () => {
    const handler = getHandler("/spread");
    const res = fakeRes();
    await handler({ query: { expression: "2*aapl-goog" } } as unknown as Request, res, () => {});
    expect(res.json).toHaveBeenCalledWith({ symbol: "2 * AAPL - GOOG", spread: { expression: "2 * AAPL - GOOG", symbols: ["AAPL", "GOOG"] } });
    const plain = fakeRes();
    await handler({ query: { expression: "brk-b" } } as unknown as Request, plain, () => {});
    expect(plain.json).toHaveBeenCalledWith({ symbol: "BRK-B", spread: null });
  });

  it("GET /spread answers 400 with why for an expression it can't read", async () => {
    const res = fakeRes();
    await getHandler("/spread")({ query: { expression: "AAPL +" } } as unknown as Request, res, () => {});
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: "The expression ends too soon.", code: "bad_spread" });
  });

  it("GET /history answers 400 for an expression it can't read", async () => {
    const res = fakeRes();
    await getHandler("/history/:symbol")({ params: { symbol: "AAPL + * SPY" }, query: { range: "6M" } } as unknown as Request, res, () => {});
    expect(res.status).toHaveBeenCalledWith(400);
    const before = fakeRes();
    await getHandler("/history/:symbol")(
      { params: { symbol: "AAPL + * SPY" }, query: { range: "6M", before: "100" } } as unknown as Request,
      before,
      () => {}
    );
    expect(before.status).toHaveBeenCalledWith(400);
  });

  it("GET /history answers 404 for a Spread whose symbols share no bar times", async () => {
    vi.spyOn(priceHistory, "getHistoryWithFreshness").mockResolvedValue({ candles: [], asOf: 0, stale: false });
    const res = fakeRes();
    await getHandler("/history/:symbol")({ params: { symbol: "SPRA / SPRB" }, query: { range: "6M" } } as unknown as Request, res, () => {});
    expect(res.status).toHaveBeenCalledWith(404);
  });

  it("quotes a Spread from its symbols' prices, and not while one has none", async () => {
    vi.spyOn(nasdaqModule, "quote").mockImplementation(async (symbol: string) => {
      if (symbol === "SPRQMISSING") throw new Error("no such symbol");
      const price = symbol === "SPRQA" ? 30 : 10;
      return { symbol, price, previousClose: price - 2, pe: 1, time: 100 } as any;
    });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 503 }));
    const handler = getHandler("/quotes");
    const res = fakeRes();
    await handler(
      { query: { symbols: "SPRQA / SPRQB,SPRQA,SPRQA - SPRQMISSING", keyed: "1" } } as unknown as Request,
      res,
      () => {}
    );
    const body = (res.json as any).mock.calls[0][0];
    expect(Object.keys(body).sort()).toEqual(["SPRQA", "SPRQA / SPRQB"]);
    expect(body["SPRQA / SPRQB"]).toMatchObject({ symbol: "SPRQA / SPRQB", price: 3, previousClose: 3.5, change: -0.5, source: "spread" });
    const bracketed = fakeRes();
    await handler({ query: { symbols: "(SPRQA)", keyed: "1" } } as unknown as Request, bracketed, () => {});
    expect((bracketed.json as any).mock.calls[0][0]["(SPRQA)"]).toMatchObject({ symbol: "SPRQA", price: 30 });
  });
});
