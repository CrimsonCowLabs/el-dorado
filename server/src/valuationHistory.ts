// Valuation history (ADR-0020, #56): the series the Accounts page charts from Daily Valuations,
// one per Portfolio, per Account Type group and for the balance, over a range. Kept free of I/O;
// valuationHistoryRead.ts reads the store, after settling ledger changes into it, for the chart and the AI.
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

/** One day of a series: the value, and whether any Daily Valuation in it was backfilled. */
export interface HistoryPoint {
  date: string;
  value: number;
  backfilled: boolean;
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
  /** Each Account Type group's subtotal, every group listed. */
  groups: Array<{ id: AccountTypeGroupId; points: HistoryPoint[] }>;
  /** Each Portfolio's own value. */
  portfolios: Array<{ id: number; points: HistoryPoint[] }>;
}

/** The series of `portfolios` from every Daily Valuation in `points`, cut to `range` ending on `today`. */
export function valuationHistory(
  points: readonly ValuationPoint[],
  portfolios: ReadonlyArray<{ id: number; accountType: string }>,
  range: ValuationRange,
  today: string
): ValuationHistory {
  const from = rangeStart(range, today);
  const inRange = (series: HistoryPoint[]) => (from === null ? series : series.filter((p) => p.date >= from));
  const series = (ids: number[]) => inRange(combinedSeries(points, new Set(ids)));
  return {
    range,
    from,
    total: series(portfolios.map((p) => p.id)),
    groups: ACCOUNT_TYPE_GROUPS.map((g) => ({ id: g.id, points: series(portfolios.filter((p) => accountTypeGroupOf(p.accountType) === g.id).map((p) => p.id)) })),
    portfolios: portfolios.map((p) => ({ id: p.id, points: series([p.id]) })),
  };
}
