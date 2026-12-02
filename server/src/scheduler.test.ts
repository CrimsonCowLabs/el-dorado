import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cacheStore } from "./cache.js";
import { UNIVERSE_SCAN_CACHE_KEY, readLatestUniverseScan } from "./universeScanCache.js";

const { scanUniverseMock, heldCreditSpreadPairsMock } = vi.hoisted(() => ({
  scanUniverseMock: vi.fn(),
  heldCreditSpreadPairsMock: vi.fn(() => new Set<string>()),
}));

// Partial-mock routes/market.js: only scanUniverse is swapped out (it's the
// provider-hitting step runDailyUniverseScan's tests below want to control),
// everything else (marketLikelyOpenedToday, the Express router, etc.) stays
// real -- shouldRunDailyScan's tests below exercise the real
// marketLikelyOpenedToday.
vi.mock("./routes/market.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./routes/market.js")>();
  return { ...actual, scanUniverse: scanUniverseMock };
});
// heldCreditSpreadPairs touches the real sqlite db (see routes/market.test.ts's
// identical reasoning for mocking this same function) -- mocked out so this
// file's tests never touch a db.
vi.mock("./routes/portfolio.js", () => ({ heldCreditSpreadPairs: heldCreditSpreadPairsMock }));

import { runDailyUniverseScan, shouldRunDailyScan } from "./scheduler.js";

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
