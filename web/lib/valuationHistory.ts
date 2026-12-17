// The Accounts page's valuation history (ADR-0020, #56), kept free of React: the series
// GET /api/portfolios/valuations serves from the stored Daily Valuations, the change over a
// range, and the geometry the chart and sparklines draw.

import { fmt } from "./api";

export const VALUATION_RANGES = ["1M", "3M", "YTD", "1Y", "ALL"] as const;
export type ValuationRange = (typeof VALUATION_RANGES)[number];

/**
 * One trading day of a series, and whether any Daily Valuation in it was backfilled. A `live`
 * point is today's value as the selector tiles show it (withLiveToday), not a stored one.
 */
export type HistoryPoint = { date: string; value: number; backfilled: boolean; live?: boolean };

/** What GET /api/portfolios/valuations?range= answers. */
export type ValuationHistory = {
  range: ValuationRange;
  from: string | null;
  total: HistoryPoint[];
  groups: Array<{ id: string; points: HistoryPoint[] }>;
  portfolios: Array<{ id: number; points: HistoryPoint[] }>;
  /** Days the chart marks: a Portfolio's first Positions Import (ADR-0024, #103). Absent from an older server. */
  marks?: ChartMark[];
};

/** A day the chart marks, such as the day a Portfolio's first Positions Import landed ("Fidelity Rollover IRA added"). */
export type ChartMark = { portfolioId: number; date: string; label: string };

/**
 * The marks the selected series shows: every Portfolio's on the balance, those of a group's
 * Portfolios on the group (`groupOf` says a Portfolio's group), and a Portfolio's own on it.
 */
export function selectedMarks(history: ValuationHistory | undefined, selection: ChartSelection, groupOf: (portfolioId: number) => string | undefined): ChartMark[] {
  const marks = history?.marks ?? [];
  if (selection.kind === "total") return marks;
  if (selection.kind === "group") return marks.filter((m) => groupOf(m.portfolioId) === selection.id);
  return marks.filter((m) => m.portfolioId === selection.id);
}

/** Where each mark falls across a chart of `points` laid out as chartGeometry lays them; a mark outside their days is left out. */
export function chartMarks(points: readonly HistoryPoint[], marks: readonly ChartMark[], width: number, pad = 0): Array<ChartMark & { x: number }> {
  if (points.length === 0) return [];
  const first = points[0].date;
  const last = points[points.length - 1].date;
  const t0 = dayMs(first);
  const span = dayMs(last) - t0;
  return marks
    .filter((m) => m.date >= first && m.date <= last)
    .map((m) => ({ ...m, x: pad + (span === 0 ? (width - 2 * pad) / 2 : ((dayMs(m.date) - t0) / span) * (width - 2 * pad)) }));
}

/** What the chart shows: the balance, one Account Type group, or one Portfolio. */
export type ChartSelection = { kind: "total" } | { kind: "group"; id: string } | { kind: "portfolio"; id: number };

/** Whether two selections chart the same series. */
export function sameSelection(a: ChartSelection, b: ChartSelection): boolean {
  if (a.kind === "total" || b.kind === "total") return a.kind === b.kind;
  return a.kind === b.kind && a.id === b.id;
}

/** Today's live values, as the selector tiles and Portfolio rows show them. */
export type LiveValues = {
  total: number;
  /** Each Account Type group's subtotal; `valued` when one of its Portfolios has a value. */
  groups: Array<{ id: string; value: number; valued: boolean }>;
  /** Each Portfolio with a value. */
  portfolios: Array<{ id: number; value: number }>;
};

/**
 * `history` with each valued series ending at today's live value, so the chart's last point, its
 * readout and the change over its range agree with the tiles above it: stored Daily Valuations
 * are each trading day's close and can't say what the balance is now. The live point stands in
 * for a Daily Valuation already stored `today` (ET), and starts a series with none. `history` as
 * it is until the live values have loaded.
 */
export function withLiveToday(history: ValuationHistory | undefined, live: LiveValues | null, today: string): ValuationHistory | undefined {
  if (!history || !live) return history;
  const end = (points: HistoryPoint[], value: number): HistoryPoint[] => [
    ...points.filter((p) => p.date < today),
    { date: today, value, backfilled: false, live: true },
  ];
  const groups = new Map(live.groups.map((g) => [g.id, g]));
  const portfolios = new Map(live.portfolios.map((p) => [p.id, p.value]));
  return {
    ...history,
    total: live.portfolios.length > 0 ? end(history.total, live.total) : history.total,
    groups: history.groups.map((g) => {
      const value = groups.get(g.id);
      return value?.valued ? { ...g, points: end(g.points, value.value) } : g;
    }),
    portfolios: [
      ...history.portfolios.map((p) => {
        const value = portfolios.get(p.id);
        return value === undefined ? p : { ...p, points: end(p.points, value) };
      }),
      ...live.portfolios.filter((v) => !history.portfolios.some((p) => p.id === v.id)).map((v) => ({ id: v.id, points: end([], v.value) })),
    ],
  };
}

/** The selected series of `history`, empty when it has none. */
export function selectedSeries(history: ValuationHistory | undefined, selection: ChartSelection): HistoryPoint[] {
  if (!history) return [];
  if (selection.kind === "total") return history.total;
  if (selection.kind === "group") return history.groups.find((g) => g.id === selection.id)?.points ?? [];
  return history.portfolios.find((p) => p.id === selection.id)?.points ?? [];
}

/**
 * The change from a series' first day to its last, in dollars and percent of the first; percent
 * is null when the first value is zero. Null with fewer than two days.
 */
export function rangeChange(points: readonly HistoryPoint[]): { change: number; percent: number | null } | null {
  if (points.length < 2) return null;
  const first = points[0].value;
  const change = points[points.length - 1].value - first;
  return { change, percent: first === 0 ? null : (change / Math.abs(first)) * 100 };
}

/**
 * A change over a range as the board says it (#96): by sign and arrow, never by colour, so a
 * gain reads "+$1,204.00 ▲ (+0.29%)" and a loss "-$310.50 ▼ (-1.50%)". No change has neither.
 */
export function describeChange(change: { change: number; percent: number | null }): string {
  const { amount, percent } = changeParts(change);
  return percent === null ? amount : `${amount} (${percent})`;
}

/**
 * describeChange's two parts, for the Portfolio table (#97), which sets the percent under the
 * amount: "+$1,204.00 ▲" and "+0.29%" (null when there is no percent).
 */
export function changeParts({ change, percent }: { change: number; percent: number | null }): { amount: string; percent: string | null } {
  // A loss takes the minus sign (U+2212), as wide as the plus, not a hyphen (#95).
  const sign = change > 0 ? "+" : change < 0 ? "\u2212" : "";
  const arrow = change > 0 ? " ▲" : change < 0 ? " ▼" : "";
  return {
    amount: `${sign}$${fmt(Math.abs(change))}${arrow}`,
    percent: percent === null ? null : `${sign}${Math.abs(percent).toFixed(2)}%`,
  };
}

const dayMs = (date: string) => Date.parse(`${date}T00:00:00Z`);

/** Where a series' points fall in a `width` × `height` box, and its line as SVG paths. */
export type ChartGeometry = {
  points: Array<HistoryPoint & { x: number; y: number }>;
  /** Runs of the line: solid where both ends are live, dashed (backfilled) where either end was recomputed. */
  runs: Array<{ d: string; backfilled: boolean }>;
  min: number;
  max: number;
};

/**
 * Lays `points` out by date across `width` and by value up `height`, inset by `pad`. Days without
 * a point (weekends, holidays, a Portfolio left without a Daily Valuation) take their room on the
 * date axis and the line runs straight across them.
 */
export function chartGeometry(points: readonly HistoryPoint[], width: number, height: number, pad = 0): ChartGeometry {
  if (points.length === 0) return { points: [], runs: [], min: 0, max: 0 };
  const values = points.map((p) => p.value);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const t0 = dayMs(points[0].date);
  const span = dayMs(points[points.length - 1].date) - t0;
  const x = (date: string) => pad + (span === 0 ? (width - 2 * pad) / 2 : ((dayMs(date) - t0) / span) * (width - 2 * pad));
  const y = (value: number) => (max === min ? height / 2 : pad + (1 - (value - min) / (max - min)) * (height - 2 * pad));
  const laid = points.map((p) => ({ ...p, x: x(p.date), y: y(p.value) }));

  const runs: ChartGeometry["runs"] = [];
  const at = (p: { x: number; y: number }) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
  for (let i = 1; i < laid.length; i++) {
    const backfilled = laid[i - 1].backfilled || laid[i].backfilled;
    const last = runs[runs.length - 1];
    if (last && last.backfilled === backfilled) last.d += ` L${at(laid[i])}`;
    else runs.push({ d: `M${at(laid[i - 1])} L${at(laid[i])}`, backfilled });
  }
  return { points: laid, runs, min, max };
}

/** The point of `geometry` nearest to `x` across, for the hover readout. */
export function nearestPoint(geometry: ChartGeometry, x: number): ChartGeometry["points"][number] | null {
  let best: ChartGeometry["points"][number] | null = null;
  for (const p of geometry.points) if (best === null || Math.abs(p.x - x) < Math.abs(best.x - x)) best = p;
  return best;
}

/** What POST /api/portfolios/valuations/:id/rebuild answers (Rebuild history, #57). */
export type RebuildResult = { stored: string[]; skipped: Array<{ date: string; problem: string }> };

/** One line saying what Rebuild history did: how many days it backfilled, and how many it couldn't, with the first reason. */
export function describeRebuild({ stored, skipped }: RebuildResult): string {
  const days = (n: number) => `${n} trading day${n === 1 ? "" : "s"}`;
  if (stored.length === 0 && skipped.length === 0) return "Nothing to rebuild: no Transactions before today, or every day already has a live Daily Valuation.";
  const done = `Rebuilt ${days(stored.length)}.`;
  return skipped.length === 0 ? done : `${done} ${days(skipped.length)} left out (${skipped[0].problem}).`;
}
