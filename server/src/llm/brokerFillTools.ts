// record_broker_fills (ADR-0023): fills a screenshot shows the owner's broker has already
// filled are Recorded Fills, written to the ledger at once with no Pending Action to confirm,
// since the broker already did them. Each is still a pending_actions row, `applied` rather than
// `pending`, so it is in the Audit Log and can be undone (POST .../pending-actions/:paId/undo).
// Anything else the AI would change still goes through propose_transaction and its kin (ADR-0002).
import { db } from "../db.js";
import { PORTFOLIO_USER_SQL, portfolioUser, usersPortfolios } from "../portfolioOwnership.js";
import { writeAuditLog } from "../audit.js";
import { txSchema, type Tx } from "../schemas/transaction.js";
import { spreadCloseSchema, type SpreadClose } from "../schemas/spreadClose.js";
import { LINKED_PORTFOLIO_LOCKED, isLinkedPortfolio } from "../linkedPortfolios.js";
import { openHandEnteredSpread } from "../routes/portfolio.js";
import { insertAiSpreadClose, insertAiTransaction } from "../ledgerWrites.js";
import { unknownSpreadId } from "./transactionTools.js";
import type { ToolDef } from "./types.js";
import type { AiToolContext } from "./toolRegistry.js";

export const RECORD_BROKER_FILLS_TOOL: ToolDef = {
  name: "record_broker_fills",
  description:
    "Record trades that a screenshot (or other image) in this conversation shows ALREADY FILLED at the user's " +
    "brokerage, e.g. an orders list with a Filled status. They are written to the ledger at once, with no " +
    "Pending Action to confirm, since the broker already made them; the user can undo each. Use this, not " +
    "propose_transaction or propose_close_credit_spread, for every filled row in such an image; skip rows that " +
    "are open, canceled, expired or rejected. A filled vertical that closes an open CREDIT_SPREAD position is a " +
    "SPREAD_CLOSE at the one net price shown, never two Leg Transactions. Sending the same screenshot twice " +
    "records nothing twice. Afterwards, tell the user exactly what was recorded and what was skipped.",
  parameters: {
    type: "object",
    properties: {
      fills: {
        type: "array",
        description: "One entry per filled row.",
        items: {
          type: "object",
          properties: {
            kind: {
              type: "string",
              enum: ["TRANSACTION", "SPREAD_CLOSE"],
              description: "TRANSACTION: one fill of a stock or a single option. SPREAD_CLOSE: a filled vertical closing an open Credit Spread.",
            },
            spread_id: { type: "string", description: "SPREAD_CLOSE: the spreadId of the CREDIT_SPREAD position it closes." },
            symbol: { type: "string", description: "TRANSACTION: ticker symbol." },
            side: { type: "string", enum: ["BUY", "SELL"], description: "TRANSACTION only." },
            quantity: { type: "number", description: "Shares or contracts filled." },
            price: { type: "number", description: "Fill price per share; for a SPREAD_CLOSE, the one net debit shown (e.g. 5.03, not ×100)." },
            executed_at: { type: "string", description: "ISO 8601 time of the fill, as the screenshot shows it." },
            instrument_type: { type: "string", enum: ["EQUITY", "OPTION"], description: "TRANSACTION only. Defaults to EQUITY." },
            option_type: { type: "string", enum: ["CALL", "PUT"], description: "TRANSACTION of an OPTION." },
            strike: { type: "number", description: "TRANSACTION of an OPTION." },
            expiration: { type: "string", description: "TRANSACTION of an OPTION, YYYY-MM-DD." },
          },
          required: ["kind", "quantity", "price", "executed_at"],
        },
      },
    },
    required: ["fills"],
  },
};

type Recorded = { appliedActionId: number; kind: "TRANSACTION" | "SPREAD_CLOSE"; summary: string };
type Skipped = { index: number; reason: string };
export type RecordBrokerFillsResult = { ok: true; recorded: Recorded[]; skipped: Skipped[] } | { ok: false; error: string };

/** The same instant, give or take a minute: a re-read screenshot may write its time a little differently. */
function sameTime(a: string, b: string): boolean {
  const [ta, tb] = [Date.parse(a), Date.parse(b)];
  return Number.isNaN(ta) || Number.isNaN(tb) ? a === b : Math.abs(ta - tb) < 60_000;
}

function alreadyRecordedTransaction(portfolioId: number, t: Tx): boolean {
  const candidates = db
    .prepare(
      `SELECT executed_at FROM transactions WHERE portfolio_id = ? AND symbol = ? AND side = ? AND quantity = ? AND price = ?
       AND instrument_type = ? AND option_type IS ? AND strike IS ? AND expiration IS ?`
    )
    .all(portfolioId, t.symbol, t.side, t.quantity, t.price, t.instrument_type, t.option_type, t.strike, t.expiration) as Array<{ executed_at: string }>;
  return candidates.some((c) => sameTime(c.executed_at, t.executed_at));
}

function alreadyRecordedClose(portfolioId: number, close: SpreadClose): boolean {
  const candidates = db
    .prepare("SELECT executed_at FROM spread_closes WHERE portfolio_id = ? AND spread_id = ? AND quantity = ? AND price = ?")
    .all(portfolioId, close.spread_id, close.quantity, close.price) as Array<{ executed_at: string }>;
  return candidates.some((c) => sameTime(c.executed_at, close.executed_at));
}

/** Inserts the `applied` pending_actions row behind a Recorded Fill, with its Audit Log Entry. */
function insertAppliedAction(portfolioId: number, operation: "ADD" | "CLOSE_SPREAD", payload: unknown, summary: string): number {
  const info = db
    .prepare(
      `INSERT INTO pending_actions (portfolio_id, user_id, operation, status, resolved_at, transaction_id, payload)
       VALUES (?, ${PORTFOLIO_USER_SQL}, ?, 'applied', datetime('now'), NULL, ?)`
    )
    .run(portfolioId, portfolioId, operation, JSON.stringify(payload));
  const id = Number(info.lastInsertRowid);
  writeAuditLog({
    userId: portfolioUser(portfolioId),
    eventType: "pending_action",
    summary: `recorded ${operation} from a broker screenshot (pending action #${id}): ${summary}`,
    detail: { action: "applied", operation, pendingActionId: id, payload },
  });
  return id;
}

/** Records one fill, or says why it was skipped. Runs inside the call's one db transaction. */
function recordOne(portfolioId: number, fill: Record<string, unknown>): Omit<Recorded, "appliedActionId"> & { id: number } | { reason: string } {
  if (fill.kind === "SPREAD_CLOSE") {
    const parsed = spreadCloseSchema.safeParse(fill);
    if (!parsed.success) return { reason: parsed.error.message };
    const close = parsed.data;
    if (alreadyRecordedClose(portfolioId, close)) return { reason: "already recorded" };
    const spread = openHandEnteredSpread(portfolioId, close.spread_id);
    if (!spread) return { reason: `no open, hand-entered Credit Spread has spreadId ${JSON.stringify(close.spread_id)}` };
    if (close.quantity > spread.quantity) return { reason: `only ${spread.quantity} contract(s) of that spread are open, not ${close.quantity}` };
    const summary = `closed ${close.quantity} ${spread.symbol} ${spread.shortStrike}/${spread.longStrike} ${spread.optionType ?? ""} spread @ ${close.price} net debit`;
    const id = insertAppliedAction(portfolioId, "CLOSE_SPREAD", {
      ...close,
      symbol: spread.symbol,
      option_type: spread.optionType,
      expiration: spread.expiration,
      short_strike: spread.shortStrike,
      long_strike: spread.longStrike,
    }, summary);
    insertAiSpreadClose(portfolioId, close, id);
    return { id, kind: "SPREAD_CLOSE", summary };
  }
  if (fill.kind === "TRANSACTION") {
    const parsed = txSchema.safeParse(fill);
    if (!parsed.success) return { reason: parsed.error.message };
    const t = parsed.data;
    const unknown = unknownSpreadId(portfolioId, t.spread_id);
    if (unknown) return { reason: unknown };
    if (alreadyRecordedTransaction(portfolioId, t)) return { reason: "already recorded" };
    const what = t.instrument_type === "OPTION" ? `${t.symbol} ${t.expiration} ${t.strike} ${t.option_type}` : t.symbol;
    const summary = `${t.side} ${t.quantity} ${what} @ ${t.price}`;
    const id = insertAppliedAction(portfolioId, "ADD", t, summary);
    insertAiTransaction(portfolioId, t, id);
    return { id, kind: "TRANSACTION", summary };
  }
  return { reason: `kind must be TRANSACTION or SPREAD_CLOSE (got ${JSON.stringify(fill.kind)})` };
}

/** Executes record_broker_fills against the User's first Portfolio, as propose_transaction works on. */
export async function runRecordBrokerFillsTool(args: Record<string, unknown>, { userId, conversationHasImage }: AiToolContext): Promise<RecordBrokerFillsResult> {
  if (!conversationHasImage) {
    return { ok: false, error: "record_broker_fills needs a screenshot of the broker's fills in this conversation; propose the change with propose_transaction instead" };
  }
  const portfolio = usersPortfolios(userId)[0];
  if (!portfolio) return { ok: false, error: "no portfolio exists to record fills in" };
  // A Linked Portfolio's fills come from its Broker (ADR-0011).
  if (isLinkedPortfolio(portfolio.id)) return { ok: false, error: LINKED_PORTFOLIO_LOCKED };
  if (!Array.isArray(args.fills) || args.fills.length === 0) return { ok: false, error: "fills must be a non-empty array" };
  const fills = args.fills as Array<Record<string, unknown>>;

  return db.transaction(() => {
    const recorded: Recorded[] = [];
    const skipped: Skipped[] = [];
    fills.forEach((fill, index) => {
      const outcome = fill && typeof fill === "object" ? recordOne(portfolio.id, fill) : { reason: "each fill must be an object" };
      if ("reason" in outcome) skipped.push({ index, reason: outcome.reason });
      else recorded.push({ appliedActionId: outcome.id, kind: outcome.kind, summary: outcome.summary });
    });
    return { ok: true as const, recorded, skipped };
  })();
}
