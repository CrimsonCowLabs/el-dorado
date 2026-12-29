import { marketSession, type EquitySession } from "@crimsoncowlabs/el-dorado-market-calendar";
import type { UTCTimestamp } from "lightweight-charts";
import type { Candle } from "./api";
import type { HistorySessions } from "./history";

/**
 * Extended-hours Price Bars on the chart (eodgooch/OpenTerminal#216, after eodgooch/OpenTerminal#215).
 *
 * The intraday Chart Windows (1D, 5D and 1M) have an `EXT` toggle, off by
 * default. Off, the chart asks `/history` for `core` bars only and draws them
 * exactly as before. On, it asks with `sessions=all` and dims every bar
 * outside `core`. A bar's Market Session comes from its start time through
 * the market calendar, as on the server; no session boundary lives here.
 */
export const EXT_RANGES: ReadonlySet<string> = new Set(["1D", "5D", "1M"]);

/** The `/history` sessions parameter for a Chart Window: `all` only with EXT on an intraday window. */
export function historySessions(range: string, ext: boolean): HistorySessions {
  return ext && EXT_RANGES.has(range) ? "all" : "core";
}

/** The Market Session a bar belongs to, from its start time (epoch seconds). */
export function barSession(time: number): EquitySession {
  return marketSession(new Date(time * 1000)).equity;
}

const EXTENDED_SESSIONS: readonly EquitySession[] = ["early", "late", "overnight"];

/**
 * The Market Sessions the chart is showing, which the freshness label follows
 * (chartFreshness.ts). Always `core`. With EXT on, also each extended session
 * the served bars actually include. So a source that serves no extended-hours
 * bars (a core-only Market Data Source first in the order, or no Price Bar
 * store) leaves the label on `core`, and `overnight` counts only once a source
 * serves overnight bars; Robinhood does (#128; Yahoo has none, and tastytrade is #4).
 */
export function shownSessions(params: { ext: boolean; candles: readonly Candle[] | undefined }): ReadonlySet<EquitySession> {
  const shown = new Set<EquitySession>(["core"]);
  if (!params.ext || !params.candles) return shown;
  for (const c of params.candles) {
    const session = barSession(c.time);
    if (EXTENDED_SESSIONS.includes(session)) shown.add(session);
    if (shown.size === EXTENDED_SESSIONS.length + 1) break;
  }
  return shown;
}

// The chart's up/down colours at reduced opacity, for bars outside `core`.
export const DIM_UP = "rgba(0,200,83,0.35)";
export const DIM_DOWN = "rgba(255,61,61,0.35)";

export type PriceBarDatum = {
  time: UTCTimestamp;
  open: number;
  high: number;
  low: number;
  close: number;
  color?: string;
  borderColor?: string;
  wickColor?: string;
};

/**
 * Candlestick/OHLC-bar data for the price series. With `dimExtended` (EXT on),
 * each bar outside `core` carries a dimmed per-bar `color`, `borderColor` and
 * `wickColor`; core bars keep the series colours. Without it the data is
 * exactly what the chart drew before eodgooch/OpenTerminal#216.
 */
export function priceBarData(candles: readonly Candle[], dimExtended: boolean): PriceBarDatum[] {
  return candles.map((c) => {
    const datum: PriceBarDatum = { time: c.time as UTCTimestamp, open: c.open, high: c.high, low: c.low, close: c.close };
    if (!dimExtended || barSession(c.time) === "core") return datum;
    const color = c.close >= c.open ? DIM_UP : DIM_DOWN;
    return { ...datum, color, borderColor: color, wickColor: color };
  });
}
