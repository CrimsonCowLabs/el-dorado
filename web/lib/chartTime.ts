import { TickMarkType, type UTCTimestamp } from "lightweight-charts";

/**
 * lightweight-charts formats a UTCTimestamp by reading the *UTC* calendar
 * components of its Date — by design, it has no opinion on timezones (see
 * its TickMarkFormatter docs: returning `null` falls back to that default).
 * Daily+ bars are deliberately stamped at UTC midnight for their trading day
 * (see server's nasdaq provider / appendTodaysBar), so the default
 * day/month/year tick marks are already correct and must stay untouched;
 * only the intraday Time/TimeWithSeconds tick marks (intraday bars) are wrong — they
 * show the bar's UTC clock time instead of the viewer's local wall clock.
 */
export function localTickMarkFormatter(time: UTCTimestamp, tickMarkType: TickMarkType): string | null {
  if (tickMarkType !== TickMarkType.Time && tickMarkType !== TickMarkType.TimeWithSeconds) return null;
  return new Date(time * 1000).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: tickMarkType === TickMarkType.TimeWithSeconds ? "2-digit" : undefined,
    hour12: false,
  });
}

/**
 * Same local-time fix for the crosshair's time-axis label — but only ever
 * wired in for intraday bars (see chartTimeOptions), which are real
 * timestamps, not nominal UTC-midnight day labels, so converting the date
 * portion too is safe there (unlike the tick marks above, this one isn't
 * type-gated by lightweight-charts, so it's gated on the bars instead).
 */
export function localCrosshairTimeFormatter(time: UTCTimestamp): string {
  return new Date(time * 1000).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

const DAY_SECONDS = 86_400;

/**
 * Whether a chart's bars are intraday (real moments, shown in local time) or
 * daily-and-longer (nominal UTC-midnight dates, shown as-is). Decided from
 * the bars rather than the range, because one range can be either: 1M is
 * hourly for equities and crypto but daily for VIX (FRED) (issue eodgooch/OpenTerminal#167).
 *
 * The median spacing between bars is under a day for intraday series and a
 * day or more for daily+ ones; taking the median ignores overnight and
 * weekend gaps. A lone bar has no spacing, so it counts as intraday unless
 * it sits on UTC midnight, where daily+ bars are stamped.
 */
export function hasIntradayBars(candles: readonly { time: number }[]): boolean {
  if (candles.length === 0) return false;
  if (candles.length === 1) return candles[0].time % DAY_SECONDS !== 0;
  const gaps = candles
    .slice(1)
    .map((c, i) => c.time - candles[i].time)
    .sort((a, b) => a - b);
  return gaps[Math.floor(gaps.length / 2)] < DAY_SECONDS;
}

/**
 * The chart's time-scale and crosshair options for `candles`: hour:minute
 * ticks and a local date+time crosshair for intraday bars, date-only labels
 * and the default (UTC-date) crosshair for daily+ bars.
 */
export function chartTimeOptions(candles: readonly { time: number }[]) {
  const intraday = hasIntradayBars(candles);
  return {
    timeScale: { timeVisible: intraday, tickMarkFormatter: localTickMarkFormatter },
    localization: intraday ? { timeFormatter: localCrosshairTimeFormatter } : {},
  };
}
