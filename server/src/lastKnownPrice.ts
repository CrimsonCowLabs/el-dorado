// The last known price of a stock or fund in a Portfolio (#111): the one answer to "what was it
// last worth here", for a price with nothing fresher. A Positions Import sells a holding its file
// no longer lists at it (ADR-0024), and the Daily Valuation job's last try values a mutual fund
// with no close at it, stale (#102). Both ask through this function, so they agree on it.
import type { DailyValuationStore } from "./dailyValuationStore.js";

/** Where a last known price comes from: a Portfolio's Positions Imports and its Daily Valuations. */
export interface LastKnownPriceSources {
  /** A stock's or fund's last price in the Portfolio's latest Positions Import dated on or before `onOrBefore` that lists it priced, or null. */
  importedPrice(portfolioId: number, symbol: string, onOrBefore: string): number | null;
  store: Pick<DailyValuationStore, "lastEquityPrice">;
}

/** The calendar day after `date` (YYYY-MM-DD). */
const dayAfter = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/**
 * A stock's or fund's last known price in a Portfolio on `day` (YYYY-MM-DD, ET): its last price
 * in the Portfolio's latest Positions Import dated on or before `day` that lists it priced, else
 * its price in the Portfolio's latest Daily Valuation on or before `day` that holds it, else null.
 *
 * The bound is "on or before the day" for both: what was known by the end of it. A Positions
 * Import of a file dated `day` uses that day's own Daily Valuation (its close) if there is one; the
 * job valuing `day` never has one yet for a Portfolio it is valuing, so it gets the day before's.
 * An imported price comes first, even one older than the last Daily Valuation (ADR-0024, #102).
 */
export function lastKnownPrice(sources: LastKnownPriceSources, portfolioId: number, symbol: string, day: string): number | null {
  return sources.importedPrice(portfolioId, symbol, day) ?? sources.store.lastEquityPrice(portfolioId, symbol, dayAfter(day));
}
