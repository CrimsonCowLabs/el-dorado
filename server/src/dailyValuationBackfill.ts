// Backfilled Daily Valuations (ADR-0020, #57): a manual Portfolio's value on a past trading day,
// recomputed from its Transactions up to that day and the day's daily Price Bars, for a day the
// end-of-day job (dailyValuationJob.ts) never took. Two things make them:
//
// - At start-up, fillMissedValuations fills each trading day the job has no record of (the server
//   was down at the close) since the first day it ran, before today, for every manual Portfolio.
// - Rebuild history (POST /api/portfolios/valuations/:id/rebuild) backfills one manual Portfolio's
//   every trading day from its first Transaction, replacing backfilled rows and never a live one.
//
// A backfilled day's cash is the current Cash Balance, flagged approximate, since a Cash Balance
// has no past. A stock is valued at that day's daily close; a day without one for a stock held is
// left without a row, never given a made-up one. An option (or a Credit Spread's Legs) is valued
// at its price in the Portfolio's last Daily Valuation before that day, flagged stale; one with no
// stored price is left out and the row flagged incomplete. A Linked Portfolio is never backfilled:
// its history exists only at its Broker, so it has a gap that charts draw straight across.
//
// Everything it reads and writes comes in through BackfillDeps, so it is tested with a fake
// calendar and closes; dailyValuationLive.ts wires the real ones.
import { etClock } from "@crimsoncowlabs/el-dorado-market-calendar";
import { valuePortfolio } from "./dailyValuation.js";
import { MARKET_CALENDAR, type ValuationCalendar } from "./dailyValuationJob.js";
import type { DailyValuationStore, ValuedPosition } from "./dailyValuationStore.js";
import { foldPositions, type CreditSpreadPosition, type Position, type SingleLegPosition, type SpreadCloseRow, type TxRow } from "./routes/portfolio.js";

/** The ET trading day (YYYY-MM-DD) a Transaction's `executed_at` falls on. */
export function transactionDay(executedAt: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(executedAt)) return executedAt;
  // An instant (with Z or an offset) is dated on the ET wall clock; a bare local time by its own date.
  if (/(Z|[+-]\d{2}:?\d{2})$/i.test(executedAt)) {
    const at = new Date(executedAt);
    if (!Number.isNaN(at.getTime())) return etClock(at).date;
  }
  return executedAt.slice(0, 10);
}

/** The calendar date `days` after `date` (before, when negative). */
const shiftDay = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const earliest = (dates: readonly string[]) => dates.reduce((a, b) => (b < a ? b : a));

/** The trading days from `from` to `to`, both inclusive, by the market calendar. */
export function tradingDays(from: string, to: string, calendar: ValuationCalendar = MARKET_CALENDAR): string[] {
  const days: string[] = [];
  // Midday ET of each date, so the calendar reads that date's core hours.
  for (let d = from; d <= to; d = shiftDay(d, 1)) if (calendar.coreHours(new Date(`${d}T17:00:00Z`)) !== null) days.push(d);
  return days;
}

/** What a backfilled day is priced from. */
export interface BackfillPrices {
  /** `symbol`'s daily close on the day, or null when there's no bar for it. */
  close(symbol: string): number | null;
  /** One option contract's price in the Portfolio's last Daily Valuation before the day, or null. */
  storedOptionPrice(symbol: string, expiration: string | null, optionType: string | null, strike: number): number | null;
}

export type BackfilledValuation =
  | { ok: true; value: number; cash: number; positions: ValuedPosition[]; incomplete: boolean }
  | { ok: false; problem: string };

/** The option contracts a Position is made of: none for a stock. */
function contracts(p: Position): Array<{ strike: number | null }> {
  if (p.instrumentType === "CREDIT_SPREAD") {
    const s = p as CreditSpreadPosition;
    return [{ strike: s.shortStrike }, { strike: s.longStrike }];
  }
  return p.instrumentType === "OPTION" ? [{ strike: (p as SingleLegPosition).strike }] : [];
}

/**
 * One manual Portfolio's backfilled Daily Valuation on `date`, from the Positions it held at that
 * day's end and `cash`, or why it can't be had: a stock held with no close that day. A Position
 * already closed out (quantity 0) is worth nothing and needs no price. An option without a stored
 * price is left out, and the valuation is then `incomplete`.
 */
export function backfillValuation(date: string, holdings: { positions: readonly Position[]; cash: number }, prices: BackfillPrices): BackfilledValuation {
  let incomplete = false;
  const kept = holdings.positions.filter((p) => {
    if (p.quantity === 0) return false;
    const priced = contracts(p).every((c) => c.strike !== null && prices.storedOptionPrice(p.symbol, p.expiration, p.optionType, c.strike) !== null);
    if (!priced) incomplete = true;
    return priced;
  });
  const result = valuePortfolio(
    date,
    { positions: kept, cash: holdings.cash },
    // A day with no close for a stock held gets no row: there's no fallback price.
    { close: prices.close, optionQuote: () => null, lastMark: prices.storedOptionPrice, fallbackPrice: () => null }
  );
  return result.ok ? { ...result, incomplete } : result;
}

/** What backfilling reads and writes. */
export interface BackfillDeps {
  store: DailyValuationStore;
  /** Every Portfolio's id. */
  portfolioIds(): number[];
  /** Whether the Portfolio is a Linked Portfolio. */
  isLinked(portfolioId: number): boolean;
  /** A Portfolio's Transactions, oldest first. */
  transactions(portfolioId: number): TxRow[];
  /** A Portfolio's Spread Closes (ADR-0022), oldest first; none when left out. */
  spreadCloses?(portfolioId: number): SpreadCloseRow[];
  /** A manual Portfolio's current Cash Balance, or null when it's gone. */
  cashBalance(portfolioId: number): number | null;
  /** Each of `symbols`' daily closes from `from` (YYYY-MM-DD) on, by date. A symbol that fails is left out. */
  dailyCloses(symbols: string[], from: string): Promise<Map<string, Map<string, number>>>;
  calendar?: ValuationCalendar;
}

export interface BackfillResult {
  /** The days a backfilled Daily Valuation was stored for. */
  stored: string[];
  /** The days it couldn't be valued, and why; they are left as they were. */
  skipped: Array<{ date: string; problem: string }>;
}

/**
 * Backfills one manual Portfolio on each of `dates` (oldest first). A day with a live Daily
 * Valuation is never touched; a day with a backfilled one is skipped unless `replace`.
 */
export async function backfillPortfolio(portfolioId: number, dates: readonly string[], deps: BackfillDeps, { replace }: { replace: boolean }): Promise<BackfillResult> {
  const result: BackfillResult = { stored: [], skipped: [] };
  const cash = deps.cashBalance(portfolioId);
  if (cash === null || deps.isLinked(portfolioId)) return result;
  const kinds = new Map(deps.store.list({ portfolioIds: [portfolioId] }).map((v) => [v.date, v.kind]));
  const todo = dates.filter((d) => {
    const kind = kinds.get(d);
    return kind === undefined || (replace && kind === "backfilled");
  });
  if (todo.length === 0) return result;

  const txs = deps.transactions(portfolioId).map((tx) => ({ tx, day: transactionDay(tx.executed_at) }));
  const spreadCloses = (deps.spreadCloses?.(portfolioId) ?? []).map((close) => ({ close, day: transactionDay(close.executed_at) }));
  const last = todo[todo.length - 1];
  const symbols = [...new Set(txs.filter(({ tx, day }) => day <= last && tx.instrument_type !== "OPTION").map(({ tx }) => tx.symbol.trim().toUpperCase()))];
  const closes = symbols.length > 0 ? await deps.dailyCloses(symbols, todo[0]) : new Map<string, Map<string, number>>();

  for (const date of todo) {
    const positions = foldPositions(
      txs.filter(({ day }) => day <= date).map(({ tx }) => tx),
      spreadCloses.filter(({ day }) => day <= date).map(({ close }) => close)
    );
    const valued = backfillValuation(
      date,
      { positions, cash },
      {
        close: (symbol) => closes.get(symbol.toUpperCase())?.get(date) ?? null,
        storedOptionPrice: (symbol, expiration, optionType, strike) =>
          deps.store.lastOptionPrice(portfolioId, { symbol, expiration, optionType, strike }, date),
      }
    );
    if (!valued.ok) {
      result.skipped.push({ date, problem: valued.problem });
      continue;
    }
    const saved = deps.store.save({
      portfolioId,
      date,
      value: valued.value,
      cash: valued.cash,
      kind: "backfilled",
      cashApproximate: true,
      incomplete: valued.incomplete,
      positions: valued.positions,
    });
    if (saved) result.stored.push(date);
  }
  return result;
}

/**
 * Rebuild history: backfills a manual Portfolio's every trading day from its first Transaction's
 * to the one before `today` (today's is the job's), replacing backfilled Daily Valuations and never
 * a live one. "not found" for no such Portfolio, "linked" for a Linked Portfolio.
 */
export async function rebuildHistory(portfolioId: number, today: string, deps: BackfillDeps): Promise<BackfillResult | "not found" | "linked"> {
  if (deps.cashBalance(portfolioId) === null) return "not found";
  if (deps.isLinked(portfolioId)) return "linked";
  const days = deps.transactions(portfolioId).map((tx) => transactionDay(tx.executed_at));
  if (days.length === 0) return { stored: [], skipped: [] };
  return backfillPortfolio(portfolioId, tradingDays(earliest(days), shiftDay(today, -1), deps.calendar), deps, { replace: true });
}

/**
 * The trading days the job missed: those after the first day it has a record of and before
 * `today` that it never finished, so the server was down at their close or went down before the
 * job was done with them (the job only ever tries today). None before the job first ran: earlier
 * history is Rebuild history's.
 */
export function missedDays(store: DailyValuationStore, today: string, calendar: ValuationCalendar = MARKET_CALENDAR): string[] {
  const runs = store.runs();
  if (runs.length === 0) return [];
  const finished = new Set(runs.filter((r) => r.finishedAt !== null).map((r) => r.date));
  return tradingDays(shiftDay(runs[0].date, 1), shiftDay(today, -1), calendar).filter((d) => !finished.has(d));
}

/**
 * Start-up's fill of missed days: backfills each manual Portfolio on each missed day it has no
 * Daily Valuation for, from the first day it had either a Transaction or a Daily Valuation (so not
 * before it existed). Linked Portfolios are left with a gap. Never throws.
 */
export async function fillMissedValuations(deps: BackfillDeps, { now = new Date() }: { now?: Date } = {}): Promise<Map<number, BackfillResult>> {
  const results = new Map<number, BackfillResult>();
  try {
    const calendar = deps.calendar ?? MARKET_CALENDAR;
    const missed = missedDays(deps.store, calendar.etClock(now).date, calendar);
    if (missed.length === 0) return results;
    for (const id of deps.portfolioIds()) {
      if (deps.isLinked(id)) continue;
      const starts = [
        ...deps.transactions(id).map((tx) => transactionDay(tx.executed_at)),
        ...deps.store.list({ portfolioIds: [id] }).slice(0, 1).map((v) => v.date),
      ];
      if (starts.length === 0) continue;
      const first = earliest(starts);
      const result = await backfillPortfolio(id, missed.filter((d) => d >= first), deps, { replace: false });
      for (const s of result.skipped) console.warn(`[daily-valuation] ${s.date}: Portfolio ${id} not backfilled: ${s.problem}`);
      results.set(id, result);
    }
  } catch (err) {
    console.error("[daily-valuation] filling missed days failed", err);
  }
  return results;
}
