// @ts-check
// The market calendar (ADR-0012): the only place in El Dorado that knows US market time.
// Every "is the market open", "what session is it" and "minutes since midnight ET" question
// goes through here, and nothing else hard-codes a session boundary (a test enforces that).
// Plain JavaScript with hand-written types in index.d.ts and no dependencies, so the server
// and the Next.js web app both import it with no build step.

import { CURB_CLASSES, GTH_CLASSES, LATE_CLOSE_CLASSES, OPTION_CLASSES_AS_OF } from "./optionClasses.generated.js";

export { OPTION_CLASSES_AS_OF };

// The option classes that trade outside 09:30–16:00 ET, from the generated snapshot of Cboe's C1
// underlying reference file (scripts/refresh-option-classes.mjs).
const lateCloseSet = new Set(LATE_CLOSE_CLASSES);
const gthSet = new Set(GTH_CLASSES);
const curbSet = new Set(CURB_CLASSES);

/** Session boundaries, as minutes since midnight ET. NYSE Arca's 23/5 schedule. */
const EARLY_OPEN = 4 * 60; // 04:00
const CORE_OPEN = 9 * 60 + 30; // 09:30
const CORE_CLOSE = 16 * 60; // 16:00
const LATE_CLOSE = 20 * 60; // 20:00
const OVERNIGHT_OPEN = 21 * 60; // 21:00
const EARLY_CLOSE_CORE_CLOSE = 13 * 60; // 13:00 on an early-close day
const EARLY_CLOSE_LATE_CLOSE = 17 * 60; // 17:00 on an early-close day

/**
 * The equity session boundaries of a regular trading day, as minutes since midnight ET, for a
 * caller that must name a clock time rather than ask for the session at an instant (the
 * tastytrade check script's 20:00–04:00 ET window, #35).
 */
export const EQUITY_SESSION_MINUTES = Object.freeze({
  earlyOpen: EARLY_OPEN,
  coreOpen: CORE_OPEN,
  coreClose: CORE_CLOSE,
  lateClose: LATE_CLOSE,
  overnightOpen: OVERNIGHT_OPEN,
});

/** Per-class options boundaries (Cboe C2026100602 and NYSE's late-close list). */
const OPTIONS_GTH_OPEN = 7 * 60 + 30; // 07:30
const OPTIONS_GTH_CLOSE = 9 * 60 + 25; // 09:25
const OPTIONS_LATE_CLOSE = 16 * 60 + 15; // 16:15: late-close RTH, and the end of Curb
const EARLY_CLOSE_OPTIONS_LATE_CLOSE = 13 * 60 + 15; // 13:15: late-close RTH on an early-close day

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
  return sessionAt(now).session;
}

/**
 * The trading day (YYYY-MM-DD, ET) that the Market Session at `instant` belongs to, or null when
 * it is `closed`. An overnight session belongs to the trading day it runs into, as the exchanges
 * date overnight trades (Cboe notice C2026102701): 21:00–24:00 is the next date, and every other
 * session is its own ET date.
 * @param {Date} instant
 * @returns {string | null}
 */
export function tradingDayOf(instant) {
  return sessionAt(instant).tradingDay;
}

/**
 * The Market Session at `now` and the trading day it belongs to (null when `closed`): the one
 * place the 23/5 rule lives, behind marketSession and tradingDayOf.
 * @param {Date} now
 * @returns {{ session: import("./index.js").MarketSession, tradingDay: string | null }}
 */
function sessionAt(now) {
  const { date, minutes } = etClock(now);
  /** @type {{ session: import("./index.js").MarketSession, tradingDay: null }} */
  const closed = { session: { equity: "closed", optionsOpen: false }, tradingDay: null };
  /**
   * @param {import("./index.js").EquitySession} equity
   * @param {string} tradingDay
   */
  const open = (equity, tradingDay) => ({ session: { equity, optionsOpen: equity === "core" }, tradingDay });
  if (minutes >= OVERNIGHT_OPEN) {
    const next = nextDate(date);
    return date >= OVERNIGHT_LAUNCH && isTradingDay(next) ? open("overnight", next) : closed;
  }
  if (!isTradingDay(date)) return closed;
  const earlyClose = earlyCloseSet.has(date);
  const coreClose = earlyClose ? EARLY_CLOSE_CORE_CLOSE : CORE_CLOSE;
  const lateClose = earlyClose ? EARLY_CLOSE_LATE_CLOSE : LATE_CLOSE;
  if (minutes < EARLY_OPEN) return date > OVERNIGHT_LAUNCH ? open("overnight", date) : closed;
  if (minutes < CORE_OPEN) return open("early", date);
  if (minutes < coreClose) return open("core", date);
  if (minutes < lateClose) return open("late", date);
  return closed;
}

/** @param {string} date YYYY-MM-DD */
function previousDate(date) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/**
 * The equity sessions of trading day `date` (YYYY-MM-DD, ET), in time order, each with its open
 * and close in minutes since ET midnight, or null when `date` is not a trading day. The overnight
 * session opens the evening before (its `open` is that evening's 21:00) and is left out before
 * OVERNIGHT_LAUNCH. An early-close day ends core at 13:00 and late at 17:00 (#74).
 * @param {string} date
 * @returns {import("./index.js").TradingDaySession[] | null}
 */
export function tradingDaySessions(date) {
  if (!isTradingDay(date)) return null;
  const earlyClose = earlyCloseSet.has(date);
  const coreClose = earlyClose ? EARLY_CLOSE_CORE_CLOSE : CORE_CLOSE;
  /** @type {import("./index.js").TradingDaySession[]} */
  const sessions = [];
  if (previousDate(date) >= OVERNIGHT_LAUNCH) sessions.push({ equity: "overnight", open: OVERNIGHT_OPEN, close: EARLY_OPEN });
  sessions.push(
    { equity: "early", open: EARLY_OPEN, close: CORE_OPEN },
    { equity: "core", open: CORE_OPEN, close: coreClose },
    { equity: "late", open: coreClose, close: earlyClose ? EARLY_CLOSE_LATE_CLOSE : LATE_CLOSE }
  );
  return sessions;
}

/** How long a TPO's bracket of regular hours is (#213): a half hour, each lettered in turn. */
export const TPO_BRACKET_MINUTES = 30;

/**
 * The TPO brackets of trading day `date` (#213): its core session cut into TPO_BRACKET_MINUTES
 * from the open, in minutes since ET midnight, the last one ending at the close (an early close's
 * on a half day, so that day has fewer); null when `date` is not a trading day.
 * @param {string} date
 * @returns {{ open: number, close: number }[] | null}
 */
export function coreBrackets(date) {
  const core = tradingDaySessions(date)?.find((s) => s.equity === "core");
  if (!core) return null;
  /** @type {{ open: number, close: number }[]} */
  const brackets = [];
  for (let open = core.open; open < core.close; open += TPO_BRACKET_MINUTES) {
    brackets.push({ open, close: Math.min(core.close, open + TPO_BRACKET_MINUTES) });
  }
  return brackets;
}

/** Every equity session boundary falls on an ET half hour, and ET is a whole number of hours off UTC. */
const HALF_HOUR_MS = 30 * 60_000;
/** Longer than any run of closed days (a weekend beside a holiday), so the search always ends. */
const SEARCH_LIMIT_MS = 14 * 24 * 60 * 60_000;

/**
 * The next instant after `now` at which the equity session changes, and the session it changes
 * to (#74): when the current session ends, or when a closed market next opens.
 * @param {Date} now
 * @returns {{ at: Date, equity: import("./index.js").EquitySession }}
 */
export function nextSessionChange(now) {
  const current = marketSession(now).equity;
  const limit = now.getTime() + SEARCH_LIMIT_MS;
  for (let t = Math.floor(now.getTime() / HALF_HOUR_MS) * HALF_HOUR_MS + HALF_HOUR_MS; t <= limit; t += HALF_HOUR_MS) {
    const equity = marketSession(new Date(t)).equity;
    if (equity !== current) return { at: new Date(t), equity };
  }
  throw new Error(`No Market Session change within 14 days of ${now.toISOString()}`);
}

/**
 * The options session of one underlying's option class at `now` (eodgooch/OpenTerminal#211): its phase and when that
 * phase ends, in minutes since ET midnight (null when closed). `marketSession().optionsOpen`
 * stays the generic answer for a class on no list.
 *
 * - Every class: RTH 09:30–16:00, or 09:30–13:00 on an early-close day.
 * - Late-close ETF classes (NYSE's and Cboe's lists agree): RTH runs to 16:15, or 13:15 on an
 *   early-close day ("1:15 p.m. for eligible options", nyse.com/markets/hours-calendars).
 * - GTH classes: GTH 07:30–09:25 on Cboe C1. Curb classes: Curb 16:00–16:15 on Cboe C1.
 *   Neither runs on a holiday (Cboe C2026100602). Neither exchange says whether they run on an
 *   early-close day, so the calendar claims neither then: a conservative guess, not a published
 *   rule. Late-close ETFs have no Curb; their 16:00–16:15 is RTH.
 *
 * Index classes (SPX, XSP, RUT, VIX) have their own Global Trading Hours and are left out, as is
 * a contract's earlier stop on its expiry day.
 * @param {Date} now
 * @param {string} underlying
 * @returns {import("./index.js").OptionsSession}
 */
export function optionsSession(now, underlying) {
  const symbol = underlying.trim().toUpperCase();
  const { date, minutes } = etClock(now);
  if (!isTradingDay(date)) return { phase: "closed", closesAt: null };
  const earlyClose = earlyCloseSet.has(date);
  const rthClose = lateCloseSet.has(symbol)
    ? earlyClose
      ? EARLY_CLOSE_OPTIONS_LATE_CLOSE
      : OPTIONS_LATE_CLOSE
    : earlyClose
      ? EARLY_CLOSE_CORE_CLOSE
      : CORE_CLOSE;
  if (!earlyClose && gthSet.has(symbol) && minutes >= OPTIONS_GTH_OPEN && minutes < OPTIONS_GTH_CLOSE) {
    return { phase: "gth", closesAt: OPTIONS_GTH_CLOSE };
  }
  if (minutes >= CORE_OPEN && minutes < rthClose) return { phase: "rth", closesAt: rthClose };
  if (!earlyClose && curbSet.has(symbol) && minutes >= rthClose && minutes < OPTIONS_LATE_CLOSE) {
    return { phase: "curb", closesAt: OPTIONS_LATE_CLOSE };
  }
  return { phase: "closed", closesAt: null };
}

/**
 * Minutes since ET midnight written as HH:MM, e.g. 975 as "16:15".
 * @param {number} minutes
 */
export function formatEtMinutes(minutes) {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}
