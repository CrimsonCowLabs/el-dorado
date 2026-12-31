// Types for the market calendar (ADR-0012). The runtime is index.js.

/** The equity session on NYSE Arca's 23/5 schedule (ET). */
export type EquitySession = "overnight" | "early" | "core" | "late" | "closed";

/** Where the US market is at an instant: the equity session and whether equity options are open. */
export interface MarketSession {
  equity: EquitySession;
  optionsOpen: boolean;
}

/** The ET wall clock at an instant. */
export interface EtClock {
  /** The ET calendar date, YYYY-MM-DD. */
  date: string;
  /** 0 = Sunday .. 6 = Saturday, of the ET date. */
  weekday: number;
  /** Minutes since ET midnight. */
  minutes: number;
}

/** NYSE closures, YYYY-MM-DD, from nyse.com/markets/hours-calendars. */
export declare const HOLIDAYS: readonly string[];
/** NYSE early closes (core and options to 13:00, late to 17:00), YYYY-MM-DD. */
export declare const EARLY_CLOSES: readonly string[];
/** The last calendar year HOLIDAYS and EARLY_CLOSES cover. */
export declare const CALENDAR_LAST_YEAR: number;
/** The ET evening (YYYY-MM-DD) the first overnight session opened at 21:00. */
export declare const OVERNIGHT_LAUNCH: string;
/** A regular trading day's equity session boundaries, in minutes since ET midnight. */
export declare const EQUITY_SESSION_MINUTES: Readonly<{
  earlyOpen: number;
  coreOpen: number;
  coreClose: number;
  lateClose: number;
  overnightOpen: number;
}>;

export declare function etClock(now: Date): EtClock;
export declare function etMinutesSinceMidnight(now: Date): number;
/** Core hours of the ET day at `now` in minutes since ET midnight, or null on a weekend or holiday. */
export declare function coreHours(now: Date): { open: number; close: number } | null;
export declare function marketSession(now: Date): MarketSession;
/**
 * The trading day (YYYY-MM-DD, ET) the Market Session at `instant` belongs to, or null when it is
 * `closed`. An overnight session from 21:00 belongs to the next trading day, as exchanges date it.
 */
export declare function tradingDayOf(instant: Date): string | null;

/** One equity session of a trading day, its open and close in minutes since ET midnight. */
export interface TradingDaySession {
  equity: Exclude<EquitySession, "closed">;
  /** For `overnight`, the evening before the trading day. */
  open: number;
  close: number;
}

/**
 * The equity sessions of trading day `date` (YYYY-MM-DD, ET) in time order, overnight (from the
 * evening before) first, or null when `date` is not a trading day.
 */
export declare function tradingDaySessions(date: string): TradingDaySession[] | null;

/** How long a TPO's bracket of regular hours is (#213), in minutes: a half hour. */
export declare const TPO_BRACKET_MINUTES: number;
/**
 * The TPO brackets of trading day `date` (#213): its core session cut into TPO_BRACKET_MINUTES
 * from the open, in minutes since ET midnight, the last ending at the close (an early close's on
 * a half day); null when `date` is not a trading day.
 */
export declare function coreBrackets(date: string): { open: number; close: number }[] | null;

/** The next instant after `now` at which the equity session changes, and the session it changes to. */
export declare function nextSessionChange(now: Date): { at: Date; equity: EquitySession };

/**
 * Where one option class is at an instant (eodgooch/OpenTerminal#211): `gth` (Cboe C1's 07:30–09:25 session),
 * `rth` (the regular session), `curb` (Cboe C1's 16:00–16:15 session) or `closed`.
 */
export type OptionsPhase = "gth" | "rth" | "curb" | "closed";

/** An option class's session at an instant, and when it ends in minutes since ET midnight (null when closed). */
export interface OptionsSession {
  phase: OptionsPhase;
  closesAt: number | null;
}

/** The ET date (YYYY-MM-DD) of the snapshot of Cboe's option class lists. */
export declare const OPTION_CLASSES_AS_OF: string;

/** The options session of `underlying`'s option class at `now`. Index classes are not covered. */
export declare function optionsSession(now: Date, underlying: string): OptionsSession;
/** Minutes since ET midnight as HH:MM, e.g. 975 as "16:15". */
export declare function formatEtMinutes(minutes: number): string;
