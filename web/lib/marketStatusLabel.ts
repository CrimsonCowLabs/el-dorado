import type { EquitySession, MarketSession } from "@crimsoncowlabs/el-dorado-market-calendar";

const SESSION_CLASS: Record<EquitySession, string> = {
  core: "up",
  overnight: "amber",
  early: "amber",
  late: "amber",
  closed: "down",
};

/**
 * The equity Market Session alone (ADR-0012), e.g. "NYSE ARCA LATE", for the order ticket (eodgooch/OpenTerminal#220).
 * Green in core, amber in the extended sessions, red when the equity market is closed.
 */
export function equitySessionLabel(equity: EquitySession): { text: string; className: string } {
  return { text: `NYSE ARCA ${equity.toUpperCase()}`, className: SESSION_CLASS[equity] };
}

/**
 * The top bar's market status (ADR-0012): both parts of the Market Session, e.g.
 * "NYSE ARCA OVERNIGHT · OPTIONS CLOSED". Coloured as equitySessionLabel.
 */
export function marketStatusLabel(session: MarketSession): { text: string; className: string } {
  const equity = equitySessionLabel(session.equity);
  return { text: `${equity.text} · OPTIONS ${session.optionsOpen ? "OPEN" : "CLOSED"}`, className: equity.className };
}
