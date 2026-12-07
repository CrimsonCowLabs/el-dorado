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

export declare function etClock(now: Date): EtClock;
export declare function etMinutesSinceMidnight(now: Date): number;
/** Core hours of the ET day at `now` in minutes since ET midnight, or null on a weekend or holiday. */
export declare function coreHours(now: Date): { open: number; close: number } | null;
export declare function marketSession(now: Date): MarketSession;
