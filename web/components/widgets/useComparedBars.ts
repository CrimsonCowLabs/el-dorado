import { useQueries } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Candle } from "../../lib/api";
import { mergeBars } from "../../lib/chartCompare";
import { OLDER_PAGE_BARS } from "../../lib/chartSeries";
import { fetchBarsBefore, fetchHistory, type HistoryResponse, type HistorySessions } from "../../lib/history";

/** How long a compared symbol's failed scroll-back waits before it is tried again. */
const OLDER_RETRY_MS = 10_000;

export type ComparedBars = { bars: Candle[] | null; error: Error | null };

type Older = { key: string; bars: Candle[]; exhausted: boolean };

/**
 * The bars of each symbol a chart compares (#168), at the chart's Chart Window, sessions and Bar
 * Interval: the window's, refetched as the chart's own are (so a live chart's comparison moves
 * with each refetch), and older pages as the chart scrolls back, until they reach back to
 * `oldest`, the chart's oldest drawn bar, or the symbol's history runs out.
 */
export function useComparedBars(
  symbols: readonly string[],
  load: { range: string; sessions: HistorySessions; interval: string | undefined; live: boolean },
  oldest: number | null
): Map<string, ComparedBars> {
  const { range, sessions, interval, live } = load;
  const windows = useQueries({
    combine: combineWindows,
    queries: symbols.map((symbol) => ({
      // The chart's own history key with no warmup bars, so a chart of that symbol shares it.
      queryKey: [...(interval ? ["history", symbol, range, sessions, interval] : ["history", symbol, range, sessions]), 0],
      queryFn: () => fetchHistory(symbol, range, sessions, 0, interval),
      refetchInterval: live ? 8_000 : 60_000,
    })),
  });

  const [older, setOlder] = useState<Record<string, Older>>({});
  const busyRef = useRef(new Map<string, number>());
  const loadKey = `${range}|${sessions}|${interval ?? ""}`;
  // A page belongs to one load of one symbol, from its window's oldest bar.
  const keys = symbols.map((s, i) => `${s}|${loadKey}|${windows[i]?.data?.candles[0]?.time ?? ""}`);

  // Each symbol's load now, for a page that arrives after it changed.
  const keyRef = useRef(new Map<string, string>());
  keyRef.current = new Map(symbols.map((s, i) => [s, keys[i]]));

  // Runs after every render, as the chart's bars and the windows arrive; busyRef keeps it to one
  // request per page.
  useEffect(() => {
    if (oldest === null) return;
    symbols.forEach((symbol, i) => {
      const window = windows[i]?.data?.candles;
      if (!window || window.length === 0) return;
      const key = keys[i];
      const pages = older[symbol]?.key === key ? older[symbol] : null;
      if (pages?.exhausted) return;
      const before = (pages?.bars[0] ?? window[0]).time;
      if (before <= oldest) return;
      const busy = `${key}|${before}`;
      if ((busyRef.current.get(busy) ?? 0) > Date.now()) return;
      busyRef.current.set(busy, Number.POSITIVE_INFINITY);
      fetchBarsBefore(symbol, range, sessions, before, OLDER_PAGE_BARS, interval).then(
        (page) => {
          busyRef.current.delete(busy);
          const fresh = page.filter((c) => c.time < before);
          setOlder((prev) => {
            const current = prev[symbol];
            // A page for a load that has since changed (another window, interval or day) is dropped.
            if (keyRef.current.get(symbol) !== key) return prev;
            const kept = current?.key === key ? current.bars : [];
            // Symbols no longer compared keep no pages.
            const next = Object.fromEntries(Object.entries(prev).filter(([s]) => keyRef.current.has(s)));
            return { ...next, [symbol]: { key, bars: [...fresh, ...kept], exhausted: page.length < OLDER_PAGE_BARS } };
          });
        },
        () => {
          // Tried again once the chart moves on after a while, not in a loop.
          busyRef.current.set(busy, Date.now() + OLDER_RETRY_MS);
        }
      );
    });
  });

  // Symbols and keys hold no commas (normalizeSymbol), so a joined list stands for each.
  const pageKeysJoined = keys.join(",");
  return useMemo(() => {
    const out = new Map<string, ComparedBars>();
    const pageKeys = pageKeysJoined.split(",");
    windows.forEach((w, i) => {
      const symbol = pageKeys[i].split("|")[0];
      const window = w.data?.candles;
      const pages = older[symbol]?.key === pageKeys[i] ? older[symbol].bars : [];
      out.set(symbol, { bars: window ? mergeBars(pages, window) : null, error: w.error });
    });
    return out;
  }, [windows, pageKeysJoined, older]);
}

/** The window queries as the hook reads them: kept the same between renders while none changes. */
function combineWindows(results: Array<{ data?: HistoryResponse; error: Error | null }>) {
  return results.map((r) => ({ data: r.data, error: r.error }));
}
