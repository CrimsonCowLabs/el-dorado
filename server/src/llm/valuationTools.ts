// The AI's read-only valuation history (ADR-0020, #58): the same series the Accounts page charts
// from Daily Valuations, read the same way (valuationHistoryRead.ts), so "how did my Roth do this
// year?" has an answer. Each ends at today's live value and carries its change over the range, as
// the chart's do (#110), so the AI and the chart agree. It writes nothing of its own, not even a
// Pending Action; reading settles queued ledger changes into the stored days, as the chart's read does.
import { etClock } from "@crimsoncowlabs/el-dorado-market-calendar";
import { isLinkedPortfolio } from "../linkedPortfolios.js";
import { usersPortfolios } from "../portfolioOwnership.js";
import { isValuationRange, VALUATION_RANGES, type HistoryPoint, type SeriesChange, type ValuationRange } from "../valuationHistory.js";
import { valuationHistoryReader } from "../valuationHistoryRead.js";
import type { AccountTypeGroupId } from "../accountTypes.js";
import type { ToolDef } from "./types.js";
import type { AiToolContext } from "./toolRegistry.js";

/**
 * The most days one series hands back. The result goes into the chat history and is resent on
 * every later tool round, so years of daily points across several Portfolios are thinned to
 * evenly spaced days; the start, end and change are always worked out from the whole series.
 */
export const MAX_POINTS_PER_SERIES = 60;

const DEFAULT_RANGE: ValuationRange = "YTD";

export const GET_VALUATION_HISTORY_TOOL: ToolDef = {
  name: "get_valuation_history",
  description:
    "Look up the user's valuation history: the value of each of their Portfolios, of each Account Type group " +
    "(taxable, retirement, other) and of their whole balance, from the Daily Valuation stored at each trading " +
    "day's close, ending at today's value now (marked live), the same value the Accounts page shows (a Linked " +
    "Portfolio's as of its last sync); when today's values can't be priced a series ends at its last close instead. For each " +
    "series it gives the first and last value in the range, the change in dollars and percent (null with fewer " +
    "than two days), and up to " +
    `${MAX_POINTS_PER_SERIES} evenly spaced days. Use it for questions like 'how did my Roth do this year?'. A point marked approximate was ` +
    "recomputed after the fact (its cash is the current Cash Balance, and an option may be left out), so say so " +
    "when it matters. A change is not investment performance: it counts cash put in or taken out, and the " +
    "balance's or a group's change counts the whole value of a Portfolio that started in the range " +
    "(startedInRange). Read-only: it changes nothing.",
  parameters: {
    type: "object",
    properties: {
      range: {
        type: "string",
        enum: [...VALUATION_RANGES],
        description: `How far back: 1M, 3M, YTD (the default), 1Y or ALL.`,
      },
    },
  },
};

/**
 * One day of a series as the model gets it; approximate when any Daily Valuation in it was
 * backfilled, live when it is today's value now rather than a stored close.
 */
export type SeriesPoint = { date: string; value: number; approximate?: true; live?: true };

/** A series over the range: its first and last value and the change between them (null with no days), and its days. */
export interface SeriesSummary {
  start: number | null;
  end: number | null;
  /** The change over the range, as the chart shows it; null with fewer than two days. */
  change: number | null;
  /** The change as a percentage of the start, or null with fewer than two days or a start of zero. */
  changePct: number | null;
  /** How many days the series has in the range. */
  days: number;
  /** How many of them are approximate. */
  approximateDays: number;
  /** The days, thinned to at most MAX_POINTS_PER_SERIES. */
  points: SeriesPoint[];
}

export type GetValuationHistoryResult =
  | {
      ok: true;
      range: ValuationRange;
      /** The range's first day, or null for ALL. */
      from: string | null;
      /** Today (ET). */
      to: string;
      total: SeriesSummary;
      groups: Array<{ id: AccountTypeGroupId } & SeriesSummary>;
      /**
       * Each Portfolio; `startedInRange` when its first day in the range comes after the balance's,
       * so the balance's and its group's change count its whole value.
       */
      portfolios: Array<{ id: number; name: string; accountType: string; linked: boolean; startedInRange: boolean } & SeriesSummary>;
    }
  | { ok: false; error: string };

const cents = (n: number) => Math.round(n * 100) / 100;

/** Every `n`th-ish day of `series`, evenly spaced, keeping the first and the last. */
function thin<T>(series: readonly T[], max: number): T[] {
  if (series.length <= max) return [...series];
  return Array.from({ length: max }, (_, i) => series[Math.round((i * (series.length - 1)) / (max - 1))]);
}

/** `series` as the model gets it: its `change` over the range, as the history read worked it out, and its days, thinned. */
export function summarizeSeries(series: readonly HistoryPoint[], change: SeriesChange | null): SeriesSummary {
  const first = series[0];
  const last = series.at(-1);
  return {
    start: first ? cents(first.value) : null,
    end: last ? cents(last.value) : null,
    change: change && cents(change.change),
    changePct: change?.percent == null ? null : cents(change.percent),
    days: series.length,
    approximateDays: series.filter((p) => p.backfilled).length,
    points: thin(series, MAX_POINTS_PER_SERIES).map((p) => ({
      date: p.date,
      value: cents(p.value),
      ...(p.backfilled ? { approximate: true as const } : {}),
      ...(p.live ? { live: true as const } : {}),
    })),
  };
}

/** Executes the get_valuation_history tool call over every one of the User's Portfolios (#62), ending today (ET). */
export async function runGetValuationHistoryTool(args: Record<string, unknown>, { userId }: AiToolContext): Promise<GetValuationHistoryResult> {
  const range = args.range ?? DEFAULT_RANGE;
  if (!isValuationRange(range)) {
    return { ok: false, error: `range must be one of ${VALUATION_RANGES.join(", ")} (got ${JSON.stringify(range)})` };
  }
  const portfolios = usersPortfolios(userId);
  const today = etClock(new Date()).date;
  // Through the chart's own read, so a back-dated ledger change is settled first and today's live value ends each series.
  const history = await valuationHistoryReader().read({ portfolios, range, today });
  const firstDay = history.total[0]?.date;
  return {
    ok: true,
    range,
    from: history.from,
    to: today,
    total: summarizeSeries(history.total, history.totalChange),
    groups: history.groups.map((g) => ({ id: g.id, ...summarizeSeries(g.points, g.change) })),
    portfolios: portfolios.map((p) => {
      const read = history.portfolios.find((s) => s.id === p.id);
      const series = read?.points ?? [];
      return {
        id: p.id,
        name: p.name,
        accountType: p.accountType,
        linked: isLinkedPortfolio(p.id),
        startedInRange: series.length > 0 && firstDay !== undefined && series[0].date > firstDay,
        ...summarizeSeries(series, read?.change ?? null),
      };
    }),
  };
}
