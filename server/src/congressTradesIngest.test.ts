import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { NormalizedCongressTrade } from "./providers/houseClerk.js";
import type { NormalizedCongressTrade as SenateTrade } from "./providers/senateefd.js";

// backfillCongressTrades/dailyCongressTradesSync drive houseClerk.ts's houseTrades(),
// senateefd.ts's fetchSenatePtrTradesSince()/fetchRecentSenatePtrTrades(), and (for the
// daily sync only, eodgooch/OpenTerminal#131) bargo.ts's fetchBargoTrades() -- all mocked here so this
// file's tests exercise just congressTradesIngest.ts's own year/cutoff-date/fallback
// logic and persistence, not real network scanning (which houseClerk.test.ts /
// senateefd.test.ts / bargo.test.ts already cover on their own).
vi.mock("./providers/houseClerk.js", async () => {
  const actual = await vi.importActual<typeof import("./providers/houseClerk.js")>("./providers/houseClerk.js");
  return { ...actual, houseTrades: vi.fn() };
});
vi.mock("./providers/senateefd.js", async () => {
  const actual = await vi.importActual<typeof import("./providers/senateefd.js")>("./providers/senateefd.js");
  return { ...actual, fetchSenatePtrTradesSince: vi.fn(), fetchRecentSenatePtrTrades: vi.fn() };
});
vi.mock("./providers/bargo.js", async () => {
  const actual = await vi.importActual<typeof import("./providers/bargo.js")>("./providers/bargo.js");
  return { ...actual, fetchBargoTrades: vi.fn() };
});
// bargo.ts's fetchBargoTrades is House's fallback tier (eodgooch/OpenTerminal#132) -- mocked here for the
// same reason as houseClerk.js/senateefd.js above: this file exercises the fallback
// wiring/decision logic, not bargo.ts's own HTTP/mapping behavior (bargo.test.ts covers
// that directly).
vi.mock("./providers/bargo.js", async () => {
  const actual = await vi.importActual<typeof import("./providers/bargo.js")>("./providers/bargo.js");
  return { ...actual, fetchBargoTrades: vi.fn() };
});

// db.ts reads DATA_DIR at import time and opens a real sqlite file there, so point it
// at a throwaway directory instead of the app's real data/ folder -- same pattern as
// db.test.ts.
let tmpDir: string;
let db: (typeof import("./db.js"))["db"];
let ingestCongressTrades: (typeof import("./congressTradesIngest.js"))["ingestCongressTrades"];

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-congress-trades-test-"));
  process.env.DATA_DIR = tmpDir;
  ({ db } = await import("./db.js"));
  ({ ingestCongressTrades } = await import("./congressTradesIngest.js"));
});

afterAll(() => {
  db.close();
  rmSync(tmpDir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
});

beforeEach(() => {
  db.exec("DELETE FROM congress_trades");
});

const HOUSE_TRADE: NormalizedCongressTrade = {
  chamber: "house",
  memberName: "Jane Example",
  ownerType: "self",
  ticker: "ACME",
  assetDescription: "Acme Corporation - Common Stock",
  transactionType: "buy",
  transactionDate: "2026-01-05",
  disclosureDate: "2026-01-20",
  amountRangeLow: 1001,
  amountRangeHigh: 15000,
  amountRangeLabel: "$1,001 - $15,000",
  sourceUrl: "https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/2026/20000001.pdf",
  parseable: true,
};

// Typed as senateefd.ts's own NormalizedCongressTrade (transactionType, transactionDate and the
// amount range never null) so the Senate scanner mocks accept it; it still satisfies the
// nullable House-shaped contract the ingest takes.
const SENATE_TRADE: SenateTrade = {
  chamber: "senate",
  memberName: "John Doe",
  ownerType: "spouse",
  ticker: "WIDGE",
  assetDescription: "Widget Co - Common Stock",
  transactionType: "sell",
  transactionDate: "2026-02-01",
  disclosureDate: "2026-02-10",
  amountRangeLow: 15001,
  amountRangeHigh: 50000,
  amountRangeLabel: "$15,001 - $50,000",
  sourceUrl: "https://efdsearch.senate.gov/search/view/ptr/aaaa1111-0000-0000-0000-000000000001/",
  parseable: true,
};

type StoredRow = {
  chamber: string;
  member_name: string;
  owner_type: string;
  ticker: string | null;
  asset_description: string;
  transaction_type: string | null;
  transaction_date: string | null;
  disclosure_date: string;
  amount_range_low: number | null;
  amount_range_high: number | null;
  amount_range_label: string;
  source_url: string;
  parseable: number;
};

function allRows(): StoredRow[] {
  return db.prepare("SELECT * FROM congress_trades ORDER BY id").all() as StoredRow[];
}

describe("ingestCongressTrades", () => {
  it("persists a first-time batch with all normalized fields", () => {
    const result = ingestCongressTrades([HOUSE_TRADE]);

    expect(result).toEqual({ inserted: 1, skipped: 0 });
    const rows = allRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      chamber: "house",
      member_name: "Jane Example",
      owner_type: "self",
      ticker: "ACME",
      asset_description: "Acme Corporation - Common Stock",
      transaction_type: "buy",
      transaction_date: "2026-01-05",
      disclosure_date: "2026-01-20",
      amount_range_low: 1001,
      amount_range_high: 15000,
      amount_range_label: "$1,001 - $15,000",
      source_url: HOUSE_TRADE.sourceUrl,
      parseable: 1,
    });
  });

  it("does not create a duplicate row when the same filing's trade is re-ingested", () => {
    const first = ingestCongressTrades([HOUSE_TRADE]);
    const second = ingestCongressTrades([HOUSE_TRADE]);

    expect(first).toEqual({ inserted: 1, skipped: 0 });
    expect(second).toEqual({ inserted: 0, skipped: 1 });
    expect(allRows()).toHaveLength(1);
  });

  it("persists multiple trades from the same filing as distinct rows, and dedups each independently on re-run", () => {
    const sameFilingSecondTrade: NormalizedCongressTrade = {
      ...HOUSE_TRADE,
      ticker: "OTHR",
      assetDescription: "Other Corp - Common Stock",
      transactionDate: "2026-01-06",
    };

    const first = ingestCongressTrades([HOUSE_TRADE, sameFilingSecondTrade]);
    expect(first).toEqual({ inserted: 2, skipped: 0 });
    expect(allRows()).toHaveLength(2);

    const second = ingestCongressTrades([HOUSE_TRADE, sameFilingSecondTrade]);
    expect(second).toEqual({ inserted: 0, skipped: 2 });
    expect(allRows()).toHaveLength(2);
  });

  it("persists a mixed batch from both chambers, with trades from unrelated filings never colliding", () => {
    const result = ingestCongressTrades([HOUSE_TRADE, SENATE_TRADE]);

    expect(result).toEqual({ inserted: 2, skipped: 0 });
    const rows = allRows();
    expect(rows.map((r) => r.chamber).sort()).toEqual(["house", "senate"]);

    // Re-running the same mixed batch dedups both rows, not just one.
    const second = ingestCongressTrades([HOUSE_TRADE, SENATE_TRADE]);
    expect(second).toEqual({ inserted: 0, skipped: 2 });
    expect(allRows()).toHaveLength(2);
  });

  // eodgooch/OpenTerminal#131 code review finding: Bargo's sourceUrl (filing_portal) is "always the same
  // generic chamber-level URL ... never a per-filing link" (bargo.ts's mapBargoTrade
  // comment) -- every trade in a Bargo batch shares one sourceUrl, unlike House/Senate's
  // own per-filing sourceUrl. dailyCongressTradesSync re-fetches Bargo's sliding "most
  // recent N" window fresh every day, so a given real trade's raw position among same-
  // sourceUrl trades shifts as newer trades push it down the list between runs. A dedup
  // key built from pure array position (rather than content-based grouping) would treat
  // that shift as a brand-new row and duplicate it -- this test pins the fix.
  it("does not duplicate a same-sourceUrl trade when its position within that sourceUrl shifts between runs (Bargo's shared filing_portal URL)", () => {
    const sharedSourceUrl = "https://efdsearch.senate.gov/search/";
    const bargoTradeA: NormalizedCongressTrade = {
      ...SENATE_TRADE,
      ticker: "AAA",
      memberName: "Member A",
      transactionDate: "2026-11-01",
      sourceUrl: sharedSourceUrl,
    };
    const bargoTradeB: NormalizedCongressTrade = {
      ...SENATE_TRADE,
      ticker: "BBB",
      memberName: "Member B",
      transactionDate: "2026-11-02",
      sourceUrl: sharedSourceUrl,
    };
    const bargoTradeNew: NormalizedCongressTrade = {
      ...SENATE_TRADE,
      ticker: "CCC",
      memberName: "Member C (new today)",
      transactionDate: "2026-12-01",
      sourceUrl: sharedSourceUrl,
    };

    // Day 1: Bargo's window returns [A, B] (A at position 0, B at position 1).
    const first = ingestCongressTrades([bargoTradeA, bargoTradeB]);
    expect(first).toEqual({ inserted: 2, skipped: 0 });

    // Day 2: a new trade sorts ahead of both, shifting A to position 1 and B to
    // position 2 within the same shared sourceUrl -- despite neither A nor B actually
    // changing.
    const second = ingestCongressTrades([bargoTradeNew, bargoTradeA, bargoTradeB]);

    expect(second).toEqual({ inserted: 1, skipped: 2 }); // only the genuinely new trade
    expect(allRows()).toHaveLength(3); // A, B, and the new one -- no duplicates of A/B
  });

  it("stores a null transaction_type/transaction_date for an unparseable House filing, rather than coercing a placeholder", () => {
    const unparseable: NormalizedCongressTrade = {
      ...HOUSE_TRADE,
      ticker: null,
      assetDescription: "",
      transactionType: null,
      transactionDate: null,
      amountRangeLow: null,
      amountRangeHigh: null,
      amountRangeLabel: "",
      parseable: false,
    };

    ingestCongressTrades([unparseable]);

    const rows = allRows();
    expect(rows[0].transaction_type).toBeNull();
    expect(rows[0].transaction_date).toBeNull();
    expect(rows[0].amount_range_low).toBeNull();
    expect(rows[0].amount_range_high).toBeNull();
    expect(rows[0].parseable).toBe(0);
  });
});

describe("backfillCongressTrades", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("backfills the current calendar year plus the prior full year across both chambers, and persists every trade", async () => {
    const { houseTrades } = await import("./providers/houseClerk.js");
    const { fetchSenatePtrTradesSince } = await import("./providers/senateefd.js");
    const { backfillCongressTrades } = await import("./congressTradesIngest.js");

    const house2025Trade: NormalizedCongressTrade = {
      ...HOUSE_TRADE,
      disclosureDate: "2025-03-01",
      sourceUrl: "https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/2025/20000002.pdf",
    };
    vi.mocked(houseTrades).mockImplementation(async (year: number) => (year === 2025 ? [house2025Trade] : [HOUSE_TRADE]));
    vi.mocked(fetchSenatePtrTradesSince).mockResolvedValue([SENATE_TRADE]);

    const result = await backfillCongressTrades(new Date("2026-06-15T00:00:00Z"));

    expect(houseTrades).toHaveBeenCalledWith(2025);
    expect(houseTrades).toHaveBeenCalledWith(2026);
    expect(fetchSenatePtrTradesSince).toHaveBeenCalledWith("2025-01-01");

    expect(result.house).toEqual([
      { year: 2025, fetched: 1, inserted: 1, skipped: 0 },
      { year: 2026, fetched: 1, inserted: 1, skipped: 0 },
    ]);
    expect(result.senate).toEqual({ fetched: 1, inserted: 1, skipped: 0 });
    expect(allRows()).toHaveLength(3);
  });

  it("re-running the backfill against the same upstream data does not create duplicate rows", async () => {
    const { houseTrades } = await import("./providers/houseClerk.js");
    const { fetchSenatePtrTradesSince } = await import("./providers/senateefd.js");
    const { backfillCongressTrades } = await import("./congressTradesIngest.js");

    vi.mocked(houseTrades).mockResolvedValue([HOUSE_TRADE]);
    vi.mocked(fetchSenatePtrTradesSince).mockResolvedValue([SENATE_TRADE]);

    const first = await backfillCongressTrades(new Date("2026-06-15T00:00:00Z"));
    const second = await backfillCongressTrades(new Date("2026-06-15T00:00:00Z"));

    expect(first.senate.inserted).toBe(1);
    expect(second.senate.inserted).toBe(0);
    expect(second.senate.skipped).toBe(1);
    expect(second.house.every((h) => h.inserted === 0 && h.skipped === 1)).toBe(true);
    expect(allRows()).toHaveLength(2); // one House row + one Senate row, not duplicated
  });

  // ADR-0007 / eodgooch/OpenTerminal#131: Bargo's free tier can't serve anything past its ~3-month ceiling,
  // so it has no role in the historical backfill window at all -- it must never even be
  // attempted here, unlike dailyCongressTradesSync below.
  it("never calls Bargo for the historical backfill window's Senate fetch", async () => {
    const { houseTrades } = await import("./providers/houseClerk.js");
    const { fetchSenatePtrTradesSince } = await import("./providers/senateefd.js");
    const { fetchBargoTrades } = await import("./providers/bargo.js");
    const { backfillCongressTrades } = await import("./congressTradesIngest.js");

    vi.mocked(houseTrades).mockResolvedValue([]);
    vi.mocked(fetchSenatePtrTradesSince).mockResolvedValue([SENATE_TRADE]);

    await backfillCongressTrades(new Date("2026-06-15T00:00:00Z"));

    expect(fetchSenatePtrTradesSince).toHaveBeenCalledTimes(1);
    expect(fetchBargoTrades).not.toHaveBeenCalled();
  });
});

// eodgooch/OpenTerminal#131 / ADR-0007: the daily sync's Senate fetch tries Bargo first (comfortably inside
// its ~3-month free-tier ceiling, since the daily job only ever needs "what's new since
// yesterday"), falling back to the direct senateefd.ts scraper's own "most recent
// filings" cursor (fetchRecentSenatePtrTrades) on failure or rate-limit -- never
// fetchSenatePtrTradesSince's backfill-window pager, which stays exclusive to
// backfillCongressTrades above. House is unchanged (still houseClerk.ts only; House's
// own Bargo fallback tier is eodgooch/OpenTerminal#132, not this ticket).
describe("dailyCongressTradesSync", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("uses Bargo as the Senate source when it succeeds, never calling the direct scraper", async () => {
    const { houseTrades } = await import("./providers/houseClerk.js");
    const { fetchBargoTrades } = await import("./providers/bargo.js");
    const { fetchRecentSenatePtrTrades, fetchSenatePtrTradesSince } = await import("./providers/senateefd.js");
    const { dailyCongressTradesSync } = await import("./congressTradesIngest.js");

    vi.mocked(houseTrades).mockResolvedValue([HOUSE_TRADE]);
    vi.mocked(fetchBargoTrades).mockResolvedValue([SENATE_TRADE]);

    const result = await dailyCongressTradesSync(new Date("2026-06-15T00:00:00Z"));

    expect(fetchBargoTrades).toHaveBeenCalledTimes(1);
    expect(fetchRecentSenatePtrTrades).not.toHaveBeenCalled();
    expect(fetchSenatePtrTradesSince).not.toHaveBeenCalled();
    expect(result.senate).toEqual({ fetched: 1, inserted: 1, skipped: 0 });
    expect(allRows().some((r) => r.chamber === "senate")).toBe(true);
  });

  it("falls back to the direct scraper when Bargo fails, and still ingests successfully", async () => {
    const { houseTrades } = await import("./providers/houseClerk.js");
    const { fetchBargoTrades } = await import("./providers/bargo.js");
    const { fetchRecentSenatePtrTrades, fetchSenatePtrTradesSince } = await import("./providers/senateefd.js");
    const { dailyCongressTradesSync } = await import("./congressTradesIngest.js");

    vi.mocked(houseTrades).mockResolvedValue([]);
    vi.mocked(fetchBargoTrades).mockRejectedValue(new Error("bargo 500 for /trades"));
    vi.mocked(fetchRecentSenatePtrTrades).mockResolvedValue([SENATE_TRADE]);

    const result = await dailyCongressTradesSync(new Date("2026-06-15T00:00:00Z"));

    expect(fetchBargoTrades).toHaveBeenCalledTimes(1);
    expect(fetchRecentSenatePtrTrades).toHaveBeenCalledTimes(1);
    expect(fetchSenatePtrTradesSince).not.toHaveBeenCalled();
    expect(result.senate).toEqual({ fetched: 1, inserted: 1, skipped: 0 });
  });

  it("falls back to the direct scraper on a Bargo rate-limit error, same as any other failure", async () => {
    const { houseTrades } = await import("./providers/houseClerk.js");
    const { fetchBargoTrades, BargoRateLimitError } = await import("./providers/bargo.js");
    const { fetchRecentSenatePtrTrades } = await import("./providers/senateefd.js");
    const { dailyCongressTradesSync } = await import("./congressTradesIngest.js");

    vi.mocked(houseTrades).mockResolvedValue([]);
    vi.mocked(fetchBargoTrades).mockRejectedValue(new BargoRateLimitError("bargo: rate limited (429)"));
    vi.mocked(fetchRecentSenatePtrTrades).mockResolvedValue([SENATE_TRADE]);

    const result = await dailyCongressTradesSync(new Date("2026-06-15T00:00:00Z"));

    expect(fetchRecentSenatePtrTrades).toHaveBeenCalledTimes(1);
    expect(result.senate).toEqual({ fetched: 1, inserted: 1, skipped: 0 });
  });

  it("rejects cleanly, naming both providers, when both Bargo and the direct scraper fail", async () => {
    const { houseTrades } = await import("./providers/houseClerk.js");
    const { fetchBargoTrades } = await import("./providers/bargo.js");
    const { fetchRecentSenatePtrTrades } = await import("./providers/senateefd.js");
    const { dailyCongressTradesSync } = await import("./congressTradesIngest.js");

    vi.mocked(houseTrades).mockResolvedValue([]);
    vi.mocked(fetchBargoTrades).mockRejectedValue(new Error("bargo 500 for /trades"));
    vi.mocked(fetchRecentSenatePtrTrades).mockRejectedValue(new Error("senate efd: GET /search/home/ 500"));

    await expect(dailyCongressTradesSync(new Date("2026-06-15T00:00:00Z"))).rejects.toThrow(/bargo 500 for \/trades/);
    await expect(dailyCongressTradesSync(new Date("2026-06-15T00:00:00Z"))).rejects.toThrow(
      /senate efd: GET \/search\/home\/ 500/
    );
  });

  it("still fetches House via the same current+prior-year window as the historical backfill, unchanged", async () => {
    const { houseTrades } = await import("./providers/houseClerk.js");
    const { fetchBargoTrades } = await import("./providers/bargo.js");
    const { dailyCongressTradesSync } = await import("./congressTradesIngest.js");

    const house2025Trade: NormalizedCongressTrade = {
      ...HOUSE_TRADE,
      disclosureDate: "2025-03-01",
      sourceUrl: "https://disclosures-clerk.house.gov/public_disc/ptr-pdfs/2025/20000003.pdf",
    };
    vi.mocked(houseTrades).mockImplementation(async (year: number) => (year === 2025 ? [house2025Trade] : [HOUSE_TRADE]));
    vi.mocked(fetchBargoTrades).mockResolvedValue([]);

    const result = await dailyCongressTradesSync(new Date("2026-06-15T00:00:00Z"));

    expect(houseTrades).toHaveBeenCalledWith(2025);
    expect(houseTrades).toHaveBeenCalledWith(2026);
    expect(result.house).toEqual([
      { year: 2025, fetched: 1, inserted: 1, skipped: 0 },
      { year: 2026, fetched: 1, inserted: 1, skipped: 0 },
    ]);
  });
});

describe("houseTradesWithBargoFallback", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("returns the House Clerk scan's own trades, and never calls Bargo, when the scan succeeds", async () => {
    const { houseTrades } = await import("./providers/houseClerk.js");
    const { fetchBargoTrades } = await import("./providers/bargo.js");
    const { houseTradesWithBargoFallback } = await import("./congressTradesIngest.js");

    vi.mocked(houseTrades).mockResolvedValue([HOUSE_TRADE]);

    const trades = await houseTradesWithBargoFallback(2026);

    expect(trades).toEqual([HOUSE_TRADE]);
    expect(fetchBargoTrades).not.toHaveBeenCalled();
  });

  it("falls back to Bargo's House-filtered trades when the House Clerk scan fails", async () => {
    const { houseTrades } = await import("./providers/houseClerk.js");
    const { fetchBargoTrades } = await import("./providers/bargo.js");
    const { houseTradesWithBargoFallback } = await import("./congressTradesIngest.js");

    vi.mocked(houseTrades).mockRejectedValue(new Error("house clerk 500 for 2026FD.ZIP"));
    vi.mocked(fetchBargoTrades).mockResolvedValue([SENATE_TRADE /* chamber irrelevant for this fixture's purpose */]);

    const trades = await houseTradesWithBargoFallback(2026);

    expect(trades).toEqual([SENATE_TRADE]);
    expect(fetchBargoTrades).toHaveBeenCalledWith(
      expect.objectContaining({ chamber: "house", from: "2026-01-01", to: "2026-12-31" })
    );
  });

  it("throws a clean, descriptive error (not a crash) when both the House Clerk scan and the Bargo fallback fail", async () => {
    const { houseTrades } = await import("./providers/houseClerk.js");
    const { fetchBargoTrades } = await import("./providers/bargo.js");
    const { houseTradesWithBargoFallback } = await import("./congressTradesIngest.js");

    vi.mocked(houseTrades).mockRejectedValue(new Error("house clerk 500 for 2015FD.ZIP"));
    // Bargo's free tier only covers ~3 months, so an old backfill year comes back as a
    // clean empty success, not a thrown error -- this must still surface as "both tiers
    // came up empty" rather than silently returning zero trades as if that were real data.
    vi.mocked(fetchBargoTrades).mockResolvedValue([]);

    await expect(houseTradesWithBargoFallback(2015)).rejects.toThrow(/house-clerk/);
    await expect(houseTradesWithBargoFallback(2015)).rejects.toThrow(/bargo/);
  });
});
