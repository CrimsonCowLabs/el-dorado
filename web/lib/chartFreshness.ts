import type { EquitySession } from "@openterminal/market-calendar";
import { LIVE_TICK_RANGES } from "./liveTick";

export type FreshnessState = "live" | "closed" | "stale";

/**
 * Decides what freshness indicator (if any) the chart should show.
 *
 * Only meaningful on the intraday ranges (1D, 5D) — those are the only
 * ranges with a currently forming candle that live-ticking applies to (see
 * liveTick.ts) — so every other range returns `null` (no indicator at all).
 *
 * Precedence, in order:
 *  1. Not an intraday range -> null (nothing to show).
 *  2. Outside the `core` equity session -> "closed". This takes priority even
 *     over an erroring quote feed: off-hours a quote poll failing (or just
 *     not being fresh) is expected and benign, not something to flag as
 *     "stale". Tied to `core` on purpose (ADR-0012): Price Bars and quotes
 *     are regular-hours only, so a chart following the 23-hour session would
 *     read STALE all night while the top bar reads OVERNIGHT.
 *  3. Market open but the quote feed is erroring, hasn't produced a
 *     successful update recently (within `staleAfterMs` of `now`), or the
 *     chart's own history fetch is erroring (e.g. the intraday provider
 *     failed over to cached/fallback data per #7) -> "stale". This is what
 *     catches a dead/rate-limited provider serving cached or fallback data
 *     without misleadingly showing "LIVE".
 *  4. Otherwise -> "live".
 *
 * Pure function of its inputs (including `now`) so it's directly testable
 * without faking timers or the system clock.
 */
export function chartFreshnessState(params: {
  range: string;
  /** The equity part of the Market Session at `now` (packages/market-calendar). */
  equitySession: EquitySession;
  quoteHasError: boolean;
  lastQuoteUpdatedAt: number | null;
  historyHasError?: boolean;
  now: number;
  staleAfterMs?: number;
}): FreshnessState | null {
  const { range, equitySession, quoteHasError, lastQuoteUpdatedAt, historyHasError = false, now, staleAfterMs = 5_000 } =
    params;

  if (!LIVE_TICK_RANGES.has(range)) return null;
  if (equitySession !== "core") return "closed";

  if (quoteHasError) return "stale";
  if (historyHasError) return "stale";
  if (lastQuoteUpdatedAt === null) return "stale";
  if (now - lastQuoteUpdatedAt > staleAfterMs) return "stale";

  return "live";
}
