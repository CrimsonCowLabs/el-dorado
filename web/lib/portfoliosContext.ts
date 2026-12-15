// Every Portfolio as the AI sees it each turn (ADR-0018, #58): its Account Type, value and cash, so
// the AI widget and the Accounts page's AI panel can answer about all of a User's money, not only
// the first Portfolio's Positions. Plain context, not a Tool Call, like the Positions snapshot; the
// get_valuation_history tool covers the past.

import { ACCOUNT_TYPE_LABELS, type AccountType } from "./accountTypes";
import type { PortfolioValue } from "./accountBalances";
import type { Portfolio } from "./linkedPortfolio";

export type PortfolioContext = {
  id: number;
  name: string;
  accountType: AccountType;
  /** The Account Type as the Accounts page names it, e.g. "Roth IRA". */
  accountTypeName: string;
  /** Linked to a Broker account, whose cash the Broker reports; else a manual Portfolio with a Cash Balance. */
  linked: boolean;
  /** Its Positions' market value plus its cash, or null while unknown. */
  value: number | null;
  positionsValue: number | null;
  cash: number | null;
  /** When its cash was last set (manual) or synced (Linked). */
  cashAsOf: string | null;
};

/** Every one of `portfolios` with its value from `values` (nulls when it has none). */
export function buildPortfoliosContext(
  portfolios: ReadonlyArray<Pick<Portfolio, "id" | "name" | "accountType" | "link">>,
  values: readonly PortfolioValue[]
): PortfolioContext[] {
  const byId = new Map(values.map((v) => [v.id, v]));
  return portfolios.map((p) => {
    const v = byId.get(p.id);
    return {
      id: p.id,
      name: p.name,
      accountType: p.accountType,
      accountTypeName: ACCOUNT_TYPE_LABELS[p.accountType] ?? p.accountType,
      linked: p.link !== null,
      value: v?.value ?? null,
      positionsValue: v?.positionsValue ?? null,
      cash: v?.cash ?? null,
      cashAsOf: v?.cashAsOf ?? null,
    };
  });
}
