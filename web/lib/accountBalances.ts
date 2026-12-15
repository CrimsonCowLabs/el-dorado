// The Accounts page's balance (ADR-0019, #55), kept free of React: the user's balance is the sum
// of every Portfolio's value (its Positions' market value plus its cash, as the server's
// GET /api/portfolios/values works it out), and each Account Type group has its subtotal.

import { groupByAccountType, type AccountTypeGroup } from "./accountTypes";
import { fmt } from "./api";

/** Dollars as the Accounts page shows them: "$1,250.00", "-$250.00". */
export const money = (n: number) => `${n < 0 ? "-" : ""}$${fmt(Math.abs(n))}`;

/** A Cash Balance typed in ("-1,250.50", "$12,000"), or null when it isn't a number of dollars. */
export function parseCash(text: string): number | null {
  const n = Number(text.replace(/[$,\s]/g, ""));
  return text.trim() !== "" && Number.isFinite(n) ? n : null;
}

/** One Portfolio's value, as GET /api/portfolios/values lists it. */
export type PortfolioValue = {
  id: number;
  /** Its Positions' market value. */
  positionsValue: number;
  /** A manual Portfolio's Cash Balance, or a Linked one's cash as its Broker reports it. */
  cash: number;
  /** When its cash was last set (manual) or synced (Linked), or null if never. */
  cashAsOf: string | null;
  /** positionsValue + cash. */
  value: number;
};

export type AccountBalances<P> = {
  /** The sum of every Portfolio's value. */
  total: number;
  /** Every Account Type group, empty ones included, with its subtotal and its Portfolios, each with its value (null while unknown). */
  groups: Array<AccountTypeGroup & { subtotal: number; portfolios: Array<P & { value: PortfolioValue | null }> }>;
};

/**
 * The balance and each Account Type group's subtotal of `portfolios`, from their `values`. A
 * Portfolio with no value yet counts as nothing, and a value for no listed Portfolio is ignored.
 */
export function accountBalances<P extends { id: number; accountType: string }>(
  portfolios: readonly P[],
  values: readonly PortfolioValue[]
): AccountBalances<P> {
  const byId = new Map(values.map((v) => [v.id, v]));
  const groups = groupByAccountType(portfolios.map((p) => ({ ...p, value: byId.get(p.id) ?? null }))).map((group) => ({
    ...group,
    subtotal: group.portfolios.reduce((sum, p) => sum + (p.value?.value ?? 0), 0),
  }));
  return { total: groups.reduce((sum, g) => sum + g.subtotal, 0), groups };
}
