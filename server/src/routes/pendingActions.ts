import { Router, type Response } from "express";
import { db } from "../db.js";
import { writeAuditLog } from "../audit.js";
import { txSchema } from "../schemas/transaction.js";
import { isLinkedPortfolio, refuseIfLinked } from "../linkedPortfolios.js";
import { cashBalanceSchema, LINKED_PORTFOLIO_CASH, setCashBalance } from "../cashBalance.js";
import { onlyOwnPortfolio } from "../portfolioOwnership.js";
import { z } from "zod";
import { spreadCloseSchema } from "../schemas/spreadClose.js";
import { openHandEnteredSpread } from "../positions.js";
import { insertAiSpreadClose, insertAiTransaction } from "../ledgerWrites.js";
import { currentUser } from "../auth.js";
import { confirmSetSetting, rejectSetSetting, settingPendingActions } from "../setSetting.js";
import { installedPlugins } from "../settingsCatalogue.js";

// Pending Actions per CONTEXT.md: an AI-proposed ledger write held for human
// review. This router is mounted on the same "/api/portfolios" prefix as
// portfolioRouter (see index.ts) but kept in its own file since it's a
// separate resource with its own lifecycle (pending/confirmed/rejected).
export const pendingActionsRouter = Router();

// Only the current User's own Portfolios' Pending Actions (ADR-0021, #61).
pendingActionsRouter.param("id", onlyOwnPortfolio);

type PendingActionRow = {
  id: number;
  portfolio_id: number;
  /** Its Portfolio's User, whose Audit Log its lifecycle goes in. */
  user_id: number;
  operation: "ADD" | "EDIT" | "DELETE" | "SET_CASH" | "CLOSE_SPREAD";
  status: "pending" | "confirmed" | "rejected" | "applied" | "undone";
  transaction_id: number | null;
  payload: string;
  created_at: string;
  resolved_at: string | null;
};

pendingActionsRouter.get("/:id/pending-actions", (req, res) => {
  const status = typeof req.query.status === "string" ? req.query.status : "pending";
  const rows =
    status === "all"
      ? db
          .prepare("SELECT * FROM pending_actions WHERE portfolio_id = ? ORDER BY created_at DESC, id DESC")
          .all(req.params.id)
      : db
          .prepare(
            "SELECT * FROM pending_actions WHERE portfolio_id = ? AND status = ? ORDER BY created_at DESC, id DESC"
          )
          .all(req.params.id, status);
  res.json(rows);
});

/** Looks up a `status='pending'` Pending Action scoped to this portfolio, or null if it doesn't qualify. */
function findPendingAction(portfolioId: string, paId: string): PendingActionRow | null {
  const row = db
    .prepare("SELECT * FROM pending_actions WHERE id = ? AND portfolio_id = ?")
    .get(paId, portfolioId) as PendingActionRow | undefined;
  if (!row || row.status !== "pending") return null;
  return row;
}

/** Marks a Pending Action resolved — the one state-transition point both confirm and reject funnel through. */
function resolvePendingAction(id: number, status: "confirmed" | "rejected"): void {
  db.prepare("UPDATE pending_actions SET status = ?, resolved_at = datetime('now') WHERE id = ?").run(status, id);
}

/**
 * Guards EDIT/DELETE confirm against a target transaction that's already gone — e.g. two
 * open Pending Actions reference the same transaction_id, or it was deleted manually via
 * DELETE /:id/transactions/:txId while a Pending Action on it was still pending. The
 * `transactions(id) ON DELETE SET NULL` FK (see db.ts) nulls `pending_actions.transaction_id`
 * in that case, so the confirm UPDATE/DELETE above would silently match zero rows — without
 * this check it would still mark the action "confirmed" and write a false-success Audit Log
 * Entry. Deliberately left pending (not auto-rejected) so a human still decides its fate.
 */
function respondTargetGone(res: Response, pa: PendingActionRow): void {
  writeAuditLog({
    userId: pa.user_id,
    eventType: "error",
    summary: `confirm ${pa.operation} failed: target transaction no longer exists (pending action #${pa.id})`,
    detail: { pendingActionId: pa.id, operation: pa.operation, reason: "target transaction no longer exists" },
  });
  res.status(409).json({ error: "target transaction no longer exists" });
}

pendingActionsRouter.post("/:id/pending-actions/:paId/confirm", (req, res) => {
  const pa = findPendingAction(req.params.id, req.params.paId);
  if (!pa) return res.status(404).json({ error: "pending action not found" });
  // A Linked Portfolio's Transactions come only from its Broker (ADR-0011, eodgooch/OpenTerminal#196). Left
  // pending, like a gone target below, so the user can still reject it.
  // SET_CASH (ADR-0019, #55) sets the manual Portfolio's Cash Balance to the `cash` confirmed,
  // which the user may have changed from the one proposed. A Linked one's cash is its Broker's.
  if (pa.operation === "SET_CASH") {
    if (isLinkedPortfolio(req.params.id)) return res.status(409).json({ error: LINKED_PORTFOLIO_CASH });
    const parsed = z.object({ cash: cashBalanceSchema }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.message });
    const { cash } = parsed.data;
    db.transaction(() => {
      setCashBalance(req.params.id, cash);
      resolvePendingAction(pa.id, "confirmed");
    })();
    writeAuditLog({
      userId: pa.user_id,
      eventType: "pending_action",
      summary: `confirmed SET_CASH (pending action #${pa.id})`,
      detail: { action: "confirmed", operation: pa.operation, pendingActionId: pa.id, before: JSON.parse(pa.payload), after: { cash } },
    });
    return res.status(200).json({ cash });
  }
  if (refuseIfLinked(res, req.params.id)) return;

  // CLOSE_SPREAD (ADR-0022) records a Spread Close of the quantity, net debit and time confirmed,
  // which the user may have changed from the ones proposed. Checked again against the spread as
  // it is now, since it may have been closed since: left pending, like a gone target below.
  if (pa.operation === "CLOSE_SPREAD") {
    const parsed = spreadCloseSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.message });
    const close = parsed.data;
    const spread = openHandEnteredSpread(req.params.id, close.spread_id);
    if (!spread || close.quantity > spread.quantity) {
      return res.status(409).json({
        error: spread
          ? `only ${spread.quantity} contract(s) of that spread are open, not ${close.quantity}`
          : "that Credit Spread is no longer open; reject this pending action",
      });
    }
    const spreadCloseId = db.transaction(() => {
      const id = insertAiSpreadClose(req.params.id, close, pa.id);
      resolvePendingAction(pa.id, "confirmed");
      return id;
    })();
    writeAuditLog({
      userId: pa.user_id,
      eventType: "pending_action",
      summary: `confirmed CLOSE_SPREAD (pending action #${pa.id})`,
      detail: {
        action: "confirmed",
        operation: pa.operation,
        pendingActionId: pa.id,
        before: JSON.parse(pa.payload),
        after: { spreadCloseId, source: "ai", ...close },
      },
    });
    return res.status(201).json({ id: spreadCloseId, ...close });
  }

  if (pa.operation === "DELETE") {
    const info = db.prepare("DELETE FROM transactions WHERE id = ? AND portfolio_id = ?").run(pa.transaction_id, req.params.id);
    if (info.changes === 0) return respondTargetGone(res, pa);
    resolvePendingAction(pa.id, "confirmed");
    writeAuditLog({
      userId: pa.user_id,
      eventType: "pending_action",
      summary: `confirmed DELETE (pending action #${pa.id})`,
      detail: {
        action: "confirmed",
        operation: pa.operation,
        pendingActionId: pa.id,
        before: JSON.parse(pa.payload),
        after: { transactionId: pa.transaction_id, deleted: true },
      },
    });
    return res.status(200).json({ ok: true });
  }

  const parsed = txSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.message });
  const t = parsed.data;

  if (pa.operation === "ADD") {
    const transactionId = insertAiTransaction(req.params.id, t, pa.id);
    resolvePendingAction(pa.id, "confirmed");
    writeAuditLog({
      userId: pa.user_id,
      eventType: "pending_action",
      summary: `confirmed ADD (pending action #${pa.id})`,
      detail: {
        action: "confirmed",
        operation: pa.operation,
        pendingActionId: pa.id,
        before: JSON.parse(pa.payload),
        after: { transactionId, source: "ai" },
      },
    });
    return res.status(201).json({ id: transactionId, ...t });
  }

  // EDIT: also re-tags the edited row with source='ai' + pending_action_id so
  // the row documents that its current values came from an AI-confirmed edit,
  // same provenance contract as ADD above. A spread_id confirmed links the row to that Credit
  // Spread; none keeps the one it has, so editing a Leg's price never unlinks it from its spread.
  const editInfo = db
    .prepare(
      "UPDATE transactions SET symbol = ?, side = ?, quantity = ?, price = ?, executed_at = ?, instrument_type = ?, option_type = ?, strike = ?, expiration = ?, spread_id = COALESCE(?, spread_id), source = 'ai', pending_action_id = ? WHERE id = ? AND portfolio_id = ?"
    )
    .run(
      t.symbol,
      t.side,
      t.quantity,
      t.price,
      t.executed_at,
      t.instrument_type,
      t.option_type,
      t.strike,
      t.expiration,
      t.spread_id,
      pa.id,
      pa.transaction_id,
      req.params.id
    );
  if (editInfo.changes === 0) return respondTargetGone(res, pa);
  resolvePendingAction(pa.id, "confirmed");
  writeAuditLog({
    userId: pa.user_id,
    eventType: "pending_action",
    summary: `confirmed EDIT (pending action #${pa.id})`,
    detail: {
      action: "confirmed",
      operation: pa.operation,
      pendingActionId: pa.id,
      before: JSON.parse(pa.payload),
      after: { transactionId: pa.transaction_id, source: "ai", ...t },
    },
  });
  res.status(200).json({ id: pa.transaction_id, ...t });
});

/**
 * POST /:id/pending-actions/:paId/undo (ADR-0023): takes back a Recorded Fill, one the AI wrote
 * without review from a screenshot of the broker's fills. Its Transaction or Spread Close is
 * deleted and it is marked `undone`; 404 for anything not still `applied`.
 */
pendingActionsRouter.post("/:id/pending-actions/:paId/undo", (req, res) => {
  const pa = db.prepare("SELECT * FROM pending_actions WHERE id = ? AND portfolio_id = ?").get(req.params.paId, req.params.id) as
    | PendingActionRow
    | undefined;
  if (!pa || pa.status !== "applied") return res.status(404).json({ error: "no Recorded Fill to undo" });
  const table = pa.operation === "CLOSE_SPREAD" ? "spread_closes" : "transactions";
  const removed = db.transaction(() => {
    const info = db.prepare(`DELETE FROM ${table} WHERE pending_action_id = ? AND portfolio_id = ?`).run(pa.id, req.params.id);
    db.prepare("UPDATE pending_actions SET status = 'undone', resolved_at = datetime('now') WHERE id = ?").run(pa.id);
    return info.changes;
  })();
  writeAuditLog({
    userId: pa.user_id,
    eventType: "pending_action",
    summary: `undid recorded ${pa.operation} (pending action #${pa.id})`,
    detail: { action: "undone", operation: pa.operation, pendingActionId: pa.id, before: JSON.parse(pa.payload), removed },
  });
  res.status(200).json({ ok: true });
});

pendingActionsRouter.post("/:id/pending-actions/:paId/reject", (req, res) => {
  const pa = findPendingAction(req.params.id, req.params.paId);
  if (!pa) return res.status(404).json({ error: "pending action not found" });
  resolvePendingAction(pa.id, "rejected");
  writeAuditLog({
    userId: pa.user_id,
    eventType: "pending_action",
    summary: `rejected ${pa.operation} (pending action #${pa.id})`,
    detail: {
      action: "rejected",
      operation: pa.operation,
      pendingActionId: pa.id,
      before: JSON.parse(pa.payload),
      after: null,
    },
  });
  res.status(200).json({ ok: true });
});

/**
 * The User's Pending Actions that are no Portfolio's, mounted at /api/pending-actions: SET_SETTING,
 * a proposed change to one of their own Settings (ADR-0030, #222).
 *
 *   GET  /api/pending-actions[?status=pending|confirmed|rejected|all]  -> rows, newest first
 *   POST /api/pending-actions/:paId/confirm  { value }  -> { item, setting, from, to }
 *   POST /api/pending-actions/:paId/reject  -> { ok: true }
 *
 * A confirm is checked again against ADR-0030 with the value confirmed, which the User may have
 * edited, and saved as the Settings board saves it (server/src/setSetting.ts); one refused is
 * answered 409 with the steps to make the change on the board, and left pending.
 */
export const settingPendingActionsRouter = Router();

settingPendingActionsRouter.get("/", (req, res) => {
  const status = typeof req.query.status === "string" ? req.query.status : "pending";
  res.json(settingPendingActions(currentUser(req).id, status));
});

settingPendingActionsRouter.post("/:paId/confirm", async (req, res, next) => {
  try {
    const { status, body } = await confirmSetSetting(currentUser(req), installedPlugins(), req.params.paId, (req.body as { value?: unknown } | undefined)?.value);
    res.status(status).json(body);
  } catch (err) {
    next(err);
  }
});

settingPendingActionsRouter.post("/:paId/reject", (req, res) => {
  const { status, body } = rejectSetSetting(currentUser(req), req.params.paId);
  res.status(status).json(body);
});
