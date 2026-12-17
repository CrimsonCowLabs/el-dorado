// Reading valuation history (ADR-0020, #109): the one way the chart (routes/valuations.ts) and the
// AI's get_valuation_history (llm/valuationTools.ts) read Daily Valuations. Ledger changes queued
// since the last read are settled first (settleLedgerChanges, dailyValuationRevalue.ts), so a
// back-dated Transaction or Spread Close shows in every stored day it is dated on or before, and
// neither reader can skip it. (A settle that fails is logged and its changes stay queued for the
// next read; this read gets the days as stored.) Then today's live values are read (#110), from the
// same Positions and prices as the Accounts page's Portfolio values (livePortfolioValues.ts), and
// the series are cut from them both (valuationHistory.ts), each ending at today's live value with
// its change over the range. (Live values that can't be had are logged and left out; the series
// end at their last stored day.)
//
// Its deps are re-valuing's and a source of live values. The route and the tool take the real ones
// (dailyValuationLive.ts), so no caller wires settling or pricing itself; its own test hands in a
// store, price source and live values of its own.
import { liveValuationHistoryDeps } from "./dailyValuationLive.js";
import { settleLedgerChanges, type RevalueDeps } from "./dailyValuationRevalue.js";
import { valuationHistory, type LiveValue, type ValuationHistory, type ValuationRange } from "./valuationHistory.js";

/** What reading history needs: the store, re-valuing's reads to settle ledger changes into it first, and today's live values. */
export interface ValuationHistoryDeps extends RevalueDeps {
  /** Each of these Portfolios' value now, as the Accounts page's Portfolio values have it. */
  liveValues(portfolioIds: readonly number[]): Promise<LiveValue[]>;
}

export interface ValuationHistoryRequest {
  /** The Portfolios whose series are read, each with its Account Type, which groups it. */
  portfolios: ReadonlyArray<{ id: number; accountType: string }>;
  range: ValuationRange;
  /** Today (ET, YYYY-MM-DD): the range ends on it, at the live values. */
  today: string;
}

export interface ValuationHistoryReader {
  /**
   * The series of `portfolios` over `range`, once every queued ledger change has been settled into
   * the stored days, each ending at today's live value.
   */
  read(request: ValuationHistoryRequest): Promise<ValuationHistory>;
}

export function valuationHistoryReader(deps: ValuationHistoryDeps = liveValuationHistoryDeps()): ValuationHistoryReader {
  return {
    async read({ portfolios, range, today }) {
      await settleLedgerChanges(deps);
      const ids = portfolios.map((p) => p.id);
      // Every Daily Valuation, not just the range's: whether a Portfolio counts on a day depends on its first one.
      const points = deps.store.list({ portfolioIds: ids });
      const live = await deps.liveValues(ids).catch((err: unknown) => {
        console.warn("[valuation-history] today's live values failed:", err instanceof Error ? err.message : err);
        return [];
      });
      return valuationHistory(points, portfolios, range, today, live);
    },
  };
}
