// Whose Portfolio it is (ADR-0021, #61). A Portfolio belongs to one User, and so does everything
// under it: its Transactions, Cash Balance, Daily Valuations, Pending Actions, Broker link and
// fills, orders and Pending Orders. Only that User can read or change any of it, and to anyone
// else it is not found (404), never forbidden.
//
// The routes scope by User in two ways. A list (the Portfolios, the Pending Orders, valuation
// history) selects only the User's rows. A route under one Portfolio, `/:id/...`, is gated by
// onlyOwnPortfolio before its handler runs, so every query it makes by that Portfolio's id is the
// User's. A row written under a Portfolio takes its User from the Portfolio (PORTFOLIO_USER_SQL),
// whoever writes it: a route, the AI's tools, the fill importer or the Daily Valuation job.
import type { NextFunction, Request, Response } from "express";
import { currentUser } from "./auth.js";
import { db } from "./db.js";
import { FIRST_ADMIN_ID } from "./users.js";

/**
 * The `user_id` of the Portfolio whose id is bound to the `?`, for an INSERT of a row under it:
 * `INSERT INTO transactions (portfolio_id, ..., user_id) VALUES (?, ..., ${PORTFOLIO_USER_SQL})`.
 * NULL, which `user_id NOT NULL` refuses, when there is no such Portfolio.
 */
export const PORTFOLIO_USER_SQL = "(SELECT user_id FROM portfolios WHERE id = ?)";

/** Whether `portfolioId` names one of the User's Portfolios. */
export function isUsersPortfolio(userId: number, portfolioId: number | string): boolean {
  return db.prepare("SELECT 1 FROM portfolios WHERE id = ? AND user_id = ?").get(portfolioId, userId) !== undefined;
}

/**
 * The User a Portfolio belongs to, for an Audit Log Entry of an event under it (an order, a fill,
 * a Pending Order). The first Admin's, who runs the server, for an id that names no Portfolio, as
 * when a Plugin asks to trade on one that doesn't exist: that attempt is the server's, not a User's.
 */
export function portfolioUser(portfolioId: number | string): number {
  const row = db.prepare("SELECT user_id FROM portfolios WHERE id = ?").get(portfolioId) as { user_id: number } | undefined;
  return row?.user_id ?? FIRST_ADMIN_ID;
}

/** The User's Portfolios, oldest first, each with its name and Account Type. */
export function usersPortfolios(userId: number): Array<{ id: number; name: string; accountType: string }> {
  return db.prepare("SELECT id, name, account_type AS accountType FROM portfolios WHERE user_id = ? ORDER BY id").all(userId) as Array<{
    id: number;
    name: string;
    accountType: string;
  }>;
}

/**
 * A router's `param("id", onlyOwnPortfolio)`: answers 404 for a Portfolio id that isn't the
 * current User's, so no route under `/:id` reaches another User's Portfolio.
 */
export function onlyOwnPortfolio(req: Request, res: Response, next: NextFunction, id: string): void {
  if (!isUsersPortfolio(currentUser(req).id, id)) {
    res.status(404).json({ error: "no such Portfolio" });
    return;
  }
  next();
}
