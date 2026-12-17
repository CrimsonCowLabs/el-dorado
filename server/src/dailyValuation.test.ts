import { describe, expect, it, vi } from "vitest";
import type { CreditSpreadPosition, SingleLegPosition } from "./routes/portfolio.js";
import type { OptionQuote } from "./portfolioValues.js";

// Valuing a Portfolio at the close (ADR-0020, #56): stocks at the daily close, options at their
// mid or stale at their last known mark, a Credit Spread as its Legs. No market is reached. Most
// of these value through the job's price source (jobClosingPrices); "a price source" ones through
// a bare one, as backfill and revalue supply theirs (#106).
vi.mock("./routes/market.js", () => ({ getQuotesBySymbol: vi.fn(), getOptionChain: vi.fn() }));
const { optionMid, valuePortfolio } = await import("./dailyValuation.js");
const { jobClosingPrices } = await import("./dailyValuationJob.js");
type ClosingPrices = import("./dailyValuation.js").ClosingPrices;
type Price = import("./dailyValuation.js").Price;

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
  return jobClosingPrices({
    closes: new Map(Object.entries(closes)),
    quotes: (symbol, _exp, _type, strike) => quotes[k(symbol, strike)] ?? null,
    lastOptionPrice: ({ symbol, strike }) => marks[k(symbol, strike)] ?? null,
    fallbackPrice: (symbol) => fallbacks[symbol] ?? null,
  });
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
      incomplete: false,
      positions: [
        { symbol: "AAPL", instrumentType: "EQUITY", optionType: null, strike: null, expiration: null, quantity: 10, price: 210, value: 2100, stale: false, spread: null },
      ],
    });
  });

  it("values a Portfolio with nothing in it at its cash", () => {
    expect(valuePortfolio(DAY, { positions: [], cash: -50 }, prices())).toEqual({ ok: true, value: -50, cash: -50, positions: [], incomplete: false });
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

  it("values an option still held past its expiration at its intrinsic value from the underlying's close, not its mark (#107)", () => {
    const expiredPut = { ...put, expiration: "2026-12-11", markPrice: 7 };
    const r = valuePortfolio(DAY, { positions: [expiredPut], cash: 0 }, prices({ closes: { MSFT: 390 }, marks: { "MSFT 400": 9.5 } }));
    // A put: max(0, 400 − 390) × 2 × 100.
    expect(r.ok && r.positions[0]).toMatchObject({ price: 10, value: 2000, stale: false });
    const expiredCall = { ...put, optionType: "CALL", strike: 380, expiration: "2026-12-11" };
    const call = valuePortfolio(DAY, { positions: [expiredCall], cash: 0 }, prices({ closes: { MSFT: 390 }, quotes: { "MSFT 380": { bid: 1, ask: 2, last: 1 } } }));
    expect(call.ok && call.positions[0]).toMatchObject({ price: 10, value: 2000, stale: false });
    // Out of the money it is worthless.
    const otm = valuePortfolio(DAY, { positions: [{ ...expiredCall, strike: 395 }], cash: 0 }, prices({ closes: { MSFT: 390 } }));
    expect(otm).toMatchObject({ ok: true, value: 0, positions: [{ price: 0, value: 0, stale: false }] });
    // A short one is a liability: 2 written puts, 10 in the money, cost 2000 to close.
    const short = valuePortfolio(DAY, { positions: [{ ...expiredPut, quantity: -2 }], cash: 0 }, prices({ closes: { MSFT: 390 } }));
    expect(short).toMatchObject({ ok: true, value: -2000, positions: [{ price: 10, quantity: -2, value: -2000, stale: false }] });
  });

  it("values an option on its expiration day like any other, from its quote", () => {
    const today = { ...put, expiration: DAY };
    const r = valuePortfolio(DAY, { positions: [today], cash: 0 }, prices({ closes: { MSFT: 390 }, quotes: { "MSFT 400": { bid: 9, ask: 9.2, last: 3 } } }));
    expect(r.ok && r.positions[0]).toMatchObject({ price: 9.1, stale: false });
  });

  it("values an expired option whose underlying has no close that day as an unexpired one, at its last known mark", () => {
    const expired = { ...put, expiration: "2026-12-11" };
    const r = valuePortfolio(DAY, { positions: [expired], cash: 0 }, prices({ marks: { "MSFT 400": 9.5 } }));
    expect(r.ok && r.positions[0]).toMatchObject({ price: 9.5, value: 1900, stale: true });
    expect(valuePortfolio(DAY, { positions: [expired], cash: 0 }, prices())).toEqual({ ok: false, problem: "no price for MSFT 2026-12-11 400 PUT" });
  });

  it("doesn't take an underlying's stale price for its close when valuing an expired option", () => {
    const expired = { ...put, expiration: "2026-12-11" };
    const r = valuePortfolio(DAY, { positions: [expired], cash: 0 }, prices({ fallbacks: { MSFT: 390 }, marks: { "MSFT 400": 9.5 } }));
    expect(r.ok && r.positions[0]).toMatchObject({ price: 9.5, stale: true });
  });

  it("values an expired Credit Spread from its two Legs' intrinsic values", () => {
    const expired = { ...spread, expiration: "2026-12-11" };
    const r = valuePortfolio(DAY, { positions: [expired], cash: 1000 }, prices({ closes: { SPY: 497 }, marks: { "SPY 500": 9, "SPY 495": 1 } }));
    expect(r).toEqual({
      ok: true,
      // The short 500 put is worth 3, the long 495 put nothing: closing it would cost 3 × 100 × 2 = 600.
      value: 400,
      cash: 1000,
      incomplete: false,
      positions: [
        { symbol: "SPY", instrumentType: "OPTION", optionType: "PUT", strike: 500, expiration: "2026-12-11", quantity: -2, price: 3, value: -600, stale: false, spread: "SPY 2026-12-11 500/495 PUT" },
        { symbol: "SPY", instrumentType: "OPTION", optionType: "PUT", strike: 495, expiration: "2026-12-11", quantity: 2, price: 0, value: 0, stale: false, spread: "SPY 2026-12-11 500/495 PUT" },
      ],
    });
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
      incomplete: false,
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

describe("valuePortfolio, from a price source (#106)", () => {
  // A bare source, as backfill and revalue supply theirs: each instrument's price and staleness, or none.
  const source = (equities: Record<string, Price> = {}, options: Record<string, Price> = {}): ClosingPrices => ({
    equity: (symbol) => equities[symbol] ?? null,
    option: ({ symbol, strike }) => options[`${symbol} ${strike}`] ?? null,
  });
  const fresh = (price: number): Price => ({ price, stale: false });
  const stale = (price: number): Price => ({ price, stale: true });

  it("skips a closed Position: no price asked, no row", () => {
    const asked = vi.fn(() => null);
    const closed = [equity({ quantity: 0 }), { ...put, quantity: 0 }, { ...spread, quantity: 0 }];
    expect(valuePortfolio(DAY, { positions: closed, cash: 5 }, { equity: asked, option: asked })).toEqual({ ok: true, value: 5, cash: 5, positions: [], incomplete: false });
    expect(asked).not.toHaveBeenCalled();
  });

  it("takes the source's fresh price over a Broker's mark, and the mark over the source's stale price", () => {
    const at = (p: Price) => {
      const r = valuePortfolio(DAY, { positions: [equity({ markPrice: 205 })], cash: 0 }, source({ AAPL: p }));
      return r.ok && r.positions[0];
    };
    expect(at(fresh(210))).toMatchObject({ price: 210, stale: false });
    expect(at(stale(190))).toMatchObject({ price: 205, stale: true });
  });

  it("fails on an option with no price by default", () => {
    expect(valuePortfolio(DAY, { positions: [put], cash: 0 }, source())).toEqual({ ok: false, problem: "no price for MSFT 2027-01-15 400 PUT" });
  });

  it("leaves out an option, or a whole Credit Spread, with no price when the policy allows, and flags the day incomplete", () => {
    const r = valuePortfolio(
      DAY,
      { positions: [equity(), put, spread, { ...put, strike: null }], cash: 100 },
      source({ AAPL: fresh(200) }, { "SPY 500": stale(3) }),
      { unpricedOptions: "leave out" }
    );
    expect(r).toEqual({
      ok: true,
      value: 2100,
      cash: 100,
      positions: [{ symbol: "AAPL", instrumentType: "EQUITY", optionType: null, strike: null, expiration: null, quantity: 10, price: 200, value: 2000, stale: false, spread: null }],
      incomplete: true,
    });
  });

  it("still fails on a stock with no price when options may be left out", () => {
    expect(valuePortfolio(DAY, { positions: [put, equity()], cash: 0 }, source(), { unpricedOptions: "leave out" })).toEqual({ ok: false, problem: "no close for AAPL" });
  });
});
