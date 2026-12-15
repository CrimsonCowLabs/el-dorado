// Pending Orders (ADR-0011, eodgooch/OpenTerminal#202): an order the AI assistant proposes for a Linked Portfolio,
// held for the user to edit, preview, confirm or reject, the way a Pending Action is (ADR-0002).
// Not a Pending Action: it never writes the ledger. Nothing reaches a Broker until the user
// confirms it, and then it goes through the core order path (orders.ts) like a ticket order,
// with the Pending Order as its cause: the Trading Switch, the Broker being available, its
// limits, a fresh Order Preview (confirming always previews again) and the Client Order ID.
//
// The AI's propose_order tool (llm/orderTools.ts) reaches only proposePendingOrder, which
// checks the order against the Broker's limits but sends nothing to the Broker.
//
// A confirm whose send the Broker didn't confirm may still have placed the order, so the
// Pending Order keeps that send's Client Order ID: confirming again sends the same order under
// it (which can't make a second order), and it can't be edited into a different order meanwhile.
//
// Every lifecycle step (proposed, edited, confirmed, rejected) is a `pending_order` Audit Log
// Entry; the order events it causes are orders.ts's own, naming it as their cause.
import type { BrokerOrder, BrokerOrderPreview, OrderEnvironment } from "@crimsoncowlabs/el-dorado-plugin-api";
import { truncateSummary, writeAuditLog } from "./audit.js";
import { db } from "./db.js";
import { PORTFOLIO_USER_SQL, portfolioUser } from "./portfolioOwnership.js";
import { allPortfolioLinks, getPortfolioLink, isBrokerAvailable } from "./linkedPortfolios.js";
import {
  checkOrder,
  describeOrder,
  placeOrder,
  previewOrder,
  sentOrder,
  unsentFreshPreview,
  type OrderCause,
  type OrderDraft,
  type OrderOptions,
  type OrderRefusal,
  type PreviewResult,
} from "./orders.js";
import type { BrokerRegistry } from "./plugins/brokers.js";

export type PendingOrderStatus = "pending" | "confirmed" | "rejected";

/** A Pending Order as the API lists it, with its Linked Portfolio's Order Environment. */
export interface PendingOrder {
  id: number;
  portfolioId: number;
  portfolioName: string;
  status: PendingOrderStatus;
  /** The order as last proposed or edited, in the core's checked form. */
  order: OrderDraft;
  /** Why the AI assistant proposed it, in its own words. */
  rationale: string | null;
  /** Its Linked Portfolio's Order Environment, or null once the Portfolio was unlinked. */
  environment: OrderEnvironment | null;
  brokerId: string | null;
  brokerAvailable: boolean;
  /** The Client Order ID it was sent under, once a confirm sent it. */
  clientOrderId: string | null;
  /** The Broker's id for the order, once placed. */
  brokerOrderId: string | null;
  createdAt: string;
  updatedAt: string | null;
  resolvedAt: string | null;
}

/** Why a Pending Order step was refused, with the HTTP status the routes answer. */
export type PendingOrderRefusal = { ok: false; status: 400 | 404 | 409; error: string };

export type PendingOrderResult = { ok: true; pendingOrder: PendingOrder } | PendingOrderRefusal;

export type ConfirmResult =
  | { ok: true; pendingOrder: PendingOrder; environment: OrderEnvironment; order: BrokerOrder; preview: BrokerOrderPreview | null }
  | OrderRefusal
  | PendingOrderRefusal;

type Row = {
  id: number;
  portfolio_id: number;
  status: PendingOrderStatus;
  request: string;
  rationale: string | null;
  client_order_id: string | null;
  broker_order_id: string | null;
  created_at: string;
  updated_at: string | null;
  resolved_at: string | null;
  portfolio_name: string;
};

const SELECT = "SELECT po.*, p.name AS portfolio_name FROM pending_orders po JOIN portfolios p ON p.id = po.portfolio_id";

function toPendingOrder(registry: BrokerRegistry, row: Row): PendingOrder {
  const link = getPortfolioLink(row.portfolio_id);
  return {
    id: row.id,
    portfolioId: row.portfolio_id,
    portfolioName: row.portfolio_name,
    status: row.status,
    order: JSON.parse(row.request) as OrderDraft,
    rationale: row.rationale,
    environment: link?.environment ?? null,
    brokerId: link?.brokerId ?? null,
    brokerAvailable: isBrokerAvailable(registry, row.portfolio_id),
    clientOrderId: row.client_order_id,
    brokerOrderId: row.broker_order_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    resolvedAt: row.resolved_at,
  };
}

const rowOf = (id: number) => db.prepare(`${SELECT} WHERE po.id = ?`).get(id) as Row | undefined;

export function getPendingOrder(registry: BrokerRegistry, id: number): PendingOrder | null {
  const row = rowOf(id);
  return row ? toPendingOrder(registry, row) : null;
}

/** Whether the Pending Order is one of the User's (ADR-0021, #61). */
export function isUsersPendingOrder(userId: number, id: number | string): boolean {
  return db.prepare("SELECT 1 FROM pending_orders WHERE id = ? AND user_id = ?").get(id, userId) !== undefined;
}

/**
 * The User's Pending Orders across every one of their Portfolios (ADR-0021, #61), newest first:
 * only those still pending unless `status` says otherwise.
 */
export function listPendingOrders(registry: BrokerRegistry, userId: number, status: PendingOrderStatus | "all" = "pending"): PendingOrder[] {
  const rows = (
    status === "all"
      ? db.prepare(`${SELECT} WHERE po.user_id = ? ORDER BY po.id DESC`).all(userId)
      : db.prepare(`${SELECT} WHERE po.user_id = ? AND po.status = ? ORDER BY po.id DESC`).all(userId, status)
  ) as Row[];
  return rows.map((row) => toPendingOrder(registry, row));
}

const refuse = (status: PendingOrderRefusal["status"], error: string): PendingOrderRefusal => ({ ok: false, status, error });

function audit(action: "proposed" | "edited" | "confirmed" | "rejected", po: PendingOrder, extra: Record<string, unknown> = {}): void {
  writeAuditLog({
    userId: portfolioUser(po.portfolioId),
    eventType: "pending_order",
    summary: truncateSummary(`${action} pending order #${po.id}: ${describeOrder(po.order)}${po.environment ? ` (${po.environment})` : ""}`),
    detail: {
      action,
      pendingOrderId: po.id,
      portfolioId: po.portfolioId,
      brokerId: po.brokerId,
      environment: po.environment,
      ...extra,
    },
  });
}

/**
 * The User's Linked Portfolio named by id or by name (case ignored), or why there is none to propose
 * against. Another User's Portfolio is never found, nor listed (ADR-0021, #62).
 */
function findLinkedPortfolio(userId: number, portfolio: unknown): { id: number } | PendingOrderRefusal {
  const links = allPortfolioLinks();
  const all = db.prepare("SELECT id, name FROM portfolios WHERE user_id = ? ORDER BY id").all(userId) as Array<{ id: number; name: string }>;
  const linkedNames = all.filter((p) => links.has(p.id)).map((p) => `"${p.name}" (id ${p.id})`);
  const choices = linkedNames.length ? `Linked Portfolios: ${linkedNames.join(", ")}` : "There is no Linked Portfolio: the user links a Broker account in the Portfolio widget first";
  const byId = typeof portfolio === "number" || (typeof portfolio === "string" && /^\d+$/.test(portfolio.trim())) ? Number(portfolio) : null;
  let matches: Array<{ id: number; name: string }> = [];
  if (byId !== null) matches = all.filter((p) => p.id === byId);
  else if (typeof portfolio === "string") {
    const name = portfolio.trim();
    // Names are unique as stored; ignoring case could still match two, which is no explicit target.
    const exact = all.filter((p) => p.name === name);
    matches = exact.length ? exact : all.filter((p) => p.name.toLowerCase() === name.toLowerCase());
  }
  if (matches.length > 1) return refuse(409, `${JSON.stringify(portfolio)} names more than one Portfolio: give its exact name or id. ${choices}.`);
  const [found] = matches;
  if (!found) return refuse(404, `no Portfolio ${JSON.stringify(portfolio)}. ${choices}.`);
  if (!links.has(found.id)) {
    return refuse(409, `"${found.name}" is a manual Portfolio: a Pending Order goes to a Broker, so it targets a Linked Portfolio. ${choices}.`);
  }
  return { id: found.id };
}

/** `raw` checked against the Linked Portfolio's Broker's limits, while that Broker is available. */
function checkFor(registry: BrokerRegistry, portfolioId: number, raw: unknown): { ok: true; order: OrderDraft } | PendingOrderRefusal {
  const link = getPortfolioLink(portfolioId);
  const broker = link && isBrokerAvailable(registry, portfolioId) ? registry.get(link.brokerId) : undefined;
  if (!link || !broker) return refuse(409, `the Broker${link ? ` "${link.brokerId}"` : ""} is unavailable, so this Linked Portfolio takes no orders`);
  const checked = checkOrder(raw, broker.limits);
  return checked.ok ? checked : refuse(400, checked.error);
}

/**
 * Holds an order the AI assistant proposes for one of the User's Linked Portfolios (by id or name)
 * for their review. Checks it against the Broker's limits, so the user isn't shown an order the Broker
 * can't carry, but sends nothing to the Broker. Refuses a manual Portfolio.
 */
export function proposePendingOrder(
  registry: BrokerRegistry,
  { userId, portfolio, order: raw, rationale }: { userId: number; portfolio: unknown; order: unknown; rationale?: unknown }
): PendingOrderResult {
  const target = findLinkedPortfolio(userId, portfolio);
  if (!("id" in target)) return target;
  const checked = checkFor(registry, target.id, raw);
  if (!checked.ok) return checked;
  const note = typeof rationale === "string" && rationale.trim() ? rationale.trim() : null;
  const info = db
    .prepare(`INSERT INTO pending_orders (portfolio_id, user_id, request, rationale) VALUES (?, ${PORTFOLIO_USER_SQL}, ?, ?)`)
    .run(target.id, target.id, JSON.stringify(checked.order), note);
  const po = getPendingOrder(registry, Number(info.lastInsertRowid)) as PendingOrder;
  audit("proposed", po, { order: po.order, rationale: note });
  return { ok: true, pendingOrder: po };
}

/** Pending Orders a confirm is under way for: they can't be confirmed again, edited or rejected until it ends. */
const confirming = new Set<number>();

/**
 * The Client Order ID of the fresh Order Preview a confirm was refused on for its warnings (#26),
 * by Pending Order. The next confirm sends that preview, if still fresh, rather than previewing
 * again, so the acknowledgement it carries is of the warnings the person was shown: a Broker
 * whose warnings change with every preview (live amounts) could otherwise never be confirmed.
 * Dropped by an edit, a preview or a reject; kept in memory only, so a restart just previews afresh.
 */
const warnedPreviews = new Map<number, string>();

/** The Pending Order `id` while it is still pending and no confirm is under way for it, or why not. */
function stillPending(registry: BrokerRegistry, id: number): PendingOrderResult {
  if (confirming.has(id)) return refuse(409, "this Pending Order is being confirmed");
  const po = getPendingOrder(registry, id);
  if (!po) return refuse(404, "pending order not found");
  if (po.status !== "pending") return refuse(409, `this Pending Order was already ${po.status}`);
  return { ok: true, pendingOrder: po };
}

/** Saves `raw` as the Pending Order's order when it differs from the one held, audited as an edit. */
function applyEdit(registry: BrokerRegistry, po: PendingOrder, raw: unknown): PendingOrderResult {
  const checked = checkFor(registry, po.portfolioId, raw);
  if (!checked.ok) return checked;
  if (JSON.stringify(checked.order) === JSON.stringify(po.order)) return { ok: true, pendingOrder: po };
  if (po.clientOrderId !== null) {
    return refuse(
      409,
      "this Pending Order was sent and its Broker didn't confirm it, so it may have been placed: confirm it again to resend it unchanged, or reject it"
    );
  }
  db.prepare("UPDATE pending_orders SET request = ?, updated_at = datetime('now') WHERE id = ?").run(JSON.stringify(checked.order), po.id);
  warnedPreviews.delete(po.id);
  const edited = getPendingOrder(registry, po.id) as PendingOrder;
  audit("edited", edited, { before: po.order, after: edited.order });
  return { ok: true, pendingOrder: edited };
}

/** The Pending Order `id` while still pending, with `order` saved first when given as an edit. */
function pendingWithEdit(registry: BrokerRegistry, id: number, order: unknown): PendingOrderResult {
  const found = stillPending(registry, id);
  return found.ok && order !== undefined ? applyEdit(registry, found.pendingOrder, order) : found;
}

/** Replaces a pending Pending Order's order with the user's edit, checked against the Broker's limits. */
export function editPendingOrder(registry: BrokerRegistry, id: number, raw: unknown): PendingOrderResult {
  return pendingWithEdit(registry, id, raw);
}

const causeOf = (po: PendingOrder): OrderCause => ({ kind: "pending_order", pendingOrderId: po.id });

/**
 * The Broker's Order Preview of a Pending Order, for the user to review before confirming,
 * saving `order` first when given as an edit. Caused by the Pending Order; it places nothing.
 */
export async function previewPendingOrder(
  registry: BrokerRegistry,
  id: number,
  { order }: { order?: unknown },
  options: OrderOptions = {}
): Promise<PreviewResult | PendingOrderRefusal> {
  const found = pendingWithEdit(registry, id, order);
  if (!found.ok) return found;
  const po = found.pendingOrder;
  warnedPreviews.delete(po.id);
  return previewOrder(registry, { portfolioId: po.portfolioId, order: po.order, cause: causeOf(po) }, options);
}

function markConfirmed(registry: BrokerRegistry, id: number, clientOrderId: string, brokerOrderId: string, brokerStatus: string | null): PendingOrder {
  db.prepare("UPDATE pending_orders SET status = 'confirmed', broker_order_id = ?, resolved_at = datetime('now') WHERE id = ?").run(brokerOrderId, id);
  const confirmed = getPendingOrder(registry, id) as PendingOrder;
  audit("confirmed", confirmed, { order: confirmed.order, clientOrderId, brokerOrderId, brokerStatus });
  return confirmed;
}

/**
 * Confirms a Pending Order, saving `order` first when given as an edit: previews it afresh and
 * places it through the core order path, caused by the Pending Order. A send the Broker didn't
 * confirm is kept under its Client Order ID and resent unchanged by the next confirm, until the
 * core's resend window ends; after that the next confirm previews it afresh, so the user is told
 * to check the open orders first. It stays pending whenever it wasn't placed.
 *
 * When the fresh preview has warnings, it is placed only if `acknowledgedWarnings`, the person
 * confirming's acknowledgement, names exactly them (#26); otherwise the refusal carries them to
 * show, and the next confirm sends that same preview while it is fresh (see warnedPreviews). The AI assistant, which only proposes, can't
 * acknowledge anything, so it can never send an order past its warnings, just as a Plugin can't.
 */
export async function confirmPendingOrder(
  registry: BrokerRegistry,
  id: number,
  { order, acknowledgedWarnings }: { order?: unknown; acknowledgedWarnings?: unknown },
  options: OrderOptions = {}
): Promise<ConfirmResult> {
  const found = pendingWithEdit(registry, id, order);
  if (!found.ok) return found;
  confirming.add(id);
  try {
    const po = found.pendingOrder;
    const cause = causeOf(po);

    let clientOrderId = po.clientOrderId;
    let preview: BrokerOrderPreview | null = null;
    const warned = warnedPreviews.get(po.id);
    warnedPreviews.delete(po.id);
    const warnedPreview = clientOrderId === null && warned ? unsentFreshPreview(warned, (options.now ?? (() => new Date()))()) : null;
    if (warned && warnedPreview) {
      clientOrderId = warned;
      preview = warnedPreview;
    } else if (clientOrderId === null) {
      const previewed = await previewOrder(registry, { portfolioId: po.portfolioId, order: po.order, cause }, options);
      if (!previewed.ok) return previewed;
      clientOrderId = previewed.clientOrderId;
      preview = previewed.preview;
      db.prepare("UPDATE pending_orders SET client_order_id = ? WHERE id = ?").run(clientOrderId, po.id);
    }

    const placed = await placeOrder(registry, { portfolioId: po.portfolioId, clientOrderId, order: po.order, cause, acknowledgedWarnings }, options);
    if (placed.ok) {
      const confirmed = markConfirmed(registry, po.id, clientOrderId, placed.order.id, placed.order.status);
      return { ok: true, pendingOrder: confirmed, environment: placed.environment, order: placed.order, preview };
    }
    const sent = sentOrder(clientOrderId);
    // The Broker took it after all (an answer recorded since): it is placed, so no longer pending.
    if (placed.reason === "already_placed" && sent?.brokerOrderId) {
      markConfirmed(registry, po.id, clientOrderId, sent.brokerOrderId, sent.status);
      return placed;
    }
    // An order never sent can be previewed afresh by the next confirm; one that was sent keeps its
    // id, until it is too old to send again under it.
    if (!sent?.sentAt || placed.reason === "resend_expired") {
      db.prepare("UPDATE pending_orders SET client_order_id = NULL WHERE id = ?").run(po.id);
    }
    if (placed.reason === "preview_warnings") warnedPreviews.set(po.id, clientOrderId);
    if (placed.reason === "resend_expired") {
      return {
        ...placed,
        error:
          "this Pending Order was sent over an hour ago and its Broker never confirmed it. Check the open orders: if it is there, reject this " +
          "Pending Order; if not, confirm it again to preview and place it afresh.",
      };
    }
    return placed;
  } finally {
    confirming.delete(id);
  }
}

/** Rejects a Pending Order: nothing reaches the Broker. Works while the Broker is unavailable. */
export function rejectPendingOrder(registry: BrokerRegistry, id: number): PendingOrderResult {
  const found = stillPending(registry, id);
  if (!found.ok) return found;
  warnedPreviews.delete(id);
  db.prepare("UPDATE pending_orders SET status = 'rejected', resolved_at = datetime('now') WHERE id = ?").run(id);
  const rejected = getPendingOrder(registry, id) as PendingOrder;
  audit("rejected", rejected, { order: rejected.order, clientOrderId: rejected.clientOrderId });
  return { ok: true, pendingOrder: rejected };
}
