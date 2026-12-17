// Valuing one Portfolio at the close (ADR-0020, #56), kept free of I/O: the end-of-day job
// (dailyValuationJob.ts) gathers the closes and quotes, and this works out each Position's
// closing price and the Portfolio's value. A stock or fund is valued at that day's daily close (a
// Linked Portfolio's Broker mark, else the caller's fallback price, flagged stale, when there is
// none). An option is valued at its mid;
// with no quote, at its last known mark (the Broker's, else its price in the Portfolio's last
// Daily Valuation, else its last trade), flagged stale; one already expired at its intrinsic value
// from the underlying's close. A Credit Spread is valued as its two Legs. A Position with no price
// at all means the Portfolio can't be valued that day: no made-up row is stored.
// The total is portfolioValues.ts's, the same sum GET /api/portfolios/values makes, at these prices.
import type { ValuedPosition } from "./dailyValuationStore.js";
import { portfolioValue, type OptionQuote, type Prices } from "./portfolioValues.js";
import type { CreditSpreadPosition, Position, SingleLegPosition } from "./routes/portfolio.js";

export interface ClosingPrices {
  /** `symbol`'s daily close on the day being valued, or null when there's no bar for that day. */
  close(symbol: string): number | null;
  /** One option contract's quote at the time of the job, or null. */
  optionQuote(symbol: string, expiration: string | null, optionType: string | null, strike: number): OptionQuote | null;
  /** One option contract's price in the Portfolio's last Daily Valuation before this day, or null. */
  lastMark(symbol: string, expiration: string | null, optionType: string | null, strike: number): number | null;
  /**
   * A stock's or fund's price to value it at, flagged stale, when it has neither a close nor a
   * Broker's mark (#102), or null when there's none to fall back on.
   */
  fallbackPrice(symbol: string): number | null;
}

export type PortfolioValuation =
  | { ok: true; value: number; cash: number; positions: ValuedPosition[] }
  | { ok: false; problem: string };

/** Halfway between bid and ask, or null without a two-sided quote. */
export function optionMid(quote: OptionQuote | null): number | null {
  if (!quote || quote.bid === null || quote.ask === null) return null;
  if (quote.bid < 0 || quote.ask <= 0 || quote.ask < quote.bid) return null;
  return (quote.bid + quote.ask) / 2;
}

type Priced = { price: number; stale: boolean };

function optionPrice(
  date: string,
  contract: { symbol: string; expiration: string | null; optionType: string | null; strike: number; markPrice?: number },
  prices: ClosingPrices
): Priced | null {
  const { symbol, expiration, optionType, strike } = contract;
  const quote = prices.optionQuote(symbol, expiration, optionType, strike);
  const mid = optionMid(quote);
  if (mid !== null) return { price: mid, stale: false };
  const mark = contract.markPrice ?? prices.lastMark(symbol, expiration, optionType, strike) ?? quote?.last ?? null;
  return mark === null ? null : { price: mark, stale: true };
}

function equityPrice(p: SingleLegPosition, prices: ClosingPrices): Priced | null {
  const close = prices.close(p.symbol);
  if (close !== null) return { price: close, stale: false };
  const fallback = p.markPrice ?? prices.fallbackPrice(p.symbol);
  return fallback === null ? null : { price: fallback, stale: true };
}

const describe = (p: { symbol: string; expiration: string | null; optionType: string | null }, strike: number | null) =>
  strike === null ? p.symbol : `${p.symbol} ${p.expiration ?? ""} ${strike} ${p.optionType ?? ""}`.replace(/\s+/g, " ").trim();

/**
 * One Portfolio's Daily Valuation on `date` (YYYY-MM-DD), from its Positions and cash at
 * `prices`, or why it can't be valued: the first Position with no price.
 */
export function valuePortfolio(date: string, holdings: { positions: readonly Position[]; cash: number }, prices: ClosingPrices): PortfolioValuation {
  const rows: ValuedPosition[] = [];
  const priced = new Map<string, number>();
  const key = (symbol: string, expiration: string | null, optionType: string | null, strike: number | null) =>
    `${symbol}|${expiration ?? ""}|${strike === null ? "" : optionType === "PUT" ? "PUT" : "CALL"}|${strike ?? ""}`;
  const leg = (
    p: { symbol: string; expiration: string | null; optionType: string | null; multiplier: number },
    strike: number,
    quantity: number,
    spread: string | null,
    markPrice?: number
  ): string | null => {
    const found = optionPrice(date, { ...p, strike, markPrice }, prices);
    if (!found) return `no price for ${describe(p, strike)}`;
    priced.set(key(p.symbol, p.expiration, p.optionType, strike), found.price);
    rows.push({
      symbol: p.symbol,
      instrumentType: "OPTION",
      optionType: p.optionType,
      strike,
      expiration: p.expiration,
      quantity,
      price: found.price,
      value: found.price * quantity * p.multiplier,
      stale: found.stale,
      spread,
    });
    return null;
  };

  for (const p of holdings.positions) {
    let problem: string | null = null;
    if (p.instrumentType === "CREDIT_SPREAD") {
      const s = p as CreditSpreadPosition;
      const spread = `${s.symbol} ${s.expiration ?? ""} ${s.shortStrike}/${s.longStrike} ${s.optionType ?? ""}`.replace(/\s+/g, " ").trim();
      problem = leg(s, s.shortStrike, -s.quantity, spread) ?? leg(s, s.longStrike, s.quantity, spread);
    } else if (p.instrumentType === "OPTION") {
      const o = p as SingleLegPosition;
      problem = o.strike === null ? `no strike for option ${o.symbol}` : leg(o, o.strike, o.quantity, null, o.markPrice);
    } else {
      const e = p as SingleLegPosition;
      const found = equityPrice(e, prices);
      if (!found) problem = `no close for ${e.symbol}`;
      else {
        priced.set(key(e.symbol, null, null, null), found.price);
        rows.push({
          symbol: e.symbol,
          instrumentType: "EQUITY",
          optionType: null,
          strike: null,
          expiration: null,
          quantity: e.quantity,
          price: found.price,
          value: found.price * e.quantity * e.multiplier,
          stale: found.stale,
          spread: null,
        });
      }
    }
    if (problem) return { ok: false, problem };
  }

  // Every Position is priced, so portfolioValue never falls back to a mark or the cost.
  const at: Prices = {
    equity: (symbol) => priced.get(key(symbol, null, null, null)) ?? null,
    option: (symbol, expiration, optionType, strike) => priced.get(key(symbol, expiration, optionType, strike)) ?? null,
  };
  const { value } = portfolioValue({ id: 0, positions: holdings.positions, cash: holdings.cash, cashAsOf: null }, at);
  return { ok: true, value, cash: holdings.cash, positions: rows };
}
