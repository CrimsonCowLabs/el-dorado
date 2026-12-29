import type { Candle } from "./api";

/**
 * A chart's candles plus how fresh they are (issue eodgooch/OpenTerminal#162). `GET /history`
 * returns the candles as a bare array and its freshness in two headers, so
 * callers that only read the body are unaffected:
 *  - `X-Data-As-Of`: when the bars were last fetched from a provider (ISO 8601).
 *  - `X-Data-Stale`: "true" when they are older than the window's normal
 *    freshness, i.e. every provider failed and stored bars were served.
 */
export type HistoryResponse = {
  /** The Chart Window's bars: what the chart draws. */
  candles: Candle[];
  asOf: number | null;
  stale: boolean;
  /** Only when warmup bars were asked for (eodgooch/OpenTerminal#224): the bars served from before
   * the window, for warming up the indicators. Never drawn. */
  warmup?: Candle[];
};

/** The `code` of /history's 404 when none of a symbol's Market Data Sources serves its 1m Price
 * Bars (#159): the chart says so rather than showing an empty pane. */
export const NO_INTERVAL_BARS_CODE = "no_interval_bars";

/** A failed /history request, with the server's `code` when it sent one. */
export class HistoryError extends Error {
  constructor(message: string, readonly code: string | null) {
    super(message);
    this.name = "HistoryError";
  }
}

async function historyError(res: Response): Promise<HistoryError> {
  const body = await res.json().catch(() => ({}));
  return new HistoryError(body.error ?? `HTTP ${res.status}`, typeof body.code === "string" ? body.code : null);
}

/** The query parameter for a Bar Interval other than the window's own (#159), if any. */
const intervalParam = (interval: string | undefined) => (interval === undefined ? "" : `&interval=${interval}`);

export const AS_OF_HEADER = "x-data-as-of";
export const STALE_HEADER = "x-data-stale";
/** The time (epoch seconds) of the window's first bar, sent with warmup bars (eodgooch/OpenTerminal#224). */
export const WINDOW_START_HEADER = "x-window-start";

export function readFreshness(headers: Headers): { asOf: number | null; stale: boolean } {
  const raw = headers.get(AS_OF_HEADER);
  const asOf = raw ? Date.parse(raw) : NaN;
  return { asOf: Number.isFinite(asOf) ? asOf : null, stale: headers.get(STALE_HEADER) === "true" };
}

/** The Market Sessions an intraday window shows (eodgooch/OpenTerminal#215, eodgooch/OpenTerminal#216): `core`, the
 * server's default and so never sent, or `all` for the EXT toggle. */
export type HistorySessions = "core" | "all";

/**
 * A Chart Window's candles. With `warmup` > 0 (eodgooch/OpenTerminal#224) the server also serves
 * up to that many bars from before the window, and marks the window's first
 * bar in `X-Window-Start`; they are split off into `warmup`. Without that
 * header, every bar is the window's. With `interval` (#159), the window is
 * served at that Bar Interval rather than its own. A failure throws a
 * HistoryError carrying the server's `code`.
 */
export async function fetchHistory(
  symbol: string,
  range: string,
  sessions: HistorySessions = "core",
  warmup = 0,
  interval?: string
): Promise<HistoryResponse> {
  let query = sessions === "all" ? `range=${range}&sessions=all` : `range=${range}`;
  query += intervalParam(interval);
  if (warmup > 0) query += `&warmup=${warmup}`;
  const res = await fetch(`/api/history/${encodeURIComponent(symbol)}?${query}`);
  if (!res.ok) throw await historyError(res);
  const served: Candle[] = await res.json();
  const freshness = readFreshness(res.headers);
  if (warmup <= 0) return { candles: served, ...freshness };
  const windowStart = Number(res.headers.get(WINDOW_START_HEADER) ?? NaN);
  const first = Number.isFinite(windowStart) ? served.findIndex((c) => c.time >= windowStart) : 0;
  const split = first === -1 ? served.length : first;
  return { candles: served.slice(split), warmup: served.slice(0, split), ...freshness };
}

/**
 * Up to `bars` Price Bars at a Chart Window's Bar Interval (or at `interval`, #159), all before
 * `before` (UTC epoch seconds), oldest first (#158): the page a chart scrolled left past its
 * loaded bars draws next. Fewer than asked means the symbol's history runs out there.
 */
export async function fetchBarsBefore(
  symbol: string,
  window: string,
  sessions: HistorySessions,
  before: number,
  bars: number,
  interval?: string
): Promise<Candle[]> {
  const query = `range=${window}${sessions === "all" ? "&sessions=all" : ""}${intervalParam(interval)}&before=${before}&bars=${bars}`;
  const res = await fetch(`/api/history/${encodeURIComponent(symbol)}?${query}`);
  if (!res.ok) throw await historyError(res);
  return res.json();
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
