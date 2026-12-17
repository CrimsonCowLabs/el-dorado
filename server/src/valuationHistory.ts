// Valuation history (ADR-0020, #56): the series the Accounts page charts from Daily Valuations,
// one per Portfolio, per Account Type group and for the balance, over a range, each ending at
// today's live value (#110) and with its change over the range, worked out here once for the chart
// and the AI alike. Kept free of I/O; valuationHistoryRead.ts reads the store, after settling
// ledger changes into it, and today's live values for the chart and the AI.
import { ACCOUNT_TYPE_GROUPS, accountTypeGroupOf, type AccountTypeGroupId } from "./accountTypes.js";
import type { ValuationPoint } from "./dailyValuationStore.js";

export const VALUATION_RANGES = ["1M", "3M", "YTD", "1Y", "ALL"] as const;
export type ValuationRange = (typeof VALUATION_RANGES)[number];

export function isValuationRange(value: unknown): value is ValuationRange {
  return (VALUATION_RANGES as readonly unknown[]).includes(value);
}

/** The first day (YYYY-MM-DD) of `range` ending on `today`, or null for ALL. */
export function rangeStart(range: ValuationRange, today: string): string | null {
  const [y, m, d] = today.split("-").map(Number);
  const monthsBack = (n: number) => {
    const first = new Date(Date.UTC(y, m - 1 - n, 1));
    const lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
    first.setUTCDate(Math.min(d, lastDay));
    return first.toISOString().slice(0, 10);
  };
  switch (range) {
    case "1M":
      return monthsBack(1);
    case "3M":
      return monthsBack(3);
    case "YTD":
      return `${y}-01-01`;
    case "1Y":
      return monthsBack(12);
    case "ALL":
      return null;
  }
}

/**
 * One day of a series: the value, and whether any Daily Valuation in it was backfilled. A `live`
 * point is today's value now, as the Accounts page's Portfolio values have it, not a stored close.
 */
export interface HistoryPoint {
  date: string;
  value: number;
  backfilled: boolean;
  live?: true;
}

/** A series' change over its range: from its first day to its last, in dollars and percent of the first. */
export interface SeriesChange {
  change: number;
  /** Null when the first day's value is zero. */
  percent: number | null;
}

/** The change from `series`' first day to its last; null with fewer than two days. */
export function seriesChange(series: readonly HistoryPoint[]): SeriesChange | null {
  if (series.length < 2) return null;
  const first = series[0].value;
  const change = series[series.length - 1].value - first;
  return { change, percent: first === 0 ? null : (change / Math.abs(first)) * 100 };
}

/** A Portfolio's value now (#110), as GET /api/portfolios/values has it. */
export interface LiveValue {
  id: number;
  value: number;
}

/**
 * The summed series of the `members` Portfolios over `points` (every Daily Valuation, oldest first).
 * A Portfolio counts from its first Daily Valuation to its last. A day inside that span on which it
 * has none (a Linked Portfolio whose Broker was unreachable, say) is left out rather than summed
 * short, so the chart draws straight across it. Past its last one (its Broker gone for good, or
 * today's not yet taken) it no longer counts, so one Portfolio can't empty the balance's series.
 */
export function combinedSeries(points: readonly ValuationPoint[], members: ReadonlySet<number>): HistoryPoint[] {
  const byDate = new Map<string, ValuationPoint[]>();
  const span = new Map<number, { first: string; last: string }>();
  for (const p of points) {
    if (!members.has(p.portfolioId)) continue;
    const day = byDate.get(p.date);
    if (day) day.push(p);
    else byDate.set(p.date, [p]);
    const s = span.get(p.portfolioId);
    if (!s) span.set(p.portfolioId, { first: p.date, last: p.date });
    else {
      if (p.date < s.first) s.first = p.date;
      if (p.date > s.last) s.last = p.date;
    }
  }
  const series: HistoryPoint[] = [];
  for (const date of [...byDate.keys()].sort()) {
    const day = byDate.get(date) as ValuationPoint[];
    const counted = [...span.values()].filter((s) => s.first <= date && date <= s.last).length;
    if (day.length < counted) continue;
    series.push({ date, value: day.reduce((sum, p) => sum + p.value, 0), backfilled: day.some((p) => p.kind === "backfilled") });
  }
  return series;
}

/** What GET /api/portfolios/valuations answers. */
export interface ValuationHistory {
  range: ValuationRange;
  /** The range's first day, or null for ALL. */
  from: string | null;
  /** The balance: every Portfolio's value summed. */
  total: HistoryPoint[];
  /** The balance's change over the range. */
  totalChange: SeriesChange | null;
  /** Each Account Type group's subtotal, every group listed, with its change over the range. */
  groups: Array<{ id: AccountTypeGroupId; points: HistoryPoint[]; change: SeriesChange | null }>;
  /** Each Portfolio's own value, with its change over the range. */
  portfolios: Array<{ id: number; points: HistoryPoint[]; change: SeriesChange | null }>;
}

/**
 * The series of `portfolios` from every Daily Valuation in `points`, cut to `range` ending on
 * `today`. With `live` values, a series ends at today's: the sum of its Portfolios' live values,
 * marked live, standing in for a Daily Valuation already stored today and starting a series with
 * none. A series one of whose Portfolios has no live value ends at its last stored day.
 */
export function valuationHistory(
  points: readonly ValuationPoint[],
  portfolios: ReadonlyArray<{ id: number; accountType: string }>,
  range: ValuationRange,
  today: string,
  live: readonly LiveValue[] = []
): ValuationHistory {
  const from = rangeStart(range, today);
  const liveValues = new Map(live.map((v) => [v.id, v.value]));
  const inRange = (series: HistoryPoint[]) => (from === null ? series : series.filter((p) => p.date >= from));
  const series = (ids: number[]) => {
    const stored = inRange(combinedSeries(points, new Set(ids)));
    const now = ids.map((id) => liveValues.get(id));
    if (now.length === 0 || now.some((v) => v === undefined)) return stored;
    const value = (now as number[]).reduce((sum, v) => sum + v, 0);
    return [...stored.filter((p) => p.date < today), { date: today, value, backfilled: false, live: true as const }];
  };
  const withChange = (points: HistoryPoint[]) => ({ points, change: seriesChange(points) });
  const total = series(portfolios.map((p) => p.id));
  return {
    range,
    from,
    total,
    totalChange: seriesChange(total),
    groups: ACCOUNT_TYPE_GROUPS.map((g) => ({ id: g.id, ...withChange(series(portfolios.filter((p) => accountTypeGroupOf(p.accountType) === g.id).map((p) => p.id))) })),
    portfolios: portfolios.map((p) => ({ id: p.id, ...withChange(series([p.id])) })),
  };
}
