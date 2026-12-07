// @ts-check
// The market calendar (ADR-0012): the only place in OpenTerminal that knows US market time.
// Every "is the market open", "what session is it" and "minutes since midnight ET" question
// goes through here, and nothing else hard-codes a session boundary (a test enforces that).
// Plain JavaScript with hand-written types in index.d.ts and no dependencies, so the server
// and the Next.js web app both import it with no build step.

/** Session boundaries, as minutes since midnight ET. NYSE Arca's 23/5 schedule. */
const EARLY_OPEN = 4 * 60; // 04:00
const CORE_OPEN = 9 * 60 + 30; // 09:30
const CORE_CLOSE = 16 * 60; // 16:00
const LATE_CLOSE = 20 * 60; // 20:00
const OVERNIGHT_OPEN = 21 * 60; // 21:00
const EARLY_CLOSE_CORE_CLOSE = 13 * 60; // 13:00 on an early-close day
const EARLY_CLOSE_LATE_CLOSE = 17 * 60; // 17:00 on an early-close day

/**
 * Days NYSE is closed, copied from nyse.com/markets/hours-calendars. Add each new year as NYSE
 * publishes it; a test fails once this no longer covers next calendar year.
 * @type {readonly string[]}
 */
export const HOLIDAYS = Object.freeze([
  "2026-01-01", "2026-01-19", "2026-02-16", "2026-04-03", "2026-05-25",
  "2026-06-19", "2026-07-03", "2026-09-07", "2026-11-26", "2026-12-25",
  "2027-01-01", "2027-01-18", "2027-02-15", "2027-03-26", "2027-05-31",
  "2027-06-18", "2027-07-05", "2027-09-06", "2027-11-25", "2027-12-24",
  "2028-01-17", "2028-02-21", "2028-04-14", "2028-05-29", "2028-06-19",
  "2028-07-04", "2028-09-04", "2028-11-23", "2028-12-25",
]);

/**
 * Early-close days from the same calendar: core and options end at 13:00, late at 17:00.
 * @type {readonly string[]}
 */
export const EARLY_CLOSES = Object.freeze(["2026-11-27", "2026-12-24", "2027-11-26", "2028-07-03", "2028-11-24"]);

/** The last calendar year the tables above cover. */
export const CALENDAR_LAST_YEAR = 2028;

/**
 * The ET evening the first overnight session opened at 21:00 (NYSE Regulation memo RM-26-08).
 * Before it those hours were closed. If the launch had slipped, this would move with it.
 */
export const OVERNIGHT_LAUNCH = "2026-12-06";

const holidaySet = new Set(HOLIDAYS);
const earlyCloseSet = new Set(EARLY_CLOSES);

const etFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/**
 * The ET wall clock at `now`: the ET calendar date, its weekday (0 = Sunday) and the minutes
 * since ET midnight.
 * @param {Date} now
 * @returns {import("./index.js").EtClock}
 */
export function etClock(now) {
  /** @type {Record<string, string>} */
  const parts = {};
  for (const p of etFormatter.formatToParts(now)) parts[p.type] = p.value;
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  return {
    date,
    weekday: new Date(`${date}T12:00:00Z`).getUTCDay(),
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
  };
}

/**
 * Minutes since midnight on the ET wall-clock day at `now`.
 * @param {Date} now
 */
export function etMinutesSinceMidnight(now) {
  return etClock(now).minutes;
}

/** @param {string} date YYYY-MM-DD */
function weekdayOf(date) {
  return new Date(`${date}T12:00:00Z`).getUTCDay();
}

/** @param {string} date YYYY-MM-DD */
function nextDate(date) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/** @param {string} date YYYY-MM-DD */
function isTradingDay(date) {
  const weekday = weekdayOf(date);
  return weekday >= 1 && weekday <= 5 && !holidaySet.has(date);
}

/**
 * Core hours (minutes since ET midnight) of the ET day at `now`, or null if that day is not a
 * trading day (a weekend or an NYSE holiday). Anything that means regular hours asks this.
 * @param {Date} now
 * @returns {{ open: number, close: number } | null}
 */
export function coreHours(now) {
  const { date } = etClock(now);
  if (!isTradingDay(date)) return null;
  return { open: CORE_OPEN, close: earlyCloseSet.has(date) ? EARLY_CLOSE_CORE_CLOSE : CORE_CLOSE };
}

/**
 * The Market Session at `now`: the equity session on NYSE Arca's 23/5 schedule and whether
 * equity options are open. An overnight session belongs to the trading day it runs into, so
 * it runs on the evening before a trading day only: none into a weekend or a holiday, and it
 * resumes at 21:00 on a holiday when the next day trades. None ran before OVERNIGHT_LAUNCH.
 * @param {Date} now
 * @returns {import("./index.js").MarketSession}
 */
export function marketSession(now) {
  const { date, minutes } = etClock(now);
  if (minutes >= OVERNIGHT_OPEN) {
    const overnight = date >= OVERNIGHT_LAUNCH && isTradingDay(nextDate(date));
    return { equity: overnight ? "overnight" : "closed", optionsOpen: false };
  }
  if (!isTradingDay(date)) return { equity: "closed", optionsOpen: false };
  const earlyClose = earlyCloseSet.has(date);
  const coreClose = earlyClose ? EARLY_CLOSE_CORE_CLOSE : CORE_CLOSE;
  const lateClose = earlyClose ? EARLY_CLOSE_LATE_CLOSE : LATE_CLOSE;
  if (minutes < EARLY_OPEN) return { equity: date > OVERNIGHT_LAUNCH ? "overnight" : "closed", optionsOpen: false };
  if (minutes < CORE_OPEN) return { equity: "early", optionsOpen: false };
  if (minutes < coreClose) return { equity: "core", optionsOpen: true };
  if (minutes < lateClose) return { equity: "late", optionsOpen: false };
  return { equity: "closed", optionsOpen: false };
}
