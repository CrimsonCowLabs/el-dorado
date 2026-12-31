// Watchlist alerts (#201, ADR-0029): one condition list watched on every symbol of one of the
// User's Watchlists, firing for each symbol where the conditions come to hold. This module is the
// pure part: which of the list's symbols a round checks, and the alert's state as it follows the
// list.
//
// The list is read as it is at each check, so a symbol added is watched from the next round on
// and one removed is no longer checked, its memory dropped with it: added back later, it starts
// watching afresh. Each symbol has its own memory (AlertState's `symbols`), as an alert of its
// own would: its conditions' crossing memory and the bar it last fired in.
//
// How often each symbol may fire (decided, #201): as the alert's firing says, for each symbol on
// its own. A once-per-bar alert fires at most once for each symbol in each bar of its Bar
// Interval; a `once` alert fires once for each symbol and is then done for that symbol (its
// `done`), staying active for the rest of the list, and never becomes triggered as a whole, since
// symbols may yet be added. A symbol taken off the list and put back may fire again.
//
// The round's work is bounded however long the list is: it checks at most
// WATCHLIST_SYMBOLS_PER_ROUND of the alert's symbols, those checked longest ago first (and any
// never checked, a symbol just added, before them), so it goes round a long list over several
// rounds and a list of up to that many is checked whole every round. Quotes are asked once a
// round for every alert's symbols together, and each history and Indicator calculated once a
// round however many alerts read it (indicatorAlerts.ts).
import type { AlertState, SymbolAlertState } from "./alerts.js";

/** The most of one Watchlist alert's symbols a round checks. A list of 1,000 (the most a
 * Watchlist holds) is gone round in 40 rounds, about 7 minutes at a round every 10 seconds. */
export const WATCHLIST_SYMBOLS_PER_ROUND = 25;

/**
 * The symbols of a Watchlist alert a round checks: of those on its list now that `checkable`
 * says could fire now (a stock's in a session the alert watches, crypto's at all hours) and that
 * haven't fired for a `once` alert, at most `limit`, those never checked first, then those
 * checked longest ago, each in its list order when they tie.
 */
export function watchlistSymbolsToCheck(
  listed: readonly string[],
  state: AlertState,
  checkable: (symbol: string) => boolean,
  limit: number = WATCHLIST_SYMBOLS_PER_ROUND
): string[] {
  const memory = state.symbols ?? {};
  const checkedAt = (symbol: string) => memory[symbol]?.checkedAt ?? Number.NEGATIVE_INFINITY;
  return [...new Set(listed)]
    .filter((symbol) => !memory[symbol]?.done && checkable(symbol))
    .map((symbol, order) => ({ symbol, order, at: checkedAt(symbol) }))
    .sort((a, b) => a.at - b.at || a.order - b.order)
    .slice(0, limit)
    .map((s) => s.symbol);
}

/** A symbol's memory as an alert of its own reads it. */
export function symbolAlertState(state: AlertState, symbol: string): AlertState {
  const memory = state.symbols?.[symbol];
  return memory ? { lastFiredBar: memory.lastFiredBar, conditions: memory.conditions } : { lastFiredBar: null, conditions: [] };
}

/**
 * A Watchlist alert's state after a round: each symbol checked (`checked`) with what its check
 * keeps, those on the list not checked this round as they were, and those no longer on the list
 * dropped, so the state follows the list.
 */
export function watchlistStateAfter(listed: readonly string[], state: AlertState, checked: ReadonlyMap<string, SymbolAlertState>): AlertState {
  const symbols: Record<string, SymbolAlertState> = {};
  for (const symbol of listed) {
    const memory = checked.get(symbol) ?? state.symbols?.[symbol];
    if (memory) symbols[symbol] = memory;
  }
  return { lastFiredBar: null, conditions: [], symbols };
}
