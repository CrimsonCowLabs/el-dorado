import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";

// db.ts reads DATA_DIR at import time and opens a real sqlite file there --
// market.ts (the module under test) now imports db.js directly for the
// congress-trades route, so even the pure-function tests below must not
// statically import anything from market.js: that would load db.js against
// whatever DATA_DIR happens to be set (or isn't) at module-load time, ahead
// of the tmp-dir override below, and silently read/write the real dev
// database instead of a throwaway one (same failure mode portfolio.test.ts's
// own dynamic-import pattern avoids). So every binding from market.js/db.js
// is imported dynamically inside the top-level beforeAll below, after
// DATA_DIR is pointed at a fresh tmp dir, and shared by every describe block
// in this file.
let tmpDir: string;
let db: (typeof import("../db.js"))["db"];
let marketRouter: (typeof import("./market.js"))["marketRouter"];
let parseCongressTradesFilter: (typeof import("./market.js"))["parseCongressTradesFilter"];
let buildCongressTradesQuery: (typeof import("./market.js"))["buildCongressTradesQuery"];

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-congress-trades-test-"));
  process.env.DATA_DIR = tmpDir;
  ({ db } = await import("../db.js"));
  ({ marketRouter, parseCongressTradesFilter, buildCongressTradesQuery } = await import("./market.js"));
});

afterAll(() => {
  db.close();
  rmSync(tmpDir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
});

// Issue eodgooch/OpenTerminal#113's GET /api/congress-trades needs to turn arbitrary (and possibly
// malicious/malformed) query-string values into a safe, narrow filter shape
// before any SQL gets built from it. These tests cover that parsing seam in
// isolation, independent of the DB/route wiring (see the "GET /congress-trades
// (route)" describe block below, and market.test.ts, for the route-level tests).
describe("parseCongressTradesFilter", () => {
  it("returns an all-null filter when no query params are given", () => {
    expect(parseCongressTradesFilter({})).toEqual({
      chamber: null,
      transactionType: null,
      from: null,
      to: null,
      ticker: null,
    });
  });

  it("uppercases a ticker, matching the casing the house/senate scanners store it in", () => {
    expect(parseCongressTradesFilter({ ticker: "aapl" }).ticker).toBe("AAPL");
    expect(parseCongressTradesFilter({ ticker: "MSFT" }).ticker).toBe("MSFT");
  });

  it("trims whitespace and treats an empty/blank ticker as unfiltered rather than erroring", () => {
    expect(parseCongressTradesFilter({ ticker: "  tsla  " }).ticker).toBe("TSLA");
    expect(parseCongressTradesFilter({ ticker: "" }).ticker).toBeNull();
    expect(parseCongressTradesFilter({ ticker: "   " }).ticker).toBeNull();
  });

  it("recognizes a valid chamber and lowercases it", () => {
    expect(parseCongressTradesFilter({ chamber: "HOUSE" }).chamber).toBe("house");
    expect(parseCongressTradesFilter({ chamber: "senate" }).chamber).toBe("senate");
  });

  it("ignores an unrecognized chamber value (e.g. 'both', or a typo) instead of erroring", () => {
    expect(parseCongressTradesFilter({ chamber: "both" }).chamber).toBeNull();
    expect(parseCongressTradesFilter({ chamber: "hosue" }).chamber).toBeNull();
  });

  it("recognizes buy/sell but not the schema's third enum value 'exchange' (not a filterable type per the issue)", () => {
    expect(parseCongressTradesFilter({ type: "buy" }).transactionType).toBe("buy");
    expect(parseCongressTradesFilter({ type: "SELL" }).transactionType).toBe("sell");
    expect(parseCongressTradesFilter({ type: "exchange" }).transactionType).toBeNull();
  });

  it("accepts a well-formed from/to date and rejects a malformed one", () => {
    expect(parseCongressTradesFilter({ from: "2026-01-01", to: "2026-06-30" })).toMatchObject({
      from: "2026-01-01",
      to: "2026-06-30",
    });
    expect(parseCongressTradesFilter({ from: "not-a-date" }).from).toBeNull();
  });
});

describe("buildCongressTradesQuery", () => {
  it("builds an unfiltered, parameterized query when the filter is empty", () => {
    const { sql, params } = buildCongressTradesQuery({
      chamber: null,
      transactionType: null,
      from: null,
      to: null,
      ticker: null,
    });
    expect(sql).not.toContain("WHERE");
    expect(params).toEqual([]);
  });

  it("combines every provided filter into one parameterized WHERE clause, never string-interpolated", () => {
    const { sql, params } = buildCongressTradesQuery({
      chamber: "senate",
      transactionType: "buy",
      from: "2026-01-01",
      to: "2026-06-30",
      ticker: "AAPL",
    });
    expect(sql).toContain("chamber = ?");
    expect(sql).toContain("transaction_type = ?");
    expect(sql).toContain("disclosure_date >= ?");
    expect(sql).toContain("disclosure_date <= ?");
    expect(sql).toContain("ticker = ?");
    expect(sql).not.toContain("senate");
    expect(sql).not.toContain("2026-01-01");
    expect(sql).not.toContain("AAPL");
    expect(params).toEqual(["senate", "buy", "2026-01-01", "2026-06-30", "AAPL"]);
  });

  it("filters on ticker alone when it's the only provided filter", () => {
    const { sql, params } = buildCongressTradesQuery({
      chamber: null,
      transactionType: null,
      from: null,
      to: null,
      ticker: "MSFT",
    });
    expect(sql).toContain("WHERE ticker = ?");
    expect(params).toEqual(["MSFT"]);
  });
});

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

describe("GET /congress-trades (route)", () => {
  beforeAll(() => {
    const insert = db.prepare(`
      INSERT INTO congress_trades
        (dedup_key, chamber, member_name, owner_type, ticker, asset_description, transaction_type,
         transaction_date, disclosure_date, amount_range_low, amount_range_high, amount_range_label,
         source_url, parseable)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    // A normal, fully-parsed House equity buy.
    insert.run(
      "house-1", "house", "Jane Smith", "self", "AAPL", "Apple Inc.", "buy",
      "2026-01-05", "2026-01-20", 1001, 15000, "$1,001-$15,000", "https://example.com/house-1.pdf", 1
    );
    // A Senate sale by a spouse, bigger range, later disclosure.
    insert.run(
      "senate-1", "senate", "John Doe", "spouse", "MSFT", "Microsoft Corp.", "sell",
      "2026-02-01", "2026-02-10", 50001, 100000, "$50,001-$100,000", "https://example.com/senate-1.pdf", 1
    );
    // An unparseable House paper filing: no ticker/type/date/amount, but it still
    // has a disclosure_date and a source_url -- see db.ts's comment on why these
    // columns are nullable.
    insert.run(
      "house-2", "house", "Pat Lee", "dependent-child", null, "See filing PDF", null,
      null, "2026-03-01", null, null, "Over $1,000,000", "https://example.com/house-2.pdf", 0
    );
  });

  it("returns every stored trade, newest-disclosed-first, with camelCase fields and a boolean parseable flag", () => {
    const req = { query: {} } as unknown as Request;
    const res = fakeRes();
    getHandler("/congress-trades")(req, res, () => {});
    const body = (res.json as any).mock.calls[0][0];
    expect(body).toHaveLength(3);
    expect(body.map((t: any) => t.disclosureDate)).toEqual(["2026-03-01", "2026-02-10", "2026-01-20"]);
    const unparseable = body.find((t: any) => t.chamber === "house" && t.ticker === null);
    expect(unparseable).toMatchObject({
      memberName: "Pat Lee",
      ownerType: "dependent-child",
      ticker: null,
      assetDescription: "See filing PDF",
      transactionType: null,
      transactionDate: null,
      amountRangeLow: null,
      amountRangeLabel: "Over $1,000,000",
      sourceUrl: "https://example.com/house-2.pdf",
      parseable: false,
    });
  });

  it("filters by chamber", () => {
    const req = { query: { chamber: "senate" } } as unknown as Request;
    const res = fakeRes();
    getHandler("/congress-trades")(req, res, () => {});
    const body = (res.json as any).mock.calls[0][0];
    expect(body).toHaveLength(1);
    expect(body[0].memberName).toBe("John Doe");
  });

  it("filters by transaction type", () => {
    const req = { query: { type: "sell" } } as unknown as Request;
    const res = fakeRes();
    getHandler("/congress-trades")(req, res, () => {});
    const body = (res.json as any).mock.calls[0][0];
    expect(body).toHaveLength(1);
    expect(body[0].ticker).toBe("MSFT");
  });

  it("filters by disclosure-date range", () => {
    const req = { query: { from: "2026-02-01", to: "2026-02-28" } } as unknown as Request;
    const res = fakeRes();
    getHandler("/congress-trades")(req, res, () => {});
    const body = (res.json as any).mock.calls[0][0];
    expect(body).toHaveLength(1);
    expect(body[0].memberName).toBe("John Doe");
  });

  // Issue eodgooch/OpenTerminal#114's symbol-scoped mode: only a row with a resolved ticker
  // matching the active symbol should show up. The seeded batch above
  // (house-1/AAPL, senate-1/MSFT, house-2/null-ticker) already mirrors the
  // "mixed batch including a null-ticker row" the issue asks for -- this
  // reuses it rather than seeding a second, separate fixture.
  it("filters by ticker, excluding both a non-matching ticker and the null-ticker (unresolved) row", () => {
    const req = { query: { ticker: "aapl" } } as unknown as Request;
    const res = fakeRes();
    getHandler("/congress-trades")(req, res, () => {});
    const body = (res.json as any).mock.calls[0][0];
    expect(body).toHaveLength(1);
    expect(body[0].memberName).toBe("Jane Smith");
    expect(body[0].ticker).toBe("AAPL");
  });

  it("returns no rows for a ticker with no resolved matches, including never matching a null-ticker row", () => {
    const req = { query: { ticker: "GOOG" } } as unknown as Request;
    const res = fakeRes();
    getHandler("/congress-trades")(req, res, () => {});
    const body = (res.json as any).mock.calls[0][0];
    expect(body).toEqual([]);
  });
});
