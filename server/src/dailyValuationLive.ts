// The real reads and writes behind the Daily Valuation job (ADR-0020, #56; dailyValuationJob.ts):
// terminal.db's Portfolios and Daily Valuations, the Brokers, every User's Workspace watchlist, the
// shared Price Bar store (through the price-history service, so there's no second copy of stock prices)
// and option chains. Kept apart from the job so its tests never open a database or the market.
// The same for backfilling (dailyValuationBackfill.ts, #57), re-valuing stored days after a
// later ledger change (dailyValuationRevalue.ts) and reading history (valuationHistoryRead.ts).
import { mapWithConcurrency } from "./concurrency.js";
import { db } from "./db.js";
import type { BackfillDeps } from "./dailyValuationBackfill.js";
import { MARKET_CALENDAR, type DailyValuationDeps } from "./dailyValuationJob.js";
import type { RevalueDeps } from "./dailyValuationRevalue.js";
import type { ValuationHistoryDeps } from "./valuationHistoryRead.js";
import { openDailyValuationStore } from "./dailyValuationStore.js";
import { livePositionsImport } from "./positionsImport/live.js";
import { livePortfolioValues } from "./livePortfolioValues.js";
import { expiringUnderlyings, settleExpiredOptions } from "./optionExpiry.js";
import { fetchOptionQuotes } from "./portfolioValues.js";
import { priceHistory } from "./priceHistory.js";
import * as nasdaq from "./providers/nasdaq.js";
import { portfolioCashAndLink, portfolioHoldings, portfolioLedger, syncFromBroker } from "./positions.js";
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
    syncFromBroker,
    holdings: (id) => portfolioHoldings(id),
    watchlist: () => workspace.watchlistSymbols(),
    refreshDailyCloses,
    optionQuotes: fetchOptionQuotes,
    importedPrice: (portfolioId, symbol, onOrBefore) => livePositionsImport().lastImportedPrice(portfolioId, symbol, onOrBefore),
    isMutualFund: nasdaq.isMutualFund,
    settleExpirations,
  };
}

/**
 * Settles the expired options of every manual Portfolio through `through` (ADR-0025,
 * optionExpiry.ts): each from its underlying's close on its settlement day, from `closes` for
 * `through` itself and the shared Price Bar store for an earlier day. One whose close can't be had
 * is left for a later run. Never writes for a Linked Portfolio.
 */
export async function settleExpirations(through: string, closes: ReadonlyMap<string, number> = new Map()): Promise<void> {
  const ids = (db.prepare("SELECT id FROM portfolios ORDER BY id").all() as Array<{ id: number }>).map((r) => r.id);
  const expiring = ids.map((id) => ({ id, underlyings: expiringUnderlyings(id, through) })).filter((p) => p.underlyings.length > 0);
  if (expiring.length === 0) return;
  const earlier = expiring.flatMap((p) => p.underlyings).filter((u) => !(u.day === through && closes.has(u.symbol)));
  const history =
    earlier.length === 0
      ? new Map<string, Map<string, number>>()
      : await historicalDailyCloses([...new Set(earlier.map((u) => u.symbol))], earlier.map((u) => u.day).reduce((a, b) => (b < a ? b : a)));
  const closeOn = (symbol: string, day: string) => (day === through ? closes.get(symbol) : undefined) ?? history.get(symbol)?.get(day) ?? null;
  for (const { id } of expiring) {
    const { recorded, proposed } = settleExpiredOptions(id, through, closeOn);
    if (recorded.length + proposed.length > 0) {
      console.log(`[option-expiry] Portfolio ${id} through ${through}: ${recorded.length} recorded as expired worthless, ${proposed.length} proposed to close in the money`);
    }
  }
}

/**
 * At start-up, settles the options that expired on a trading day before today while the server
 * was down (ADR-0025). Today's are the job's, once its close is in.
 */
export async function settleMissedExpirations(now = new Date()): Promise<void> {
  try {
    const today = MARKET_CALENDAR.etClock(now).date;
    let day = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    for (let i = 0; i < 10 && MARKET_CALENDAR.coreHours(new Date(`${day}T17:00:00Z`)) === null; i++) {
      day = new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
    }
    await settleExpirations(day);
  } catch (err) {
    console.warn("[option-expiry] settling missed expirations failed:", err instanceof Error ? err.message : err);
  }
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
    isLinked: (id) => portfolioCashAndLink(id)?.linked ?? false,
    ledger: portfolioLedger,
    cashBalance: (id) => portfolioCashAndLink(id)?.cash ?? null,
    dailyCloses: historicalDailyCloses,
  };
}

/** Re-valuing's reads and writes against the running server. */
export function liveRevalueDeps(): RevalueDeps {
  return {
    store: openDailyValuationStore(db),
    isLinked: (id) => portfolioCashAndLink(id)?.linked ?? false,
    ledger: portfolioLedger,
    dailyCloses: historicalDailyCloses,
  };
}

/** Reading history's reads against the running server: re-valuing's, and today's live values as the Accounts page's. */
export function liveValuationHistoryDeps(): ValuationHistoryDeps {
  return { ...liveRevalueDeps(), liveValues: livePortfolioValues };
}
