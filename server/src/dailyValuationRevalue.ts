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
// day's is. A day left holding a stock with no price that day is deleted rather than kept wrong,
// so charts draw straight across it. A Linked Portfolio's value is its Broker's, so its changes
// are dropped.
//
// Everything it reads and writes comes in through RevalueDeps, so it is tested without a market;
// dailyValuationLive.ts wires the real ones.
import { transactionDay } from "./dailyValuationBackfill.js";
import { valuePortfolio } from "./dailyValuation.js";
import type { DailyValuationStore, ValuedPosition } from "./dailyValuationStore.js";
import { foldPositions, type CreditSpreadPosition, type Position, type SingleLegPosition, type SpreadCloseRow, type TxRow } from "./routes/portfolio.js";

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

const contractKey = (symbol: string, expiration: string | null, optionType: string | null, strike: number | null) =>
  `${symbol.toUpperCase()}|${expiration ?? ""}|${optionType === "PUT" ? "PUT" : "CALL"}|${strike ?? ""}`;

/** The option strikes a Position is made of: none for a stock. */
function strikes(p: Position): Array<number | null> {
  if (p.instrumentType === "CREDIT_SPREAD") {
    const s = p as CreditSpreadPosition;
    return [s.shortStrike, s.longStrike];
  }
  return p.instrumentType === "OPTION" ? [(p as SingleLegPosition).strike] : [];
}

/** Re-values one manual Portfolio's stored days from `from` on, against its ledger as it stands. */
async function revaluePortfolio(portfolioId: number, from: string, deps: RevalueDeps): Promise<void> {
  const days = deps.store.list({ from, portfolioIds: [portfolioId] });
  if (days.length === 0) return;
  const txs = deps.transactions(portfolioId).map((tx) => ({ tx, day: transactionDay(tx.executed_at) }));
  const closes = deps.spreadCloses(portfolioId).map((close) => ({ close, day: transactionDay(close.executed_at) }));
  const symbols = [...new Set(txs.filter(({ tx }) => tx.instrument_type !== "OPTION").map(({ tx }) => tx.symbol.trim().toUpperCase()))];
  // Only fetched when a day holds a stock its own row has no price for, such as one bought back-dated.
  let barCloses: Map<string, Map<string, number>> | null = null;
  const barClose = async (symbol: string, date: string) => {
    barCloses ??= symbols.length > 0 ? await deps.dailyCloses(symbols, days[0].date) : new Map();
    return barCloses.get(symbol.toUpperCase())?.get(date) ?? null;
  };

  for (const { date } of days) {
    const stored = deps.store.get(portfolioId, date);
    if (!stored) continue;
    const own = new Map<string, ValuedPosition>(stored.positions.map((p) => [contractKey(p.symbol, p.expiration, p.optionType, p.strike), p]));
    const positions = foldPositions(
      txs.filter(({ day }) => day <= date).map(({ tx }) => tx),
      closes.filter(({ day }) => day <= date).map(({ close }) => close)
    ).filter((p) => p.quantity !== 0);

    const stockCloses = new Map<string, number>();
    for (const p of positions) {
      if (p.instrumentType !== "EQUITY") continue;
      const close = own.get(contractKey(p.symbol, null, null, null))?.price ?? (await barClose(p.symbol, date));
      if (close !== null) stockCloses.set(p.symbol.toUpperCase(), close);
    }
    const optionPrice = (symbol: string, expiration: string | null, optionType: string | null, strike: number) =>
      own.get(contractKey(symbol, expiration, optionType, strike)) ?? null;
    const earlierPrice = (symbol: string, expiration: string | null, optionType: string | null, strike: number) =>
      deps.store.lastOptionPrice(portfolioId, { symbol, expiration, optionType, strike }, date);

    // An option with no price on the day or before it is left out, as a backfilled day's is.
    let incomplete = stored.incomplete;
    const kept = positions.filter((p) => {
      const priced = strikes(p).every(
        (strike) => strike !== null && (optionPrice(p.symbol, p.expiration, p.optionType, strike) ?? earlierPrice(p.symbol, p.expiration, p.optionType, strike)) !== null
      );
      if (!priced) incomplete = true;
      return priced;
    });
    const valued = valuePortfolio(
      date,
      { positions: kept, cash: stored.cash },
      {
        close: (symbol) => stockCloses.get(symbol.toUpperCase()) ?? null,
        // The day's own option price, as fresh or stale as it was stored.
        optionQuote: (symbol, expiration, optionType, strike) => {
          const row = optionPrice(symbol, expiration, optionType, strike);
          return row && !row.stale ? { bid: row.price, ask: row.price, last: null } : null;
        },
        lastMark: (symbol, expiration, optionType, strike) =>
          optionPrice(symbol, expiration, optionType, strike)?.price ?? earlierPrice(symbol, expiration, optionType, strike),
        fallbackPrice: () => null,
      }
    );
    if (!valued.ok) {
      console.warn(`[daily-valuation] ${date}: Portfolio ${portfolioId} dropped after a ledger change: ${valued.problem}`);
      deps.store.remove(portfolioId, date);
      continue;
    }
    // A stock's price from its own row keeps that row's stale flag.
    const rows = valued.positions.map((p) =>
      p.instrumentType === "EQUITY" ? { ...p, stale: own.get(contractKey(p.symbol, null, null, null))?.stale ?? false } : p
    );
    deps.store.revise({ portfolioId, date, value: valued.value, incomplete, positions: rows });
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
