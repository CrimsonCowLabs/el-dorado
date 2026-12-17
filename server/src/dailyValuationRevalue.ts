// Re-valuing stored Daily Valuations after a later ledger change (ADR-0020, amended): a
// Transaction or Spread Close added, changed or deleted with an `executed_at` on or before a day
// that already has a Daily Valuation, such as a Spread Close entered after the job ran and dated
// days earlier. Without this, that day would keep counting a spread the ledger says was closed.
//
// Triggers on `transactions` and `spread_closes` queue every change, whatever code made it
// (dailyValuationStore.ts). settleLedgerChanges works the queue off before history is read: for
// each manual Portfolio changed, every stored day from the earliest changed one on is folded again
// from the ledger as it stands and re-valued in place, still live or backfilled as it was, with
// its cash as stored. Its prices are the day's own: a stock's from that day's row, else that day's
// daily close; an option's from that day's row, else its price in the Portfolio's last Daily
// Valuation before it (stale), else it is left out and the day flagged incomplete, as a backfilled
// day's is; one already expired at its intrinsic value from its underlying's price that day (#107). A day left holding a stock with no price that day is deleted rather than kept wrong,
// so charts draw straight across it. A Linked Portfolio's value is its Broker's, so its changes
// are dropped.
//
// Everything it reads and writes comes in through RevalueDeps, so it is tested without a market;
// dailyValuationLive.ts wires the real ones.
import { symbolsNeedingCloses, transactionDay } from "./dailyValuationBackfill.js";
import { expiredBefore, openPositions, valuePortfolio, type ClosingPrices, type Price } from "./dailyValuation.js";
import type { DailyValuationStore } from "./dailyValuationStore.js";
import { contractKey } from "./portfolioValues.js";
import { foldPositions, type SpreadCloseRow, type TxRow } from "./routes/portfolio.js";

export interface RevalueDeps {
  store: DailyValuationStore;
  /** Whether the Portfolio is a Linked Portfolio. */
  isLinked(portfolioId: number): boolean;
  /** A Portfolio's Transactions, oldest first. */
  transactions(portfolioId: number): TxRow[];
  /** A Portfolio's Spread Closes, oldest first. */
  spreadCloses(portfolioId: number): SpreadCloseRow[];
  /** Each of `symbols`' daily closes from `from` (YYYY-MM-DD) on, by date. A symbol that fails is left out. */
  dailyCloses(symbols: string[], from: string): Promise<Map<string, Map<string, number>>>;
}

/** Re-values one manual Portfolio's stored days from `from` on, against its ledger as it stands. */
async function revaluePortfolio(portfolioId: number, from: string, deps: RevalueDeps): Promise<void> {
  const days = deps.store.list({ from, portfolioIds: [portfolioId] });
  if (days.length === 0) return;
  const txs = deps.transactions(portfolioId).map((tx) => ({ tx, day: transactionDay(tx.executed_at) }));
  const closes = deps.spreadCloses(portfolioId).map((close) => ({ close, day: transactionDay(close.executed_at) }));
  const symbols = symbolsNeedingCloses(
    txs.map(({ tx }) => tx),
    days[days.length - 1].date
  );
  // Only fetched when a day holds a stock its own row has no price for, such as one bought back-dated,
  // or an expired option whose underlying it has none for.
  let barCloses: Map<string, Map<string, number>> | null = null;
  const barClose = async (symbol: string, date: string) => {
    barCloses ??= symbols.length > 0 ? await deps.dailyCloses(symbols, days[0].date) : new Map();
    return barCloses.get(symbol.toUpperCase())?.get(date) ?? null;
  };

  for (const { date } of days) {
    const stored = deps.store.get(portfolioId, date);
    if (!stored) continue;
    const positions = foldPositions(
      txs.filter(({ day }) => day <= date).map(({ tx }) => tx),
      closes.filter(({ day }) => day <= date).map(({ close }) => close)
    );

    // The day's own prices, as fresh or stale as they were stored.
    const ownStocks = new Map<string, Price>();
    const ownOptions = new Map<string, Price>();
    for (const p of stored.positions) {
      const price = { price: p.price, stale: p.stale };
      if (p.instrumentType === "EQUITY") ownStocks.set(p.symbol.toUpperCase(), price);
      else if (p.strike !== null) ownOptions.set(contractKey({ ...p, strike: p.strike }), price);
    }
    // A stock its own row has no price for (bought back-dated) takes that day's daily close, as
    // does an expired option's underlying, which values it (#107).
    const stockPrices = new Map<string, Price>();
    for (const p of openPositions(positions)) {
      const needsClose = p.instrumentType === "EQUITY" || expiredBefore(p.expiration, date);
      if (!needsClose) continue;
      const symbol = p.symbol.toUpperCase();
      if (stockPrices.has(symbol)) continue;
      const own = ownStocks.get(symbol);
      if (own) {
        stockPrices.set(symbol, own);
        continue;
      }
      const close = await barClose(symbol, date);
      if (close !== null) stockPrices.set(symbol, { price: close, stale: false });
    }
    const prices: ClosingPrices = {
      equity: (symbol) => stockPrices.get(symbol.toUpperCase()) ?? null,
      // An option's own price, else its price in the Portfolio's last Daily Valuation before the day, stale.
      option: (contract) => {
        const own = ownOptions.get(contractKey(contract));
        if (own) return own;
        const earlier = deps.store.lastOptionPrice(portfolioId, contract, date);
        return earlier === null ? null : { price: earlier, stale: true };
      },
    };

    // An option with no price on the day or before it is left out, as a backfilled day's is.
    const valued = valuePortfolio(date, { positions, cash: stored.cash }, prices, { unpricedOptions: "leave out" });
    if (!valued.ok) {
      console.warn(`[daily-valuation] ${date}: Portfolio ${portfolioId} dropped after a ledger change: ${valued.problem}`);
      deps.store.remove(portfolioId, date);
      continue;
    }
    deps.store.revise({ portfolioId, date, value: valued.value, incomplete: stored.incomplete || valued.incomplete, positions: valued.positions });
  }
}

let settling: Promise<void> | null = null;

/**
 * Works off the queued ledger changes: re-values each changed manual Portfolio's stored days from
 * the earliest changed day on. One at a time; a call while one runs waits for it and then settles
 * whatever was queued since. Never throws: a failure is logged and its changes stay queued.
 */
export async function settleLedgerChanges(deps: RevalueDeps): Promise<void> {
  while (settling) await settling;
  settling = (async () => {
    try {
      const { upTo, changes } = deps.store.ledgerChanges();
      if (changes.length === 0) return;
      const from = new Map<number, string>();
      for (const c of changes) {
        const day = transactionDay(c.executedAt);
        const earliest = from.get(c.portfolioId);
        if (earliest === undefined || day < earliest) from.set(c.portfolioId, day);
      }
      for (const [portfolioId, day] of from) {
        if (!deps.isLinked(portfolioId)) await revaluePortfolio(portfolioId, day, deps);
      }
      deps.store.clearLedgerChanges(upTo);
    } catch (err) {
      console.error("[daily-valuation] re-valuing after ledger changes failed", err);
    } finally {
      settling = null;
    }
  })();
  return settling;
}
