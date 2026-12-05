import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openSettingsStore, SETTINGS_TABLE_SQL, setSettingsStore, setStoredSetting } from "../config.js";
import { BargoRateLimitError, fetchBargoTrades, mapBargoTrade, type BargoTrade } from "./bargo.js";

// Minimal valid base used by the branch-coverage tests below -- only the field(s) each
// test cares about are overridden, to keep each test's intent legible at a glance.
const BASE_TRADE: BargoTrade = {
  member: "Jane Example",
  member_slug: "jane-example",
  chamber: "senate",
  state: "WV",
  ticker: "ZTS",
  asset: "Zoetis Inc. Class A Common Stock",
  type: "sale",
  amount_low: 1001,
  amount_high: 15000,
  amount_range: "$1,001 - $15,000",
  transaction_date: "2026-10-21",
  disclosure_date: "2026-11-04",
  est_price: 79.62,
  recent_price: 79.04,
  recent_price_date: "2026-12-01",
  perf_pct: -0.73,
  realized_return_pct: null,
  outcome: "flat_exit",
  filing_portal: "https://efdsearch.senate.gov/search/",
};

// Fixture trade objects below mirror a real /trades response captured by hand-fetching
// https://www.bargo.ai/free-apis/congress/v1/trades?limit=5 on 2026-12-02 (ticker/member
// values are real, as returned live, since this is a public STOCK Act disclosure feed).

describe("mapBargoTrade", () => {
  it("maps a clean purchase trade into the shared NormalizedCongressTrade shape", () => {
    const raw = {
      member: "David J. Taylor",
      member_slug: "david-j-taylor",
      chamber: "house" as const,
      state: "OH02",
      ticker: "LRCX",
      asset: "Lam Research Corporation - Common Stock (LRCX) [ST]",
      type: "purchase" as const,
      amount_low: 1001,
      amount_high: 15000,
      amount_range: "$1,001 - $15,000",
      transaction_date: "2026-11-24",
      disclosure_date: "2026-11-29",
      est_price: 196.16,
      recent_price: 207.14,
      recent_price_date: "2026-12-01",
      perf_pct: 5.6,
      realized_return_pct: null,
      outcome: "gain",
      filing_portal: "https://disclosures-clerk.house.gov/FinancialDisclosure",
    };

    expect(mapBargoTrade(raw)).toEqual({
      chamber: "house",
      memberName: "David J. Taylor",
      // Bargo's schema has no self/spouse/dependent-child distinction (confirmed live,
      // 2026-12-02: absent from both the OpenAPI schema and real sampled trades) --
      // "self" is a documented approximation, not a verified fact about this trade.
      ownerType: "self",
      ticker: "LRCX",
      assetDescription: "Lam Research Corporation - Common Stock (LRCX) [ST]",
      transactionType: "buy",
      transactionDate: "2026-11-24",
      disclosureDate: "2026-11-29",
      amountRangeLow: 1001,
      amountRangeHigh: 15000,
      amountRangeLabel: "$1,001 - $15,000",
      // Confirmed live (2026-12-02): every House-chamber trade sampled carries this exact
      // same generic Clerk portal URL, never a per-filing link -- see the module header.
      sourceUrl: "https://disclosures-clerk.house.gov/FinancialDisclosure",
      parseable: true,
    });
  });

  it("maps a sale trade's type to \"sell\" (confirmed via the live OpenAPI enum, not the 'purchase'-only doc example)", () => {
    const trade = mapBargoTrade({ ...BASE_TRADE, type: "sale" });
    expect(trade?.transactionType).toBe("sell");
    expect(trade?.parseable).toBe(true);
  });

  it("maps an exchange trade's type to \"exchange\"", () => {
    const trade = mapBargoTrade({ ...BASE_TRADE, type: "exchange" });
    expect(trade?.transactionType).toBe("exchange");
    expect(trade?.parseable).toBe(true);
  });

  it("returns null for a trade with no chamber, rather than fabricating one", () => {
    expect(mapBargoTrade({ ...BASE_TRADE, chamber: null })).toBeNull();
  });

  it("flags parseable: false (without dropping the row) when `type` is null or unrecognized", () => {
    const trade = mapBargoTrade({ ...BASE_TRADE, type: null });
    expect(trade?.transactionType).toBeNull();
    expect(trade?.parseable).toBe(false);
    // The rest of the row is still the real data, not zeroed out -- only the
    // discriminant flips, mirroring houseClerk.ts's buildParsedTrade/buildUnparseableTrade
    // split for a partially-unknown record.
    expect(trade?.ticker).toBe("ZTS");
  });

  it("flags parseable: false when amount_low/amount_high are null, even though type/transaction_date are present", () => {
    // houseClerk.ts's canonical NormalizedCongressTrade contract documents `parseable` as
    // the discriminant over all four of transactionType/transactionDate/amountRangeLow/
    // amountRangeHigh -- "always populated when it's true, and null when it's false" -- so
    // a trade missing just the amount bounds must not claim parseable: true.
    const trade = mapBargoTrade({ ...BASE_TRADE, amount_low: null, amount_high: null });
    expect(trade?.transactionType).toBe("sell");
    expect(trade?.transactionDate).toBe("2026-10-21");
    expect(trade?.amountRangeLow).toBeNull();
    expect(trade?.amountRangeHigh).toBeNull();
    expect(trade?.parseable).toBe(false);
  });

  it("defaults sourceUrl to \"\" when filing_portal is null, rather than inserting null into a NOT NULL column", () => {
    // Bargo's OpenAPI schema marks every Trade field nullable (see BargoTrade's own doc
    // comment) despite filing_portal's declared type being plain `string` -- this guards
    // the case where that's not just a schema-authoring quirk but a real possibility.
    const trade = mapBargoTrade({ ...BASE_TRADE, filing_portal: null });
    expect(trade?.sourceUrl).toBe("");
  });

  it("preserves a generic (non-per-filing) filing_portal verbatim as sourceUrl, for either chamber", () => {
    const houseTrade = mapBargoTrade({
      ...BASE_TRADE,
      chamber: "house",
      filing_portal: "https://disclosures-clerk.house.gov/FinancialDisclosure",
    });
    expect(houseTrade?.sourceUrl).toBe("https://disclosures-clerk.house.gov/FinancialDisclosure");

    const senateTrade = mapBargoTrade({ ...BASE_TRADE, chamber: "senate", filing_portal: "https://efdsearch.senate.gov/search/" });
    expect(senateTrade?.sourceUrl).toBe("https://efdsearch.senate.gov/search/");
  });
});

describe("fetchBargoTrades", () => {
  const ORIGINAL_KEY = process.env.BARGO_API_KEY;

  beforeEach(() => {
    delete process.env.BARGO_API_KEY;
  });

  afterEach(() => {
    if (ORIGINAL_KEY === undefined) delete process.env.BARGO_API_KEY;
    else process.env.BARGO_API_KEY = ORIGINAL_KEY;
    vi.unstubAllGlobals();
  });

  function mockFetchOnce(status: number, body: unknown) {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  /** The X-Api-Key header sent with the nth fetch, if any. */
  function sentKey(fetchMock: ReturnType<typeof vi.fn>, n = 0): string | undefined {
    return ((fetchMock.mock.calls[n][1] as RequestInit).headers as Record<string, string>)["X-Api-Key"];
  }

  it("encodes chamber/ticker/date-range filters as query params and maps the response", async () => {
    const fetchMock = mockFetchOnce(200, {
      trades: [{ ...BASE_TRADE, chamber: "senate", ticker: "ZTS" }],
      page: 0,
      limit: 1,
      count: 1,
    });

    const trades = await fetchBargoTrades({ chamber: "senate", ticker: "ZTS", from: "2026-01-01", to: "2026-12-01" });

    expect(trades).toEqual([mapBargoTrade({ ...BASE_TRADE, chamber: "senate", ticker: "ZTS" })]);
    const requestedUrl = new URL(fetchMock.mock.calls[0][0] as string);
    expect(requestedUrl.origin + requestedUrl.pathname).toBe("https://www.bargo.ai/free-apis/congress/v1/trades");
    expect(requestedUrl.searchParams.get("chamber")).toBe("senate");
    expect(requestedUrl.searchParams.get("ticker")).toBe("ZTS");
    expect(requestedUrl.searchParams.get("from")).toBe("2026-01-01");
    expect(requestedUrl.searchParams.get("to")).toBe("2026-12-01");
  });

  it("drops rows with no chamber (mapBargoTrade's null case) rather than throwing on the whole batch", async () => {
    mockFetchOnce(200, { trades: [{ ...BASE_TRADE, chamber: null }, BASE_TRADE], page: 0, limit: 2, count: 2 });
    const trades = await fetchBargoTrades();
    expect(trades).toHaveLength(1);
  });

  it("sends no auth header at all in keyless mode (Bargo works fine with zero key)", async () => {
    const fetchMock = mockFetchOnce(200, { trades: [], page: 0, limit: 100, count: 0 });
    await fetchBargoTrades();
    const headers = (fetchMock.mock.calls[0][1] as RequestInit).headers as Record<string, string>;
    expect(headers?.["X-Api-Key"]).toBeUndefined();
  });

  it("sends the optional BARGO_API_KEY as the X-Api-Key header (confirmed via the live OpenAPI ApiKeyHeader security scheme) when set", async () => {
    process.env.BARGO_API_KEY = "test-key";
    const fetchMock = mockFetchOnce(200, { trades: [], page: 0, limit: 100, count: 0 });
    await fetchBargoTrades();
    const headers = (fetchMock.mock.calls[0][1] as RequestInit).headers as Record<string, string>;
    expect(headers["X-Api-Key"]).toBe("test-key");
  });

  describe("with a stored BARGO_API_KEY Setting (ADR-0010, Settings › Advanced)", () => {
    let sqlite: Database.Database;

    beforeEach(() => {
      sqlite = new Database(":memory:");
      sqlite.exec(SETTINGS_TABLE_SQL);
      setSettingsStore(openSettingsStore(sqlite));
    });

    afterEach(() => {
      setSettingsStore(null);
      sqlite.close();
    });

    it("uses a key stored while the server runs on the very next request, with no restart", async () => {
      const fetchMock = mockFetchOnce(200, { trades: [], page: 0, limit: 100, count: 0 });
      await fetchBargoTrades();
      expect(sentKey(fetchMock)).toBeUndefined();

      setStoredSetting("BARGO_API_KEY", "stored-key");
      await fetchBargoTrades();
      expect(sentKey(fetchMock, 1)).toBe("stored-key");
    });

    it("prefers BARGO_API_KEY from env over the stored one", async () => {
      setStoredSetting("BARGO_API_KEY", "stored-key");
      process.env.BARGO_API_KEY = "env-key";
      const fetchMock = mockFetchOnce(200, { trades: [], page: 0, limit: 100, count: 0 });
      await fetchBargoTrades();
      expect(sentKey(fetchMock)).toBe("env-key");
    });
  });

  it("throws a BargoRateLimitError, distinguishable from a generic failure, on a 429 response", async () => {
    mockFetchOnce(429, { error: "Daily request budget reached." });
    await expect(fetchBargoTrades()).rejects.toThrow(BargoRateLimitError);
    await expect(fetchBargoTrades()).rejects.toThrow(/Daily request budget reached/);
  });

  it("throws a plain descriptive error (not a BargoRateLimitError) for a non-429 failure", async () => {
    mockFetchOnce(401, { error: "The supplied API key is invalid or revoked." });
    const err = await fetchBargoTrades().catch((e) => e);
    expect(err).not.toBeInstanceOf(BargoRateLimitError);
    expect(err.message).toMatch(/401/);
    expect(err.message).toMatch(/invalid or revoked/);
  });
});
