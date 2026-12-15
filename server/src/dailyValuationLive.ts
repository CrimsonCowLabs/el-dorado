// The real reads and writes behind the Daily Valuation job (ADR-0020, #56; dailyValuationJob.ts):
// terminal.db's Portfolios and Daily Valuations, the Brokers, the Workspace's watchlist, the shared
// Price Bar store (through the price-history service, so there's no second copy of stock prices)
// and option chains. Kept apart from the job so its tests never open a database or the market.
import { portfolioCash } from "./cashBalance.js";
import { mapWithConcurrency } from "./concurrency.js";
import { db } from "./db.js";
import type { DailyValuationDeps } from "./dailyValuationJob.js";
import { openDailyValuationStore } from "./dailyValuationStore.js";
import { isLinkedPortfolio, syncLinkedPortfolio } from "./linkedPortfolios.js";
import { brokerRegistry } from "./plugins/brokers.js";
import { fetchOptionQuotes } from "./portfolioValues.js";
import { priceHistory } from "./priceHistory.js";
import { computePositions } from "./routes/portfolio.js";
import type { WorkspaceStore } from "./workspace.js";

/** How many symbols' daily Price Bars are fetched at once. */
const REFRESH_CONCURRENCY = 4;

/** A daily Price Bar's time for an ET date: UTC midnight of it, as the store keys daily bars. */
export const dailyBarTime = (date: string) => Date.parse(`${date}T00:00:00Z`) / 1000;

/**
 * Brings each symbol's stored daily Price Bars up to date and answers its close on `date`, for the
 * symbols that have a bar for that day. One that fails is left out: a holding without a close
 * makes its Portfolio unvaluable until a retry.
 */
export async function refreshDailyCloses(symbols: string[], date: string): Promise<Map<string, number>> {
  const time = dailyBarTime(date);
  const found = await mapWithConcurrency(symbols, REFRESH_CONCURRENCY, async (symbol) => {
    try {
      // The 1Y window is the stored daily series, refreshed unless fresh. A refresh that failed
      // serves the stored bars as stale, whose bar for the day may be one still forming earlier.
      const { candles, stale } = await priceHistory.getHistoryWithFreshness(symbol, "1Y");
      if (stale) throw new Error("its refresh failed");
      const bar = candles.find((b) => b.time === time);
      return bar ? ([symbol, bar.close] as const) : null;
    } catch (err) {
      console.warn(`[daily-valuation] daily Price Bars for ${symbol} failed:`, err instanceof Error ? err.message : err);
      return null;
    }
  });
  return new Map(found.filter((f) => f !== null));
}

/** The job's reads and writes against the running server. */
export function liveDailyValuationDeps(workspace: WorkspaceStore): DailyValuationDeps {
  return {
    store: openDailyValuationStore(db),
    portfolioIds: () => (db.prepare("SELECT id FROM portfolios ORDER BY id").all() as Array<{ id: number }>).map((r) => r.id),
    isLinked: (id) => isLinkedPortfolio(id),
    syncLinked: (id) => syncLinkedPortfolio(brokerRegistry, id),
    holdings: (id) => {
      const cash = portfolioCash(id);
      return cash && { positions: computePositions(id), cash: cash.cash };
    },
    watchlist: () => workspace.get().workspace?.watchlist ?? [],
    refreshDailyCloses,
    optionQuotes: fetchOptionQuotes,
  };
}
