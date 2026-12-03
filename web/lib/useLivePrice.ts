"use client";

import { useQuotes } from "./useQuotes";

/**
 * Fast-polled (1s) quote for a symbol, via the shared QuoteHub: a QuoteWidget,
 * a chart's live tick and the watchlist all showing the same symbol are served
 * by one batched request per tick, not one poll each.
 *
 * `enabled` lets a caller stop polling (e.g. when a chart's range isn't the
 * one that needs live ticks); the last quote the hub holds is still returned.
 */
export function useLivePrice(symbol: string, enabled: boolean) {
  const { bySymbol, error, dataUpdatedAt } = useQuotes([symbol], { intervalMs: 1_000, enabled });
  return { data: bySymbol.get(symbol), error, dataUpdatedAt };
}
