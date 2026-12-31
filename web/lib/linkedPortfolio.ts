// Linked Portfolios (ADR-0011, eodgooch/OpenTerminal#196) as the web app sees them: the shapes of GET /api/portfolios,
// GET /api/brokers and GET /api/brokers/:id/accounts, and how a link is described.

import type { AccountType } from "./accountTypes";
import { apiGet } from "./api";

/**
 * How often a Linked Portfolio's Transactions and Positions are fetched again, so fills the
 * server imports from its Broker (live, or by polling; eodgooch/OpenTerminal#197) appear without a reload.
 */
export const LINKED_REFRESH_MS = 30_000;

/**
 * The query of a Portfolio's Positions, refetched while it is Linked: the Portfolio widget and a
 * chart's position lines (#214) both read it, so they share one cache and one fetch. `T` is the
 * caller's view of a Position.
 */
export function positionsQuery<T>(portfolioId: number | undefined, linked: boolean) {
  return {
    queryKey: ["positions", portfolioId] as const,
    queryFn: () => apiGet<T[]>(`/api/portfolios/${portfolioId}/positions`),
    enabled: portfolioId !== undefined,
    refetchInterval: linked ? LINKED_REFRESH_MS : (false as const),
  };
}

export type OrderEnvironment = "sandbox" | "production";

/** A Linked Portfolio's link to one account at one Broker. */
export type PortfolioLink = {
  /** The id of the Plugin that registered the Broker. */
  brokerId: string;
  accountId: string;
  accountName: string;
  environment: OrderEnvironment;
  linkedAt: string;
  /** How far back its Transactions, imported from the Broker's fills, go (eodgooch/OpenTerminal#197); null before the first import. */
  fillsFrom: string | null;
  /** Up to when the Broker's fills were last fetched; null before the first import. */
  fillsThrough: string | null;
  /**
   * Whether its Broker is available (eodgooch/OpenTerminal#198): its Plugin is switched on. While it isn't, the
   * Linked Portfolio is frozen at its last sync and takes no orders.
   */
  brokerAvailable: boolean;
};

/**
 * A Portfolio, with its Account Type (ADR-0019, #54), its `link` when it is a Linked Portfolio,
 * and a manual one's Cash Balance and when it was last set (#55): null for a Linked Portfolio,
 * whose cash is its Broker's.
 */
export type Portfolio = {
  id: number;
  name: string;
  accountType: AccountType;
  link: PortfolioLink | null;
  cashBalance: number | null;
  cashUpdatedAt: string | null;
  /** The broker account a Positions Import matches it by, masked, and its latest import, which can be undone (#103); null or absent until one is. */
  positionsImport?: { account: string; latest: { id: number; fileDate: string } | null } | null;
};

/** A Broker a Plugin registered. */
export type BrokerSummary = { id: string; name: string; enabled: boolean };

/** One of a Broker's accounts in the account picker. */
export type BrokerAccountOption = {
  id: string;
  name: string;
  environment: OrderEnvironment;
  /** The Account Type linking it gives its Linked Portfolio unless the user picks another (#54). */
  accountType: AccountType;
  /** Whether `accountType` is the Broker's own or guessed from the account's name, for the user to confirm. */
  accountTypeSource: "broker" | "guess";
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
  /** Whether this read reached the Broker (eodgooch/OpenTerminal#198); when it didn't, these are from `syncedAt`. */
  reachable: boolean;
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

/**
 * Whether a Linked Portfolio shows "Broker unavailable" (eodgooch/OpenTerminal#198): its Broker's Plugin is off, or
 * the last read of its balances didn't reach the Broker. Either way it shows its last sync.
 */
export function showsBrokerUnavailable(link: PortfolioLink, balances: Pick<LinkedBalances, "reachable"> | undefined): boolean {
  return !link.brokerAvailable || balances?.reachable === false;
}

/** What the user confirms before unlinking a Linked Portfolio (eodgooch/OpenTerminal#198). */
export function unlinkConfirmation(portfolioName: string): string {
  return (
    `Unlink "${portfolioName}" from its Broker? It becomes a manual Portfolio that keeps every Transaction, ` +
    "which you can then edit, and its Positions are worked out from them. It stops following the Broker's account."
  );
}

/** One row group of the Transactions list: a lone Transaction, or the Legs sharing a `spread_id`. */
export type TransactionGroup<T> = { spreadId: string | null; legs: T[] };

/**
 * Groups Transactions for display (ADR-0004 and its amendment, eodgooch/OpenTerminal#197): the Legs sharing a
 * `spread_id` (a Credit Spread, or a multi-leg order filled at a Broker) form one group, placed
 * where the first of them is, and every other Transaction is a group of its own. Order is kept.
 */
export function groupTransactions<T extends { spread_id?: string | null }>(txs: readonly T[]): TransactionGroup<T>[] {
  const groups: TransactionGroup<T>[] = [];
  const bySpread = new Map<string, TransactionGroup<T>>();
  for (const tx of txs) {
    const spreadId = tx.spread_id ?? null;
    const existing = spreadId === null ? undefined : bySpread.get(spreadId);
    if (existing) {
      existing.legs.push(tx);
      continue;
    }
    const group = { spreadId, legs: [tx] };
    groups.push(group);
    if (spreadId !== null) bySpread.set(spreadId, group);
  }
  return groups;
}
