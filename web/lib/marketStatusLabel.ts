import type { EquitySession, MarketSession } from "@openterminal/market-calendar";

const SESSION_CLASS: Record<EquitySession, string> = {
  core: "up",
  overnight: "amber",
  early: "amber",
  late: "amber",
  closed: "down",
};

/**
 * The top bar's market status (ADR-0012): both parts of the Market Session, e.g.
 * "NYSE ARCA OVERNIGHT · OPTIONS CLOSED". Green in core, amber in the extended sessions,
 * red when the equity market is closed.
 */
export function marketStatusLabel(session: MarketSession): { text: string; className: string } {
  return {
    text: `NYSE ARCA ${session.equity.toUpperCase()} · OPTIONS ${session.optionsOpen ? "OPEN" : "CLOSED"}`,
    className: SESSION_CLASS[session.equity],
  };
}
