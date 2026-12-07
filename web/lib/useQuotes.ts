"use client";

import { useCallback, useMemo, useSyncExternalStore } from "react";
import { apiGet, type Quote } from "./api";
import { symbolsParam } from "./symbol";
import { QuoteHub } from "./quoteHub";

/** The app-wide quote poller: every widget's live quotes come through here. */
export const quoteHub = new QuoteHub((symbols) =>
  apiGet<Record<string, Quote>>(`/api/quotes?keyed=1&symbols=${symbolsParam(symbols)}`)
);

export type UseQuotesResult = {
  /** Quotes that have arrived so far, in the order requested. */
  data: Quote[];
  /** Keyed by the symbol as requested (a quote may report e.g. ^VIX for VIX). */
  bySymbol: Map<string, Quote>;
  /** The first requested symbol's last fetch error, if any. */
  error: Error | null;
  /** Most recent successful fetch time across the symbols (0 if none). */
  dataUpdatedAt: number;
};

/**
 * Live quotes for `symbols`, refreshed every `intervalMs` through the shared
 * QuoteHub, so any number of widgets cost one batched request per tick.
 * When disabled it stops asking for updates but still returns whatever the
 * hub already holds for these symbols (e.g. from another widget's poll).
 */
export function useQuotes(
  symbols: string[],
  { intervalMs, enabled = true }: { intervalMs: number; enabled?: boolean }
): UseQuotesResult {
  const key = symbols.join(",");
  const subscribe = useCallback(
    (onChange: () => void) =>
      enabled && key ? quoteHub.subscribe(key.split(","), intervalMs, onChange) : () => {},
    [key, intervalMs, enabled]
  );
  const version = useSyncExternalStore(
    subscribe,
    () => quoteHub.version,
    () => 0
  );
  return useMemo(() => {
    const list = key ? key.split(",") : [];
    const bySymbol = new Map<string, Quote>();
    let error: Error | null = null;
    let dataUpdatedAt = 0;
    for (const s of list) {
      const st = quoteHub.get(s);
      if (!st) continue;
      if (st.quote) bySymbol.set(s, st.quote);
      if (st.error && !error) error = st.error;
      dataUpdatedAt = Math.max(dataUpdatedAt, st.updatedAt);
    }
    return { data: [...bySymbol.values()], bySymbol, error, dataUpdatedAt };
    // `version` is the change signal: it bumps whenever the hub has new data.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, version]);
}
