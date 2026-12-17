// The real reads and writes behind the Daily Valuation job (ADR-0020, #56; dailyValuationJob.ts):
// terminal.db's Portfolios and Daily Valuations, the Brokers, every User's Workspace watchlist, the
// shared Price Bar store (through the price-history service, so there's no second copy of stock prices)
// and option chains. Kept apart from the job so its tests never open a database or the market.
// The same for backfilling (dailyValuationBackfill.ts, #57) and re-valuing stored days after a
// later ledger change (dailyValuationRevalue.ts).
import { portfolioCash } from "./cashBalance.js";
import { mapWithConcurrency } from "./concurrency.js";
import { db } from "./db.js";
import type { BackfillDeps } from "./dailyValuationBackfill.js";
import type { DailyValuationDeps } from "./dailyValuationJob.js";
import type { RevalueDeps } from "./dailyValuationRevalue.js";
import { openDailyValuationStore } from "./dailyValuationStore.js";
import { isLinkedPortfolio, syncLinkedPortfolio } from "./linkedPortfolios.js";
import { brokerRegistry } from "./plugins/brokers.js";
import { lastImportedPrice } from "./positionsImport/service.js";
import { fetchOptionQuotes } from "./portfolioValues.js";
import { priceHistory } from "./priceHistory.js";
import * as nasdaq from "./providers/nasdaq.js";
import { computePositions, portfolioSpreadCloses, portfolioTransactions } from "./routes/portfolio.js";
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
    watchlist: () => workspace.watchlistSymbols(),
    refreshDailyCloses,
    optionQuotes: fetchOptionQuotes,
    importedPrice: lastImportedPrice,
    isMutualFund: nasdaq.isMutualFund,
  };
}

const barDate = (time: number) => new Date(time * 1000).toISOString().slice(0, 10);

/**
 * Each symbol's daily closes from `from` on, by date, from the shared Price Bar store. A stored
 * series reaches about a year and a half back from its first fetch; when it doesn't reach `from`,
 * full history is backfilled into it first (as the MAX chart does). A symbol that fails is left
 * out, so the days it's held are left without a row.
 */
export async function historicalDailyCloses(symbols: string[], from: string): Promise<Map<string, Map<string, number>>> {
  const fromTime = dailyBarTime(from);
  const found = await mapWithConcurrency(symbols, REFRESH_CONCURRENCY, async (symbol) => {
    try {
      let candles = await priceHistory.getDailyHistory(symbol, fromTime);
      // A week's slack for a first bar after `from` that is only weekends and holidays away.
      if (candles.length === 0 || candles[0].time > fromTime + 7 * 86_400) {
        await priceHistory.getHistory(symbol, "MAX");
        candles = await priceHistory.getDailyHistory(symbol, fromTime);
      }
      return [symbol, new Map(candles.map((c) => [barDate(c.time), c.close]))] as const;
    } catch (err) {
      console.warn(`[daily-valuation] daily Price Bars for ${symbol} from ${from} failed:`, err instanceof Error ? err.message : err);
      return null;
    }
  });
  return new Map(found.filter((f) => f !== null));
}

/** Backfilling's reads and writes against the running server. */
export function liveBackfillDeps(): BackfillDeps {
  return {
    store: openDailyValuationStore(db),
    portfolioIds: () => (db.prepare("SELECT id FROM portfolios ORDER BY id").all() as Array<{ id: number }>).map((r) => r.id),
    isLinked: (id) => isLinkedPortfolio(id),
    transactions: (id) => portfolioTransactions(id),
    spreadCloses: (id) => portfolioSpreadCloses(id),
    cashBalance: (id) => portfolioCash(id)?.cash ?? null,
    dailyCloses: historicalDailyCloses,
  };
}

/** Re-valuing's reads and writes against the running server. */
export function liveRevalueDeps(): RevalueDeps {
  return {
    store: openDailyValuationStore(db),
    isLinked: (id) => isLinkedPortfolio(id),
    transactions: (id) => portfolioTransactions(id),
    spreadCloses: (id) => portfolioSpreadCloses(id),
    dailyCloses: historicalDailyCloses,
  };
}
