// Pure credit-spread candidate scanner (issue eodgooch/OpenTerminal#89) -- no network/IO. Given
// one expiration's already delta-annotated option rows (see
// optionGreeks.ts's annotateChainWithDelta) for one side ("call" or "put"),
// finds short-strike-near-18delta credit spread candidates paired with a
// 13delta and an 8delta long strike further out of the money, subject to
// liquidity and credit/width filters. The earnings filter needs fetched
// data this module doesn't have, so it stays in the orchestration layer
// (routes/market.ts), which also owns fetching expirations/chains/earnings
// and calling into this module per expiration/side.

import { midOrLastPrice } from "./optionGreeks.js";

const DAY_MS = 86_400_000;

/** Inclusive DTE (calendar days) window scanned for candidate expirations. */
export const MIN_DTE = 30;
export const MAX_DTE = 45;

function utcMidnight(d: Date): number {
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

/**
 * Days to expiration (calendar days, UTC-midnight-truncated) between `asOf`
 * and `expirationDate` (a "YYYY-MM-DD" string). Pure and clock-injectable so
 * it's unit-testable without mocking Date.now(). Returns `NaN` (rather than
 * throwing) for an unparseable date -- callers that need a boolean should
 * check `isNaN` explicitly or use `isWithinDteWindow` below.
 *
 * Exported so creditSpreadManagement.ts (issue eodgooch/OpenTerminal#92) can reuse this exact
 * date math for its own "final week" check instead of a second inline
 * reimplementation of the same UTC-midnight day-difference logic.
 */
export function daysToExpiration(expirationDate: string, asOf: Date = new Date()): number {
  const expiry = new Date(`${expirationDate}T00:00:00Z`);
  if (isNaN(expiry.getTime())) return NaN;
  return Math.round((utcMidnight(expiry) - utcMidnight(asOf)) / DAY_MS);
}

/**
 * Whether `expirationDate` (a "YYYY-MM-DD" string) falls between MIN_DTE and
 * MAX_DTE calendar days (inclusive) after `asOf`. Pure and clock-injectable
 * so it's unit-testable without mocking Date.now(). Returns `false` (rather
 * than throwing) for an unparseable date.
 */
export function isWithinDteWindow(expirationDate: string, asOf: Date = new Date()): boolean {
  const dte = daysToExpiration(expirationDate, asOf);
  return !isNaN(dte) && dte >= MIN_DTE && dte <= MAX_DTE;
}

// ---- candidate scanning ----

export type OptionSide = "call" | "put";

/** Target |delta| for the short strike of each candidate spread. */
export const SHORT_TARGET_DELTA = 0.18;

/** Target |delta| for the "wide" long-strike variant (further OTM, lower premium). */
export const LONG_TARGET_DELTA_WIDE = 0.13;

/** Target |delta| for the "narrow" long-strike variant (closer to the short strike). */
export const LONG_TARGET_DELTA_NARROW = 0.08;

export const LONG_TARGET_DELTAS = [LONG_TARGET_DELTA_WIDE, LONG_TARGET_DELTA_NARROW] as const;

/** Minimum open interest required on each leg for it to count as liquid. */
export const MIN_OPEN_INTEREST = 100;

/** Maximum bid-ask spread, as a fraction of the mid price, allowed on each leg. */
export const MAX_BID_ASK_SPREAD_PCT = 0.15;

/**
 * Minimum net credit as a fraction of spread width. For verticals built at these
 * target deltas (18/13/8), the credit/width ratio is roughly bounded by the average
 * of the two legs' deltas (~0.1-0.15) -- a 1:3 floor would reject nearly every real
 * candidate, so this is set near the realistic ceiling for this delta range instead.
 */
export const MIN_CREDIT_WIDTH_RATIO = 0.1;

export type ScannableRow = {
  strike: number | null;
  delta: number | null;
  bid: number | null;
  ask: number | null;
  lastPrice: number | null;
  openInterest: number | null;
};

type UsableRow = ScannableRow & { strike: number; delta: number };

function isUsable(row: ScannableRow): row is UsableRow {
  return row.strike !== null && row.delta !== null;
}

function bidAskSpreadPct(row: ScannableRow): number | null {
  if (row.bid === null || row.ask === null || row.bid <= 0 || row.ask <= 0) return null;
  const mid = (row.bid + row.ask) / 2;
  if (mid <= 0) return null;
  return (row.ask - row.bid) / mid;
}

/** A leg is liquid enough to trade when it clears both the open-interest floor and the spread ceiling. */
function passesLiquidity(row: ScannableRow): boolean {
  if (row.openInterest === null || row.openInterest < MIN_OPEN_INTEREST) return false;
  const spreadPct = bidAskSpreadPct(row);
  return spreadPct !== null && spreadPct <= MAX_BID_ASK_SPREAD_PCT;
}

function closestByAbsDelta<T extends UsableRow>(rows: T[], targetDelta: number): T | null {
  let best: T | null = null;
  let bestDiff = Infinity;
  for (const row of rows) {
    const diff = Math.abs(Math.abs(row.delta) - targetDelta);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = row;
    }
  }
  return best;
}

export type CreditSpreadCandidate = {
  side: OptionSide;
  expiration: string;
  shortStrike: number;
  longStrike: number;
  longTargetDelta: typeof LONG_TARGET_DELTA_WIDE | typeof LONG_TARGET_DELTA_NARROW;
  width: number;
  credit: number;
  creditToWidthRatio: number;
  shortDelta: number;
  longDelta: number;
};

/**
 * Finds 0-2 credit-spread candidates (one per LONG_TARGET_DELTAS entry that
 * passes) for one side ("call"/"put") of one expiration's already
 * delta-annotated rows. Picks the short strike nearest SHORT_TARGET_DELTA,
 * then for each long-target delta picks the strike nearest it *on the
 * correct further-OTM side* of the short strike -- above the short strike
 * for calls, below it for puts. A long candidate on the wrong side (closer
 * to the money than the short strike, which would invert the spread's
 * economics) is never considered, not merely deprioritized. Applies the
 * liquidity and credit/width-ratio filters to both legs (not the earnings
 * filter -- that needs fetched data this pure function doesn't have; see
 * routes/market.ts). Returns [] when no row has a usable (non-null) delta.
 */
export function findCreditSpreadCandidates(
  rows: ScannableRow[],
  side: OptionSide,
  expiration: string
): CreditSpreadCandidate[] {
  const usable = rows.filter(isUsable);
  if (usable.length === 0) return [];

  const short = closestByAbsDelta(usable, SHORT_TARGET_DELTA);
  if (!short) return [];

  const candidates: CreditSpreadCandidate[] = [];
  for (const longTarget of LONG_TARGET_DELTAS) {
    const furtherOtm = usable.filter((r) => (side === "call" ? r.strike > short.strike : r.strike < short.strike));
    const long = closestByAbsDelta(furtherOtm, longTarget);
    if (!long) continue;

    const shortPrice = midOrLastPrice(short);
    const longPrice = midOrLastPrice(long);
    if (shortPrice === null || longPrice === null) continue;

    const width = Math.abs(long.strike - short.strike);
    if (width <= 0) continue;

    if (!passesLiquidity(short) || !passesLiquidity(long)) continue;

    const credit = shortPrice - longPrice;
    const creditToWidthRatio = credit / width;
    if (creditToWidthRatio < MIN_CREDIT_WIDTH_RATIO) continue;

    candidates.push({
      side,
      expiration,
      shortStrike: short.strike,
      longStrike: long.strike,
      longTargetDelta: longTarget,
      width,
      credit,
      creditToWidthRatio,
      shortDelta: short.delta,
      longDelta: long.delta,
    });
  }
  return candidates;
}

// ---- universe-scan skip-set filtering (issue eodgooch/OpenTerminal#90) ----
// Pure, no IO: given a candidate list (already carrying `symbol`, from the
// orchestration layer -- see routes/market.ts's scanSymbolForCandidates) and
// a set of "symbol:expiration" pairs the caller already holds an open
// Credit Spread Position on (see routes/portfolio.ts's heldCreditSpreadPairs),
// drops exactly those pairs. Deliberately pair-level, not whole-ticker: a
// different expiration on a ticker you hold a spread on is still scanned.

/** Builds the `heldPairs` set's key for one (symbol, expiration) pair. */
export function heldPairKey(symbol: string, expiration: string): string {
  return `${symbol}:${expiration}`;
}

export function excludeHeldPositions<T extends { symbol: string; expiration: string }>(
  candidates: T[],
  heldPairs: ReadonlySet<string>
): T[] {
  return candidates.filter((c) => !heldPairs.has(heldPairKey(c.symbol, c.expiration)));
}
