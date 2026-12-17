// A Portfolio's value (ADR-0019, #55): its Positions' market value plus its cash, which is the
// Cash Balance of a manual Portfolio or the cash its Broker last reported for a Linked one. The
// pricing follows the Portfolio widget's: a live quote (or option chain price) first, then a
// Linked Portfolio's Broker mark, then the Position's own average cost, so a Position whose price
// can't be had counts at cost rather than at nothing. A Credit Spread counts as what closing it
// would cost (negative), or as its net credit received while either Leg's price is unknown.
import { getOptionChain, getQuotesBySymbol } from "./routes/market.js";
import type { CreditSpreadPosition, Position, SingleLegPosition } from "./routes/portfolio.js";

/** Where a Position's price comes from: one option contract, or one equity. */
export interface Prices {
  equity(symbol: string): number | null;
  option(symbol: string, expiration: string | null, optionType: string | null, strike: number): number | null;
}

/** Prices nothing, so every Position counts at its Broker mark or its cost. */
export const NO_PRICES: Prices = { equity: () => null, option: () => null };

/**
 * Where a Position's value came from (#104): a live quote or chain price, a Linked Portfolio's
 * Broker mark, or its own cost (a Credit Spread's net credit) when nothing else prices it.
 */
export type PriceSource = "live" | "mark" | "cost";

/** A Position's market value at `prices`, and which price it took. */
export interface PricedValue {
  value: number;
  priced: PriceSource;
}

function singleLegValue(p: SingleLegPosition, prices: Prices): PricedValue {
  const live =
    p.instrumentType === "OPTION"
      ? p.strike === null
        ? null
        : prices.option(p.symbol, p.expiration, p.optionType, p.strike)
      : prices.equity(p.symbol);
  const mark = p.markPrice ?? null;
  const [price, priced]: [number, PriceSource] = live !== null ? [live, "live"] : mark !== null ? [mark, "mark"] : [p.avgCost, "cost"];
  return { value: price * p.quantity * p.multiplier, priced };
}

function creditSpreadValue(p: CreditSpreadPosition, prices: Prices): PricedValue {
  const short = prices.option(p.symbol, p.expiration, p.optionType, p.shortStrike);
  const long = prices.option(p.symbol, p.expiration, p.optionType, p.longStrike);
  if (short === null || long === null) return { value: -p.netCredit, priced: "cost" };
  return { value: -(short - long) * p.multiplier * p.quantity, priced: "live" };
}

/** One Position's market value at `prices`, and which price it took. */
export function pricedPosition(p: Position, prices: Prices): PricedValue {
  return p.instrumentType === "CREDIT_SPREAD" ? creditSpreadValue(p as CreditSpreadPosition, prices) : singleLegValue(p as SingleLegPosition, prices);
}

/** The market value of `positions`, at `prices`. Zero for none. */
export function positionsValue(positions: readonly Position[], prices: Prices): number {
  return positions.reduce((sum, p) => sum + pricedPosition(p, prices).value, 0);
}

/** A Portfolio's value, as `GET /api/portfolios/values` lists it. */
export interface PortfolioValue {
  id: number;
  /** Its Positions' market value. */
  positionsValue: number;
  /** Its cash: the Cash Balance of a manual Portfolio, the Broker's reported cash of a Linked one. */
  cash: number;
  /** When its cash was last set (manual) or synced (Linked), or null if never. */
  cashAsOf: string | null;
  /** positionsValue + cash. */
  value: number;
}

/** A Portfolio's value from its Positions, cash and the prices given. */
export function portfolioValue(
  portfolio: { id: number; positions: readonly Position[]; cash: number; cashAsOf: string | null },
  prices: Prices
): PortfolioValue {
  const value = positionsValue(portfolio.positions, prices);
  return { id: portfolio.id, positionsValue: value, cash: portfolio.cash, cashAsOf: portfolio.cashAsOf, value: value + portfolio.cash };
}

const optionKey = (symbol: string, expiration: string | null) => `${symbol}|${expiration ?? ""}`;

/**
 * The one key option contracts are matched by, here and in the Daily Valuation: its symbol
 * (case-blind), expiration, type (any but PUT is a CALL) and strike.
 */
export function contractKey(c: { symbol: string; expiration: string | null; optionType: string | null; strike: number }): string {
  return `${c.symbol.trim().toUpperCase()}|${c.expiration ?? ""}|${c.optionType === "PUT" ? "PUT" : "CALL"}|${c.strike}`;
}

/** One option contract's quote from its chain: bid, ask and last trade, each null when the chain has none. */
export interface OptionQuote {
  bid: number | null;
  ask: number | null;
  last: number | null;
}

/** Looks up one option contract's quote, or null when its chain has no row for it. */
export type OptionQuotes = (symbol: string, expiration: string | null, optionType: string | null, strike: number) => OptionQuote | null;

/**
 * The quotes of every option contract in `positions` (single options and Credit Spreads' Legs):
 * one option chain per symbol and expiration. A chain that fails, or answers for another expiry
 * than the one asked (Yahoo's front month), quotes nothing.
 */
export async function fetchOptionQuotes(positions: readonly Position[]): Promise<OptionQuotes> {
  const chainKeys = new Map<string, { symbol: string; expiration: string | null }>();
  for (const p of positions) {
    if (p.instrumentType === "OPTION" || p.instrumentType === "CREDIT_SPREAD") chainKeys.set(optionKey(p.symbol, p.expiration), p);
  }
  const quotes = new Map<string, OptionQuote>();
  await Promise.all(
    [...chainKeys.values()].map(async ({ symbol, expiration }) => {
      try {
        const chain = await getOptionChain(symbol, expiration ?? undefined);
        if (expiration !== null && chain.selectedDate !== null && chain.selectedDate !== expiration) return;
        for (const [optionType, list] of [["CALL", chain.calls], ["PUT", chain.puts]] as const) {
          for (const r of list) {
            if (r.strike !== null) quotes.set(contractKey({ symbol, expiration, optionType, strike: r.strike }), { bid: r.bid, ask: r.ask, last: r.lastPrice });
          }
        }
      } catch {
        // Unquoted, like a chain with no rows.
      }
    })
  );
  return (symbol, expiration, optionType, strike) => quotes.get(contractKey({ symbol, expiration, optionType, strike })) ?? null;
}

/**
 * The live prices of every Position in `positions`: one quote request for all the equities and
 * one option chain per symbol and expiration, priced at its last trade. A quote or chain that
 * fails is left unpriced.
 */
export async function fetchPrices(positions: readonly Position[]): Promise<Prices> {
  const equities = [...new Set(positions.filter((p) => p.instrumentType !== "OPTION" && p.instrumentType !== "CREDIT_SPREAD").map((p) => p.symbol))];
  const [quotes, options] = await Promise.all([
    equities.length > 0 ? getQuotesBySymbol(equities).catch(() => new Map()) : Promise.resolve(new Map()),
    fetchOptionQuotes(positions),
  ]);
  return {
    equity: (symbol) => quotes.get(symbol)?.price ?? null,
    option: (symbol, expiration, optionType, strike) => options(symbol, expiration, optionType, strike)?.last ?? null,
  };
}
