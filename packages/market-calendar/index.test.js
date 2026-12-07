import { describe, expect, it } from "vitest";
import {
  CALENDAR_LAST_YEAR,
  EARLY_CLOSES,
  HOLIDAYS,
  coreHours,
  etClock,
  etMinutesSinceMidnight,
  marketSession,
} from "./index.js";

// Every instant below is written as ET wall-clock time with its UTC offset (-05:00 for EST,
// -04:00 for EDT), so the expected session reads straight off NYSE Arca's published schedule.
const closed = { equity: "closed", optionsOpen: false };
const overnight = { equity: "overnight", optionsOpen: false };
const early = { equity: "early", optionsOpen: false };
const core = { equity: "core", optionsOpen: true };
const late = { equity: "late", optionsOpen: false };

/** @type {[string, string, { equity: string, optionsOpen: boolean }][]} */
const cases = [
  // An ordinary week (Mon 2026-12-07 .. Fri 2026-12-11, EST): every session boundary.
  ["Sunday 20:59, before the week opens", "2026-12-06T20:59:00-05:00", closed],
  ["Sunday 21:00, the week opens overnight", "2026-12-06T21:00:00-05:00", overnight],
  ["Monday 00:00", "2026-12-07T00:00:00-05:00", overnight],
  ["Monday 03:59", "2026-12-07T03:59:00-05:00", overnight],
  ["Monday 04:00, early opens", "2026-12-07T04:00:00-05:00", early],
  ["Monday 09:29", "2026-12-07T09:29:00-05:00", early],
  ["Monday 09:30, core and options open", "2026-12-07T09:30:00-05:00", core],
  ["Monday 15:59", "2026-12-07T15:59:00-05:00", core],
  ["Monday 16:00, late opens, options close", "2026-12-07T16:00:00-05:00", late],
  ["Monday 19:59", "2026-12-07T19:59:00-05:00", late],
  ["Monday 20:00, the pause", "2026-12-07T20:00:00-05:00", closed],
  ["Monday 20:59, still the pause", "2026-12-07T20:59:00-05:00", closed],
  ["Monday 21:00, overnight for Tuesday", "2026-12-07T21:00:00-05:00", overnight],
  ["Thursday 21:00, overnight for Friday", "2026-12-10T21:00:00-05:00", overnight],
  ["Friday 19:59", "2026-12-11T19:59:00-05:00", late],
  ["Friday 20:00, the week closes", "2026-12-11T20:00:00-05:00", closed],
  ["Friday 21:00, no overnight into Saturday", "2026-12-11T21:00:00-05:00", closed],
  ["Saturday noon", "2026-12-12T12:00:00-05:00", closed],
  ["Sunday 20:59", "2026-12-13T20:59:00-05:00", closed],

  // The overnight session launched Sunday 2026-12-06 at 21:00 (ADR-0012). Before that, the same
  // hours were closed; early and late already traded.
  ["Sunday 21:00 the week before launch", "2026-11-29T21:00:00-05:00", closed],
  ["Monday 03:00 the week before launch", "2026-11-30T03:00:00-05:00", closed],
  ["Monday 04:00 the week before launch", "2026-11-30T04:00:00-05:00", early],
  ["Wednesday 21:00 the week before launch", "2026-12-02T21:00:00-05:00", closed],

  // Thanksgiving (Thu 2027-11-25) and the early close after it (Fri 2027-11-26).
  ["Wednesday before Thanksgiving, 19:59", "2027-11-24T19:59:00-05:00", late],
  ["Wednesday before Thanksgiving, 21:00: no overnight", "2027-11-24T21:00:00-05:00", closed],
  ["Thanksgiving 02:00", "2027-11-25T02:00:00-05:00", closed],
  ["Thanksgiving 10:00", "2027-11-25T10:00:00-05:00", closed],
  ["Thanksgiving 20:59", "2027-11-25T20:59:00-05:00", closed],
  ["Thanksgiving 21:00: overnight resumes", "2027-11-25T21:00:00-05:00", overnight],
  ["Black Friday 03:00", "2027-11-26T03:00:00-05:00", overnight],
  ["Black Friday 09:30", "2027-11-26T09:30:00-05:00", core],
  ["Black Friday 12:59", "2027-11-26T12:59:00-05:00", core],
  ["Black Friday 13:00: core and options close", "2027-11-26T13:00:00-05:00", late],
  ["Black Friday 16:00: late runs on", "2027-11-26T16:00:00-05:00", late],
  ["Black Friday 16:59", "2027-11-26T16:59:00-05:00", late],
  ["Black Friday 17:00: late closes", "2027-11-26T17:00:00-05:00", closed],

  // Christmas Eve 2026 is an early close and the evening before a holiday.
  ["Christmas Eve 13:00", "2026-12-24T13:00:00-05:00", late],
  ["Christmas Eve 17:00", "2026-12-24T17:00:00-05:00", closed],
  ["Christmas Eve 21:00: no overnight before Christmas", "2026-12-24T21:00:00-05:00", closed],
  ["Christmas Day noon", "2026-12-25T12:00:00-05:00", closed],

  // A Monday holiday (MLK Day 2027-01-18): no Sunday open, overnight resumes Monday 21:00.
  ["Sunday 21:00 before MLK Day", "2027-01-17T21:00:00-05:00", closed],
  ["MLK Day 10:00", "2027-01-18T10:00:00-05:00", closed],
  ["MLK Day 21:00", "2027-01-18T21:00:00-05:00", overnight],
  ["Tuesday after MLK Day 09:30", "2027-01-19T09:30:00-05:00", core],

  // DST starts Sunday 2027-03-14 (EST -> EDT).
  ["Friday before spring-forward, 16:00 EST", "2027-03-12T16:00:00-05:00", late],
  ["spring-forward Sunday 20:59 EDT", "2027-03-14T20:59:00-04:00", closed],
  ["spring-forward Sunday 21:00 EDT", "2027-03-14T21:00:00-04:00", overnight],
  ["Monday after spring-forward 03:59 EDT", "2027-03-15T03:59:00-04:00", overnight],
  ["Monday after spring-forward 09:29 EDT", "2027-03-15T09:29:00-04:00", early],
  ["Monday after spring-forward 09:30 EDT", "2027-03-15T09:30:00-04:00", core],
  ["Monday after spring-forward 16:00 EDT", "2027-03-15T16:00:00-04:00", late],

  // DST ends Sunday 2027-11-07 (EDT -> EST).
  ["Friday before fall-back, 15:59 EDT", "2027-11-05T15:59:00-04:00", core],
  ["fall-back Sunday 01:30 EST, the repeated hour", "2027-11-07T01:30:00-05:00", closed],
  ["fall-back Sunday 20:59 EST", "2027-11-07T20:59:00-05:00", closed],
  ["fall-back Sunday 21:00 EST", "2027-11-07T21:00:00-05:00", overnight],
  ["Monday after fall-back 09:29 EST", "2027-11-08T09:29:00-05:00", early],
  ["Monday after fall-back 09:30 EST", "2027-11-08T09:30:00-05:00", core],
];

describe("marketSession", () => {
  it.each(cases)("%s (%s)", (_name, instant, expected) => {
    expect(marketSession(new Date(instant))).toEqual(expected);
  });
});

describe("etClock / etMinutesSinceMidnight", () => {
  it("reads the ET wall clock in winter (EST)", () => {
    const now = new Date("2026-12-07T14:30:00Z"); // 09:30 EST, a Monday
    expect(etClock(now)).toEqual({ date: "2026-12-07", weekday: 1, minutes: 9 * 60 + 30 });
    expect(etMinutesSinceMidnight(now)).toBe(9 * 60 + 30);
  });

  it("reads the ET wall clock in summer (EDT)", () => {
    const now = new Date("2026-07-01T13:30:00Z"); // 09:30 EDT, a Wednesday
    expect(etClock(now)).toEqual({ date: "2026-07-01", weekday: 3, minutes: 9 * 60 + 30 });
  });

  it("uses the ET date, not the UTC date, late in the ET evening", () => {
    const now = new Date("2026-12-08T03:00:00Z"); // Monday 22:00 EST
    expect(etClock(now)).toEqual({ date: "2026-12-07", weekday: 1, minutes: 22 * 60 });
  });

  it("is 0 at ET midnight", () => {
    expect(etMinutesSinceMidnight(new Date("2026-12-08T05:00:00Z"))).toBe(0);
  });
});

describe("coreHours", () => {
  it("is 09:30 to 16:00 on an ordinary trading day", () => {
    expect(coreHours(new Date("2026-12-07T12:00:00-05:00"))).toEqual({ open: 9 * 60 + 30, close: 16 * 60 });
  });

  it("closes at 13:00 on an early-close day", () => {
    expect(coreHours(new Date("2027-11-26T08:00:00-05:00"))).toEqual({ open: 9 * 60 + 30, close: 13 * 60 });
  });

  it("is null on a holiday", () => {
    expect(coreHours(new Date("2026-11-26T12:00:00-05:00"))).toBeNull();
  });

  it("is null on a weekend", () => {
    expect(coreHours(new Date("2026-12-12T12:00:00-05:00"))).toBeNull();
  });

  it("follows the ET day, not the UTC day", () => {
    // Sunday 22:00 EST is already Monday in UTC.
    expect(coreHours(new Date("2026-12-07T03:00:00Z"))).toBeNull();
  });
});

describe("holiday table", () => {
  it("lists NYSE's published closures and early closes", () => {
    expect(HOLIDAYS).toContain("2026-12-25");
    expect(HOLIDAYS).toContain("2027-03-26");
    expect(HOLIDAYS).toContain("2028-12-25");
    expect(HOLIDAYS).not.toContain("2028-01-01"); // a Saturday: NYSE does not observe it
    expect(EARLY_CLOSES).toEqual(["2026-11-27", "2026-12-24", "2027-11-26", "2028-07-03", "2028-11-24"]);
  });

  it("covers next calendar year (add NYSE's next year from nyse.com/markets/hours-calendars when this fails)", () => {
    const thisYear = Number(etClock(new Date()).date.slice(0, 4));
    expect(CALENDAR_LAST_YEAR).toBeGreaterThanOrEqual(thisYear + 1);
    expect(HOLIDAYS.some((d) => d.startsWith(`${thisYear + 1}-`))).toBe(true);
  });

  it("has every holiday and early close on a weekday", () => {
    for (const d of [...HOLIDAYS, ...EARLY_CLOSES]) {
      const weekday = new Date(`${d}T12:00:00Z`).getUTCDay();
      expect(weekday, d).toBeGreaterThanOrEqual(1);
      expect(weekday, d).toBeLessThanOrEqual(5);
    }
  });
});
