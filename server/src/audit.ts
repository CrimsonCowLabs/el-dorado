// The single write entry point for every Audit Log Entry (see CONTEXT.md):
// an append-only record of one unit of AI activity, or of one order event (eodgooch/OpenTerminal#199) -- a full chat transcript,
// a Tool Call, a Pending Action lifecycle event, or a Memory Entry write --
// plus call metadata and failures, and the order events of orders.ts (eodgooch/OpenTerminal#199). Every hook point in this codebase (the
// agentic loop and chat handler in routes/ai.ts, insertPendingAction in
// llm/transactionTools.ts, the confirm/reject handlers in
// routes/pendingActions.ts, and createMemoryEntry in llm/memoryTools.ts)
// funnels through this one function rather than issuing its own raw INSERT,
// so there is exactly one place that writes audit_log. There is deliberately
// no update/delete counterpart here -- see the audit_log_no_update/
// audit_log_no_delete triggers in db.ts, which enforce append-only at the DB
// layer, including against the user.
import { db } from "./db.js";

// "fallback" (eodgooch/OpenTerminal#85) is written when FALLBACK_LLM_PROVIDER successfully served a chat
// request after the active provider's own chat() call rate-limited (see
// llm/index.ts's chatWithFallback and routes/ai.ts's chat handler) -- distinct from
// "error" (used on every failure path, including when the fallback's OWN call fails).
// "order_preview", "order_place" and "order_fill" (eodgooch/OpenTerminal#199) are the order events of ADR-0011: an
// Order Preview, an order placed (or refused, or failed), and a fill of an order the core
// placed. Each names its cause, who asked for the order, in its detail (see orders.ts).
// "order_replace" and "order_cancel" (eodgooch/OpenTerminal#200) are a working order replaced or cancelled (or the
// attempt refused, or failed), naming its cause the same way.
// "pending_order" (eodgooch/OpenTerminal#202) is a Pending Order's lifecycle (proposed, edited, confirmed, rejected),
// with the action in its detail, like "pending_action"; the order events it causes name it as
// their cause ({ kind: "pending_order" }).
// "trade_grant" (eodgooch/OpenTerminal#203) is a Plugin's Trade Grant given or revoked on the Plugins page, with
// { pluginId, granted } in its detail; the orders a Plugin then sends name it as their cause
// ({ kind: "plugin", pluginId }).
export type AuditEventType =
  | "chat"
  | "tool_call"
  | "pending_action"
  | "memory_write"
  | "error"
  | "fallback"
  | "order_preview"
  | "order_place"
  | "order_fill"
  | "order_replace"
  | "order_cancel"
  | "pending_order"
  | "trade_grant";

export type WriteAuditLogInput = {
  /**
   * The User whose activity it records, and the only one who can read it (ADR-0021, #62): who
   * chatted or asked, or for an event under a Portfolio, that Portfolio's User (portfolioUser).
   */
  userId: number;
  eventType: AuditEventType;
  /** Short human-readable label shown in the Audit Log widget's list view without expanding a row. */
  summary: string;
  /** JSON-serializable detail blob; shape varies per event_type (documented at each write site). */
  detail: unknown;
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
};

const SUMMARY_TRUNCATE_LENGTH = 80;

/** Shared by every call site that builds a `summary` from arbitrary-length text (chat replies,
 * Memory Entry content, error messages) so the truncation length/ellipsis style can't drift. */
export function truncateSummary(s: string): string {
  return s.length > SUMMARY_TRUNCATE_LENGTH ? `${s.slice(0, SUMMARY_TRUNCATE_LENGTH)}…` : s;
}

export function writeAuditLog(input: WriteAuditLogInput): void {
  db.prepare(
    "INSERT INTO audit_log (user_id, event_type, summary, detail, model, input_tokens, output_tokens) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).run(
    input.userId,
    input.eventType,
    input.summary,
    JSON.stringify(input.detail),
    input.model ?? null,
    input.inputTokens ?? null,
    input.outputTokens ?? null
  );
}
