import { describe, expect, it, vi } from "vitest";
import type { CreditSpreadPosition, SingleLegPosition } from "./routes/portfolio.js";

// The pure valuation is tested here without a market; fetchPrices' market calls are mocked.
const { getQuotesBySymbolMock, getOptionChainMock } = vi.hoisted(() => ({
  getQuotesBySymbolMock: vi.fn(),
  getOptionChainMock: vi.fn(),
}));
vi.mock("./routes/market.js", () => ({ getQuotesBySymbol: getQuotesBySymbolMock, getOptionChain: getOptionChainMock }));

const { NO_PRICES, fetchPrices, portfolioValue, positionsValue } = await import("./portfolioValues.js");

const equity = (over: Partial<SingleLegPosition> = {}): SingleLegPosition => ({
  symbol: "AAPL",
  instrumentType: "EQUITY",
  optionType: null,
  strike: null,
  expiration: null,
  quantity: 10,
  avgCost: 100,
  realizedPnl: 0,
  multiplier: 1,
  ...over,
});
const option: SingleLegPosition = equity({ instrumentType: "OPTION", optionType: "PUT", strike: 90, expiration: "2027-01-15", quantity: 2, avgCost: 3, multiplier: 100 });
const spread: CreditSpreadPosition = {
  spreadId: "spread-1",
  symbol: "SPY",
  instrumentType: "CREDIT_SPREAD",
  optionType: "PUT",
  expiration: "2027-01-15",
  shortStrike: 500,
  longStrike: 495,
  quantity: 1,
  shortQuantity: 1,
  longQuantity: 1,
  netCredit: 150,
  maxRisk: 350,
  realizedPnl: 0,
  multiplier: 100,
};

const prices = {
  equity: (s: string) => (s === "AAPL" ? 150 : null),
  option: (_s: string, _e: string | null, type: string | null, strike: number) =>
    type === "PUT" ? ({ 90: 5, 500: 2, 495: 1 } as Record<number, number>)[strike] ?? null : null,
};

describe("positionsValue", () => {
  it("is zero for an empty Portfolio", () => {
    expect(positionsValue([], prices)).toBe(0);
  });

  it("prices equities by quote and options by contract, times quantity and multiplier", () => {
    expect(positionsValue([equity(), option], prices)).toBe(150 * 10 + 5 * 2 * 100);
  });

  it("falls back to a Broker's mark, then to average cost, when there is no live price", () => {
    expect(positionsValue([equity({ markPrice: 120 })], NO_PRICES)).toBe(1200);
    expect(positionsValue([equity()], NO_PRICES)).toBe(1000);
  });

  it("values a short position negatively", () => {
    expect(positionsValue([equity({ quantity: -5 })], prices)).toBe(-750);
  });

  it("counts a Credit Spread as minus its cost to close, or minus its net credit while unpriced", () => {
    expect(positionsValue([spread], prices)).toBe(-(2 - 1) * 100);
    expect(positionsValue([spread], NO_PRICES)).toBe(-150);
  });
});

describe("portfolioValue", () => {
  it("adds the cash, negative included, to the Positions' value", () => {
    expect(portfolioValue({ id: 1, positions: [equity()], cash: -200, cashAsOf: "2026-12-01T00:00:00Z" }, prices)).toEqual({
      id: 1,
      positionsValue: 1500,
      cash: -200,
      cashAsOf: "2026-12-01T00:00:00Z",
      value: 1300,
    });
  });

  it("is just the cash for a Portfolio with no Positions", () => {
    expect(portfolioValue({ id: 2, positions: [], cash: 12000, cashAsOf: null }, prices).value).toBe(12000);
  });
});

describe("fetchPrices", () => {
  it("asks once for the equities and once per option chain, and reads each contract's last price", async () => {
    getQuotesBySymbolMock.mockResolvedValue(new Map([["AAPL", { price: 151 }]]));
    getOptionChainMock.mockResolvedValue({
      selectedDate: "2027-01-15",
      calls: [],
      puts: [
        { strike: 90, lastPrice: 4.5 },
        { strike: 500, lastPrice: 2.5 },
      ],
    });
    const p = await fetchPrices([equity(), equity(), option, { ...spread, symbol: "AAPL" }]);
    expect(getQuotesBySymbolMock).toHaveBeenCalledWith(["AAPL"]);
    expect(getOptionChainMock).toHaveBeenCalledTimes(1);
    expect(p.equity("AAPL")).toBe(151);
    expect(p.option("AAPL", "2027-01-15", "PUT", 90)).toBe(4.5);
    expect(p.option("AAPL", "2027-01-15", "CALL", 90)).toBeNull();
    expect(p.option("AAPL", "2027-01-15", "PUT", 495)).toBeNull();
  });

  it("leaves a failed quote or chain, or a chain for another expiry, unpriced", async () => {
    getQuotesBySymbolMock.mockRejectedValue(new Error("down"));
    getOptionChainMock.mockResolvedValue({ selectedDate: "2026-12-18", calls: [], puts: [{ strike: 90, lastPrice: 4.5 }] });
    const p = await fetchPrices([equity(), option]);
    expect(p.equity("AAPL")).toBeNull();
    expect(p.option("AAPL", "2027-01-15", "PUT", 90)).toBeNull();
  });
});
