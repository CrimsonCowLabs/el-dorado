import { describe, expect, it, vi } from "vitest";
import type { CreditSpreadPosition, SingleLegPosition } from "./routes/portfolio.js";
import type { OptionQuote } from "./portfolioValues.js";

// Valuing a Portfolio at the close (ADR-0020, #56): stocks at the daily close, options at their
// mid or stale at their last known mark, a Credit Spread as its Legs. No market is reached.
vi.mock("./routes/market.js", () => ({ getQuotesBySymbol: vi.fn(), getOptionChain: vi.fn() }));
const { optionMid, valuePortfolio } = await import("./dailyValuation.js");
type ClosingPrices = import("./dailyValuation.js").ClosingPrices;

const DAY = "2026-12-14";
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
const put = equity({ symbol: "MSFT", instrumentType: "OPTION", optionType: "PUT", strike: 400, expiration: "2027-01-15", quantity: 2, avgCost: 3, multiplier: 100 });
const spread: CreditSpreadPosition = {
  spreadId: "spread-1",
  symbol: "SPY",
  instrumentType: "CREDIT_SPREAD",
  optionType: "PUT",
  expiration: "2027-01-15",
  shortStrike: 500,
  longStrike: 495,
  quantity: 2,
  shortQuantity: 2,
  longQuantity: 2,
  netCredit: 300,
  maxRisk: 700,
  realizedPnl: 0,
  multiplier: 100,
};

function prices({
  closes = {},
  quotes = {},
  marks = {},
  fallbacks = {},
}: {
  closes?: Record<string, number>;
  quotes?: Record<string, OptionQuote>;
  marks?: Record<string, number>;
  fallbacks?: Record<string, number>;
} = {}): ClosingPrices {
  const k = (symbol: string, strike: number) => `${symbol} ${strike}`;
  return {
    close: (symbol) => closes[symbol] ?? null,
    optionQuote: (symbol, _exp, _type, strike) => quotes[k(symbol, strike)] ?? null,
    lastMark: (symbol, _exp, _type, strike) => marks[k(symbol, strike)] ?? null,
    fallbackPrice: (symbol) => fallbacks[symbol] ?? null,
  };
}

describe("optionMid", () => {
  it("is halfway between bid and ask", () => {
    expect(optionMid({ bid: 1.2, ask: 1.4, last: 9 })).toBeCloseTo(1.3);
    expect(optionMid({ bid: 0, ask: 0.1, last: null })).toBeCloseTo(0.05);
  });
  it("is null without a two-sided quote", () => {
    expect(optionMid(null)).toBeNull();
    expect(optionMid({ bid: null, ask: 1, last: 1 })).toBeNull();
    expect(optionMid({ bid: 1, ask: null, last: 1 })).toBeNull();
    expect(optionMid({ bid: 0, ask: 0, last: 1 })).toBeNull();
    expect(optionMid({ bid: 2, ask: 1, last: 1 })).toBeNull();
  });
});

describe("valuePortfolio", () => {
  it("values stocks at the day's close, plus cash", () => {
    const result = valuePortfolio(DAY, { positions: [equity()], cash: 250 }, prices({ closes: { AAPL: 210 } }));
    expect(result).toEqual({
      ok: true,
      value: 2350,
      cash: 250,
      positions: [
        { symbol: "AAPL", instrumentType: "EQUITY", optionType: null, strike: null, expiration: null, quantity: 10, price: 210, value: 2100, stale: false, spread: null },
      ],
    });
  });

  it("values a Portfolio with nothing in it at its cash", () => {
    expect(valuePortfolio(DAY, { positions: [], cash: -50 }, prices())).toEqual({ ok: true, value: -50, cash: -50, positions: [] });
  });

  it("can't value a stock with no close for the day, unless its Broker reported a mark", () => {
    expect(valuePortfolio(DAY, { positions: [equity()], cash: 0 }, prices())).toEqual({ ok: false, problem: "no close for AAPL" });
    const linked = valuePortfolio(DAY, { positions: [equity({ markPrice: 205 })], cash: 0 }, prices());
    expect(linked.ok && linked.positions[0]).toMatchObject({ price: 205, value: 2050, stale: true });
  });

  it("values a stock or fund with no close and no mark at the fallback price, stale (#102)", () => {
    const r = valuePortfolio(DAY, { positions: [equity()], cash: 10 }, prices({ fallbacks: { AAPL: 190 } }));
    expect(r).toMatchObject({ ok: true, value: 1910, positions: [{ price: 190, value: 1900, stale: true }] });
    const marked = valuePortfolio(DAY, { positions: [equity({ markPrice: 205 })], cash: 0 }, prices({ fallbacks: { AAPL: 190 } }));
    expect(marked.ok && marked.positions[0]).toMatchObject({ price: 205, stale: true });
  });

  it("values an option at its mid", () => {
    const result = valuePortfolio(DAY, { positions: [put], cash: 0 }, prices({ quotes: { "MSFT 400": { bid: 4, ask: 5, last: 3 } } }));
    expect(result.ok && result.value).toBe(900);
    expect(result.ok && result.positions[0]).toMatchObject({ instrumentType: "OPTION", optionType: "PUT", strike: 400, quantity: 2, price: 4.5, value: 900, stale: false });
  });

  it("values an option with no quote at its last known mark, flagged stale", () => {
    const at = (p: ClosingPrices, position: SingleLegPosition = put) => {
      const r = valuePortfolio(DAY, { positions: [position], cash: 0 }, p);
      return r.ok ? r.positions[0] : r;
    };
    // The Broker's mark first, then the last Daily Valuation's price, then the last trade.
    expect(at(prices({ marks: { "MSFT 400": 3.5 } }), { ...put, markPrice: 3.9 })).toMatchObject({ price: 3.9, stale: true });
    expect(at(prices({ marks: { "MSFT 400": 3.5 }, quotes: { "MSFT 400": { bid: null, ask: null, last: 3.2 } } }))).toMatchObject({ price: 3.5, stale: true });
    expect(at(prices({ quotes: { "MSFT 400": { bid: null, ask: 4, last: 3.2 } } }))).toMatchObject({ price: 3.2, stale: true });
    expect(at(prices())).toEqual({ ok: false, problem: "no price for MSFT 2027-01-15 400 PUT" });
  });

  it("values an option still held past its expiration like any unquoted one, at its last known mark", () => {
    const expired = { ...put, expiration: "2026-12-11" };
    const r = valuePortfolio(DAY, { positions: [expired], cash: 0 }, prices({ closes: { MSFT: 390 }, marks: { "MSFT 400": 9.5 } }));
    expect(r.ok && r.positions[0]).toMatchObject({ price: 9.5, value: 1900, stale: true });
  });

  it("values a Credit Spread as its two Legs, the sold one short", () => {
    const result = valuePortfolio(
      DAY,
      { positions: [spread], cash: 1000 },
      prices({ quotes: { "SPY 500": { bid: 2, ask: 2.2, last: null } }, marks: { "SPY 495": 0.9 } })
    );
    expect(result).toEqual({
      ok: true,
      // Closing it would cost (2.1 - 0.9) × 100 × 2 = 240.
      value: 760,
      cash: 1000,
      positions: [
        { symbol: "SPY", instrumentType: "OPTION", optionType: "PUT", strike: 500, expiration: "2027-01-15", quantity: -2, price: 2.1, value: expect.closeTo(-420), stale: false, spread: "SPY 2027-01-15 500/495 PUT" },
        { symbol: "SPY", instrumentType: "OPTION", optionType: "PUT", strike: 495, expiration: "2027-01-15", quantity: 2, price: 0.9, value: expect.closeTo(180), stale: true, spread: "SPY 2027-01-15 500/495 PUT" },
      ],
    });
  });

  it("can't value a Portfolio with a Credit Spread Leg that has no price", () => {
    const result = valuePortfolio(DAY, { positions: [spread], cash: 0 }, prices({ quotes: { "SPY 500": { bid: 2, ask: 2.2, last: null } } }));
    expect(result).toEqual({ ok: false, problem: "no price for SPY 2027-01-15 495 PUT" });
  });

  it("totals what its rows add up to, plus cash", () => {
    const r = valuePortfolio(
      DAY,
      { positions: [equity(), put, spread], cash: 100 },
      prices({ closes: { AAPL: 200 }, quotes: { "MSFT 400": { bid: 1, ask: 1, last: null }, "SPY 500": { bid: 3, ask: 3, last: null }, "SPY 495": { bid: 1, ask: 1, last: null } } })
    );
    if (!r.ok) throw new Error(r.problem);
    expect(r.value).toBeCloseTo(r.positions.reduce((s, p) => s + p.value, 0) + 100);
  });
});
