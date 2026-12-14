// @ts-check
// Wall-clock helpers for the check script (#35), on top of the market calendar (ADR-0012).
import { etClock, formatEtMinutes, marketSession } from "@crimsoncowlabs/el-dorado-market-calendar";

const DAY_MS = 86_400_000;

/**
 * The clock window #4 asks about, as minutes since ET midnight: from 20:00 to 04:00 ET, the
 * 20:00–21:00 pause plus the overnight session. It is the question's window, not a session
 * the app uses; each bar also carries the calendar's own Market Session.
 */
const WINDOW_FROM = 20 * 60;
const WINDOW_TO = 4 * 60;

/** `instant` as ET wall time, "YYYY-MM-DD HH:MM". @param {Date} instant */
export function etText(instant) {
  const { date, minutes } = etClock(instant);
  return `${date} ${formatEtMinutes(minutes)}`;
}

/** Whether `instant` falls between 20:00 and 04:00 ET. @param {Date} instant */
export function inOvernightWindow(instant) {
  const { minutes } = etClock(instant);
  return minutes >= WINDOW_FROM || minutes < WINDOW_TO;
}

/**
 * The instant an ET wall time names: `date` (YYYY-MM-DD) at `minutes` since ET midnight. ET is
 * UTC-4 or UTC-5; whichever lands on that wall time is the one.
 * @param {string} date
 * @param {number} minutes
 */
export function etInstant(date, minutes) {
  const midnightUtc = Date.parse(`${date}T00:00:00Z`);
  for (const offsetHours of [5, 4]) {
    const instant = new Date(midnightUtc + minutes * 60_000 + offsetHours * 3_600_000);
    const clock = etClock(instant);
    if (clock.date === date && clock.minutes === minutes) return instant;
  }
  throw new Error(`No instant is ${date} ${formatEtMinutes(minutes)} ET.`);
}

/** The most recent Sunday 20:00 ET at or before `now`. @param {Date} now */
export function lastSundayEvening(now) {
  const { date, weekday, minutes } = etClock(now);
  let daysBack = weekday;
  if (weekday === 0 && minutes < WINDOW_FROM) daysBack = 7;
  const sunday = new Date(Date.parse(`${date}T00:00:00Z`) - daysBack * DAY_MS).toISOString().slice(0, 10);
  return etInstant(sunday, WINDOW_FROM);
}

/**
 * When a run happened, for its JSON: the time in UTC and ET, and the Market Session then.
 * @param {Date} now
 */
export function runTime(now) {
  return { utc: now.toISOString(), et: etText(now), marketSession: marketSession(now) };
}
