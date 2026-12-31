// The end-of-day Daily Valuation job (ADR-0020, #56). Each trading day at 16:30 ET, or 30 minutes
// after an early close, by the market calendar (ADR-0012), it brings daily Price Bars up to date
// for every symbol held in a Portfolio or on any User's Watchlist (#196), syncs each Linked
// Portfolio from its Broker, and stores a live Daily Valuation of every Portfolio (dailyValuation.ts
// values one). It runs once per trading day: the day's run is recorded in terminal.db before it starts,
// so a restart after it ran doesn't run it again. A Portfolio that can't be valued (its Broker
// unreachable, no price for a holding) is retried every RETRY_MINUTES that evening, up to
// MAX_ATTEMPTS tries in all, and is otherwise left without a row for that day. On the last try, a
// US mutual fund still without a close (its NAV hasn't posted, #102) is valued at its last known
// price (lastKnownPrice.ts: its latest price from a Positions Import, #103, else its price in the
// Portfolio's last Daily Valuation), stale, rather than leave the Portfolio out. A stock or ETF
// without one, or a holding whose asset class can't be found, still leaves its Portfolio out. A
// closed Position (quantity 0) is skipped: it needs no price and has no row in the Daily Valuation.
// Before valuing, an option of a manual Portfolio that expired that day (or earlier, on a day the
// job missed) is settled through the ledger (optionExpiry.ts, ADR-0025).
//
// Everything it reads and writes comes in through DailyValuationDeps, so its timing and retries
// are tested with a fake clock and calendar; dailyValuationLive.ts wires the real ones.
import { coreHours, etClock } from "@crimsoncowlabs/el-dorado-market-calendar";
import { openPositions, optionMid, valuePortfolio, type ClosingPrices, type OptionContract } from "./dailyValuation.js";
import type { DailyValuationStore, ValuationRun } from "./dailyValuationStore.js";
import { lastKnownPrice } from "./lastKnownPrice.js";
import type { OptionQuotes } from "./portfolioValues.js";
import type { PortfolioHoldings, Position } from "./positions.js";

/** How long after core's close the job runs: 16:30 ET on a full day, 13:30 on an early close. */
export const DAILY_VALUATION_DELAY_MINUTES = 30;
/** How many tries a trading day gets in all, the first included, before its unvalued Portfolios are left without a row. */
export const DAILY_VALUATION_MAX_ATTEMPTS = 4;
/** How long the job waits between tries at the Portfolios it couldn't value. */
export const DAILY_VALUATION_RETRY_MINUTES = 30;

/** The market calendar's answers the job needs; the real package's by default, a fake one in tests. */
export interface ValuationCalendar {
  coreHours(now: Date): { open: number; close: number } | null;
  etClock(now: Date): { date: string; minutes: number };
}
export const MARKET_CALENDAR: ValuationCalendar = { coreHours, etClock };

/**
 * The trading day (YYYY-MM-DD, ET) the job should try now, or null. True on a trading day once
 * DAILY_VALUATION_DELAY_MINUTES past core's close, when the day hasn't been tried yet, or when it
 * has, isn't finished, has tries left and the last one was at least RETRY_MINUTES ago.
 */
export function dailyValuationDue(now: Date, runFor: (date: string) => ValuationRun | null, calendar: ValuationCalendar = MARKET_CALENDAR): string | null {
  const core = calendar.coreHours(now);
  if (core === null) return null;
  const { date, minutes } = calendar.etClock(now);
  if (minutes < core.close + DAILY_VALUATION_DELAY_MINUTES) return null;
  const run = runFor(date);
  if (run === null) return date;
  if (run.finishedAt !== null || run.attempts >= DAILY_VALUATION_MAX_ATTEMPTS) return null;
  return now.getTime() - new Date(run.lastAttemptAt).getTime() >= DAILY_VALUATION_RETRY_MINUTES * 60_000 ? date : null;
}

/** What the job reads and writes. */
export interface DailyValuationDeps {
  store: DailyValuationStore;
  /** Every Portfolio's id. */
  portfolioIds(): number[];
  /**
   * Syncs a Linked Portfolio from its Broker before it is read (positions.ts's syncFromBroker):
   * false when its Broker couldn't be reached; true for a manual Portfolio, which needs none.
   */
  syncFromBroker(portfolioId: number): Promise<boolean>;
  /** What a Portfolio holds now (positions.ts's portfolioHoldings: a Linked one at its last sync), or null when it's gone. */
  holdings(portfolioId: number): Pick<PortfolioHoldings, "positions" | "cash"> | null;
  /** The symbols on any User's Watchlist (watchlists.ts's everySymbol). */
  watchlist(): string[];
  /** Brings the daily Price Bars of `symbols` up to date, and answers each one's close on `date` that it has. */
  refreshDailyCloses(symbols: string[], date: string): Promise<Map<string, number>>;
  /** The quotes of the option contracts in `positions`. */
  optionQuotes(positions: Position[]): Promise<OptionQuotes>;
  /** A stock's or fund's last price in the Portfolio's latest Positions Import on or before `onOrBefore` that lists it (#103), or null. */
  importedPrice(portfolioId: number, symbol: string, onOrBefore: string): number | null;
  /**
   * Whether `symbol` is a US mutual fund (#102), even with nothing about it in memory yet (after a
   * restart); false, or a rejection, when that can't be told.
   */
  isMutualFund(symbol: string): Promise<boolean>;
  /**
   * Settles the options of manual Portfolios that expired on or before `date` (ADR-0025,
   * optionExpiry.ts), deciding each from its underlying's close on its expiration day: `closes`
   * for `date` itself, the Price Bar store for an earlier one the job missed.
   */
  settleExpirations(date: string, closes: ReadonlyMap<string, number>): Promise<void>;
}

export interface DailyValuationResult {
  valued: number[];
  failed: Array<{ portfolioId: number; problem: string }>;
}

/** Where the job's prices for one Portfolio on one day come from. */
export interface JobPriceSources {
  /** Each symbol's daily close on the day, by upper-cased symbol. */
  closes: ReadonlyMap<string, number>;
  /** The option quotes at the time of the job. */
  quotes: OptionQuotes;
  /** One option contract's price in the Portfolio's last Daily Valuation before the day, or null. */
  lastOptionPrice(contract: OptionContract): number | null;
  /**
   * A stock's or fund's price to fall back on, stale, when it has no close, or null. The job gives
   * a mutual fund its last known price on the day (lastKnownPrice.ts: its latest imported price,
   * else its last Daily Valuation's, #102) and anything else none.
   */
  fallbackPrice(symbol: string): number | null;
}

/**
 * The job's prices: a stock's or fund's daily close, else its fallback price (stale); an option's
 * mid, else its price in the Portfolio's last Daily Valuation, else its last trade (stale).
 */
export function jobClosingPrices({ closes, quotes, lastOptionPrice, fallbackPrice }: JobPriceSources): ClosingPrices {
  return {
    equity(symbol) {
      const close = closes.get(symbol.toUpperCase());
      if (close !== undefined) return { price: close, stale: false };
      const fallback = fallbackPrice(symbol);
      return fallback === null ? null : { price: fallback, stale: true };
    },
    option(contract) {
      const quote = quotes(contract.symbol, contract.expiration, contract.optionType, contract.strike);
      const mid = optionMid(quote);
      if (mid !== null) return { price: mid, stale: false };
      const mark = lastOptionPrice(contract) ?? quote?.last ?? null;
      return mark === null ? null : { price: mark, stale: true };
    },
  };
}

/**
 * Which of the stocks and funds held without a close are mutual funds, the only holdings the last
 * try falls back for. One whose asset class can't be found is not taken for a fund.
 */
async function mutualFundsWithoutClose(deps: DailyValuationDeps, positions: Position[], closes: Map<string, number>): Promise<Set<string>> {
  const missing = [
    ...new Set(
      positions
        .filter((p) => p.instrumentType !== "OPTION" && p.instrumentType !== "CREDIT_SPREAD")
        .map((p) => p.symbol.toUpperCase())
        .filter((s) => !closes.has(s))
    ),
  ];
  const funds = await Promise.all(missing.map((s) => deps.isMutualFund(s).catch(() => false)));
  return new Set(missing.filter((_, i) => funds[i]));
}

/**
 * Values every Portfolio not yet valued on `date` and stores each one that could be as a live
 * Daily Valuation. First the daily Price Bars are brought up to date for the symbols those
 * Portfolios hold and every watched one (on every try, so one a failed try missed is caught up),
 * and Linked Portfolios synced.
 */
export async function runDailyValuation(
  date: string,
  deps: DailyValuationDeps,
  { lastTry = false }: { lastTry?: boolean } = {}
): Promise<DailyValuationResult> {
  const valued = deps.store.valuedOn(date);
  const ids = deps.portfolioIds().filter((id) => !valued.has(id));
  const failed: DailyValuationResult["failed"] = [];

  const synced = await Promise.all(ids.map((id) => deps.syncFromBroker(id)));
  const toValue: Array<{ id: number; positions: Position[]; cash: number }> = [];
  ids.forEach((id, i) => {
    if (!synced[i]) return void failed.push({ portfolioId: id, problem: "its Broker couldn't be reached" });
    const holdings = deps.holdings(id);
    if (holdings) toValue.push({ id, ...holdings });
  });

  // Only what's held needs a price: a closed Position's symbol isn't refreshed or quoted for it.
  const positions = openPositions(toValue.flatMap((p) => p.positions));
  const held = positions.map((p) => p.symbol);
  const symbols = [...new Set([...held, ...deps.watchlist()].map((s) => s.trim().toUpperCase()).filter(Boolean))];
  const [closes, quotes] = await Promise.all([deps.refreshDailyCloses(symbols, date), deps.optionQuotes(positions)]);
  // An option that expired today leaves its manual Portfolio through the ledger before the day is
  // valued (ADR-0025), so it isn't valued as still held. Failing that only leaves it held.
  try {
    await deps.settleExpirations(date, closes);
    for (const p of toValue) {
      const settled = deps.holdings(p.id);
      if (settled) Object.assign(p, settled);
    }
  } catch (err) {
    console.warn(`[daily-valuation] ${date}: expired options not settled:`, err instanceof Error ? err.message : err);
  }
  const funds = lastTry ? await mutualFundsWithoutClose(deps, openPositions(toValue.flatMap((p) => p.positions)), closes) : new Set<string>();

  const done: number[] = [];
  for (const p of toValue) {
    const result = valuePortfolio(
      date,
      p,
      jobClosingPrices({
        closes,
        quotes,
        lastOptionPrice: (contract) => deps.store.lastOptionPrice(p.id, contract, date),
        fallbackPrice: (symbol) => (funds.has(symbol.toUpperCase()) ? lastKnownPrice(deps, p.id, symbol, date) : null),
      })
    );
    if (!result.ok) {
      failed.push({ portfolioId: p.id, problem: result.problem });
      continue;
    }
    deps.store.save({ portfolioId: p.id, date, value: result.value, cash: result.cash, kind: "live", cashApproximate: false, incomplete: false, positions: result.positions });
    done.push(p.id);
  }
  return { valued: done, failed };
}

/**
 * One tick of the job: when a trading day is due (dailyValuationDue), records the try before
 * starting, so a restart mid-run doesn't run it again at once, then values what's left. The day
 * is finished when every Portfolio is valued or that was its last try. Never throws.
 * Returns the day it tried, or null when nothing was due.
 */
export async function tickDailyValuation(
  deps: DailyValuationDeps,
  { now = new Date(), calendar = MARKET_CALENDAR }: { now?: Date; calendar?: ValuationCalendar } = {}
): Promise<{ date: string; result: DailyValuationResult | null } | null> {
  let date: string | null = null;
  try {
    date = dailyValuationDue(now, (d) => deps.store.run(d), calendar);
    if (date === null) return null;
    const run = deps.store.recordAttempt(date, now.toISOString());
    const result = await runDailyValuation(date, deps, { lastTry: run.attempts >= DAILY_VALUATION_MAX_ATTEMPTS });
    for (const f of result.failed) console.warn(`[daily-valuation] ${date}: Portfolio ${f.portfolioId} not valued (try ${run.attempts}): ${f.problem}`);
    if (result.failed.length === 0 || run.attempts >= DAILY_VALUATION_MAX_ATTEMPTS) deps.store.finishRun(date, new Date().toISOString());
    return { date, result };
  } catch (err) {
    console.error("[daily-valuation] run failed", err);
    return date === null ? null : { date, result: null };
  }
}

/**
 * Starts the job on the server's scheduler: a tick every `intervalMs` (default 60s, cheap when
 * nothing is due), one at a time. `.unref()`'d like the other schedulers, so it never keeps the
 * process alive on its own.
 */
export function startDailyValuations(deps: DailyValuationDeps, intervalMs = 60_000): NodeJS.Timeout {
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    void tickDailyValuation(deps).finally(() => {
      running = false;
    });
  }, intervalMs);
  timer.unref();
  return timer;
}
