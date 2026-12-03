import { afterEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";
import {
  marketRouter,
  missingTodaysBar,
  marketLikelyOpenedToday,
  appendTodaysBar,
  scanUniverse,
  getQuotes,
  type Candidate,
} from "./market.js";
import * as cacheModule from "../cache.js";
import * as nasdaqModule from "../providers/nasdaq.js";
import * as tradingviewModule from "../providers/tradingview.js";
import { requireApiKey } from "../auth.js";
import { UNIVERSE_SCAN_CACHE_KEY } from "../universeScanCache.js";

// issue #90's bulk scan calls into routes/portfolio.js's heldCreditSpreadPairs, which
// queries the real sqlite db -- mocked here so the market.test.ts route-level tests
// below never touch a db, matching marketTools.test.ts's existing vi.mock pattern for
// cross-route-file reuse (see that file's own comment on why: it isolates this file's
// tests to the one seam they actually exercise).
const { heldCreditSpreadPairsMock } = vi.hoisted(() => ({
  heldCreditSpreadPairsMock: vi.fn(() => new Set<string>()),
}));
vi.mock("./portfolio.js", () => ({ heldCreditSpreadPairs: heldCreditSpreadPairsMock }));

function fakeRes(): Response {
  return {
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  } as unknown as Response;
}

function getHandler(path: string) {
  const layer = (marketRouter as any).stack.find((l: any) => l.route?.path === path);
  if (!layer) throw new Error(`no route registered for ${path}`);
  return layer.route.stack[0].handle as (req: Request, res: Response, next: () => void) => unknown;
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
});

describe("appendTodaysBar", () => {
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

  it("falls back to Nasdaq's daily-only data when Yahoo fails outright for an intraday range", async () => {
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

    expect(res.json).toHaveBeenCalledWith([expect.objectContaining({ close: 1.5, volume: 100 })]);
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
    // Daily/weekly/monthly TTL is unchanged from its pre-#9 value.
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

  function futureDate(days: number): string {
    return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
  }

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

  // Builds an optionChain mock that always returns `calls`/`puts` for
  // whichever expiry is requested, with `expirationDates` fixed to `dates` --
  // mirroring real nasdaq.optionChain's "one call = one expiration, but the
  // full dates list always comes back" behavior (see providers/nasdaq.ts).
  function mockOptionChain(dates: string[], calls: any[], puts: any[], selectedDateOverride?: string) {
    return vi.spyOn(nasdaqModule, "optionChain").mockImplementation(async (symbol: string, expiry?: string) => {
      const selected = selectedDateOverride ?? (expiry ?? dates[0]);
      return {
        symbol,
        underlyingPrice: 100,
        expirationDates: dates,
        selectedDate: selected,
        calls,
        puts,
      } as any;
    });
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
    const spy = mockOptionChain([dateIn, dateOut], callsIn, putsIn);
    mockEarnings(null);

    const handler = getHandler("/options/:symbol/credit-spread-candidates");
    const req = { params: { symbol: "CSCANDTE" }, query: {} } as unknown as Request;
    const res = fakeRes();

    await handler(req, res, () => {});

    // dateOut must never be requested from the provider at all. dateIn happens to
    // be the mocked front-month expiration here, so it's served from the same
    // front-chain fetch rather than a second request for that exact date (see the
    // front-chain-reuse optimization in the route) -- assert on the response
    // content instead of the exact provider call args for dateIn.
    const requestedExpiries = spy.mock.calls.map((c) => c[1]);
    expect(requestedExpiries).not.toContain(dateOut);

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
    // selectedDateOverride simulates the known yahoo-fallback gap: whatever
    // expiry is requested, the chain comes back labeled with a different date.
    mockOptionChain([dateIn], callsIn, putsIn, futureDate(40));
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

// Pure orchestration over a caller-supplied `scanOne` (issue #90): keeps these tests
// independent of the nasdaq/tradingview provider mocking the single-ticker describe
// block above needs, since the behavior under test here -- aggregation, per-ticker
// failure isolation, and skip-set filtering -- doesn't depend on what scanOne does
// internally. The real route (tested separately below) passes the real
// scanSymbolForCandidates as scanOne's default.
describe("scanUniverse (issue #90: bulk universe scan orchestration)", () => {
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

describe("GET /credit-spread-candidates (bulk universe scan route, issue #90)", () => {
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

    vi.spyOn(nasdaqModule, "optionChain").mockImplementation(async (symbol: string, expiry?: string) => {
      if (symbol === "AAPL") throw new Error("provider outage for this one ticker");
      return {
        symbol,
        underlyingPrice: 100,
        expirationDates: [dateIn],
        selectedDate: expiry ?? dateIn,
        calls: callsIn,
        puts: putsIn,
      } as any;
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

    await handler(req, res, () => {});

    expect(res.status).not.toHaveBeenCalled();
    const [candidates] = (res.json as any).mock.calls[0] as [Candidate[]];
    expect(candidates.length).toBeGreaterThan(0);
    // AAPL's provider error must not fail the whole scan, nor appear in results.
    expect(candidates.some((c) => c.symbol === "AAPL")).toBe(false);
    // MSFT's held pair is excluded, but other symbols at the same expiration survive.
    expect(candidates.some((c) => c.symbol === "MSFT")).toBe(false);
    expect(candidates.some((c) => c.symbol === "GOOGL")).toBe(true);
  }, 20_000);
});

describe("GET /credit-spread-candidates/latest (scheduled-scan read route, issue #91)", () => {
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
