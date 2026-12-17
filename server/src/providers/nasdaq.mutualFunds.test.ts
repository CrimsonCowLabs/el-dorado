import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// US mutual funds (FXAIX and the like) priced from Nasdaq's NAV (#102), against Nasdaq's
// responses for a fund, a stock and an ETF, served from __fixtures__/nasdaq by URL. A request for a
// file that isn't there gets Nasdaq's own answer for a symbol asked for under the wrong asset
// class: "Symbol not exists", with no data.
const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "__fixtures__", "nasdaq");
const SYMBOL_NOT_EXISTS = { data: null, message: null, status: { rCode: 400, bCodeMessage: [{ code: 1001, errorMessage: "Symbol not exists." }] } };

let requested: URL[];

function fixtureFor(url: URL): unknown {
  const parts = url.pathname.split("/");
  let name: string;
  if (url.pathname.startsWith("/api/autocomplete/slookup")) name = `slookup-${url.searchParams.get("search")}`;
  else name = `${parts[parts.length - 1]}-${parts[parts.length - 2]}-${url.searchParams.get("assetclass")}`;
  const file = path.join(FIXTURES, `${name}.json`);
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : SYMBOL_NOT_EXISTS;
}

let nasdaq: typeof import("./nasdaq.js");
beforeEach(async () => {
  vi.resetModules(); // a fresh asset-class cache for every test
  requested = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (raw: string) => {
      const url = new URL(raw);
      requested.push(url);
      return { ok: true, status: 200, json: async () => fixtureFor(url) };
    })
  );
  nasdaq = await import("./nasdaq.js");
});
afterEach(() => vi.unstubAllGlobals());

const assetClassesAsked = (endpoint: string) =>
  requested.filter((u) => u.pathname.endsWith(`/${endpoint}`)).map((u) => u.searchParams.get("assetclass"));

describe("a mutual fund's quote from Nasdaq", () => {
  it("asks for it as a mutual fund and answers its latest NAV, dated the day it is for", async () => {
    const q = await nasdaq.quote("FXAIX");
    expect(assetClassesAsked("info")).toEqual(["mutualfunds"]);
    expect(q).toMatchObject({
      symbol: "FXAIX",
      name: "Fidelity 500 Index Fund",
      price: 231.47,
      change: 1.12,
      changePercent: 0.49,
      previousClose: 230.35,
      // A NAV is the day's one price: its open, high and low too.
      open: 231.47,
      high: 231.47,
      low: 231.47,
      bid: null,
      ask: null,
      volume: null,
      week52High: 233.9,
      week52Low: 188.05,
      source: "nasdaq",
    });
    // The NAV is for Dec 15's close, whenever it is read.
    expect(nasdaq.isNavPriced("fxaix")).toBe(true);
    expect(new Date(q.time! * 1000).toLocaleDateString("en-CA", { timeZone: "America/New_York" })).toBe("2026-12-15");
  });
});

describe("a mutual fund's daily Price Bars from Nasdaq", () => {
  it("turns each day's NAV into a bar with open, high, low and close all equal to it", async () => {
    const bars = await nasdaq.dailyHistory("FXAIX", Date.parse("2026-12-10T00:00:00Z") / 1000);
    expect(assetClassesAsked("chart")).toEqual(["mutualfunds"]);
    expect(bars).toEqual([
      { time: Date.parse("2026-12-10T00:00:00Z") / 1000, open: 229.88, high: 229.88, low: 229.88, close: 229.88, volume: 0 },
      { time: Date.parse("2026-12-11T00:00:00Z") / 1000, open: 228.61, high: 228.61, low: 228.61, close: 228.61, volume: 0 },
      { time: Date.parse("2026-12-14T00:00:00Z") / 1000, open: 230.35, high: 230.35, low: 230.35, close: 230.35, volume: 0 },
      { time: Date.parse("2026-12-15T00:00:00Z") / 1000, open: 231.47, high: 231.47, low: 231.47, close: 231.47, volume: 0 },
    ]);
  });
});

describe("a stock and an ETF from Nasdaq, as before", () => {
  it("asks for a stock as a stock, with its quote as before and no quote time", async () => {
    const q = await nasdaq.quote("AAPL");
    expect(assetClassesAsked("info")).toEqual(["stocks"]);
    expect(nasdaq.isNavPriced("AAPL")).toBe(false);
    expect(q).toMatchObject({ price: 274.61, open: null, bid: 274.6, ask: 274.65, volume: 48213117, low: 272.33, high: 277.88, time: null });
  });

  it("keeps a stock's full bars and still drops a point with no open, high, low or close", async () => {
    const bars = await nasdaq.dailyHistory("AAPL", Date.parse("2026-12-14T00:00:00Z") / 1000);
    expect(assetClassesAsked("chart")).toEqual(["stocks"]);
    expect(bars).toEqual([
      { time: Date.parse("2026-12-14T00:00:00Z") / 1000, open: 274.02, high: 277.1, low: 273.55, close: 276.43, volume: 41229881 },
      { time: Date.parse("2026-12-15T00:00:00Z") / 1000, open: 276, high: 277.88, low: 272.33, close: 274.61, volume: 48213117 },
    ]);
  });

  it("asks for an ETF as an ETF", async () => {
    await nasdaq.quote("SPY").catch(() => null);
    expect(assetClassesAsked("info")).toEqual(["etf"]);
  });
});

// The Daily Valuation job's last try falls back to a stale price for a mutual fund only (#102), so
// it must know a fund for one even when nothing has quoted or charted it through Nasdaq since the
// server started (each test here starts with a fresh module, as a restart does): Nasdaq's symbol
// lookup answers then. A symbol whose asset class can't be found is never taken for a fund.
describe("whether a symbol is a mutual fund", () => {
  const lookups = () => requested.filter((u) => u.pathname.startsWith("/api/autocomplete/slookup")).length;

  it("asks Nasdaq's symbol lookup when nothing has quoted it since the server started", async () => {
    expect(await nasdaq.isMutualFund("fxaix")).toBe(true);
    expect(await nasdaq.isMutualFund("AAPL")).toBe(false);
    expect(await nasdaq.isMutualFund("SPY")).toBe(false);
    expect(lookups()).toBe(3);
  });

  it("doesn't ask again for a symbol Nasdaq has already found the asset class of", async () => {
    await nasdaq.quote("FXAIX");
    const before = lookups();
    expect(await nasdaq.isMutualFund("FXAIX")).toBe(true);
    expect(lookups()).toBe(before);
  });

  it("is false when the lookup doesn't know the symbol or can't be reached", async () => {
    expect(await nasdaq.isMutualFund("QZFUX")).toBe(false);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline");
      })
    );
    expect(await nasdaq.isMutualFund("VFIAX")).toBe(false);
  });
});
