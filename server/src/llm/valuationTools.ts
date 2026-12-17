// The AI's read-only valuation history (ADR-0020, #58): the same series the Accounts page charts
// from Daily Valuations (valuationHistory.ts), so "how did my Roth do this year?" has an answer.
// It reads the stored Daily Valuations and writes nothing, not even a Pending Action.
import { etClock } from "@crimsoncowlabs/el-dorado-market-calendar";
import { db } from "../db.js";
import { openDailyValuationStore } from "../dailyValuationStore.js";
import { isLinkedPortfolio } from "../linkedPortfolios.js";
import { usersPortfolios } from "../portfolioOwnership.js";
import { isValuationRange, valuationHistory, VALUATION_RANGES, type HistoryPoint, type ValuationRange } from "../valuationHistory.js";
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
    "day's close. For each series it gives the first and last value in the range, the change in dollars and " +
    "percent, and up to " +
    `${MAX_POINTS_PER_SERIES} evenly spaced days. Use it for questions like 'how did my Roth do this year?'. Today's value ` +
    "isn't in it until the close; current values are in the portfolios context. A point marked approximate was " +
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

/** One day of a series as the model gets it; approximate when any Daily Valuation in it was backfilled. */
export type SeriesPoint = { date: string; value: number; approximate?: true };

/** A series over the range: its first and last value and the change between them (null with no days), and its days. */
export interface SeriesSummary {
  start: number | null;
  end: number | null;
  change: number | null;
  /** The change as a percentage of the start, or null with no days or a start of zero. */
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

/** `series` as the model gets it: its change over the range and its days, thinned. */
export function summarizeSeries(series: readonly HistoryPoint[]): SeriesSummary {
  const first = series[0];
  const last = series.at(-1);
  const change = first && last ? cents(last.value - first.value) : null;
  return {
    start: first ? cents(first.value) : null,
    end: last ? cents(last.value) : null,
    change,
    changePct: first && change !== null && first.value !== 0 ? cents((change / Math.abs(first.value)) * 100) : null,
    days: series.length,
    approximateDays: series.filter((p) => p.backfilled).length,
    points: thin(series, MAX_POINTS_PER_SERIES).map((p) => ({ date: p.date, value: cents(p.value), ...(p.backfilled ? { approximate: true as const } : {}) })),
  };
}

let settleLedgerChanges: () => Promise<void> = async () => {};

/**
 * Sets how the tool re-values stored days reached by later ledger changes before reading them
 * (dailyValuationRevalue.ts): index.ts's settleLedgerChanges with its live deps. Without one, it reads them as stored.
 */
export function setLedgerSettler(settle: () => Promise<void>): void {
  settleLedgerChanges = settle;
}

/** Executes the get_valuation_history tool call over every one of the User's Portfolios (#62), ending today (ET). */
export async function runGetValuationHistoryTool(args: Record<string, unknown>, { userId }: AiToolContext): Promise<GetValuationHistoryResult> {
  const range = args.range ?? DEFAULT_RANGE;
  if (!isValuationRange(range)) {
    return { ok: false, error: `range must be one of ${VALUATION_RANGES.join(", ")} (got ${JSON.stringify(range)})` };
  }
  const portfolios = usersPortfolios(userId);
  await settleLedgerChanges();
  // Every Daily Valuation, not just the range's: whether a Portfolio counts on a day depends on its first one.
  const points = openDailyValuationStore(db).list({ portfolioIds: portfolios.map((p) => p.id) });
  const today = etClock(new Date()).date;
  const history = valuationHistory(points, portfolios, range, today);
  const firstDay = history.total[0]?.date;
  return {
    ok: true,
    range,
    from: history.from,
    to: today,
    total: summarizeSeries(history.total),
    groups: history.groups.map((g) => ({ id: g.id, ...summarizeSeries(g.points) })),
    portfolios: portfolios.map((p) => {
      const series = history.portfolios.find((s) => s.id === p.id)?.points ?? [];
      return {
        id: p.id,
        name: p.name,
        accountType: p.accountType,
        linked: isLinkedPortfolio(p.id),
        startedInRange: series.length > 0 && firstDay !== undefined && series[0].date > firstDay,
        ...summarizeSeries(series),
      };
    }),
  };
}
