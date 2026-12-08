import { formatEtMinutes, type OptionsPhase, type OptionsSession } from "@openterminal/market-calendar";

const PHASE_CLASS: Record<OptionsPhase, string> = { rth: "up", gth: "amber", curb: "amber", closed: "down" };

/**
 * One underlying's options session (#211), e.g. "SPY OPTIONS OPEN · RTH UNTIL 16:15" or
 * "AAPL OPTIONS CURB · UNTIL 16:15". Display only: the Broker decides what it accepts.
 */
export function optionsSessionLabel(underlying: string, session: OptionsSession): { text: string; className: string } {
  const symbol = underlying.trim().toUpperCase();
  const until = session.closesAt === null ? "" : `UNTIL ${formatEtMinutes(session.closesAt)}`;
  const text =
    session.phase === "closed"
      ? `${symbol} OPTIONS CLOSED`
      : session.phase === "rth"
        ? `${symbol} OPTIONS OPEN · RTH ${until}`
        : `${symbol} OPTIONS ${session.phase.toUpperCase()} · ${until}`;
  return { text, className: PHASE_CLASS[session.phase] };
}
