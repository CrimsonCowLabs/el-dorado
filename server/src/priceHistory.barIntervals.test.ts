import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cacheDeletePrefix } from "./cache.js";
import { openPriceBarStore, type PriceBarStore, type PriceBar } from "./priceBarStore.js";
import {
  aggregateBars,
  baseWindow,
  createPriceHistoryService,
  intradayRetentionStart,
  isChartWindow,
  isIntradayRange,
  NoIntervalBarsError,
  ONE_MINUTE_KEEP_DAYS,
  periodStart,
  windowAt,
  type Candle,
  type EquityCandleSource,
  type PriceHistorySources,
} from "./priceHistory.js";
import type { PriceBarSource } from "./plugins/marketDataSources.js";
import type { MarketDataBarsRequest } from "@crimsoncowlabs/el-dorado-plugin-api";
import { etClock } from "@crimsoncowlabs/el-dorado-market-calendar";

// The Bar Intervals 1m, 30m and 4h (#159). Each test uses its own symbol: the service caches
// per symbol and window in the process-wide cache.

const MIN = 60;
const HOUR = 3600;
const DAY = 86_400;
const NOW = new Date("2026-12-03T15:00:00Z"); // a Thursday, 10:00 ET
const NOW_S = NOW.getTime() / 1000;
const at = (iso: string) => Date.parse(iso) / 1000;
const isoDay = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);
const HOLIDAYS = ["2026-11-26"]; // Thanksgiving

const failing = (name: string) =>
  vi.fn(async (_symbol: string, _request: unknown): Promise<Candle[]> => Promise.reject(new Error(`${name} down`)));

function sources(overrides: Partial<PriceHistorySources> = {}): PriceHistorySources {
  return {
    nasdaq: failing("nasdaq"),
    yahoo: failing("yahoo"),
    stooq: failing("stooq"),
    finnhub: vi.fn(async () => Promise.reject(new Error("FINNHUB_API_KEY not set"))),
    binance: failing("binance"),
    vix: failing("vix"),
    appendTodaysBar: vi.fn(async (_s: string, candles: Candle[]) => candles),
    ...overrides,
  };
}

/** A bar whose prices tell it apart: open at `p`, high `p + 2`, low `p - 2`, close `p + 1`. */
const priced = (time: number, p: number, volume = 10): PriceBar => ({ time, open: p, high: p + 2, low: p - 2, close: p + 1, volume });

/** Weekday bars every `step` seconds from `fromDay` up to `until` (exclusive), between `fromHour`
 * and `toHour` UTC (December's core is 14:30-21:00 UTC), each priced by its time. */
function session(step: number, fromDay: string, until: number, fromHour = 14.5, toHour = 21): Candle[] {
  const out: Candle[] = [];
  for (let day = at(`${fromDay}T00:00:00Z`); day < until; day += DAY) {
    const wd = new Date(day * 1000).getUTCDay();
    if (wd === 0 || wd === 6 || HOLIDAYS.includes(isoDay(day))) continue;
    for (let t = day + fromHour * HOUR; t < day + toHour * HOUR && t < until; t += step) out.push(priced(t, t));
  }
  return out;
}

/** An intraday source that honours range requests at any interval, serving the bars that exist by now. */
const intradaySource =
  (steps: Partial<Record<string, number>> = { "1m": MIN, "5m": 5 * MIN, "1h": HOUR }, fromHour = 14.5, toHour = 21): EquityCandleSource =>
  async (_symbol, req) => {
    if (!isIntradayRange(req)) throw new Error("expected an intraday range");
    const step = steps[req.interval];
    if (step === undefined) throw new Error(`no ${req.interval} bars here`);
    return session(step, "2026-10-01", NOW_S, fromHour, toHour).filter((c) => c.time >= req.from && c.time < (req.to ?? Infinity));
  };

describe("windowAt: a Chart Window at a Bar Interval (#159)", () => {
  it("is the window itself at its own interval or none", () => {
    expect(windowAt("1D")).toBe("1D");
    expect(windowAt("1D", "5m")).toBe("1D");
    expect(windowAt("6M", "1d")).toBe("6M");
  });

  it("names 1m on 1D, 30m on 5D and 4h on 1M", () => {
    expect(windowAt("1D", "1m")).toBe("1D@1m");
    expect(windowAt("5D", "30m")).toBe("5D@30m");
    expect(windowAt("1M", "4h")).toBe("1M@4h");
    expect(baseWindow("1M@4h")).toBe("1M");
    expect(["1D@1m", "5D@30m", "1M@4h"].every(isChartWindow)).toBe(true);
  });

  it("refuses any other pair, and a window it doesn't know", () => {
    expect(windowAt("1M", "1m")).toBeNull();
    expect(windowAt("6M", "4h")).toBeNull();
    expect(windowAt("1D", "2h")).toBeNull();
    expect(windowAt("2D", "1m")).toBeNull();
  });
});

describe("aggregateBars: 30m and 4h (#159)", () => {
  it("builds 30m bars from 5m ones on the clock's half hours", () => {
    const fives = session(5 * MIN, "2026-12-03", at("2026-12-03T15:30:00Z"));
    const thirties = aggregateBars(fives, "30m");

    expect(thirties.map((b) => b.time)).toEqual([at("2026-12-03T14:30:00Z"), at("2026-12-03T15:00:00Z")]);
    const first = fives.slice(0, 6);
    expect(thirties[0]).toEqual({
      time: first[0].time,
      open: first[0].open,
      high: Math.max(...first.map((b) => b.high)),
      low: Math.min(...first.map((b) => b.low)),
      close: first[5].close,
      volume: 60,
    });
  });

  it("builds a regular-hours day's 4h bars from its 1h bars, starting at 09:30 and 13:30 ET", () => {
    // Yahoo's 1h bars, on the half hour from 09:30 ET (14:30 UTC in December) to 15:30.
    const hours = [9.5, 10.5, 11.5, 12.5, 13.5, 14.5, 15.5].map((h, i) => priced(at("2026-12-03T00:00:00Z") + (h + 5) * HOUR, 100 + i, 10 + i));

    const fours = aggregateBars(hours, "4h");

    expect(fours).toEqual([
      // 09:30-13:30: the first four hours.
      { time: at("2026-12-03T14:30:00Z"), open: 100, high: 105, low: 98, close: 104, volume: 10 + 11 + 12 + 13 },
      // 13:30-16:00: the last three, a short bar.
      { time: at("2026-12-03T18:30:00Z"), open: 104, high: 108, low: 102, close: 107, volume: 14 + 15 + 16 },
    ]);
  });

  it("starts extended sessions' 4h bars at each session's open, so a session's last one can be short", () => {
    const day = at("2026-12-03T00:00:00Z");
    // 04:00 ET is 09:00 UTC; early runs to 09:30 ET, late from 16:00 ET (21:00 UTC) to 20:00.
    const et = (h: number) => periodStart(day + (h + 5) * HOUR, "4h");
    expect([4, 5, 7.5].map(et)).toEqual([day + 9 * HOUR, day + 9 * HOUR, day + 9 * HOUR]);
    expect([8, 9].map(et)).toEqual([day + 13 * HOUR, day + 13 * HOUR]);
    expect([9.5, 13, 13.5, 15.5].map(et)).toEqual([day + 14.5 * HOUR, day + 14.5 * HOUR, day + 18.5 * HOUR, day + 18.5 * HOUR]);
    expect([16, 19].map(et)).toEqual([day + 21 * HOUR, day + 21 * HOUR]);
  });

  it("starts overnight 4h bars at 21:00 ET the evening before, and on an early close the late session at 13:00", () => {
    // Monday 2026-12-07 21:00 ET (the overnight session's first weeks) is Tuesday 02:00 UTC;
    // overnight runs to 04:00 ET.
    expect(periodStart(at("2026-12-08T05:00:00Z"), "4h")).toBe(at("2026-12-08T02:00:00Z"));
    expect(periodStart(at("2026-12-08T07:00:00Z"), "4h")).toBe(at("2026-12-08T06:00:00Z"));
    // The day after Thanksgiving closes at 13:00 ET (18:00 UTC): late runs 13:00-17:00 ET.
    expect(periodStart(at("2026-11-27T17:30:00Z"), "4h")).toBe(at("2026-11-27T14:30:00Z"));
    expect(periodStart(at("2026-11-27T19:00:00Z"), "4h")).toBe(at("2026-11-27T18:00:00Z"));
  });

  it("starts crypto's 4h bars on the clock's 4-hour grid", () => {
    expect(periodStart(at("2026-12-03T15:30:00Z"), "4h", "utc")).toBe(at("2026-12-03T12:00:00Z"));
  });
});

describe("price-history service: 1m, 30m and 4h from the Price Bar store (#159)", () => {
  let store: PriceBarStore;
  beforeEach(() => {
    store = openPriceBarStore(":memory:");
  });
  afterEach(() => store.close());

  const svc = (s: PriceHistorySources, plugins: PriceBarSource[] = []) =>
    createPriceHistoryService(s, { store, now: () => NOW, priceBarSources: () => plugins });

  async function fresh(service: ReturnType<typeof svc>, symbol: string, window: string, sessions?: "all", warmup = 0) {
    cacheDeletePrefix(`history:${symbol}:`);
    return service.getHistoryWithFreshness(symbol, window, sessions ?? "core", warmup);
  }

  it("serves 1m as the latest session's 1m bars, stored as a series of its own", async () => {
    const yahoo = vi.fn(intradaySource());
    const service = svc(sources({ yahoo }));

    const { candles } = await fresh(service, "ONEMIN", "1D@1m");

    expect(yahoo).toHaveBeenCalledWith("ONEMIN", { interval: "1m", from: NOW_S - 4 * DAY });
    // Today's session so far: 14:30 through 14:59 UTC, one bar a minute.
    expect(candles).toHaveLength(30);
    expect(candles[0].time).toBe(at("2026-12-03T14:30:00Z"));
    expect(candles.at(-1)!.time).toBe(at("2026-12-03T14:59:00Z"));
    expect(store.latestBarTime("ONEMIN", "1m")).toBe(at("2026-12-03T14:59:00Z"));
    // 1D's 5m series is untouched.
    expect(store.latestBarTime("ONEMIN", "5m")).toBeNull();
  });

  it("serves 1m's warmup bars from the session before, read four days further back", async () => {
    const yahoo = vi.fn(intradaySource());

    const result = await fresh(svc(sources({ yahoo })), "ONEMINWARM", "1D@1m", undefined, 200);

    expect(yahoo).toHaveBeenCalledWith("ONEMINWARM", { interval: "1m", from: NOW_S - 8 * DAY });
    expect(result.windowStart).toBe(at("2026-12-03T14:30:00Z"));
    expect(result.candles).toHaveLength(200 + 30);
    expect(result.candles[199].time).toBe(at("2026-12-02T20:59:00Z"));
  });

  it("drops 1m bars older than 30 days from the store", async () => {
    const old = session(MIN, "2026-10-20", at("2026-11-10T00:00:00Z"));
    store.upsertBars("ONEMINPRUNE", "1m", old);
    store.recordCoveredFrom("ONEMINPRUNE", "1m", at("2026-10-20T00:00:00Z"));

    await fresh(svc(sources({ yahoo: intradaySource() })), "ONEMINPRUNE", "1D@1m");

    const keepFrom = NOW_S - ONE_MINUTE_KEEP_DAYS * DAY;
    expect(intradayRetentionStart("1m", NOW)).toBe(keepFrom);
    expect(store.getBars("ONEMINPRUNE", "1m", 0, keepFrom)).toEqual([]);
    expect(store.getBars("ONEMINPRUNE", "1m", keepFrom, NOW_S).length).toBeGreaterThan(0);
  });

  it("asks the plugins' Price Bar sources for 1m bars first", async () => {
    const requests: MarketDataBarsRequest[] = [];
    const plugin: PriceBarSource = {
      name: "plugin:minutes",
      sessions: "all",
      priceBars: async (request) => {
        requests.push(request);
        return session(MIN, "2026-12-03", NOW_S);
      },
    };
    const yahoo = vi.fn(intradaySource());

    const { candles } = await fresh(svc(sources({ yahoo }), [plugin]), "ONEMINPLUG", "1D@1m");

    expect(requests).toEqual([{ symbol: "ONEMINPLUG", interval: "1m", from: NOW_S - 4 * DAY, sessions: "all" }]);
    expect(yahoo).not.toHaveBeenCalled();
    expect(candles).toHaveLength(30);
  });

  it("says no source serves 1m when every source answers none, and doesn't ask again at once", async () => {
    const yahoo = vi.fn<EquityCandleSource>(async () => []);
    const plugin: PriceBarSource = { name: "plugin:noneofthem", priceBars: async () => [] };
    const service = svc(sources({ yahoo }), [plugin]);

    await expect(fresh(service, "NOMINUTES", "1D@1m")).rejects.toBeInstanceOf(NoIntervalBarsError);
    await expect(fresh(service, "NOMINUTES", "1D@1m")).rejects.toThrow("no source serves 1m Price Bars for NOMINUTES");
    expect(yahoo).toHaveBeenCalledTimes(1);
    // The other intervals are unaffected.
    yahoo.mockImplementation(intradaySource());
    await expect(fresh(service, "NOMINUTES", "1D")).resolves.toMatchObject({ candles: expect.any(Array) });
  });

  it("says no source serves 1m when the sources say they have no data for it", async () => {
    const yahoo = vi.fn(async () => Promise.reject(new Error("yahoo: no chart data for NODATA1M")));

    await expect(fresh(svc(sources({ yahoo })), "NODATA1M", "1D@1m")).rejects.toBeInstanceOf(NoIntervalBarsError);
  });

  it("fails as before, not as no 1m bars, when a source is down", async () => {
    await expect(fresh(svc(sources()), "DOWN1M", "1D@1m")).rejects.toThrow("yahoo down");
  });

  it("serves 30m from the stored 5m series, which 5D shares", async () => {
    const yahoo = vi.fn(intradaySource());
    const service = svc(sources({ yahoo }));

    const fifteen = await fresh(service, "THIRTY", "5D");
    const thirty = await fresh(service, "THIRTY", "5D@30m");

    // One fetch of 5m bars served both.
    expect(yahoo).toHaveBeenCalledTimes(1);
    expect(thirty.candles.every((b) => b.time % 1800 === 0)).toBe(true);
    const stored = store.getBars("THIRTY", "5m", 0, Infinity);
    const first = thirty.candles[0];
    const covered = stored.filter((b) => b.time >= first.time && b.time < first.time + 1800);
    expect(covered).toHaveLength(6);
    expect(first).toEqual(aggregateBars(covered, "30m")[0]);
    // Five sessions: half as many bars as 5D's 15m ones.
    expect(thirty.candles.length).toBe(Math.ceil(fifteen.candles.length / 2));
  });

  it("serves 4h from the stored 1h series, at 09:30 and 13:30 in regular hours", async () => {
    const yahoo = vi.fn(intradaySource());

    const { candles } = await fresh(svc(sources({ yahoo })), "FOURH", "1M@4h");

    expect(yahoo).toHaveBeenCalledWith("FOURH", { interval: "1h", from: at("2026-11-03T00:00:00Z") });
    const day = candles.filter((b) => isoDay(b.time) === "2026-12-02");
    expect(day.map((b) => b.time)).toEqual([at("2026-12-02T14:30:00Z"), at("2026-12-02T18:30:00Z")]);
    const hours = store.getBars("FOURH", "1h", at("2026-12-02T14:30:00Z"), at("2026-12-02T21:00:00Z"));
    expect(day).toEqual(aggregateBars(hours, "4h"));
    expect(day[0].volume).toBe(40);
    expect(day[1].volume).toBe(30);
  });

  it("starts 4h bars at each extended session's open with EXT on", async () => {
    // Yahoo's extended-hours 1h bars: early from 04:00 ET (09:00 UTC), late to 20:00 (01:00 UTC).
    const extended: EquityCandleSource = async (symbol, req) => {
      if (!isIntradayRange(req)) throw new Error("expected an intraday range");
      const core = await intradaySource()(symbol, req);
      const early = session(HOUR, "2026-10-01", NOW_S, 9, 14.5);
      const late = session(HOUR, "2026-10-01", NOW_S, 21, 25);
      return [...early, ...core, ...late].filter((c) => c.time >= req.from).sort((a, b) => a.time - b.time);
    };

    const { candles } = await fresh(svc(sources({ yahoo: extended })), "FOURHEXT", "1M@4h", "all");

    const day = candles.filter((b) => isoDay(b.time) === "2026-12-02").map((b) => b.time);
    expect(day).toEqual(
      ["09:00", "13:00", "14:30", "18:30", "21:00"].map((t) => at(`2026-12-02T${t}:00Z`))
    );
  });

  it("serves the bars before a time at 1m, from the stored series fetched back 30 days", async () => {
    const yahoo = vi.fn(intradaySource());
    const service = svc(sources({ yahoo }));
    const loaded = await fresh(service, "ONEMINBACK", "1D@1m");

    const older = await service.getBarsBefore("ONEMINBACK", "1D@1m", loaded.candles[0].time, 500);

    // Only the older part the store is missing is fetched.
    expect(yahoo).toHaveBeenLastCalledWith("ONEMINBACK", { interval: "1m", from: NOW_S - 30 * DAY, to: NOW_S - 4 * DAY });
    expect(older).toHaveLength(500);
    expect(older.at(-1)!.time).toBe(at("2026-12-02T20:59:00Z"));
    expect(older.every((b, i) => i === 0 || b.time > older[i - 1].time)).toBe(true);
  });

  it("serves the bars before a time at 4h, aggregated from the stored 1h series", async () => {
    const service = svc(sources({ yahoo: intradaySource() }));
    const loaded = await fresh(service, "FOURHBACK", "1M@4h");

    const older = await service.getBarsBefore("FOURHBACK", "1M@4h", loaded.candles[0].time, 10);

    expect(older).toHaveLength(10);
    // 09:30 and 13:30 ET, across the end of daylight saving time.
    expect(older.every((b) => [570, 810].includes(etClock(new Date(b.time * 1000)).minutes))).toBe(true);
    expect(older.at(-1)!.time).toBeLessThan(loaded.candles[0].time);
  });
});

describe("price-history service: 1m, 30m and 4h without a store, and for crypto (#159)", () => {
  const svc = (s: PriceHistorySources) => createPriceHistoryService(s, { now: () => NOW });

  it("asks the intraday sources for the stored interval's range and shapes it as the store would", async () => {
    const yahoo = vi.fn(intradaySource());

    const candles = await svc(sources({ yahoo })).getHistory("NOSTORE4H", "1M@4h");

    expect(yahoo).toHaveBeenCalledWith("NOSTORE4H", { interval: "1h", from: at("2026-11-03T00:00:00Z") });
    expect(candles.filter((b) => isoDay(b.time) === "2026-12-02").map((b) => b.time)).toEqual([
      at("2026-12-02T14:30:00Z"),
      at("2026-12-02T18:30:00Z"),
    ]);
  });

  it.each([
    ["1D@1m", 60],
    ["5D@30m", 1800],
    ["1M@4h", 14_400],
  ])("asks Binance for crypto's %s window at its own interval", async (window, step) => {
    const binance = vi.fn(async (_symbol: string, _request: unknown) =>
      [0, 1, 2].map((i) => priced(Math.floor(NOW_S / step) * step - (2 - i) * step, i))
    );

    const candles = await svc(sources({ binance })).getHistory("BTC", window);

    expect(binance).toHaveBeenCalledWith("BTC", window);
    expect(candles).toHaveLength(3);
  });
});

describe("windowAt: custom Bar Intervals (#207)", () => {
  it("names a custom interval on the window it loads", () => {
    expect(windowAt("1D", "3m")).toBe("1D@3m");
    expect(windowAt("5D", "20m")).toBe("5D@20m");
    expect(windowAt("1M", "2h")).toBe("1M@2h");
    expect(windowAt("1M", "90m")).toBe("1M@90m");
    expect(windowAt("1Y", "2D")).toBe("1Y@2D");
    expect(windowAt("5Y", "3W")).toBe("5Y@3W");
    expect(["1D@3m", "1M@2h", "1Y@2D", "5Y@3W"].every(isChartWindow)).toBe(true);
  });

  it("refuses one on another window, one written another way, or none", () => {
    expect(windowAt("1M", "3m")).toBeNull();
    expect(windowAt("1D", "3")).toBeNull();
    expect(windowAt("1M", "120m")).toBeNull();
    expect(windowAt("1M", "13h")).toBeNull();
    expect(windowAt("1Y", "2d")).toBeNull();
    expect(isChartWindow("1M@3m")).toBe(false);
    expect(isChartWindow("1D@3")).toBe(false);
  });

  it("takes the chart's name for a window's own interval", () => {
    expect(windowAt("1Y", "1D")).toBe("1Y");
    expect(windowAt("5Y", "1W")).toBe("5Y");
  });
});

describe("aggregateBars: custom Bar Intervals (#207)", () => {
  it("builds 2h bars from 1h ones from 09:30 ET, the session's last one short", () => {
    const hours = session(HOUR, "2026-12-02", at("2026-12-03T00:00:00Z"));
    expect(aggregateBars(hours, "2h").map((b) => b.time)).toEqual(
      ["14:30", "16:30", "18:30", "20:30"].map((t) => at(`2026-12-02T${t}:00Z`))
    );
  });

  it("builds 2D bars from daily ones in pairs of trading days", () => {
    // Mon Jan 5 to Fri Jan 9, 2026: the year's 2nd to 6th trading days.
    const days = ["05", "06", "07", "08", "09"].map((d, i) => priced(at(`2026-01-${d}T00:00:00Z`), i));
    const two = aggregateBars(days, "2D");
    expect(two.map((b) => isoDay(b.time))).toEqual(["2026-01-02", "2026-01-06", "2026-01-08"]);
    expect(two[1]).toMatchObject({ open: 1, close: 3, high: 4, low: -1, volume: 20 });
  });
});

describe("price-history service: custom Bar Intervals (#207)", () => {
  let store: PriceBarStore;
  beforeEach(() => {
    store = openPriceBarStore(":memory:");
  });
  afterEach(() => store.close());

  const svc = (s: PriceHistorySources) => createPriceHistoryService(s, { store, now: () => NOW });

  async function fresh(service: ReturnType<typeof svc>, symbol: string, window: string, warmup = 0) {
    cacheDeletePrefix(`history:${symbol}:`);
    return service.getHistoryWithFreshness(symbol, window, "core", warmup);
  }

  it("serves 3m from the stored 1m series, today's session so far", async () => {
    const yahoo = vi.fn(intradaySource());

    const { candles } = await fresh(svc(sources({ yahoo })), "THREEMIN", "1D@3m");

    expect(yahoo).toHaveBeenCalledWith("THREEMIN", { interval: "1m", from: NOW_S - 4 * DAY });
    expect(candles).toHaveLength(10);
    expect(candles[1]).toMatchObject({ time: at("2026-12-03T14:33:00Z"), volume: 30 });
    expect(store.latestBarTime("THREEMIN", "1m")).not.toBeNull();
  });

  it("serves 2h from the stored 1h series, from each session's open, with no new storage", async () => {
    const yahoo = vi.fn(intradaySource());

    const { candles } = await fresh(svc(sources({ yahoo })), "TWOHOUR", "1M@2h");

    expect(yahoo).toHaveBeenCalledWith("TWOHOUR", { interval: "1h", from: at("2026-11-03T00:00:00Z") });
    expect(candles.filter((b) => isoDay(b.time) === "2026-12-02").map((b) => b.time)).toEqual(
      ["14:30", "16:30", "18:30", "20:30"].map((t) => at(`2026-12-02T${t}:00Z`))
    );
    expect(store.latestBarTime("TWOHOUR", "1h")).toBe(at("2026-12-03T14:30:00Z"));
  });

  it("serves 2h's warmup bars, read no further back than the 1h series is kept", async () => {
    const yahoo = vi.fn(intradaySource());

    const result = await fresh(svc(sources({ yahoo })), "TWOHOURWARM", "1M@2h", 200);

    const from = (yahoo.mock.calls[0][1] as { from: number }).from;
    expect(from).toBeGreaterThanOrEqual(intradayRetentionStart("1h", NOW));
    expect(result.windowStart).toBeDefined();
    expect(result.candles.findIndex((b) => b.time === result.windowStart)).toBeGreaterThan(0);
  });

  it("serves 20m from the stored 5m series over five sessions", async () => {
    const { candles } = await fresh(svc(sources({ yahoo: intradaySource() })), "TWENTYMIN", "5D@20m");

    const days = new Set(candles.map((b) => isoDay(b.time)));
    expect(days.size).toBe(5);
    // 09:30 to 16:00 ET: 19 bars and a short 20th.
    expect(candles.filter((b) => isoDay(b.time) === "2026-12-02")).toHaveLength(20);
  });

  it("serves the bars before a time at 2h", async () => {
    const service = svc(sources({ yahoo: intradaySource() }));
    const loaded = await fresh(service, "TWOHOURBACK", "1M@2h");

    const older = await service.getBarsBefore("TWOHOURBACK", "1M@2h", loaded.candles[0].time, 8);

    expect(older).toHaveLength(8);
    // 09:30, 11:30, 13:30 and 15:30 ET.
    expect(older.every((b) => [570, 690, 810, 930].includes(etClock(new Date(b.time * 1000)).minutes))).toBe(true);
  });

  it("serves 2D from the stored daily series", async () => {
    const daily = (from: number) => {
      const out: Candle[] = [];
      for (let t = from - (from % DAY); t <= NOW_S; t += DAY) {
        const wd = new Date(t * 1000).getUTCDay();
        if (wd !== 0 && wd !== 6 && !HOLIDAYS.includes(isoDay(t)) && isoDay(t) !== "2026-01-01") out.push(priced(t, t / DAY));
      }
      return out;
    };
    const nasdaq = vi.fn(async (_s: string, req: unknown) => daily((req as { dailyFrom: number }).dailyFrom));

    const { candles } = await fresh(svc(sources({ nasdaq })), "TWODAY", "1Y@2D");

    const times = candles.map((b) => b.time);
    expect(times.every((t, i) => i === 0 || t > times[i - 1])).toBe(true);
    // About a year's 250 trading days, two a bar.
    expect(candles.length).toBeGreaterThan(120);
    expect(candles.length).toBeLessThan(135);
    // 2026's first two trading days (Jan 2 and 5) are one bar.
    const jan = candles.find((b) => isoDay(b.time) === "2026-01-02")!;
    expect(jan.volume).toBe(20);
    expect(candles.some((b) => isoDay(b.time) === "2026-01-05")).toBe(false);
  });
});

describe("price-history service: custom Bar Intervals for crypto (#207)", () => {
  const svc = (s: PriceHistorySources) => createPriceHistoryService(s, { now: () => NOW });

  it("builds crypto's 2h bars from Binance's 1h klines on the UTC clock", async () => {
    const binance = vi.fn(async (_symbol: string, request: unknown) => {
      const { before, bars } = request as { before: number; bars: number };
      const last = Math.floor((before - 1) / HOUR) * HOUR;
      return Array.from({ length: bars }, (_, i) => priced(last - (bars - 1 - i) * HOUR, i));
    });

    const candles = await svc(sources({ binance })).getHistory("BTC", "1M@2h");

    expect(binance).toHaveBeenCalledWith("BTC", expect.objectContaining({ window: "1M" }));
    expect(candles.every((b) => b.time % (2 * HOUR) === 0)).toBe(true);
    expect(candles.at(-1)!.time).toBe(at("2026-12-03T14:00:00Z"));
    expect(candles[0].time).toBeLessThanOrEqual(NOW_S - 30 * DAY);
  });
});
