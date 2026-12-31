import type { EquitySession } from "@crimsoncowlabs/el-dorado-market-calendar";
import type { Candle } from "./api";
import { isIntradayInterval } from "./barInterval";
import { isCustomInterval } from "./chartState";
import { barSession } from "./extendedHours";

/**
 * The ranges with a real "currently forming" intraday bucket — live ticking
 * (this module) and the freshness indicator (chartFreshness.ts) both gate on
 * this set. Mirrors the server's `INTRADAY_RANGES` in
 * server/src/routes/market.ts (also {"1D","5D"}, there for Yahoo-vs-Nasdaq
 * provider ordering) so client and server agree on which ranges are
 * "intraday" — 5D's bars are 15-minute buckets, same forming-candle shape as
 * 1D's 5-minute ones, just coarser.
 */
export const LIVE_TICK_RANGES = new Set(["1D", "5D"]);

/**
 * The Bar Intervals that tick live on whatever window they load (#159): 1m and 30m load 1D's
 * and 5D's spans, which tick anyway, and 4h loads 1M's, whose own 1h bars don't. A typed minutes
 * or hours interval (#207) ticks too, as 4h does.
 */
export const LIVE_TICK_INTERVALS: ReadonlySet<string> = new Set(["1m", "30m", "4h"]);

/** Whether a chart at Chart Window `range` and Bar Interval `interval` ticks live. */
export function ticksLive(range: string, interval?: string): boolean {
  if (LIVE_TICK_RANGES.has(range)) return true;
  if (interval === undefined) return false;
  return LIVE_TICK_INTERVALS.has(interval) || (isCustomInterval(interval) && isIntradayInterval(interval));
}

/**
 * Merges a live price tick into a candle: moves the close to the new price
 * and extends the high/low if the tick exceeds them. `open`, `time`, and
 * `volume` are left untouched — this never changes which bucket the candle
 * belongs to, only its shape. Does not mutate the input.
 */
export function applyLiveTick(candle: Candle, price: number): Candle {
  return {
    ...candle,
    close: price,
    high: Math.max(candle.high, price),
    low: Math.min(candle.low, price),
  };
}

/**
 * Decides whether a live price tick should be merged into the chart's last
 * candle at all. Live-ticking only makes sense on the intraday ranges (the
 * only ones with a real "currently forming" bucket), and only when there's a
 * baseline candle and a usable price to merge in.
 *
 * And only in `core`, both now and for the last candle (eodgooch/OpenTerminal#216): quotes carry
 * only the regular-market price, so merging one into an extended-hours bar
 * would draw the wrong price and look LIVE. This lifts once quotes carry
 * extended-hours prices.
 *
 * A Spread's price (#210) is its symbols' live quotes worked out on the server, given only when
 * every one has a price; it may be 0 or less (AAPL - MSFT), so `signed` lets it through.
 */
export function shouldApplyLiveTick(params: {
  /** The equity part of the Market Session now (packages/market-calendar). */
  equitySession: EquitySession;
  range: string;
  /** The chart's Bar Interval, when it isn't the window's own (#159). */
  interval?: string;
  lastCandle: Candle | null | undefined;
  price: number | null | undefined;
  /** The chart is a Spread's (#210), whose price may be 0 or less. */
  signed?: boolean;
}): boolean {
  const { equitySession, range, interval, lastCandle, price, signed = false } = params;
  if (!ticksLive(range, interval)) return false;
  if (equitySession !== "core") return false;
  if (!lastCandle) return false;
  if (barSession(lastCandle.time) !== "core") return false;
  if (price === null || price === undefined) return false;
  if (!isFinite(price) || (!signed && price <= 0)) return false;
  return true;
}
