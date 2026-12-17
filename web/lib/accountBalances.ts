// The Accounts page's balance (ADR-0019, #55, #112), kept free of React: the shape of
// GET /api/portfolios/values, the server's one priced snapshot of the User's Portfolios (the
// balance, each Account Type group's total, its Portfolios and its Holdings), and the Portfolio
// table's groups made from it. The server groups and totals; this only matches its Portfolio ids
// to the Portfolios listed, so a tile's value and its Holdings' total are always the server's.

import { fmt } from "./api";
import type { Holdings } from "./holdings";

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

/** One Account Type group's tile, as the server groups and totals it. */
export type BalanceGroup = {
  id: string;
  /** Its name: "Taxable", "Retirement" or "Other". */
  label: string;
  /** Its tile's value, its Holdings' total. */
  total: number;
  /** Its Portfolios, in the order the table lists them. */
  portfolioIds: number[];
  holdings: Holdings;
};

/** GET /api/portfolios/values: the balance and its Holdings, every group's (empty ones too), and each Portfolio's value. */
export type AccountsBalance = {
  total: number;
  holdings: Holdings;
  groups: BalanceGroup[];
  portfolios: PortfolioValue[];
};

/** A Portfolio as the table lists it: with its value, null while unknown. */
export type ValuedPortfolio<P> = P & { value: PortfolioValue | null };

/** A block of the Portfolio table: a group with its name and total, or, before the server's groups come, every Portfolio under no name. */
export type TableGroup<P> = { id: string; label: string | null; total: number | null; portfolios: Array<ValuedPortfolio<P>> };

/**
 * The Portfolio table's groups: the server's, each with its Portfolios from `portfolios` in the
 * server's order. Before the balance has come (or when it couldn't), one block with every
 * Portfolio as listed, under no group, valued at nothing. A Portfolio the balance doesn't know
 * yet (just made) is left out of the groups until the balance has it.
 */
export function tableGroups<P extends { id: number }>(portfolios: readonly P[], balance: AccountsBalance | undefined): Array<TableGroup<P>> {
  if (!balance) return [{ id: "portfolios", label: null, total: null, portfolios: portfolios.map((p) => ({ ...p, value: null })) }];
  const byId = new Map(portfolios.map((p) => [p.id, p]));
  const values = new Map(balance.portfolios.map((v) => [v.id, v]));
  return balance.groups.map((g) => ({
    id: g.id,
    label: g.label,
    total: g.total,
    portfolios: g.portfolioIds.flatMap((id) => {
      const p = byId.get(id);
      return p ? [{ ...p, value: values.get(id) ?? null }] : [];
    }),
  }));
}
