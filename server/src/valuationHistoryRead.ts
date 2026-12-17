// Reading valuation history (ADR-0020, #109): the one way the chart (routes/valuations.ts) and the
// AI's get_valuation_history (llm/valuationTools.ts) read Daily Valuations. Ledger changes queued
// since the last read are settled first (settleLedgerChanges, dailyValuationRevalue.ts), so a
// back-dated Transaction or Spread Close shows in every stored day it is dated on or before, and
// neither reader can skip it. (A settle that fails is logged and its changes stay queued for the
// next read; this read gets the days as stored.) The series are then cut from them
// (valuationHistory.ts).
//
// Its deps are re-valuing's. The route and the tool take the real ones (dailyValuationLive.ts), so
// no caller wires settling itself; its own test hands in a store and price source of its own.
import { liveRevalueDeps } from "./dailyValuationLive.js";
import { settleLedgerChanges, type RevalueDeps } from "./dailyValuationRevalue.js";
import { valuationHistory, type ValuationHistory, type ValuationRange } from "./valuationHistory.js";

/** What reading history needs: the store, and re-valuing's reads to settle ledger changes into it first. */
export type ValuationHistoryDeps = RevalueDeps;

export interface ValuationHistoryRequest {
  /** The Portfolios whose series are read, each with its Account Type, which groups it. */
  portfolios: ReadonlyArray<{ id: number; accountType: string }>;
  range: ValuationRange;
  /** Today (ET, YYYY-MM-DD): the range ends on it. */
  today: string;
}

export interface ValuationHistoryReader {
  /** The series of `portfolios` over `range`, once every queued ledger change has been settled into the stored days. */
  read(request: ValuationHistoryRequest): Promise<ValuationHistory>;
}

export function valuationHistoryReader(deps: ValuationHistoryDeps = liveRevalueDeps()): ValuationHistoryReader {
  return {
    async read({ portfolios, range, today }) {
      await settleLedgerChanges(deps);
      // Every Daily Valuation, not just the range's: whether a Portfolio counts on a day depends on its first one.
      const points = deps.store.list({ portfolioIds: portfolios.map((p) => p.id) });
      return valuationHistory(points, portfolios, range, today);
    },
  };
}
