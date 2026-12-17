// Valuing one Portfolio on one day (ADR-0020, #56, #106), kept free of I/O. The three paths that
// write Daily Valuations each supply only where prices come from, as a ClosingPrices source: the
// end-of-day job (dailyValuationJob.ts: the day's closes and option mids, with its fallbacks),
// backfill and Rebuild history (dailyValuationBackfill.ts: the day's closes, an option's price in
// the Portfolio's last Daily Valuation) and the revalue after a back-dated ledger change
// (dailyValuationRevalue.ts: the day's own stored prices). This module owns the rules they share:
//
// - A closed Position (quantity 0, #105) is skipped: it needs no price and has no row.
// - A stock or option is valued at the source's price for that day, if it has a fresh one; else at
//   a Linked Portfolio's Broker mark on the Position, stale; else at the source's stale price.
// - An option already past its expiration (one held through it, or a Credit Spread's Leg) is valued
//   at its intrinsic value from its underlying's fresh close that day (#107): a call at
//   max(0, close − strike), a put at max(0, strike − close), not stale, ahead of any quote or mark.
//   With no fresh close for the underlying it is priced as an unexpired one is.
// - A Credit Spread is valued as its two Legs, the sold one short, sharing a `spread` name.
// - A stock with no price at all means the Portfolio can't be valued that day: no made-up row.
// - An option (or either Leg of a Credit Spread) with no price fails the day too, unless the
//   caller's policy leaves it out, in which case the whole Position is left out and the day is
//   flagged incomplete.
// - The total is the Positions' value, summed as portfolioValues.ts sums it, plus cash.
import type { ValuedPosition } from "./dailyValuationStore.js";
import type { OptionQuote } from "./portfolioValues.js";
import type { CreditSpreadPosition, Position, SingleLegPosition } from "./routes/portfolio.js";

/** An instrument's price on the day being valued, and whether it wasn't that day's (stale). */
export interface Price {
  price: number;
  stale: boolean;
}

/** One option contract: a single option, or one Leg of a Credit Spread. */
export interface OptionContract {
  symbol: string;
  expiration: string | null;
  optionType: string | null;
  strike: number;
}

/** Where a day's prices come from: each instrument's price and whether it is stale, or null for none. */
export interface ClosingPrices {
  /** A stock's or fund's price on the day, or null. Also asked for an expired option's underlying. */
  equity(symbol: string): Price | null;
  /** One option contract's price on the day, or null. */
  option(contract: OptionContract): Price | null;
}

/** What to do with an option that has no price: fail the day (the job), or leave it out and flag the day incomplete (backfill, revalue). */
export type UnpricedOptions = "fail" | "leave out";

export type PortfolioValuation =
  | { ok: true; value: number; cash: number; positions: ValuedPosition[]; incomplete: boolean }
  | { ok: false; problem: string };

/** Halfway between bid and ask, or null without a two-sided quote: an option's fresh price from a quote. */
export function optionMid(quote: OptionQuote | null): number | null {
  if (!quote || quote.bid === null || quote.ask === null) return null;
  if (quote.bid < 0 || quote.ask <= 0 || quote.ask < quote.bid) return null;
  return (quote.bid + quote.ask) / 2;
}

/** Whether an option with this expiration (YYYY-MM-DD) expired before `date`: on its expiration day it hasn't yet. */
export function expiredBefore(expiration: string | null, date: string): boolean {
  return expiration !== null && expiration < date;
}

/**
 * An option contract's intrinsic value on `date` when it expired before that day and its
 * underlying has a fresh close: a call's max(0, close − strike), a put's max(0, strike − close).
 * Else null: it is priced as an unexpired one is.
 */
function intrinsicValueIfExpired(date: string, contract: OptionContract, prices: ClosingPrices): Price | null {
  if (!expiredBefore(contract.expiration, date)) return null;
  const type = contract.optionType?.toUpperCase();
  if (type !== "CALL" && type !== "PUT") return null;
  const close = prices.equity(contract.symbol);
  if (!close || close.stale) return null;
  const intrinsic = type === "CALL" ? close.price - contract.strike : contract.strike - close.price;
  return { price: Math.max(0, intrinsic), stale: false };
}

/** The source's fresh price, else the Broker's mark (stale), else the source's stale price. */
function withBrokerMark(found: Price | null, markPrice: number | undefined): Price | null {
  if (found && !found.stale) return found;
  return markPrice !== undefined ? { price: markPrice, stale: true } : found;
}

/** An option contract's name, such as "SPY 2027-01-15 500 PUT", or a Credit Spread's with "500/495" for `strike`. */
const describe = (c: { symbol: string; expiration: string | null; optionType: string | null }, strike: number | string) =>
  `${c.symbol} ${c.expiration ?? ""} ${strike} ${c.optionType ?? ""}`.replace(/\s+/g, " ").trim();

/** A Position's rows and value, or why it has none; `unpricedOption` when the caller's policy may leave it out. */
type Valued = { rows: ValuedPosition[]; value: number } | { problem: string; unpricedOption: boolean };

function optionRow(contract: OptionContract, price: Price, quantity: number, multiplier: number, spread: string | null): ValuedPosition {
  return {
    symbol: contract.symbol,
    instrumentType: "OPTION",
    optionType: contract.optionType,
    strike: contract.strike,
    expiration: contract.expiration,
    quantity,
    price: price.price,
    value: price.price * quantity * multiplier,
    stale: price.stale,
    spread,
  };
}

function valueSpread(date: string, s: CreditSpreadPosition, prices: ClosingPrices): Valued {
  const leg = (strike: number) => ({ symbol: s.symbol, expiration: s.expiration, optionType: s.optionType, strike });
  const short = leg(s.shortStrike);
  const long = leg(s.longStrike);
  const legPrice = (contract: OptionContract) => intrinsicValueIfExpired(date, contract, prices) ?? prices.option(contract);
  const shortPrice = legPrice(short);
  if (!shortPrice) return { problem: `no price for ${describe(s, s.shortStrike)}`, unpricedOption: true };
  const longPrice = legPrice(long);
  if (!longPrice) return { problem: `no price for ${describe(s, s.longStrike)}`, unpricedOption: true };
  const name = describe(s, `${s.shortStrike}/${s.longStrike}`);
  return {
    rows: [optionRow(short, shortPrice, -s.quantity, s.multiplier, name), optionRow(long, longPrice, s.quantity, s.multiplier, name)],
    // What closing it would cost, as portfolioValues.ts counts a Credit Spread.
    value: -(shortPrice.price - longPrice.price) * s.multiplier * s.quantity,
  };
}

function valueOption(date: string, o: SingleLegPosition, prices: ClosingPrices): Valued {
  if (o.strike === null) return { problem: `no strike for option ${o.symbol}`, unpricedOption: true };
  const contract = { symbol: o.symbol, expiration: o.expiration, optionType: o.optionType, strike: o.strike };
  const found = intrinsicValueIfExpired(date, contract, prices) ?? withBrokerMark(prices.option(contract), o.markPrice);
  if (!found) return { problem: `no price for ${describe(o, o.strike)}`, unpricedOption: true };
  const row = optionRow(contract, found, o.quantity, o.multiplier, null);
  return { rows: [row], value: row.value };
}

function valueEquity(e: SingleLegPosition, prices: ClosingPrices): Valued {
  const found = withBrokerMark(prices.equity(e.symbol), e.markPrice);
  if (!found) return { problem: `no close for ${e.symbol}`, unpricedOption: false };
  const value = found.price * e.quantity * e.multiplier;
  return {
    rows: [{ symbol: e.symbol, instrumentType: "EQUITY", optionType: null, strike: null, expiration: null, quantity: e.quantity, price: found.price, value, stale: found.stale, spread: null }],
    value,
  };
}

/** The Positions still held: all but the closed ones (quantity 0), which need no price (#105). */
export function openPositions<P extends Position>(positions: readonly P[]): P[] {
  return positions.filter((p) => p.quantity !== 0);
}

/**
 * One Portfolio's Daily Valuation on `date` (YYYY-MM-DD) from its Positions and cash at `prices`,
 * or why it can't be valued: the first Position with no price. An option with no price fails it
 * too unless `unpricedOptions` is "leave out", which leaves that Position out and flags the
 * valuation `incomplete`.
 */
export function valuePortfolio(
  date: string,
  holdings: { positions: readonly Position[]; cash: number },
  prices: ClosingPrices,
  { unpricedOptions = "fail" }: { unpricedOptions?: UnpricedOptions } = {}
): PortfolioValuation {
  const rows: ValuedPosition[] = [];
  let total = 0;
  let incomplete = false;
  for (const p of openPositions(holdings.positions)) {
    const valued =
      p.instrumentType === "CREDIT_SPREAD"
        ? valueSpread(date, p as CreditSpreadPosition, prices)
        : p.instrumentType === "OPTION"
          ? valueOption(date, p as SingleLegPosition, prices)
          : valueEquity(p as SingleLegPosition, prices);
    if ("problem" in valued) {
      if (valued.unpricedOption && unpricedOptions === "leave out") {
        incomplete = true;
        continue;
      }
      return { ok: false, problem: valued.problem };
    }
    rows.push(...valued.rows);
    total += valued.value;
  }
  return { ok: true, value: total + holdings.cash, cash: holdings.cash, positions: rows, incomplete };
}
