import { formatEtMinutes, type OptionsPhase, type OptionsSession } from "@crimsoncowlabs/el-dorado-market-calendar";

/** Each phase's wording after "<SYMBOL> OPTIONS", given its close as HH:MM ET, and its colour. */
const PHASES: Record<OptionsPhase, { words: (until: string) => string; className: string }> = {
  rth: { words: (until) => `OPEN · RTH UNTIL ${until}`, className: "up" },
  gth: { words: (until) => `GTH · UNTIL ${until}`, className: "amber" },
  curb: { words: (until) => `CURB · UNTIL ${until}`, className: "amber" },
  closed: { words: () => "CLOSED", className: "down" },
};

/**
 * One underlying's options session (eodgooch/OpenTerminal#211), e.g. "SPY OPTIONS OPEN · RTH UNTIL 16:15" or
 * "AAPL OPTIONS CURB · UNTIL 16:15". Display only: the Broker decides what it accepts.
 */
export function optionsSessionLabel(underlying: string, session: OptionsSession): { text: string; className: string } {
  const phase = PHASES[session.phase];
  const until = session.closesAt === null ? "" : formatEtMinutes(session.closesAt);
  return { text: `${underlying.trim().toUpperCase()} OPTIONS ${phase.words(until)}`, className: phase.className };
}
