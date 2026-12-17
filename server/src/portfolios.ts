// Making a manual Portfolio and the broker account a Positions Import matches it by (#111): the
// writes to `portfolios` a route or a Positions Import makes, so neither writes the table itself.
// Its cash is cashBalance.ts's, what it holds positions.ts's, whose it is portfolioOwnership.ts's.
import type { AccountType } from "./accountTypes.js";
import { db } from "./db.js";

/**
 * Makes a manual Portfolio of the User's and returns its id, with the broker's account number a
 * Positions Import matches it by (ADR-0024), if given. Throws for a name, or an account number,
 * one of the User's Portfolios already has.
 */
export function createPortfolio(userId: number, { name, accountType, brokerAccountNumber = null }: { name: string; accountType: AccountType; brokerAccountNumber?: string | null }): number {
  return Number(
    db
      .prepare("INSERT INTO portfolios (name, account_type, user_id, broker_account_number) VALUES (?, ?, ?, ?)")
      .run(name, accountType, userId, brokerAccountNumber).lastInsertRowid
  );
}

/** The User's Portfolios, oldest first, each with the broker's account number a Positions Import matched it by, or null. */
export function usersPortfolioAccounts(userId: number): Array<{ id: number; name: string; brokerAccountNumber: string | null }> {
  return db
    .prepare("SELECT id, name, broker_account_number AS brokerAccountNumber FROM portfolios WHERE user_id = ? ORDER BY id")
    .all(userId) as Array<{ id: number; name: string; brokerAccountNumber: string | null }>;
}

/** Stores, or with null forgets, the broker's account number a Positions Import matches a Portfolio by (ADR-0024). */
export function setBrokerAccountNumber(portfolioId: number, accountNumber: string | null): void {
  db.prepare("UPDATE portfolios SET broker_account_number = ? WHERE id = ?").run(accountNumber, portfolioId);
}
