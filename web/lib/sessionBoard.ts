import {
  EQUITY_SESSION_MINUTES,
  etClock,
  formatEtMinutes,
  marketSession,
  nextSessionChange,
  tradingDayOf,
  tradingDaySessions,
  type EquitySession,
} from "@crimsoncowlabs/el-dorado-market-calendar";

/** The four equity Market Sessions the board lists, in time order through a trading day. */
export type BoardSession = Exclude<EquitySession, "closed">;
export const BOARD_SESSIONS: readonly BoardSession[] = ["overnight", "early", "core", "late"];

export type BoardStatus = "OPEN" | "NEXT" | "CLOSED";

export interface BoardRow {
  session: BoardSession;
  /** The trading day's hours for it in ET, e.g. "09:30–16:00", or null when that day has none. */
  hours: string | null;
  status: BoardStatus;
  /** The open session's lamp is lit. */
  lit: boolean;
  /** The one row a narrow screen shows: the open session, else the next one, else the next to open. */
  focus: boolean;
}

export interface SessionBoard {
  /** The trading day (YYYY-MM-DD, ET) whose hours the rows show: the open session's, else the next one's. */
  tradingDay: string;
  rows: BoardRow[];
  /**
   * When no row is OPEN or NEXT (a weekend, a holiday, or the evening before one), the next
   * session to open, with its ET date and time; otherwise null.
   */
  nextOpen: { session: BoardSession; date: string; time: string } | null;
}

/** The nightly pause between late and overnight. NEXT marks a session that opens no further off. */
const PAUSE_MS = (EQUITY_SESSION_MINUTES.overnightOpen - EQUITY_SESSION_MINUTES.lateClose) * 60_000;

/**
 * The sign-in page's session board at `now` (#74), entirely from the market calendar (ADR-0012):
 * no API call, no Web Session. The open session reads OPEN with its lamp lit. The session that
 * follows it reads NEXT when it opens at once or after no more than the nightly pause; one that
 * opens only after a weekend or a holiday doesn't, and while the market is shut every row reads
 * CLOSED and `nextOpen` names when it opens.
 */
export function sessionBoard(now: Date): SessionBoard {
  const current = marketSession(now).equity;
  let next: { equity: EquitySession; at: Date };
  let follows: boolean;
  if (current === "closed") {
    next = nextSessionChange(now);
    // In the pause only: the market was open a pause ago and opens again within one.
    follows = next.at.getTime() - now.getTime() <= PAUSE_MS && marketSession(new Date(now.getTime() - PAUSE_MS)).equity !== "closed";
  } else {
    const end = nextSessionChange(now);
    next = end.equity === "closed" ? nextSessionChange(end.at) : end;
    follows = next.at.getTime() - end.at.getTime() <= PAUSE_MS;
  }
  const nextSession = next.equity as BoardSession;

  const tradingDay = tradingDayOf(now) ?? (tradingDayOf(next.at) as string);
  const hours = new Map((tradingDaySessions(tradingDay) ?? []).map((s) => [s.equity, `${formatEtMinutes(s.open)}–${formatEtMinutes(s.close)}`]));

  const statusOf = (session: BoardSession): BoardStatus =>
    session === current ? "OPEN" : follows && session === nextSession ? "NEXT" : "CLOSED";
  const focus = current !== "closed" ? current : nextSession;
  const rows = BOARD_SESSIONS.map((session) => ({
    session,
    hours: hours.get(session) ?? null,
    status: statusOf(session),
    lit: session === current,
    focus: session === focus,
  }));

  const shut = current === "closed" && !follows;
  const clock = etClock(next.at);
  return {
    tradingDay,
    rows,
    nextOpen: shut ? { session: nextSession, date: clock.date, time: formatEtMinutes(clock.minutes) } : null,
  };
}
