// Linked Portfolios (ADR-0011, #196) as the web app sees them: the shapes of GET /api/portfolios,
// GET /api/brokers and GET /api/brokers/:id/accounts, and how a link is described.

export type OrderEnvironment = "sandbox" | "production";

/** A Linked Portfolio's link to one account at one Broker. */
export type PortfolioLink = {
  /** The id of the Plugin that registered the Broker. */
  brokerId: string;
  accountId: string;
  accountName: string;
  environment: OrderEnvironment;
  linkedAt: string;
};

/** A Portfolio, with its `link` when it is a Linked Portfolio. */
export type Portfolio = { id: number; name: string; link: PortfolioLink | null };

/** A Broker a Plugin registered. */
export type BrokerSummary = { id: string; name: string; enabled: boolean };

/** One of a Broker's accounts in the account picker. */
export type BrokerAccountOption = {
  id: string;
  name: string;
  environment: OrderEnvironment;
  /** The Linked Portfolio it is already linked to, if any. */
  linkedPortfolioId: number | null;
};

/** A Linked Portfolio's balances, as its Broker last reported them. */
export type LinkedBalances = {
  cash: number;
  buyingPower: number | null;
  netLiquidation: number | null;
  currency: string;
  syncedAt: string | null;
};

/** The Brokers whose Plugin is switched on: the only ones an account can be linked from. */
export function linkableBrokers(brokers: readonly BrokerSummary[]): BrokerSummary[] {
  return brokers.filter((b) => b.enabled);
}

/** How a Linked Portfolio's link reads, e.g. "Paper broker · Paper margin (sandbox)". */
export function describeLink(link: PortfolioLink, brokers: readonly BrokerSummary[]): string {
  const broker = brokers.find((b) => b.id === link.brokerId)?.name ?? link.brokerId;
  return `${broker} · ${link.accountName} (${link.environment})`;
}
