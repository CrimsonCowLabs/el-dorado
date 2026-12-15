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

function singleLegValue(p: SingleLegPosition, prices: Prices): number {
  const live =
    p.instrumentType === "OPTION"
      ? p.strike === null
        ? null
        : prices.option(p.symbol, p.expiration, p.optionType, p.strike)
      : prices.equity(p.symbol);
  return (live ?? p.markPrice ?? p.avgCost) * p.quantity * p.multiplier;
}

function creditSpreadValue(p: CreditSpreadPosition, prices: Prices): number {
  const short = prices.option(p.symbol, p.expiration, p.optionType, p.shortStrike);
  const long = prices.option(p.symbol, p.expiration, p.optionType, p.longStrike);
  if (short === null || long === null) return -p.netCredit;
  return -(short - long) * p.multiplier * p.quantity;
}

/** The market value of `positions`, at `prices`. Zero for none. */
export function positionsValue(positions: readonly Position[], prices: Prices): number {
  return positions.reduce(
    (sum, p) =>
      sum + (p.instrumentType === "CREDIT_SPREAD" ? creditSpreadValue(p as CreditSpreadPosition, prices) : singleLegValue(p as SingleLegPosition, prices)),
    0
  );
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
const contractKey = (optionType: string | null, strike: number) => `${optionType === "PUT" ? "PUT" : "CALL"}|${strike}`;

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
  const chains = await Promise.all(
    [...chainKeys].map(async ([key, { symbol, expiration }]) => {
      const rows = new Map<string, OptionQuote>();
      try {
        const chain = await getOptionChain(symbol, expiration ?? undefined);
        if (expiration !== null && chain.selectedDate !== null && chain.selectedDate !== expiration) return [key, rows] as const;
        for (const [type, list] of [["CALL", chain.calls], ["PUT", chain.puts]] as const) {
          for (const r of list) if (r.strike !== null) rows.set(contractKey(type, r.strike), { bid: r.bid, ask: r.ask, last: r.lastPrice });
        }
      } catch {
        // Unquoted, like a chain with no rows.
      }
      return [key, rows] as const;
    })
  );
  const byChain = new Map(chains);
  return (symbol, expiration, optionType, strike) => byChain.get(optionKey(symbol, expiration))?.get(contractKey(optionType, strike)) ?? null;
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
