// A manual Portfolio's Cash Balance (ADR-0019, #55): one dollar figure, negative allowed (a margin
// debit), and when it was last set. It is set by hand on the Accounts page or by confirming an
// AI-proposed SET_CASH Pending Action; buying and selling don't move it. A Linked Portfolio has
// none of its own: its cash is what its Broker last reported, until unlinking keeps that figure.
import { z } from "zod";
import { db } from "./db.js";
import { isLinkedPortfolio, linkedBalances } from "./linkedPortfolios.js";

/** A Cash Balance in a request body: any finite number of dollars. */
export const cashBalanceSchema = z.number().finite();

/** Why setting a Linked Portfolio's Cash Balance is refused. */
export const LINKED_PORTFOLIO_CASH = "this is a Linked Portfolio: its cash is what its Broker reports, so it has no Cash Balance to set";

/**
 * Sets a manual Portfolio's Cash Balance, as of now unless `at` says when. Doesn't check that the
 * Portfolio is manual: its callers refuse a Linked one first. Returns false for no such Portfolio.
 */
export function setCashBalance(portfolioId: number | string, cash: number, at = new Date().toISOString()): boolean {
  return db.prepare("UPDATE portfolios SET cash_balance = ?, cash_updated_at = ? WHERE id = ?").run(cash, at, portfolioId).changes > 0;
}

/**
 * Puts back a Cash Balance a later write replaced (a Positions Import's undo, ADR-0024): `before`,
 * with when it was set (null for never), but only while the Cash Balance is still the one that
 * write set at `replacedAt`, so one the owner has set since is kept. Returns whether it was put back.
 */
export function restoreCashBalance(portfolioId: number, before: { cash: number; at: string | null }, replacedAt: string): boolean {
  return (
    db
      .prepare("UPDATE portfolios SET cash_balance = ?, cash_updated_at = ? WHERE id = ? AND cash_updated_at = ?")
      .run(before.cash, before.at, portfolioId, replacedAt).changes > 0
  );
}

/**
 * A Portfolio's cash and when it was last set or synced: its Broker's last-reported cash for a
 * Linked Portfolio, else its Cash Balance. Null for no such Portfolio.
 */
export function portfolioCash(portfolioId: number | string): { cash: number; asOf: string | null } | null {
  if (isLinkedPortfolio(portfolioId)) {
    const balances = linkedBalances(portfolioId);
    return balances && { cash: balances.cash, asOf: balances.syncedAt };
  }
  const row = db.prepare("SELECT cash_balance, cash_updated_at FROM portfolios WHERE id = ?").get(portfolioId) as
    | { cash_balance: number; cash_updated_at: string | null }
    | undefined;
  return row ? { cash: row.cash_balance, asOf: row.cash_updated_at } : null;
}
