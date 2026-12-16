import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cacheStore, type PersistedEntry } from "./cache.js";
import {
  UNIVERSE_SCAN_CACHE_KEY,
  readLatestUniverseScan,
  writeUniverseScanFailure,
  writeUniverseScanSuccess,
} from "./universeScanCache.js";
import { MANAGEMENT_EVAL_CACHE_KEY, readLatestManagementEval } from "./managementEvalCache.js";
import { CONGRESS_TRADES_SYNC_CACHE_KEY, readLatestCongressTradesSync } from "./congressTradesSyncCache.js";
import type { NasdaqChain, NasdaqOptionRow } from "./providers/nasdaq.js";
import type { CreditSpreadPosition } from "./routes/portfolio.js";
import type { BackfillResult } from "./congressTradesIngest.js";

const {
  scanUniverseMock,
  heldCreditSpreadPairsMock,
  allOpenCreditSpreadPositionsMock,
  getOptionChainMock,
  dailyCongressTradesSyncMock,
} = vi.hoisted(() => ({
  scanUniverseMock: vi.fn(),
  heldCreditSpreadPairsMock: vi.fn(() => new Set<string>()),
  allOpenCreditSpreadPositionsMock: vi.fn(() => [] as Array<{ portfolioId: number; position: CreditSpreadPosition }>),
  getOptionChainMock: vi.fn(),
  dailyCongressTradesSyncMock: vi.fn(),
}));

// dailyCongressTradesSync drives real network scanning (houseClerk.js/senateefd.js/
// bargo.js, eodgooch/OpenTerminal#131) and real db persistence (via db.js, which opens a real sqlite file as
// an import-time side effect) -- fully mocked here (no importOriginal, unlike the
// routes/market.js mock below) so this file's tests never touch a db, and so
// runCongressTradesSync's own tests exercise just its try/catch + cache-writing logic,
// not real ingestion or the Bargo/senateefd fallback strategy itself
// (congressTradesIngest.test.ts already covers both of those on their own).
vi.mock("./congressTradesIngest.js", () => ({
  dailyCongressTradesSync: dailyCongressTradesSyncMock,
}));

// Partial-mock routes/market.js: scanUniverse and getOptionChain are swapped
// out (the provider-hitting steps this file's tests want to control),
// everything else (the Express router, etc.) stays real. The should* tests
// below run on the real market calendar (@crimsoncowlabs/el-dorado-market-calendar).
vi.mock("./routes/market.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./routes/market.js")>();
  return { ...actual, scanUniverse: scanUniverseMock, getOptionChain: getOptionChainMock };
});
// heldCreditSpreadPairs/allOpenCreditSpreadPositions touch the real sqlite db
// (see routes/market.test.ts's identical reasoning for mocking this same
// function) -- mocked out so this file's tests never touch a db.
vi.mock("./routes/portfolio.js", () => ({
  EVERY_USER: "every User",
  heldCreditSpreadPairs: heldCreditSpreadPairsMock,
  allOpenCreditSpreadPositions: allOpenCreditSpreadPositionsMock,
}));

import {
  runCongressTradesSync,
  runDailyUniverseScan,
  runManagementEvaluationSweep,
  shouldRunAfterCloseManagementEval,
  shouldRunCongressTradesSync,
  shouldRunDailyScan,
  shouldRunIntradayManagementEval,
  startDailyUniverseScan,
} from "./scheduler.js";

// All times below are expressed in UTC but chosen so the America/New_York
// wall-clock conversion lands on the ET time described in each comment.
// Dec 1 2026 is a Monday, Dec 5 2026 is a Friday, Dec 6/7 2026 is Sat/Sun.
// America/New_York is UTC-5 in December (standard time, no DST).
describe("shouldRunDailyScan", () => {
  it("is false before the post-open delay has elapsed (09:34 ET)", () => {
    const now = new Date("2026-12-01T14:34:00Z"); // 09:34 ET, Mon
    expect(shouldRunDailyScan(now, null)).toBe(false);
  });

  it("is true once the post-open delay has elapsed (09:35 ET) and no run has happened yet today", () => {
    const now = new Date("2026-12-01T14:35:00Z"); // 09:35 ET, Mon
    expect(shouldRunDailyScan(now, null)).toBe(true);
  });

  it("is false if already run for today's ET calendar date, no matter how much later it is checked again", () => {
    const now = new Date("2026-12-01T18:00:00Z"); // 13:00 ET, Mon
    expect(shouldRunDailyScan(now, "2026-12-01")).toBe(false);
  });

  it("is true again once the ET calendar date has rolled over to a new weekday", () => {
    const now = new Date("2026-12-02T14:40:00Z"); // 09:40 ET, Tue
    expect(shouldRunDailyScan(now, "2026-12-01")).toBe(true);
  });

  it("is false on a weekend even well past the delayed open time", () => {
    const now = new Date("2026-12-06T18:00:00Z"); // 13:00 ET, Sat
    expect(shouldRunDailyScan(now, null)).toBe(false);
  });
});

describe("runDailyUniverseScan", () => {
  beforeEach(() => {
    // Reset the shared cache entry to empty before each test, so tests don't
    // leak state through the module-level cache in cache.ts.
    cacheStore(UNIVERSE_SCAN_CACHE_KEY, undefined, 1);
    scanUniverseMock.mockReset();
    heldCreditSpreadPairsMock.mockClear();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("on success, stores the scanned candidates with a timestamp and a null lastError", async () => {
    const candidates = [{ symbol: "AAPL" }] as any;
    scanUniverseMock.mockResolvedValueOnce(candidates);

    await runDailyUniverseScan();

    const entry = readLatestUniverseScan();
    expect(entry.candidates).toEqual(candidates);
    expect(entry.scannedAt).not.toBeNull();
    expect(entry.lastError).toBeNull();
  });

  it("on failure, keeps the previously cached good candidates and records lastError instead of discarding them", async () => {
    const goodCandidates = [{ symbol: "MSFT" }] as any;
    scanUniverseMock.mockResolvedValueOnce(goodCandidates);
    await runDailyUniverseScan();

    scanUniverseMock.mockRejectedValueOnce(new Error("provider outage"));
    await runDailyUniverseScan();

    const entry = readLatestUniverseScan();
    expect(entry.candidates).toEqual(goodCandidates);
    expect(entry.lastError).toMatchObject({ message: "provider outage" });
    expect(entry.lastError?.attemptedAt).toBeTruthy();
  });

  it("on failure with nothing previously cached, records lastError with empty candidates and never throws", async () => {
    scanUniverseMock.mockRejectedValueOnce(new Error("provider outage"));

    await expect(runDailyUniverseScan()).resolves.toBeUndefined();

    const entry = readLatestUniverseScan();
    expect(entry.candidates).toEqual([]);
    expect(entry.scannedAt).toBeNull();
    expect(entry.lastError).toMatchObject({ message: "provider outage" });
  });
});

// Issue eodgooch/OpenTerminal#128: a restart must not re-run a scan that already ran today. The
// cache entry (persisted across restarts in production) is the only state a
// fresh scheduler has, so each test writes it, then starts a new scheduler.
describe("startDailyUniverseScan after a restart", () => {
  let timer: NodeJS.Timeout | undefined;

  beforeEach(() => {
    cacheStore(UNIVERSE_SCAN_CACHE_KEY, undefined, 1);
    scanUniverseMock.mockReset();
    scanUniverseMock.mockResolvedValue([]);
  });

  afterEach(() => {
    if (timer) clearInterval(timer);
    timer = undefined;
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("does not scan again when today's scan already succeeded", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-02T15:00:00Z") }); // 10:00 ET, Wed
    writeUniverseScanSuccess([]);

    timer = startDailyUniverseScan(60_000);
    await vi.advanceTimersByTimeAsync(61_000);

    expect(scanUniverseMock).not.toHaveBeenCalled();
  });

  it("does not scan again after a real restart, when today's result only survives in the persisted cache", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-02T15:00:00Z") }); // 10:00 ET, Wed
    const rows = new Map<string, PersistedEntry>();
    const backend = {
      load: (key: string) => rows.get(key),
      save: (key: string, row: PersistedEntry) => void rows.set(key, row),
      deletePrefix: (prefix: string) => {
        for (const key of [...rows.keys()]) if (key.startsWith(prefix)) rows.delete(key);
      },
    };
    // Each "process" gets fresh module instances (empty in-memory cache),
    // sharing only the persistence backend -- as across a server restart.
    async function bootProcess() {
      vi.resetModules();
      const cache = await import("./cache.js");
      cache.setCachePersistence(backend);
      return cache;
    }

    await bootProcess();
    const before = await import("./universeScanCache.js");
    before.writeUniverseScanSuccess([]);

    const after = await bootProcess();
    const { startDailyUniverseScan: startAfterRestart } = await import("./scheduler.js");
    try {
      timer = startAfterRestart(60_000);
      await vi.advanceTimersByTimeAsync(61_000);
    } finally {
      after.setCachePersistence(null);
    }

    expect(scanUniverseMock).not.toHaveBeenCalled();
  });

  it("does not scan again when today's scan succeeded late in the ET day (after 19:00 ET, already the next UTC day)", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-03T00:30:00Z") }); // 19:30 ET, Wed Dec 2
    writeUniverseScanSuccess([]);

    timer = startDailyUniverseScan(60_000);
    await vi.advanceTimersByTimeAsync(61_000);

    expect(scanUniverseMock).not.toHaveBeenCalled();
  });

  it("scans once when the cached scan is from a previous ET day", async () => {
    // 20:00 ET Tue Dec 1 is already Dec 2 in UTC -- must still count as yesterday.
    vi.useFakeTimers({ now: new Date("2026-12-02T01:00:00Z") }); // 20:00 ET, Tue Dec 1
    writeUniverseScanSuccess([]);
    vi.setSystemTime(new Date("2026-12-02T15:00:00Z")); // 10:00 ET, Wed

    timer = startDailyUniverseScan(60_000);
    await vi.advanceTimersByTimeAsync(5 * 60_000);

    expect(scanUniverseMock).toHaveBeenCalledTimes(1);
  });

  it("scans once when nothing has ever been cached", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-02T15:00:00Z") }); // 10:00 ET, Wed

    timer = startDailyUniverseScan(60_000);
    await vi.advanceTimersByTimeAsync(5 * 60_000);

    expect(scanUniverseMock).toHaveBeenCalledTimes(1);
  });

  it("waits for the scheduled time when started before it, then scans once", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-02T14:00:00Z") }); // 09:00 ET, Wed

    timer = startDailyUniverseScan(60_000);
    await vi.advanceTimersByTimeAsync(30 * 60_000); // 09:30 ET
    expect(scanUniverseMock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(10 * 60_000); // 09:40 ET
    expect(scanUniverseMock).toHaveBeenCalledTimes(1);
  });

  it("does not retry after a restart when today's attempt failed, even though the last success is older", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-01T15:00:00Z") }); // 10:00 ET, Tue
    writeUniverseScanSuccess([]);
    vi.setSystemTime(new Date("2026-12-02T14:40:00Z")); // 09:40 ET, Wed
    writeUniverseScanFailure("provider outage");
    vi.setSystemTime(new Date("2026-12-02T15:00:00Z")); // 10:00 ET, Wed

    timer = startDailyUniverseScan(60_000);
    await vi.advanceTimersByTimeAsync(5 * 60_000);

    expect(scanUniverseMock).not.toHaveBeenCalled();
  });

  it("scans once when the only failure on record is from a previous ET day", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-01T15:00:00Z") }); // 10:00 ET, Tue
    writeUniverseScanFailure("provider outage");
    vi.setSystemTime(new Date("2026-12-02T15:00:00Z")); // 10:00 ET, Wed

    timer = startDailyUniverseScan(60_000);
    await vi.advanceTimersByTimeAsync(5 * 60_000);

    expect(scanUniverseMock).toHaveBeenCalledTimes(1);
  });
});

// Issue eodgooch/OpenTerminal#94: scheduled re-evaluation of every open Credit Spread Position,
// once an hour during market hours plus once more shortly after close.
describe("shouldRunIntradayManagementEval", () => {
  it("is false before the post-open delay has elapsed (09:34 ET)", () => {
    const now = new Date("2026-12-01T14:34:00Z"); // 09:34 ET, Mon
    expect(shouldRunIntradayManagementEval(now, null)).toBe(false);
  });

  it("is true once the post-open delay has elapsed (09:35 ET) and it's never run before", () => {
    const now = new Date("2026-12-01T14:35:00Z"); // 09:35 ET, Mon
    expect(shouldRunIntradayManagementEval(now, null)).toBe(true);
  });

  it("is false when the hourly interval hasn't elapsed since the last run (29 minutes ago)", () => {
    const now = new Date("2026-12-01T19:00:00Z"); // 14:00 ET, Mon
    const lastRunAt = new Date("2026-12-01T18:31:00Z"); // 13:31 ET, Mon -- 29 min ago
    expect(shouldRunIntradayManagementEval(now, lastRunAt)).toBe(false);
  });

  it("is true once the hourly interval has elapsed since the last run (61 minutes ago)", () => {
    const now = new Date("2026-12-01T19:00:00Z"); // 14:00 ET, Mon
    const lastRunAt = new Date("2026-12-01T17:59:00Z"); // 12:59 ET, Mon -- 61 min ago
    expect(shouldRunIntradayManagementEval(now, lastRunAt)).toBe(true);
  });

  it("is false after market close (16:01 ET), even with no prior run today", () => {
    const now = new Date("2026-12-01T21:01:00Z"); // 16:01 ET, Mon
    expect(shouldRunIntradayManagementEval(now, null)).toBe(false);
  });

  it("is false on a weekend even during would-be market hours", () => {
    const now = new Date("2026-12-06T19:00:00Z"); // 14:00 ET, Sat
    expect(shouldRunIntradayManagementEval(now, null)).toBe(false);
  });
});

describe("shouldRunAfterCloseManagementEval", () => {
  it("is false before the after-close delay has elapsed (16:05 ET)", () => {
    const now = new Date("2026-12-01T21:05:00Z"); // 16:05 ET, Mon
    expect(shouldRunAfterCloseManagementEval(now, null)).toBe(false);
  });

  it("is true once the after-close delay has elapsed (16:10 ET) and it hasn't run today", () => {
    const now = new Date("2026-12-01T21:10:00Z"); // 16:10 ET, Mon
    expect(shouldRunAfterCloseManagementEval(now, null)).toBe(true);
  });

  it("is false if already run for today's ET calendar date, no matter how much later it is checked again", () => {
    const now = new Date("2026-12-01T23:00:00Z"); // 18:00 ET, Mon
    expect(shouldRunAfterCloseManagementEval(now, "2026-12-01")).toBe(false);
  });

  it("is true again once the ET calendar date has rolled over to a new weekday", () => {
    const now = new Date("2026-12-02T21:15:00Z"); // 16:15 ET, Tue
    expect(shouldRunAfterCloseManagementEval(now, "2026-12-01")).toBe(true);
  });

  it("is false on a weekend even well past the after-close delay", () => {
    const now = new Date("2026-12-06T23:00:00Z"); // 18:00 ET, Sat
    expect(shouldRunAfterCloseManagementEval(now, null)).toBe(false);
  });
});

// The market calendar (ADR-0012, eodgooch/OpenTerminal#208): Thanksgiving, Thu 2026-11-26, is an NYSE holiday and
// Fri 2026-11-27 is an early close, when core ends at 13:00 ET. Both are EST (UTC-5).
describe("scheduler on an NYSE holiday", () => {
  const thanksgiving = (etTime: string) => new Date(`2026-11-26T${etTime}:00-05:00`);

  it("does not run the daily scan", () => {
    expect(shouldRunDailyScan(thanksgiving("10:00"), null)).toBe(false);
  });

  it("does not run the intraday management eval", () => {
    expect(shouldRunIntradayManagementEval(thanksgiving("11:00"), null)).toBe(false);
  });

  it("does not run the after-close management eval", () => {
    expect(shouldRunAfterCloseManagementEval(thanksgiving("17:00"), null)).toBe(false);
  });
});

describe("scheduler on an early-close day", () => {
  const blackFriday = (etTime: string) => new Date(`2026-11-27T${etTime}:00-05:00`);

  it("still runs the daily scan after the delayed open", () => {
    expect(shouldRunDailyScan(blackFriday("09:35"), null)).toBe(true);
  });

  it("runs the intraday management eval before the 13:00 close", () => {
    expect(shouldRunIntradayManagementEval(blackFriday("12:59"), null)).toBe(true);
  });

  it("stops the intraday management eval at the 13:00 close", () => {
    expect(shouldRunIntradayManagementEval(blackFriday("13:00"), null)).toBe(false);
  });

  it("does not run the after-close management eval before 13:00 plus its delay (13:09 ET)", () => {
    expect(shouldRunAfterCloseManagementEval(blackFriday("13:09"), null)).toBe(false);
  });

  it("runs the after-close management eval once 13:00 plus its delay has passed (13:10 ET)", () => {
    expect(shouldRunAfterCloseManagementEval(blackFriday("13:10"), null)).toBe(true);
  });
});

describe("runManagementEvaluationSweep", () => {
  function fakePosition(overrides: Partial<CreditSpreadPosition> = {}): CreditSpreadPosition {
    return {
      spreadId: "spread-1",
      symbol: "SPY",
      instrumentType: "CREDIT_SPREAD",
      optionType: "CALL",
      expiration: "2026-12-29",
      shortStrike: 450,
      longStrike: 460,
      quantity: 2,
      shortQuantity: 2,
      longQuantity: 2,
      netCredit: 400,
      maxRisk: 1600,
      realizedPnl: 0,
      multiplier: 100,
      ...overrides,
    };
  }

  function optionRow(overrides: Partial<NasdaqOptionRow> = {}): NasdaqOptionRow {
    return {
      strike: 0,
      lastPrice: null,
      bid: null,
      ask: null,
      volume: null,
      openInterest: null,
      inTheMoney: false,
      delta: null,
      ...overrides,
    };
  }

  function fakeChain(selectedDate: string, calls: NasdaqOptionRow[]): NasdaqChain {
    return {
      symbol: "SWEEPSPY",
      underlyingPrice: 440,
      expirationDates: [selectedDate],
      selectedDate,
      calls,
      puts: [],
    };
  }

  beforeEach(() => {
    cacheStore(MANAGEMENT_EVAL_CACHE_KEY, undefined, 1);
    allOpenCreditSpreadPositionsMock.mockReset().mockReturnValue([]);
    getOptionChainMock.mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("evaluates every open position and writes fresh results to the cache", async () => {
    const position = fakePosition();
    allOpenCreditSpreadPositionsMock.mockReturnValue([{ portfolioId: 1, position }]);
    getOptionChainMock.mockResolvedValueOnce(
      fakeChain("2026-12-29", [
        optionRow({ strike: 450, bid: 0.9, ask: 1.1, delta: 0.08, inTheMoney: false }),
        optionRow({ strike: 460, bid: 0.4, ask: 0.6, delta: 0.04, inTheMoney: false }),
      ])
    );

    await runManagementEvaluationSweep();

    const entries = readLatestManagementEval();
    expect(entries).toHaveLength(1);
    expect(entries[0].portfolioId).toBe(1);
    expect(entries[0].result?.ok).toBe(true);
    expect(entries[0].evaluatedAt).toBeTruthy();
    expect(entries[0].lastError).toBeNull();
  });

  it("isolates one position's chain-fetch failure from the rest of the sweep", async () => {
    const goodPosition = fakePosition({ symbol: "GOOD" });
    const badPosition = fakePosition({ symbol: "BAD" });
    allOpenCreditSpreadPositionsMock.mockReturnValue([
      { portfolioId: 1, position: goodPosition },
      { portfolioId: 1, position: badPosition },
    ]);
    getOptionChainMock.mockImplementation(async (symbol: string) => {
      if (symbol === "BAD") throw new Error("provider outage");
      return fakeChain("2026-12-29", [
        optionRow({ strike: 450, bid: 0.9, ask: 1.1, delta: 0.08, inTheMoney: false }),
        optionRow({ strike: 460, bid: 0.4, ask: 0.6, delta: 0.04, inTheMoney: false }),
      ]);
    });

    await expect(runManagementEvaluationSweep()).resolves.toBeUndefined();

    const entries = readLatestManagementEval();
    const good = entries.find((e) => e.symbol === "GOOD");
    const bad = entries.find((e) => e.symbol === "BAD");
    expect(good?.result?.ok).toBe(true);
    expect(good?.lastError).toBeNull();
    expect(bad?.result).toBeNull();
    expect(bad?.lastError).toMatchObject({ message: "provider outage" });
  });

  it("treats a chain-provider expiry mismatch as a per-position failure, not a whole-sweep failure", async () => {
    const position = fakePosition();
    allOpenCreditSpreadPositionsMock.mockReturnValue([{ portfolioId: 1, position }]);
    getOptionChainMock.mockResolvedValueOnce(fakeChain("2026-11-20", []));

    await runManagementEvaluationSweep();

    const entries = readLatestManagementEval();
    expect(entries[0].result).toBeNull();
    expect(entries[0].lastError?.message).toMatch(/expiration/i);
  });

  it("never throws even if enumerating open positions itself throws", async () => {
    allOpenCreditSpreadPositionsMock.mockImplementation(() => {
      throw new Error("db error");
    });

    await expect(runManagementEvaluationSweep()).resolves.toBeUndefined();
  });

  it("fetches a shared symbol+expiration's chain only once, even across multiple open positions", async () => {
    // Two different spreads on the same underlying+expiration (e.g. two
    // strikes on the same SPY 2026-12-29 chain, held in different
    // portfolios) must not each trigger their own redundant provider fetch.
    const first = fakePosition({ shortStrike: 450, longStrike: 460 });
    const second = fakePosition({ shortStrike: 440, longStrike: 430 });
    allOpenCreditSpreadPositionsMock.mockReturnValue([
      { portfolioId: 1, position: first },
      { portfolioId: 2, position: second },
    ]);
    getOptionChainMock.mockResolvedValue(
      fakeChain("2026-12-29", [
        optionRow({ strike: 430, bid: 0.2, ask: 0.3, delta: 0.03, inTheMoney: false }),
        optionRow({ strike: 440, bid: 0.5, ask: 0.6, delta: 0.06, inTheMoney: false }),
        optionRow({ strike: 450, bid: 0.9, ask: 1.1, delta: 0.08, inTheMoney: false }),
        optionRow({ strike: 460, bid: 0.4, ask: 0.6, delta: 0.04, inTheMoney: false }),
      ])
    );

    await runManagementEvaluationSweep();

    expect(getOptionChainMock).toHaveBeenCalledTimes(1);
    const entries = readLatestManagementEval();
    expect(entries).toHaveLength(2);
    expect(entries.every((e) => e.result?.ok)).toBe(true);
  });
});

// Issue eodgooch/OpenTerminal#112: scheduled daily run of eodgooch/OpenTerminal#111's congress-trades ingest pipeline.
// Unlike shouldRunDailyScan/shouldRunIntradayManagementEval/
// shouldRunAfterCloseManagementEval above, this has no market-hours gate --
// congressional disclosure filings have nothing to do with market hours --
// so the only thing that should gate it is "hasn't already run today."
describe("shouldRunCongressTradesSync", () => {
  it("is true when it hasn't run yet today, at any time of day", () => {
    const now = new Date("2026-12-01T05:00:00Z"); // 00:00 ET, Mon -- well outside market hours
    expect(shouldRunCongressTradesSync(now, null)).toBe(true);
  });

  it("is false if already run for today's ET calendar date, no matter how much later it is checked again", () => {
    const now = new Date("2026-12-01T18:00:00Z"); // 13:00 ET, Mon
    expect(shouldRunCongressTradesSync(now, "2026-12-01")).toBe(false);
  });

  it("is true again once the ET calendar date has rolled over", () => {
    const now = new Date("2026-12-02T05:00:00Z"); // 00:00 ET, Tue
    expect(shouldRunCongressTradesSync(now, "2026-12-01")).toBe(true);
  });

  it("is true on a weekend, unlike the market-hours-gated jobs above", () => {
    const now = new Date("2026-12-06T18:00:00Z"); // 13:00 ET, Sat
    expect(shouldRunCongressTradesSync(now, null)).toBe(true);
  });
});

describe("runCongressTradesSync", () => {
  function fakeBackfillResult(): BackfillResult {
    return {
      house: [
        { year: 2025, fetched: 3, inserted: 3, skipped: 0 },
        { year: 2026, fetched: 2, inserted: 2, skipped: 0 },
      ],
      senate: { fetched: 1, inserted: 1, skipped: 0 },
    };
  }

  beforeEach(() => {
    cacheStore(CONGRESS_TRADES_SYNC_CACHE_KEY, undefined, 1);
    dailyCongressTradesSyncMock.mockReset();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("on success, stores the sync result with a timestamp and a null lastError", async () => {
    const result = fakeBackfillResult();
    dailyCongressTradesSyncMock.mockResolvedValueOnce(result);

    await runCongressTradesSync();

    const entry = readLatestCongressTradesSync();
    expect(entry.lastResult).toEqual(result);
    expect(entry.lastSuccessAt).not.toBeNull();
    expect(entry.lastError).toBeNull();
  });

  it("on failure, keeps the previously cached good result and records lastError instead of discarding it", async () => {
    const goodResult = fakeBackfillResult();
    dailyCongressTradesSyncMock.mockResolvedValueOnce(goodResult);
    await runCongressTradesSync();

    dailyCongressTradesSyncMock.mockRejectedValueOnce(new Error("house clerk site unreachable"));
    await runCongressTradesSync();

    const entry = readLatestCongressTradesSync();
    expect(entry.lastResult).toEqual(goodResult);
    expect(entry.lastError).toMatchObject({ message: "house clerk site unreachable" });
    expect(entry.lastError?.attemptedAt).toBeTruthy();
  });

  it("on failure with nothing previously cached, records lastError with a null lastResult and never throws", async () => {
    dailyCongressTradesSyncMock.mockRejectedValueOnce(new Error("house clerk site unreachable"));

    await expect(runCongressTradesSync()).resolves.toBeUndefined();

    const entry = readLatestCongressTradesSync();
    expect(entry.lastResult).toBeNull();
    expect(entry.lastSuccessAt).toBeNull();
    expect(entry.lastError).toMatchObject({ message: "house clerk site unreachable" });
  });

  // eodgooch/OpenTerminal#131: when the daily sync's Senate fetch exhausts both Bargo and the direct
  // scraper (see congressTradesIngest.ts's fetchSenateTradesForDailySync), withFallback
  // rejects with a combined error naming both providers -- this is exactly the kind of
  // "both failed" case that must still surface as a clean, logged, cache-recorded
  // failure rather than crashing the scheduler or silently leaving stale data, matching
  // the generic failure-handling behavior already exercised above.
  it("on both the Senate primary and fallback failing, still records a single clean failure rather than crashing", async () => {
    dailyCongressTradesSyncMock.mockRejectedValueOnce(
      new Error("bargo: rate limited (429) for /trades | senateefd: senate efd: GET /search/home/ 500")
    );

    await expect(runCongressTradesSync()).resolves.toBeUndefined();

    const entry = readLatestCongressTradesSync();
    expect(entry.lastResult).toBeNull();
    expect(entry.lastError?.message).toMatch(/bargo/);
    expect(entry.lastError?.message).toMatch(/senateefd/);
  });
});

// eodgooch/OpenTerminal#190: an empty value (`export SCAN_SCHEDULE_DELAY_MINUTES=`, or compose's `${VAR:-}`)
// means unset, so each knob keeps its documented default instead of becoming 0.
describe("scheduler knobs set to the empty string", () => {
  let scheduler: typeof import("./scheduler.js");

  beforeEach(async () => {
    vi.stubEnv("SCAN_SCHEDULE_DELAY_MINUTES", "");
    vi.stubEnv("MANAGEMENT_EVAL_OPEN_DELAY_MINUTES", "");
    vi.stubEnv("MANAGEMENT_EVAL_INTERVAL_MINUTES", "");
    vi.stubEnv("MANAGEMENT_EVAL_AFTER_CLOSE_DELAY_MINUTES", "");
    vi.resetModules();
    scheduler = await import("./scheduler.js");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("keeps the 5-minute post-open delay for the daily scan", () => {
    expect(scheduler.shouldRunDailyScan(new Date("2026-12-01T14:34:00Z"), null)).toBe(false); // 09:34 ET
    expect(scheduler.shouldRunDailyScan(new Date("2026-12-01T14:35:00Z"), null)).toBe(true); // 09:35 ET
  });

  it("keeps the 5-minute post-open delay for the intraday management eval", () => {
    expect(scheduler.shouldRunIntradayManagementEval(new Date("2026-12-01T14:34:00Z"), null)).toBe(false);
    expect(scheduler.shouldRunIntradayManagementEval(new Date("2026-12-01T14:35:00Z"), null)).toBe(true);
  });

  it("keeps the 60-minute intraday management-eval interval", () => {
    const lastRunAt = new Date("2026-12-01T15:00:00Z"); // 10:00 ET
    expect(scheduler.shouldRunIntradayManagementEval(new Date("2026-12-01T15:59:00Z"), lastRunAt)).toBe(false);
    expect(scheduler.shouldRunIntradayManagementEval(new Date("2026-12-01T16:00:00Z"), lastRunAt)).toBe(true);
  });

  it("keeps the 10-minute after-close delay", () => {
    expect(scheduler.shouldRunAfterCloseManagementEval(new Date("2026-12-01T21:09:00Z"), null)).toBe(false); // 16:09 ET
    expect(scheduler.shouldRunAfterCloseManagementEval(new Date("2026-12-01T21:10:00Z"), null)).toBe(true); // 16:10 ET
  });
});
