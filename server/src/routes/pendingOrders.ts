// The Pending Orders widget's routes (ADR-0011, eodgooch/OpenTerminal#202). Thin: the lifecycle lives in
// pendingOrders.ts, and every order check in the core's order path (orders.ts), which a
// confirmed Pending Order goes through with itself as the cause.
//
//   GET  /api/pending-orders?status=pending|confirmed|rejected|all  -> the User's Pending Orders, newest first (pending by default)
//   PUT  /api/pending-orders/:poId              { order }    -> the Pending Order with the user's edit
//   POST /api/pending-orders/:poId/preview      { order? }   -> its Order Preview (saving an edit first)
//   POST /api/pending-orders/:poId/confirm      { order?, acknowledgedWarnings? } -> re-previewed and placed: { environment, order, preview, pendingOrder }
//   POST /api/pending-orders/:poId/reject                     -> the rejected Pending Order
//
// There is deliberately no route that creates one: only the AI's propose_order tool does
// (llm/orderTools.ts). A refusal answers its status with { error } (and { reason } when the
// order path refused it). A confirm whose fresh Order Preview has warnings places the order only
// with `acknowledgedWarnings`, exactly those warnings, ticked by the person confirming (#26);
// refused for want of it, the answer carries the preview's `warnings`.
import { Router, type Response } from "express";
import { currentUser } from "../auth.js";
import {
  confirmPendingOrder,
  editPendingOrder,
  isUsersPendingOrder,
  listPendingOrders,
  previewPendingOrder,
  rejectPendingOrder,
  type PendingOrderRefusal,
  type PendingOrderResult,
} from "../pendingOrders.js";
import type { OrderRefusal } from "../orders.js";
import { brokerRegistry } from "../plugins/brokers.js";

export const pendingOrdersRouter = Router();

const STATUSES = ["pending", "confirmed", "rejected", "all"] as const;

function idOf(raw: string): number | null {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

const sendRefusal = (res: Response, r: OrderRefusal | PendingOrderRefusal) =>
  res.status(r.status).json({ error: r.error, ...("reason" in r ? { reason: r.reason } : {}), ...("warnings" in r && r.warnings ? { warnings: r.warnings } : {}) });

const sendResult = (res: Response, result: PendingOrderResult) =>
  result.ok ? res.json(result.pendingOrder) : sendRefusal(res, result);

const notFound = (res: Response) => res.status(404).json({ error: "pending order not found" });

// Only the current User's own Pending Orders (ADR-0021, #61): another User's is not found.
pendingOrdersRouter.param("poId", (req, res, next, poId: string) => {
  if (!isUsersPendingOrder(currentUser(req).id, poId)) return notFound(res);
  next();
});

pendingOrdersRouter.get("/", (req, res) => {
  const status = req.query.status ?? "pending";
  if (typeof status !== "string" || !(STATUSES as readonly string[]).includes(status)) {
    return res.status(400).json({ error: `status must be one of ${STATUSES.join(", ")}` });
  }
  res.json(listPendingOrders(brokerRegistry, currentUser(req).id, status as (typeof STATUSES)[number]));
});

pendingOrdersRouter.put("/:poId", (req, res) => {
  const id = idOf(req.params.poId);
  if (id === null) return notFound(res);
  sendResult(res, editPendingOrder(brokerRegistry, id, req.body?.order));
});

pendingOrdersRouter.post("/:poId/preview", async (req, res) => {
  const id = idOf(req.params.poId);
  if (id === null) return notFound(res);
  const result = await previewPendingOrder(brokerRegistry, id, { order: req.body?.order });
  if (!result.ok) return sendRefusal(res, result);
  const { clientOrderId, environment, preview, expiresAt } = result;
  res.json({ clientOrderId, environment, preview, expiresAt });
});

pendingOrdersRouter.post("/:poId/confirm", async (req, res) => {
  const id = idOf(req.params.poId);
  if (id === null) return notFound(res);
  const result = await confirmPendingOrder(brokerRegistry, id, { order: req.body?.order, acknowledgedWarnings: req.body?.acknowledgedWarnings });
  if (!result.ok) return sendRefusal(res, result);
  const { environment, order, preview, pendingOrder } = result;
  res.status(201).json({ environment, order, preview, pendingOrder });
});

pendingOrdersRouter.post("/:poId/reject", (req, res) => {
  const id = idOf(req.params.poId);
  if (id === null) return notFound(res);
  sendResult(res, rejectPendingOrder(brokerRegistry, id));
});
