import { describe, expect, it } from "vitest";
import { gainParts, holdingName, holdingsPath, priceNote, quantityText, shareText, sortHoldings, type Holding } from "./holdings";

// Holdings (#104), as the Accounts page asks for and shows them.
const vti: Holding = {
  kind: "stock",
  key: "stock:VTI",
  symbol: "VTI",
  direction: "long",
  quantity: 40,
  avgCost: 230,
  value: 12000,
  cost: 9200,
  gain: 2800,
  gainPct: 2800 / 9200,
  share: 0.8,
  priced: "live",
  lines: [],
};
const put: Holding = {
  kind: "option",
  key: "option:1:SPY:PUT:90:2027-01-15",
  portfolioId: 1,
  portfolioName: "Brokerage",
  symbol: "SPY",
  optionType: "PUT",
  strike: 90,
  expiration: "2027-01-15",
  quantity: 2,
  avgCost: 3,
  value: 1000,
  cost: 600,
  gain: 400,
  gainPct: 400 / 600,
  share: 0.1,
  priced: "mark",
};
const spread: Holding = {
  kind: "credit_spread",
  key: "spread:1:s-1",
  portfolioId: 1,
  portfolioName: "Brokerage",
  symbol: "SPY",
  optionType: "PUT",
  expiration: "2027-01-15",
  shortStrike: 500,
  longStrike: 495,
  quantity: 1,
  value: -100,
  cost: -150,
  gain: 50,
  gainPct: 50 / 150,
  share: -0.01,
  priced: "cost",
};
const cash: Holding = { kind: "cash", key: "cash", value: 1500, share: 0.11, lines: [] };

describe("holdingsPath", () => {
  it("asks for every Portfolio's Holdings on Balance, and only a group's on its tile", () => {
    expect(holdingsPath({ kind: "total" })).toBe("/api/portfolios/holdings");
    expect(holdingsPath({ kind: "group", id: "retirement" })).toBe("/api/portfolios/holdings?group=retirement");
  });
  it("keeps every Portfolio's while one Portfolio is charted, as Balance then holds the tiles' place", () => {
    expect(holdingsPath({ kind: "portfolio", id: 3 })).toBe("/api/portfolios/holdings");
  });
});

describe("holdingName", () => {
  it("names a stock by its symbol, an option and a spread by their contract, and cash as Cash", () => {
    expect(holdingName(vti)).toBe("VTI");
    expect(holdingName({ ...vti, key: "stock:VTI:short", direction: "short", quantity: -5 })).toBe("VTI short");
    expect(holdingName(put)).toBe("SPY 2027-01-15 90 PUT");
    expect(holdingName(spread)).toBe("SPY 2027-01-15 500/495 PUT spread");
    expect(holdingName(cash)).toBe("Cash");
  });
});

describe("priceNote", () => {
  it("says nothing of a live price, and names a fallback", () => {
    expect(priceNote("live")).toBeNull();
    expect(priceNote("mark")).toBe("at Broker mark");
    expect(priceNote("cost")).toBe("at cost");
  });
});

describe("gainParts and shareText", () => {
  it("say a gain or loss by sign and arrow, its percent beside it", () => {
    expect(gainParts(vti)).toEqual({ amount: "+$2,800.00 ▲", percent: "+30.43%" });
    expect(gainParts({ gain: -50, gainPct: -0.25 })).toEqual({ amount: "−$50.00 ▼", percent: "−25.00%" });
    expect(gainParts({ gain: 0, gainPct: null })).toEqual({ amount: "$0.00", percent: null });
  });
  it("say a share of the total to one decimal, or a dash without a total", () => {
    expect(shareText(0.8)).toBe("80.0%");
    expect(shareText(-0.0123)).toBe("−1.2%");
    expect(shareText(null)).toBe("—");
  });
});

describe("quantityText", () => {
  it("shows whole shares whole and a fund's fractional shares to at most 4 places", () => {
    expect(quantityText(1200)).toBe("1,200");
    expect(quantityText(12.345678)).toBe("12.3457");
  });
});

describe("sortHoldings", () => {
  const rows = [put, cash, spread, vti];
  it("sorts by value, largest first, by default", () => {
    expect(sortHoldings(rows, { by: "value", descending: true }).map((r) => r.key)).toEqual(["stock:VTI", "cash", put.key, spread.key]);
  });
  it("sorts by name or by gain either way; cash, with no gain, goes last", () => {
    expect(sortHoldings(rows, { by: "name", descending: false }).map(holdingName)).toEqual([
      "Cash",
      "SPY 2027-01-15 500/495 PUT spread",
      "SPY 2027-01-15 90 PUT",
      "VTI",
    ]);
    expect(sortHoldings(rows, { by: "gain", descending: true }).map((r) => r.key)).toEqual(["stock:VTI", put.key, spread.key, "cash"]);
    expect(sortHoldings(rows, { by: "gain", descending: false }).map((r) => r.key)).toEqual([spread.key, put.key, "stock:VTI", "cash"]);
  });
  it("leaves the rows it was given as they were", () => {
    sortHoldings(rows, { by: "name", descending: false });
    expect(rows[0]).toBe(put);
  });
});
