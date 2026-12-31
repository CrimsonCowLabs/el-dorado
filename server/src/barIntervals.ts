import {
  EQUITY_SESSION_MINUTES,
  etMinutesSinceMidnight,
  marketSession,
  tradingDayOf,
  tradingDaySessions,
} from "@crimsoncowlabs/el-dorado-market-calendar";

/**
 * Bar Intervals, the chart's built-in ones and the custom ones a User types (#207): what an
 * interval's name means, which stored series it is built from, which Chart Window it loads, and
 * where each of its bars starts. The web app keeps the same rules in web/lib/barInterval.ts.
 *
 * A custom interval is a count and a unit: minutes (`3m`, 1 to 720; one that 5 doesn't divide
 * is built from 1m bars and must be under an hour, since 1m bars are kept 30 days), hours (`2h`,
 * 1 to 12), days (`2D`, 1 to 60) or weeks (`3W`, 1 to 52). Months are only 1M. Each is built from
 * the stored series that divides it: minutes from 5m when 5 divides them, else from 1m; hours from
 * 1h; days and weeks from 1d. There is no new storage.
 */

export type BarIntervalUnit = "m" | "h" | "D" | "W" | "M";

export type BarIntervalSpec = {
  /** Its name as the chart writes it: `3m`, `2h`, `2D`, `3W`, `1M`. */
  name: string;
  count: number;
  unit: BarIntervalUnit;
  /** Its length in seconds (a month counted as 30 days). */
  seconds: number;
  /** The stored series its bars are built from. */
  base: "1m" | "5m" | "1h" | "1d";
  /** One of the chart's nine built-in intervals. */
  builtIn: boolean;
};

/** The chart's built-in Bar Intervals, as its top bar names them. */
export const BUILT_IN_BAR_INTERVALS = ["1m", "5m", "15m", "30m", "1h", "4h", "1D", "1W", "1M"] as const;

/** The largest count of each unit a custom interval may have. */
export const BAR_INTERVAL_LIMITS: Record<BarIntervalUnit, number> = { m: 720, h: 12, D: 60, W: 52, M: 1 };

/** What a typed interval may be, for an error message. */
export const BAR_INTERVAL_RULE =
  "A Bar Interval is minutes (1m to 720m; one 5 doesn't divide under 60m), hours (1h to 12h), days (1D to 60D), weeks (1W to 52W) or 1M.";

const UNIT_SECONDS: Record<BarIntervalUnit, number> = { m: 60, h: 3600, D: 86_400, W: 604_800, M: 30 * 86_400 };

const UNIT_OF: Record<string, BarIntervalUnit> = { "": "m", m: "m", h: "h", H: "h", d: "D", D: "D", w: "W", W: "W", M: "M" };

/**
 * A Bar Interval's name read as the chart writes it, or null for one it can't be. Typed forms are
 * forgiven: a bare number is minutes (`3` is `3m`), `2d`/`3w`/`2H` are `2D`/`3W`/`2h`, and minutes
 * that make whole hours are hours (`120m` is `2h`, `60m` is `1h`). `m` is minutes, `M` months.
 */
export function parseBarInterval(text: unknown): BarIntervalSpec | null {
  if (typeof text !== "string") return null;
  const match = /^\s*(\d{1,4})\s*([a-zA-Z]?)\s*$/.exec(text);
  if (!match) return null;
  let count = Number(match[1]);
  let unit = UNIT_OF[match[2]];
  if (unit === undefined || count < 1) return null;
  if (unit === "m" && count % 60 === 0) {
    count /= 60;
    unit = "h";
  }
  if (count > BAR_INTERVAL_LIMITS[unit]) return null;
  // 1m bars are kept 30 days: an interval built from them stays under an hour, on 1D's or 5D's span.
  if (unit === "m" && count % 5 !== 0 && count >= 60) return null;
  const name = `${count}${unit}`;
  const base = unit === "m" ? (count % 5 === 0 ? "5m" : "1m") : unit === "h" ? "1h" : "1d";
  return {
    name,
    count,
    unit,
    seconds: count * UNIT_SECONDS[unit],
    base,
    builtIn: (BUILT_IN_BAR_INTERVALS as readonly string[]).includes(name),
  };
}

/** Whether a name is a Bar Interval exactly as the chart writes it (`3m`, not `3`). */
export function isBarInterval(text: unknown): text is string {
  return typeof text === "string" && parseBarInterval(text)?.name === text;
}

/** Whether a Bar Interval's bars are shorter than a day (minutes or hours). */
export function isIntradayInterval(spec: BarIntervalSpec): boolean {
  return spec.unit === "m" || spec.unit === "h";
}

/**
 * The Chart Window a Bar Interval loads, as the built-in ones do: under 15 minutes 1D, under an
 * hour 5D, under a day 1M, days 1Y, weeks 5Y and months MAX. So 1m and 5m load 1D, 15m and 30m 5D,
 * 1h and 4h 1M, and 3m 1D, 20m 5D, 2h 1M, 2D 1Y and 3W 5Y.
 */
export function intervalWindow(spec: BarIntervalSpec): string {
  if (spec.unit === "M") return "MAX";
  if (spec.unit === "W") return "5Y";
  if (spec.unit === "D") return "1Y";
  if (spec.seconds < 900) return "1D";
  if (spec.seconds < 3600) return "5D";
  return "1M";
}

/** TradingView's `{{interval}}` for a Bar Interval: minutes as a number (`3`, `120`), else `2D`, `3W`, `1M`. */
export function tradingViewInterval(spec: BarIntervalSpec): string {
  return isIntradayInterval(spec) ? String(spec.seconds / 60) : spec.name;
}

/** Where a stock's bars start: `market` counts from the open of the Market Session a bar starts
 * in; `utc` is crypto's, which trades around the clock. */
export type BarClock = "market" | "utc";

/**
 * Where the intraday bar of `minutes` that `time` (epoch seconds) falls in starts. On the `market`
 * clock, whole steps of `minutes` from the open of the Market Session the time is in (ADR-0012's
 * sessions, through the market calendar), so no bar mixes two sessions and a session's last one
 * can be short; a time in no session falls on the clock's grid. On `utc`, steps from UTC
 * midnight, so a UTC day's last bar can be short (for a step dividing a day, the clock's grid).
 */
export function intradayBarStart(time: number, minutes: number, clock: BarClock): number {
  const step = minutes * 60;
  if (clock === "utc") {
    const day = Math.floor(time / 86_400) * 86_400;
    return day + Math.floor((time - day) / step) * step;
  }
  const at = new Date(time * 1000);
  const { equity } = marketSession(at);
  const day = tradingDayOf(at);
  const session = day === null ? undefined : tradingDaySessions(day)?.find((s) => s.equity === equity);
  if (!session) return Math.floor(time / step) * step;
  // An overnight session opens the evening before its trading day.
  const sinceOpen = (etMinutesSinceMidnight(at) - session.open + 1440) % 1440;
  return Math.floor(time / 60) * 60 - (sinceOpen % minutes) * 60;
}

/** The fewest bars of `minutes` a full regular-hours session holds, its short last one counted. */
export function coreBarsPerDay(minutes: number): number {
  return Math.max(1, Math.ceil((EQUITY_SESSION_MINUTES.coreClose - EQUITY_SESSION_MINUTES.coreOpen) / minutes));
}

const tradingDaysByYear = new Map<number, string[]>();

/** The trading days (YYYY-MM-DD) of a calendar year, by the market calendar. */
function tradingDaysOf(year: number): string[] {
  const cached = tradingDaysByYear.get(year);
  if (cached) return cached;
  const days: string[] = [];
  for (let d = new Date(Date.UTC(year, 0, 1)); d.getUTCFullYear() === year; d.setUTCDate(d.getUTCDate() + 1)) {
    const date = d.toISOString().slice(0, 10);
    if (tradingDaySessions(date) !== null) days.push(date);
  }
  tradingDaysByYear.set(year, days);
  return days;
}

/** Monday (UTC midnight) of the ISO week holding `date` (YYYY-MM-DD). */
function mondayOf(date: string): Date {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d;
}

/**
 * The first day (YYYY-MM-DD) of the multi-day or multi-week bar holding `date` (#207). nD bars are
 * n days counted from each year's first: a stock's trading days by the market calendar (a day that
 * isn't one joins the bar before it), crypto's UTC days (`allHours`); a year's last bar can be
 * short, and none spans two years. nW bars are n ISO weeks counted from each ISO year's first week,
 * starting on its Monday. 1D is the day itself and 1W its week's Monday.
 */
export function dayBarStart(spec: BarIntervalSpec, date: string, allHours: boolean): string {
  if (spec.unit === "W") {
    const monday = mondayOf(date);
    const thursday = new Date(monday.getTime() + 3 * 86_400_000);
    const weekOne = mondayOf(`${thursday.getUTCFullYear()}-01-04`);
    const weeks = Math.round((monday.getTime() - weekOne.getTime()) / 604_800_000);
    return new Date(weekOne.getTime() + (weeks - (weeks % spec.count)) * 604_800_000).toISOString().slice(0, 10);
  }
  if (spec.unit !== "D" || spec.count === 1) return date;
  const year = Number(date.slice(0, 4));
  if (allHours) {
    const jan1 = Date.UTC(year, 0, 1);
    const days = Math.round((Date.parse(`${date}T00:00:00Z`) - jan1) / 86_400_000);
    return new Date(jan1 + (days - (days % spec.count)) * 86_400_000).toISOString().slice(0, 10);
  }
  const days = tradingDaysOf(year);
  // The year's trading days up to it: a day that isn't one joins the bar of the one before.
  let upTo = days.findIndex((d) => d > date);
  if (upTo === -1) upTo = days.length;
  if (upTo === 0) return date;
  const position = upTo - 1;
  return days[position - (position % spec.count)];
}
