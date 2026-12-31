/**
 * Typed Bar Intervals (#207): what the chart's interval picker takes besides its nine built-in
 * ones. The server keeps the same rules in server/src/barIntervals.ts, and checks them again.
 *
 * A custom interval is a count and a unit: minutes (`3m`, 1 to 720; one 5 doesn't divide is built
 * from 1m bars, kept 30 days, so it is under an hour), hours (`2h`, 1 to 12), days (`2D`, 1 to 60)
 * or weeks (`3W`, 1 to 52). Months are only 1M. Typed forms are forgiven: a bare number is minutes,
 * `2d`/`3w`/`2H` are `2D`/`3W`/`2h`, and minutes making whole hours are hours (`120m` is `2h`).
 */

export type BarIntervalUnit = "m" | "h" | "D" | "W" | "M";

const LIMITS: Record<BarIntervalUnit, number> = { m: 720, h: 12, D: 60, W: 52, M: 1 };
const UNIT_SECONDS: Record<BarIntervalUnit, number> = { m: 60, h: 3600, D: 86_400, W: 604_800, M: 30 * 86_400 };
const UNIT_OF: Record<string, BarIntervalUnit> = { "": "m", m: "m", h: "h", H: "h", d: "D", D: "D", w: "W", W: "W", M: "M" };

/** What a typed interval may be, as the picker says when it can't read one. */
export const BAR_INTERVAL_RULE = "Minutes (1m to 720m; one 5 doesn't divide under 60m), hours (1h to 12h), days (1D to 60D), weeks (1W to 52W) or 1M.";

export type ParsedBarInterval = { name: string; count: number; unit: BarIntervalUnit; seconds: number };

/** A typed Bar Interval as the chart names it (`3m`, `2h`, `2D`, `3W`), or null for one it can't show. */
export function parseBarInterval(text: unknown): ParsedBarInterval | null {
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
  if (count > LIMITS[unit]) return null;
  if (unit === "m" && count % 5 !== 0 && count >= 60) return null;
  return { name: `${count}${unit}`, count, unit, seconds: count * UNIT_SECONDS[unit] };
}

/** Whether a name is a Bar Interval exactly as the chart writes it (`3m`, not `3`). */
export function isBarIntervalName(text: unknown): text is string {
  return typeof text === "string" && parseBarInterval(text)?.name === text;
}

/** Whether an interval's bars are shorter than a day. */
export function isIntradayInterval(interval: string): boolean {
  const unit = parseBarInterval(interval)?.unit;
  return unit === "m" || unit === "h";
}

/**
 * The Chart Window an interval loads, as the built-in ones do: under 15 minutes 1D, under an hour
 * 5D, under a day 1M, days 1Y, weeks 5Y, months MAX. Null for one that isn't an interval.
 */
export function windowOfInterval(interval: string): "1D" | "5D" | "1M" | "1Y" | "5Y" | "MAX" | null {
  const parsed = parseBarInterval(interval);
  if (!parsed || parsed.name !== interval) return null;
  if (parsed.unit === "M") return "MAX";
  if (parsed.unit === "W") return "5Y";
  if (parsed.unit === "D") return "1Y";
  if (parsed.seconds < 900) return "1D";
  if (parsed.seconds < 3600) return "5D";
  return "1M";
}
