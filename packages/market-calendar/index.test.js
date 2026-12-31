import { describe, expect, it } from "vitest";
import {
  CALENDAR_LAST_YEAR,
  EARLY_CLOSES,
  EQUITY_SESSION_MINUTES,
  HOLIDAYS,
  OPTION_CLASSES_AS_OF,
  TPO_BRACKET_MINUTES,
  coreBrackets,
  coreHours,
  etClock,
  etMinutesSinceMidnight,
  formatEtMinutes,
  marketSession,
  nextSessionChange,
  optionsSession,
  tradingDayOf,
  tradingDaySessions,
} from "./index.js";
import { CURB_CLASSES, GTH_CLASSES, LATE_CLOSE_CLASSES } from "./optionClasses.generated.js";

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

/** @type {[string, string, string | null][]} */
const tradingDayCases = [
  // An ordinary week: an overnight before midnight belongs to the next trading day.
  ["Sunday 20:59, before the week opens", "2026-12-06T20:59:00-05:00", null],
  ["Sunday 21:00 is Monday's overnight", "2026-12-06T21:00:00-05:00", "2026-12-07"],
  ["Sunday 23:59 is Monday's overnight", "2026-12-06T23:59:00-05:00", "2026-12-07"],
  ["Monday 00:00", "2026-12-07T00:00:00-05:00", "2026-12-07"],
  ["Monday 03:59", "2026-12-07T03:59:00-05:00", "2026-12-07"],
  ["Monday 09:30", "2026-12-07T09:30:00-05:00", "2026-12-07"],
  ["Monday 19:59", "2026-12-07T19:59:00-05:00", "2026-12-07"],
  ["Monday 20:30, the pause", "2026-12-07T20:30:00-05:00", null],
  ["Monday 21:00 is Tuesday's overnight", "2026-12-07T21:00:00-05:00", "2026-12-08"],
  ["Friday 21:00, no overnight into Saturday", "2026-12-11T21:00:00-05:00", null],
  ["Saturday noon", "2026-12-12T12:00:00-05:00", null],

  // Holidays and early closes.
  ["Christmas Eve 21:00, the evening before a holiday", "2026-12-24T21:00:00-05:00", null],
  ["Christmas Day noon", "2026-12-25T12:00:00-05:00", null],
  ["MLK Day 21:00 is Tuesday's overnight", "2027-01-18T21:00:00-05:00", "2027-01-19"],
  ["Thanksgiving 21:00 is Black Friday's overnight", "2027-11-25T21:00:00-05:00", "2027-11-26"],
  ["Black Friday 16:30, late on an early-close day", "2027-11-26T16:30:00-05:00", "2027-11-26"],
  ["Black Friday 17:00, after `late` ends on an early-close day", "2027-11-26T17:00:00-05:00", null],

  // No overnight session before OVERNIGHT_LAUNCH (Sunday 2026-12-06 21:00). The evening before
  // launch is a Saturday, closed anyway; the weekday cases exercise the launch rule itself.
  ["Saturday 21:00, the evening before launch", "2026-12-05T21:00:00-05:00", null],
  ["Wednesday 21:00 the week before launch", "2026-12-02T21:00:00-05:00", null],
  ["Monday 03:00 the week before launch", "2026-11-30T03:00:00-05:00", null],
  ["Monday 04:00 the week before launch", "2026-11-30T04:00:00-05:00", "2026-11-30"],

  // DST starts Sunday 2027-03-14 (EST -> EDT).
  ["spring-forward Sunday 20:59 EDT", "2027-03-14T20:59:00-04:00", null],
  ["spring-forward Sunday 21:00 EDT", "2027-03-14T21:00:00-04:00", "2027-03-15"],
  ["spring-forward Sunday 23:30 EDT, already Monday in UTC", "2027-03-14T23:30:00-04:00", "2027-03-15"],
  ["Monday after spring-forward 03:59 EDT", "2027-03-15T03:59:00-04:00", "2027-03-15"],

  // DST ends Sunday 2027-11-07 (EDT -> EST).
  ["fall-back Sunday 01:30 EST, the repeated hour", "2027-11-07T01:30:00-05:00", null],
  ["fall-back Sunday 21:00 EST", "2027-11-07T21:00:00-05:00", "2027-11-08"],
  ["fall-back Sunday 23:30 EST, already Monday in UTC", "2027-11-07T23:30:00-05:00", "2027-11-08"],
  ["Monday after fall-back 03:59 EST", "2027-11-08T03:59:00-05:00", "2027-11-08"],
];

describe("tradingDayOf", () => {
  it.each(tradingDayCases)("%s (%s)", (_name, instant, expected) => {
    expect(tradingDayOf(new Date(instant))).toBe(expected);
  });

  it("is null exactly when the Market Session is closed", () => {
    for (const [, instant] of [...cases, ...tradingDayCases]) {
      const now = new Date(instant);
      expect(tradingDayOf(now) === null, instant).toBe(marketSession(now).equity === "closed");
    }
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

// Per-class options sessions (eodgooch/OpenTerminal#211). SPY is a 16:15 late-close ETF with GTH, AAPL a single stock
// with GTH and Curb, and OTDEMO a class on no list. Closes are minutes since ET midnight.
const at = (/** @type {number} */ h, /** @type {number} */ m) => h * 60 + m;
const gth = (/** @type {number} */ closesAt) => ({ phase: "gth", closesAt });
const rth = (/** @type {number} */ closesAt) => ({ phase: "rth", closesAt });
const curb = (/** @type {number} */ closesAt) => ({ phase: "curb", closesAt });
const optionsClosed = { phase: "closed", closesAt: null };

/** @type {[string, string, string, { phase: string, closesAt: number | null }][]} */
const optionsCases = [
  // An ordinary Monday (2026-12-07, EST).
  ["SPY 07:29, before GTH", "SPY", "2026-12-07T07:29:00-05:00", optionsClosed],
  ["SPY 07:30, GTH opens", "SPY", "2026-12-07T07:30:00-05:00", gth(at(9, 25))],
  ["SPY 07:45", "SPY", "2026-12-07T07:45:00-05:00", gth(at(9, 25))],
  ["SPY 09:25, the gap before RTH", "SPY", "2026-12-07T09:25:00-05:00", optionsClosed],
  ["SPY 09:30", "SPY", "2026-12-07T09:30:00-05:00", rth(at(16, 15))],
  ["SPY 16:10, RTH runs to 16:15", "SPY", "2026-12-07T16:10:00-05:00", rth(at(16, 15))],
  ["SPY 16:15", "SPY", "2026-12-07T16:15:00-05:00", optionsClosed],
  ["SPY 16:16", "SPY", "2026-12-07T16:16:00-05:00", optionsClosed],
  ["AAPL 07:45", "AAPL", "2026-12-07T07:45:00-05:00", gth(at(9, 25))],
  ["AAPL 09:27", "AAPL", "2026-12-07T09:27:00-05:00", optionsClosed],
  ["AAPL 15:59", "AAPL", "2026-12-07T15:59:00-05:00", rth(at(16, 0))],
  ["AAPL 16:00, Curb opens", "AAPL", "2026-12-07T16:00:00-05:00", curb(at(16, 15))],
  ["AAPL 16:10", "AAPL", "2026-12-07T16:10:00-05:00", curb(at(16, 15))],
  ["AAPL 16:15", "AAPL", "2026-12-07T16:15:00-05:00", optionsClosed],
  ["unlisted 07:45", "OTDEMO", "2026-12-07T07:45:00-05:00", optionsClosed],
  ["unlisted 09:30", "OTDEMO", "2026-12-07T09:30:00-05:00", rth(at(16, 0))],
  ["unlisted 16:10", "OTDEMO", "2026-12-07T16:10:00-05:00", optionsClosed],
  ["a lower-case symbol", "spy", "2026-12-07T16:10:00-05:00", rth(at(16, 15))],
  ["surrounding spaces", " aapl ", "2026-12-07T16:10:00-05:00", curb(at(16, 15))],

  // Weekends and holidays: no session at all (Cboe C2026100602: "No trading sessions on holidays").
  ["SPY on a Saturday", "SPY", "2026-12-12T10:00:00-05:00", optionsClosed],
  ["AAPL GTH on a Saturday", "AAPL", "2026-12-12T07:45:00-05:00", optionsClosed],
  ["SPY on Christmas", "SPY", "2026-12-25T10:00:00-05:00", optionsClosed],
  ["AAPL GTH on Christmas", "AAPL", "2026-12-25T07:45:00-05:00", optionsClosed],

  // Early close (Christmas Eve 2026). NYSE's calendar says each market closes "early at 1:00 p.m.
  // (1:15 p.m. for eligible options)", so late-close classes run to 13:15. Neither exchange says
  // whether GTH or Curb run on an early-close day, so the calendar claims neither.
  ["unlisted 12:59 on an early close", "OTDEMO", "2026-12-24T12:59:00-05:00", rth(at(13, 0))],
  ["unlisted 13:00 on an early close", "OTDEMO", "2026-12-24T13:00:00-05:00", optionsClosed],
  ["SPY 13:10 on an early close", "SPY", "2026-12-24T13:10:00-05:00", rth(at(13, 15))],
  ["SPY 13:15 on an early close", "SPY", "2026-12-24T13:15:00-05:00", optionsClosed],
  ["SPY 16:10 on an early close", "SPY", "2026-12-24T16:10:00-05:00", optionsClosed],
  ["AAPL 12:00 on an early close", "AAPL", "2026-12-24T12:00:00-05:00", rth(at(13, 0))],
  ["AAPL 13:05 on an early close: no Curb claimed", "AAPL", "2026-12-24T13:05:00-05:00", optionsClosed],
  ["AAPL 07:45 on an early close: no GTH claimed", "AAPL", "2026-12-24T07:45:00-05:00", optionsClosed],

  // Summer time (EDT).
  ["SPY 16:10 EDT", "SPY", "2027-06-01T16:10:00-04:00", rth(at(16, 15))],
];

describe("optionsSession", () => {
  it.each(optionsCases)("%s", (_name, underlying, instant, expected) => {
    expect(optionsSession(new Date(instant), underlying)).toEqual(expected);
  });

  it("agrees with marketSession().optionsOpen for a class on no list", () => {
    const instants = [...cases.map((c) => c[1]), ...optionsCases.map((c) => c[2])];
    for (const instant of instants) {
      const now = new Date(instant);
      expect(optionsSession(now, "OTDEMO").phase !== "closed", instant).toBe(marketSession(now).optionsOpen);
    }
  });
});

describe("formatEtMinutes", () => {
  it("writes minutes since ET midnight as HH:MM", () => {
    expect(formatEtMinutes(at(16, 15))).toBe("16:15");
    expect(formatEtMinutes(at(9, 25))).toBe("09:25");
  });
});

describe("option class snapshot", () => {
  it("is at most 90 days old (refresh it with npm run refresh-option-classes -w packages/market-calendar)", () => {
    const today = Date.parse(`${etClock(new Date()).date}T00:00:00Z`);
    const ageDays = Math.round((today - Date.parse(`${OPTION_CLASSES_AS_OF}T00:00:00Z`)) / 86_400_000);
    expect(
      ageDays,
      `The option class snapshot is from ${OPTION_CLASSES_AS_OF}, ${ageDays} days ago. Run: npm run refresh-option-classes -w packages/market-calendar`
    ).toBeLessThanOrEqual(90);
  });

  it("holds the classes Cboe and NYSE name, and no index or test symbol", () => {
    expect(LATE_CLOSE_CLASSES).toEqual(expect.arrayContaining(["SPY", "QQQ", "IWM", "DIA", "XLF", "OEF"]));
    expect(GTH_CLASSES).toEqual(expect.arrayContaining(["AAPL", "NVDA", "SPY", "QQQ"]));
    expect(CURB_CLASSES).toEqual(expect.arrayContaining(["AAPL", "TSLA"]));
    expect(CURB_CLASSES).not.toContain("SPY");
    const all = [...LATE_CLOSE_CLASSES, ...GTH_CLASSES, ...CURB_CLASSES];
    for (const symbol of ["SPX", "XSP", "RUT", "VIX", "PTEST", "NTEST", "ZBZX", "ZVZZT"]) expect(all).not.toContain(symbol);
  });
});

describe("EQUITY_SESSION_MINUTES", () => {
  it("names a regular day's boundaries on NYSE Arca's 23/5 schedule", () => {
    expect(Object.fromEntries(Object.entries(EQUITY_SESSION_MINUTES).map(([k, m]) => [k, formatEtMinutes(m)]))).toEqual({
      earlyOpen: "04:00",
      coreOpen: "09:30",
      coreClose: "16:00",
      lateClose: "20:00",
      overnightOpen: "21:00",
    });
  });
});

// #74: the sign-in page's session board asks when the session next changes and what a trading
// day's sessions are, rather than knowing a boundary itself.
describe("nextSessionChange", () => {
  /** @type {[string, string, string, string][]} */
  const changes = [
    ["Monday 10:00 core, to late at 16:00", "2026-12-14T10:00:00-05:00", "2026-12-14T16:00:00-05:00", "late"],
    ["Monday 09:29:59 early, to core at 09:30", "2026-12-14T09:29:59-05:00", "2026-12-14T09:30:00-05:00", "core"],
    ["Monday 09:30 core exactly, to late at 16:00", "2026-12-14T09:30:00-05:00", "2026-12-14T16:00:00-05:00", "late"],
    ["Monday 18:00 late, to the pause at 20:00", "2026-12-14T18:00:00-05:00", "2026-12-14T20:00:00-05:00", "closed"],
    ["Monday 20:15, the pause, to overnight at 21:00", "2026-12-14T20:15:00-05:00", "2026-12-14T21:00:00-05:00", "overnight"],
    ["Monday 22:00 overnight, to early at 04:00 Tuesday", "2026-12-14T22:00:00-05:00", "2026-12-15T04:00:00-05:00", "early"],
    ["Friday 20:30, to Sunday's overnight", "2026-12-18T20:30:00-05:00", "2026-12-20T21:00:00-05:00", "overnight"],
    ["Saturday noon, to Sunday's overnight", "2026-12-19T12:00:00-05:00", "2026-12-20T21:00:00-05:00", "overnight"],
    ["Christmas Eve 14:00, late on an early close, to closed at 17:00", "2026-12-24T14:00:00-05:00", "2026-12-24T17:00:00-05:00", "closed"],
    ["Christmas Day noon, a Friday, to Sunday's overnight", "2026-12-25T12:00:00-05:00", "2026-12-27T21:00:00-05:00", "overnight"],
    ["MLK Day noon, to overnight at 21:00 that evening", "2027-01-18T12:00:00-05:00", "2027-01-18T21:00:00-05:00", "overnight"],
    ["spring-forward Sunday 01:30 EST, to overnight at 21:00 EDT", "2027-03-14T01:30:00-05:00", "2027-03-14T21:00:00-04:00", "overnight"],
  ];

  it.each(changes)("%s (%s)", (_name, instant, at, equity) => {
    const change = nextSessionChange(new Date(instant));
    expect(change.at.toISOString()).toBe(new Date(at).toISOString());
    expect(change.equity).toBe(equity);
  });

  it("agrees with marketSession on both sides of every change across a week", () => {
    let now = new Date("2026-12-24T00:00:00-05:00");
    const end = new Date("2027-01-04T00:00:00-05:00");
    while (now < end) {
      const { at, equity } = nextSessionChange(now);
      expect(at.getTime()).toBeGreaterThan(now.getTime());
      expect(marketSession(new Date(at.getTime() - 1)).equity).toBe(marketSession(now).equity);
      expect(marketSession(at).equity).toBe(equity);
      expect(equity).not.toBe(marketSession(now).equity);
      now = at;
    }
  });
});

describe("coreBrackets", () => {
  const fmt = (/** @type {ReturnType<typeof coreBrackets>} */ brackets) =>
    brackets?.map(({ open, close }) => `${formatEtMinutes(open)}-${formatEtMinutes(close)}`);

  it("cuts an ordinary day's regular hours into thirteen half hours from the open", () => {
    expect(TPO_BRACKET_MINUTES).toBe(30);
    const brackets = fmt(coreBrackets("2026-12-15"));
    expect(brackets).toHaveLength(13);
    expect(brackets?.[0]).toBe("09:30-10:00");
    expect(brackets?.[12]).toBe("15:30-16:00");
  });

  it("ends at an early close", () => {
    const brackets = fmt(coreBrackets("2026-12-24"));
    expect(brackets).toHaveLength(7);
    expect(brackets?.[6]).toBe("12:30-13:00");
  });

  it("is null on a weekend or a holiday", () => {
    expect(coreBrackets("2026-12-19")).toBeNull();
    expect(coreBrackets("2026-12-25")).toBeNull();
  });
});

describe("tradingDaySessions", () => {
  const fmt = (/** @type {ReturnType<typeof tradingDaySessions>} */ sessions) =>
    sessions?.map(({ equity, open, close }) => `${equity} ${formatEtMinutes(open)}-${formatEtMinutes(close)}`);

  it("lists an ordinary trading day's four sessions in time order, overnight from the evening before", () => {
    expect(fmt(tradingDaySessions("2026-12-15"))).toEqual([
      "overnight 21:00-04:00",
      "early 04:00-09:30",
      "core 09:30-16:00",
      "late 16:00-20:00",
    ]);
  });

  it("closes core at 13:00 and late at 17:00 on an early-close day", () => {
    expect(fmt(tradingDaySessions("2026-12-24"))).toEqual([
      "overnight 21:00-04:00",
      "early 04:00-09:30",
      "core 09:30-13:00",
      "late 13:00-17:00",
    ]);
  });

  it("is null on a weekend or a holiday", () => {
    expect(tradingDaySessions("2026-12-19")).toBeNull();
    expect(tradingDaySessions("2026-12-25")).toBeNull();
  });

  it("has no overnight session before OVERNIGHT_LAUNCH", () => {
    expect(fmt(tradingDaySessions("2026-12-04"))?.[0]).toBe("early 04:00-09:30");
    expect(fmt(tradingDaySessions("2026-12-07"))?.[0]).toBe("overnight 21:00-04:00");
  });
});
