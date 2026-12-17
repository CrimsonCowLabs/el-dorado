// Ledger writes made for someone other than an owner entering a Transaction by hand. The AI's two,
// shared by confirming a Pending Action (routes/pendingActions.ts, ADR-0002) and a Recorded Fill
// (llm/brokerFillTools.ts, ADR-0023), so a row the AI writes is the same whichever way it got
// there: `source = 'ai'`, tied to the pending_actions row behind it. And a Positions Import's
// adjusting Transactions (ADR-0024), tied to the positions_imports row behind them, so its undo
// deletes exactly those.
import { db } from "./db.js";
import { PORTFOLIO_USER_SQL } from "./portfolioOwnership.js";
import type { Tx } from "./schemas/transaction.js";
import type { SpreadClose } from "./schemas/spreadClose.js";

/** Inserts an AI-written Transaction, keeping its spread_id, and returns its id. */
export function insertAiTransaction(portfolioId: number | string, t: Tx, pendingActionId: number): number {
  const info = db
    .prepare(
      `INSERT INTO transactions (portfolio_id, user_id, symbol, side, quantity, price, executed_at, instrument_type, option_type, strike, expiration, spread_id, source, pending_action_id)
       VALUES (?, ${PORTFOLIO_USER_SQL}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ai', ?)`
    )
    .run(portfolioId, portfolioId, t.symbol, t.side, t.quantity, t.price, t.executed_at, t.instrument_type, t.option_type, t.strike, t.expiration, t.spread_id, pendingActionId);
  return Number(info.lastInsertRowid);
}

/** Inserts an AI-written Spread Close (ADR-0022) and returns its id. */
export function insertAiSpreadClose(portfolioId: number | string, close: SpreadClose, pendingActionId: number): number {
  const info = db
    .prepare(
      `INSERT INTO spread_closes (portfolio_id, user_id, spread_id, quantity, price, executed_at, source, pending_action_id)
       VALUES (?, ${PORTFOLIO_USER_SQL}, ?, ?, ?, ?, 'ai', ?)`
    )
    .run(portfolioId, portfolioId, close.spread_id, close.quantity, close.price, close.executed_at, pendingActionId);
  return Number(info.lastInsertRowid);
}

/** A Positions Import's adjusting Transaction of a stock or fund (ADR-0024). */
export type ImportTransaction = { symbol: string; side: "BUY" | "SELL"; quantity: number; price: number; executed_at: string };

/** Inserts a Positions Import's adjusting Transaction, tied to the import, and returns its id. */
export function insertImportTransaction(portfolioId: number, t: ImportTransaction, positionsImportId: number): number {
  const info = db
    .prepare(
      `INSERT INTO transactions (portfolio_id, user_id, symbol, side, quantity, price, executed_at, instrument_type, positions_import_id)
       VALUES (?, ${PORTFOLIO_USER_SQL}, ?, ?, ?, ?, ?, 'EQUITY', ?)`
    )
    .run(portfolioId, portfolioId, t.symbol, t.side, t.quantity, t.price, t.executed_at, positionsImportId);
  return Number(info.lastInsertRowid);
}

/** Deletes every Transaction a Positions Import wrote to a Portfolio, and returns how many. */
export function deleteImportTransactions(portfolioId: number, positionsImportId: number): number {
  return db.prepare("DELETE FROM transactions WHERE positions_import_id = ? AND portfolio_id = ?").run(positionsImportId, portfolioId).changes;
}
