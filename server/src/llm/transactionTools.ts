// The AI assistant's propose-transaction Tool Call: per CONTEXT.md/ADR-0002, the
// model never writes to `transactions` directly — it can only create a Pending
// Action, which a human must confirm or reject. Clones the NEWS_SEARCH_TOOL shape
// in tools.ts (one exported ToolDef + one exported run...Tool function).
//
// Also home to get_transaction_history (eodgooch/OpenTerminal#66): a read-only, on-demand lookup of
// full Transaction history, for the assistant to answer questions like "what did
// I pay for my NVDA puts" that fall outside the capped recent-20 snapshot
// AiWidget.tsx auto-injects as context every turn (that snapshot exists only to
// give propose_transaction above an existing row's id to target for EDIT/DELETE,
// and is deliberately left untouched by this tool).
import { db } from "../db.js";
import { PORTFOLIO_USER_SQL, portfolioUser, usersPortfolios } from "../portfolioOwnership.js";
import { writeAuditLog } from "../audit.js";
import { txSchema } from "../schemas/transaction.js";
import { LINKED_PORTFOLIO_LOCKED, isLinkedPortfolio } from "../linkedPortfolios.js";
import { cashBalanceSchema, LINKED_PORTFOLIO_CASH } from "../cashBalance.js";
import { spreadCloseSchema } from "../schemas/spreadClose.js";
import { openHandEnteredSpread } from "../routes/portfolio.js";
import type { ToolDef } from "./types.js";
import type { AiToolContext } from "./toolRegistry.js";

export const PROPOSE_TRANSACTION_TOOL: ToolDef = {
  name: "propose_transaction",
  description:
    "Propose adding, editing, or deleting a ledger Transaction (equity or option). This does NOT write to the " +
    "ledger directly — it creates a Pending Action that the user must review and confirm (or reject) in the " +
    "Pending Actions panel before anything changes. Use transaction_id (visible in the recent-transactions " +
    "context) to target an existing row for EDIT or DELETE. For trades a screenshot shows already filled at " +
    "the user's broker, use record_broker_fills instead.",
  parameters: {
    type: "object",
    properties: {
      operation: {
        type: "string",
        enum: ["ADD", "EDIT", "DELETE"],
        description: "ADD proposes a new transaction; EDIT proposes new field values for an existing one; DELETE proposes removing one.",
      },
      transaction_id: {
        type: "number",
        description: "Id of the existing transaction to target. Required for EDIT and DELETE; ignored for ADD.",
      },
      symbol: { type: "string", description: "Ticker symbol. Required for ADD/EDIT." },
      side: { type: "string", enum: ["BUY", "SELL"], description: "Required for ADD/EDIT." },
      quantity: { type: "number", description: "Required for ADD/EDIT." },
      price: { type: "number", description: "Required for ADD/EDIT." },
      executed_at: { type: "string", description: "ISO 8601 timestamp. Required for ADD/EDIT." },
      instrument_type: { type: "string", enum: ["EQUITY", "OPTION"], description: "Defaults to EQUITY." },
      option_type: { type: "string", enum: ["CALL", "PUT"], description: "Required for ADD/EDIT when instrument_type is OPTION." },
      strike: { type: "number", description: "Required for ADD/EDIT when instrument_type is OPTION." },
      expiration: { type: "string", description: "Required for ADD/EDIT when instrument_type is OPTION." },
      spread_id: {
        type: "string",
        description:
          "The spreadId of a Credit Spread position, to make this OPTION Transaction one of its Legs. To close " +
          "a whole spread, or part of it, at one net price, use propose_close_credit_spread instead.",
      },
    },
    required: ["operation"],
  },
};

/** Refuses a spread_id no Transaction of the Portfolio has, which would make a Leg of nothing. */
export function unknownSpreadId(portfolioId: number, spreadId: unknown): string | null {
  if (spreadId == null) return null;
  const known = db.prepare("SELECT 1 FROM transactions WHERE portfolio_id = ? AND spread_id = ? LIMIT 1").get(portfolioId, spreadId);
  return known ? null : `spread_id ${JSON.stringify(spreadId)} is no Credit Spread of this portfolio`;
}

export type ProposeTransactionResult =
  | { ok: true; pendingActionId: number; operation: "ADD" | "EDIT" | "DELETE" }
  | { ok: false; error: string };

type TransactionRow = Record<string, unknown>;

/** Inserts the pending_actions row — the single DB-mutating "propose" step every operation funnels through. */
export function insertPendingAction(
  portfolioId: number,
  operation: "ADD" | "EDIT" | "DELETE" | "SET_CASH" | "CLOSE_SPREAD",
  transactionId: number | null,
  payload: unknown
): number {
  const info = db
    .prepare(
      `INSERT INTO pending_actions (portfolio_id, user_id, operation, transaction_id, payload) VALUES (?, ${PORTFOLIO_USER_SQL}, ?, ?, ?)`
    )
    .run(portfolioId, portfolioId, operation, transactionId, JSON.stringify(payload));
  const pendingActionId = Number(info.lastInsertRowid);
  writeAuditLog({
    userId: portfolioUser(portfolioId),
    eventType: "pending_action",
    summary: `proposed ${operation} (pending action #${pendingActionId})`,
    detail: { action: "proposed", operation, pendingActionId, transactionId, payload },
  });
  return pendingActionId;
}

/** The User's first Portfolio, the one propose_transaction and get_transaction_history work on. */
function firstPortfolio(userId: number): { id: number } | undefined {
  return usersPortfolios(userId)[0];
}

/**
 * Executes the propose_transaction tool call. Mirrors AiWidget.tsx's own
 * single-portfolio assumption (positions-context lookup always reads
 * portfolios[0]) rather than building multi-portfolio selection into the tool:
 * it works on the User's first Portfolio (ADR-0021, #62).
 */
export async function runProposeTransactionTool(args: Record<string, unknown>, { userId }: AiToolContext): Promise<ProposeTransactionResult> {
  const operation = args.operation;
  if (operation !== "ADD" && operation !== "EDIT" && operation !== "DELETE") {
    return { ok: false, error: `operation must be one of ADD, EDIT, DELETE (got ${JSON.stringify(args.operation)})` };
  }

  const portfolio = firstPortfolio(userId);
  if (!portfolio) return { ok: false, error: "no portfolio exists to propose a transaction against" };
  // A Linked Portfolio's Transactions come only from its Broker (ADR-0011, eodgooch/OpenTerminal#196).
  if (isLinkedPortfolio(portfolio.id)) return { ok: false, error: LINKED_PORTFOLIO_LOCKED };

  if (operation === "DELETE" || operation === "EDIT") {
    const transactionId = args.transaction_id;
    if (typeof transactionId !== "number") {
      return { ok: false, error: `transaction_id (number) is required for ${operation}` };
    }
    const existing = db
      .prepare("SELECT * FROM transactions WHERE id = ? AND portfolio_id = ?")
      .get(transactionId, portfolio.id) as TransactionRow | undefined;
    if (!existing) {
      return { ok: false, error: `transaction ${transactionId} not found in this portfolio` };
    }

    if (operation === "DELETE") {
      // Snapshot the *current* row so the Pending Action (and later, eodgooch/OpenTerminal#23's audit
      // trail) stays self-contained even after the transaction is actually
      // deleted on confirm.
      const pendingActionId = insertPendingAction(portfolio.id, "DELETE", transactionId, existing);
      return { ok: true, pendingActionId, operation };
    }

    const parsed = txSchema.safeParse(args);
    if (!parsed.success) return { ok: false, error: parsed.error.message };
    const unknown = unknownSpreadId(portfolio.id, parsed.data.spread_id);
    if (unknown) return { ok: false, error: unknown };
    const pendingActionId = insertPendingAction(portfolio.id, "EDIT", transactionId, parsed.data);
    return { ok: true, pendingActionId, operation };
  }

  // ADD
  const parsed = txSchema.safeParse(args);
  if (!parsed.success) return { ok: false, error: parsed.error.message };
  const unknown = unknownSpreadId(portfolio.id, parsed.data.spread_id);
  if (unknown) return { ok: false, error: unknown };
  const pendingActionId = insertPendingAction(portfolio.id, "ADD", null, parsed.data);
  return { ok: true, pendingActionId, operation };
}

export const PROPOSE_CLOSE_CREDIT_SPREAD_TOOL: ToolDef = {
  name: "propose_close_credit_spread",
  description:
    "Propose closing some or all contracts of an open Credit Spread position at one net debit for both Legs, " +
    "the single price a brokerage reports for a spread's closing order (e.g. a screenshot showing the spread " +
    "closed for 0.45). Never ask the user for each Leg's price: a brokerage doesn't show one. Name the spread " +
    "by the spreadId on its CREDIT_SPREAD position. Like propose_transaction, this only creates a Pending " +
    "Action the user must confirm or reject. For a close a screenshot shows already filled at the user's broker, " +
    "use record_broker_fills instead.",
  parameters: {
    type: "object",
    properties: {
      spread_id: { type: "string", description: "The spreadId of the open CREDIT_SPREAD position to close." },
      quantity: { type: "number", description: "Contracts closed; at most the position's open quantity." },
      price: { type: "number", description: "The net debit paid per share for both Legs, e.g. 0.45 (not ×100)." },
      executed_at: { type: "string", description: "ISO 8601 timestamp of the closing fill." },
    },
    required: ["spread_id", "quantity", "price", "executed_at"],
  },
};

export type ProposeCloseCreditSpreadResult = { ok: true; pendingActionId: number } | { ok: false; error: string };

/**
 * Executes propose_close_credit_spread (ADR-0022): a CLOSE_SPREAD Pending Action against the
 * User's first Portfolio, as propose_transaction works on. Its payload also snapshots the spread's
 * symbol, type, expiration and strikes, so the Pending Actions panel can say which spread it closes.
 */
export async function runProposeCloseCreditSpreadTool(args: Record<string, unknown>, { userId }: AiToolContext): Promise<ProposeCloseCreditSpreadResult> {
  const portfolio = firstPortfolio(userId);
  if (!portfolio) return { ok: false, error: "no portfolio exists to propose closing a spread in" };
  if (isLinkedPortfolio(portfolio.id)) return { ok: false, error: LINKED_PORTFOLIO_LOCKED };
  const parsed = spreadCloseSchema.safeParse(args);
  if (!parsed.success) return { ok: false, error: parsed.error.message };
  const close = parsed.data;
  const spread = openHandEnteredSpread(portfolio.id, close.spread_id);
  if (!spread) return { ok: false, error: `no open, hand-entered Credit Spread has spreadId ${JSON.stringify(close.spread_id)}` };
  if (close.quantity > spread.quantity) {
    return { ok: false, error: `only ${spread.quantity} contract(s) of that spread are open, not ${close.quantity}` };
  }
  const pendingActionId = insertPendingAction(portfolio.id, "CLOSE_SPREAD", null, {
    ...close,
    symbol: spread.symbol,
    option_type: spread.optionType,
    expiration: spread.expiration,
    short_strike: spread.shortStrike,
    long_strike: spread.longStrike,
  });
  return { ok: true, pendingActionId };
}

export const PROPOSE_CASH_BALANCE_TOOL: ToolDef = {
  name: "propose_cash_balance",
  description:
    "Propose setting a manual Portfolio's Cash Balance: its uninvested cash in dollars (negative for a margin " +
    "debit), for instance as read from a statement. This does NOT change it directly — it creates a SET_CASH " +
    "Pending Action that the user must confirm (or reject) on the Accounts page first. A Linked Portfolio's cash " +
    "comes from its Broker, so it is refused.",
  parameters: {
    type: "object",
    properties: {
      portfolio: { type: "string", description: "The manual Portfolio's name or id." },
      cash: { type: "number", description: "The Cash Balance in dollars." },
    },
    required: ["portfolio", "cash"],
  },
};

export type ProposeCashBalanceResult = { ok: true; pendingActionId: number; portfolio: string; cash: number } | { ok: false; error: string };

/**
 * The User's Portfolio a tool's `portfolio` argument names: by id, else by exact name, else by name
 * with case ignored. An error listing every one of the User's Portfolios for none, or for more than
 * one. Another User's Portfolio is never found, nor listed (ADR-0021, #62).
 */
export function findNamedPortfolio(
  userId: number,
  portfolio: unknown
): { ok: true; id: number; name: string } | { ok: false; error: string } {
  const all = usersPortfolios(userId);
  const choices = `Portfolios: ${all.map((p) => `"${p.name}" (id ${p.id})`).join(", ")}`;
  const named = typeof portfolio === "number" ? String(portfolio) : typeof portfolio === "string" ? portfolio.trim() : "";
  const byId = /^\d+$/.test(named) ? all.filter((p) => p.id === Number(named)) : [];
  const exact = all.filter((p) => p.name === named);
  // Names are unique as stored; ignoring case could still match two, which is no explicit target.
  const matches = byId.length ? byId : exact.length ? exact : all.filter((p) => p.name.toLowerCase() === named.toLowerCase());
  if (matches.length > 1) return { ok: false, error: `${JSON.stringify(named)} names more than one Portfolio: give its exact name or id. ${choices}.` };
  const [found] = matches;
  if (!found) return { ok: false, error: `no Portfolio ${JSON.stringify(portfolio ?? null)}. ${choices}.` };
  return { ok: true, ...found };
}

/**
 * Executes the propose_cash_balance tool call (ADR-0019, #55): a SET_CASH Pending Action for the
 * manual Portfolio named by id or name (case ignored), whose payload is `{ cash }`.
 */
export async function runProposeCashBalanceTool(args: Record<string, unknown>, { userId }: AiToolContext): Promise<ProposeCashBalanceResult> {
  const parsed = cashBalanceSchema.safeParse(args.cash);
  if (!parsed.success) return { ok: false, error: "cash (a number of dollars) is required" };
  const found = findNamedPortfolio(userId, args.portfolio);
  if (!found.ok) return found;
  if (isLinkedPortfolio(found.id)) return { ok: false, error: LINKED_PORTFOLIO_CASH };
  const pendingActionId = insertPendingAction(found.id, "SET_CASH", null, { cash: parsed.data });
  return { ok: true, pendingActionId, portfolio: found.name, cash: parsed.data };
}

// Caps how many Transaction rows are folded back into the model's context per call,
// the same way search_memory caps at MAX_RESULTS -- this tool's results get
// JSON.stringify'd into the chat history and resent to the provider on every
// remaining tool round (see routes/ai.ts), so an unbounded result set would scale
// prompt size with the portfolio's full trade count. Well above the recent-20
// snapshot AiWidget.tsx already injects, since giving real history depth is the
// point of this tool -- just not literally unbounded.
const MAX_RESULTS = 200;

export const GET_TRANSACTION_HISTORY_TOOL: ToolDef = {
  name: "get_transaction_history",
  description:
    "Look up the user's full ledger Transaction history, beyond the capped recent-20 snapshot already shared as " +
    "context. Returns every stored field per Transaction, including option fields (option_type, strike, " +
    "expiration) and spread_id for Credit Spread legs. Optionally filter to one ticker symbol, e.g. to answer " +
    "'what did I pay for my NVDA puts' or 'show me all my ADBE trades'. Omit symbol for the complete history " +
    `(most recent ${MAX_RESULTS} transactions).`,
  parameters: {
    type: "object",
    properties: {
      symbol: { type: "string", description: "Optional ticker symbol to filter to, e.g. AAPL. Omit for every symbol." },
    },
  },
};

export type GetTransactionHistoryResult =
  | { ok: true; transactions: TransactionRow[] }
  | { ok: false; error: string };

/**
 * Executes the get_transaction_history tool call. Queries `transactions` directly
 * (mirrors GET /:id/transactions in routes/portfolio.ts for shape/ordering: full
 * row, newest-first) rather than reusing the slim id/symbol/side/quantity/price/
 * executed_at shape AiWidget.tsx auto-injects -- this tool's whole point is giving
 * the model visibility into fields that snapshot omits (option_type/strike/
 * expiration/spread_id). Single-portfolio assumption mirrors
 * runProposeTransactionTool above. Capped at MAX_RESULTS, newest first, same
 * rationale as runSearchMemoryTool's cap.
 */
export async function runGetTransactionHistoryTool(
  args: Record<string, unknown>,
  { userId }: AiToolContext
): Promise<GetTransactionHistoryResult> {
  const portfolio = firstPortfolio(userId);
  if (!portfolio) return { ok: false, error: "no portfolio exists to look up transactions for" };

  const symbol = typeof args.symbol === "string" && args.symbol.trim() ? args.symbol.trim().toUpperCase() : undefined;

  const transactions = symbol
    ? (db
        .prepare("SELECT * FROM transactions WHERE portfolio_id = ? AND symbol = ? ORDER BY executed_at DESC, id DESC LIMIT ?")
        .all(portfolio.id, symbol, MAX_RESULTS) as TransactionRow[])
    : (db
        .prepare("SELECT * FROM transactions WHERE portfolio_id = ? ORDER BY executed_at DESC, id DESC LIMIT ?")
        .all(portfolio.id, MAX_RESULTS) as TransactionRow[]);

  return { ok: true, transactions };
}
