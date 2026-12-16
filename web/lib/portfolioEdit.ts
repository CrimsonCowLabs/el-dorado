// A Portfolio's Edit panel on the Accounts page (#98), kept free of React: what its draft shows
// and what its one Save sends.

import { parseCash } from "./accountBalances";
import type { AccountType } from "./accountTypes";

/** A Portfolio's unsaved edits: each left out shows what's stored. `cash` is the text typed. */
export type PortfolioDraft = { accountType?: AccountType; cash?: string };

/** What Save sends with PATCH /api/portfolios/:id: only what differs from what's stored. */
export type PortfolioUpdate = { accountType?: AccountType; cashBalance?: number };

export type PortfolioEdit = {
  /** The Account Type the panel shows. */
  accountType: AccountType;
  /** The Cash Balance's text the panel shows; null for a Linked Portfolio, whose cash is its Broker's. */
  cashText: string | null;
  update: PortfolioUpdate;
  /** Something differs from what's stored, a Cash Balance that isn't a number included. */
  dirty: boolean;
  /** The Cash Balance typed isn't a number, so Save can't send it. */
  cashInvalid: boolean;
};

/**
 * A Portfolio's draft in its Edit panel (#98): the Account Type and, for a manual Portfolio, the
 * Cash Balance (negative allowed) shown, and the update Save sends: only what differs from what's
 * stored, so a draft that says what's stored again differs in nothing. A Linked Portfolio's cash
 * is never sent.
 */
export function portfolioEdit(
  portfolio: { accountType: AccountType; link: unknown; cashBalance: number | null },
  draft: PortfolioDraft
): PortfolioEdit {
  const accountType = draft.accountType ?? portfolio.accountType;
  const update: PortfolioUpdate = {};
  if (accountType !== portfolio.accountType) update.accountType = accountType;
  if (portfolio.link) return { accountType, cashText: null, update, dirty: update.accountType !== undefined, cashInvalid: false };

  const stored = portfolio.cashBalance ?? 0;
  const cashText = draft.cash ?? String(stored);
  const cash = draft.cash === undefined ? stored : parseCash(draft.cash);
  const cashInvalid = cash === null;
  if (cash !== null && cash !== stored) update.cashBalance = cash;
  return { accountType, cashText, update, dirty: cashInvalid || Object.keys(update).length > 0, cashInvalid };
}
