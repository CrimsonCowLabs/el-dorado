import type { Candle } from "./api";

/**
 * A chart's candles plus how fresh they are (issue #162). `GET /history`
 * returns the candles as a bare array and its freshness in two headers, so
 * callers that only read the body are unaffected:
 *  - `X-Data-As-Of`: when the bars were last fetched from a provider (ISO 8601).
 *  - `X-Data-Stale`: "true" when they are older than the window's normal
 *    freshness, i.e. every provider failed and stored bars were served.
 */
export type HistoryResponse = { candles: Candle[]; asOf: number | null; stale: boolean };

export const AS_OF_HEADER = "x-data-as-of";
export const STALE_HEADER = "x-data-stale";

export function readFreshness(headers: Headers): { asOf: number | null; stale: boolean } {
  const raw = headers.get(AS_OF_HEADER);
  const asOf = raw ? Date.parse(raw) : NaN;
  return { asOf: Number.isFinite(asOf) ? asOf : null, stale: headers.get(STALE_HEADER) === "true" };
}

/** The Market Sessions an intraday window shows (#215, #216): `core`, the
 * server's default and so never sent, or `all` for the EXT toggle. */
export type HistorySessions = "core" | "all";

export async function fetchHistory(symbol: string, range: string, sessions: HistorySessions = "core"): Promise<HistoryResponse> {
  const query = sessions === "all" ? `range=${range}&sessions=all` : `range=${range}`;
  const res = await fetch(`/api/history/${encodeURIComponent(symbol)}?${query}`);
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error ?? `HTTP ${res.status}`);
  }
  return { candles: await res.json(), ...readFreshness(res.headers) };
}

/** The chart's "as of" label: shown only while the served bars are stale,
 * in the viewer's local time, e.g. "AS OF Dec 3, 14:50". */
export function asOfLabel(history: Pick<HistoryResponse, "asOf" | "stale"> | undefined): string | null {
  if (!history?.stale || history.asOf === null) return null;
  const when = new Date(history.asOf).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  return `AS OF ${when}`;
}
