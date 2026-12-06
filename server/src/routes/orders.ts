// The order ticket's routes (ADR-0011, #199). Thin: every check lives in the core's order path
// (orders.ts), which these call with the user as the cause.
//
//   POST /api/portfolios/:id/orders/preview  { order }                -> the Order Preview and its Client Order ID
//   POST /api/portfolios/:id/orders          { clientOrderId, order } -> the order as the Broker took it
//
// A refused or failed order answers its status with { error, reason }.
import { Router, type Response } from "express";
import { brokerRegistry } from "../plugins/brokers.js";
import { placeOrder, previewOrder, type OrderRefusal } from "../orders.js";

export const ordersRouter = Router();

const USER = { kind: "user" } as const;

function portfolioIdOf(raw: string): number | null {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

const sendRefusal = (res: Response, r: OrderRefusal) => res.status(r.status).json({ error: r.error, reason: r.reason });

ordersRouter.post("/:id/orders/preview", async (req, res) => {
  const portfolioId = portfolioIdOf(req.params.id);
  if (portfolioId === null) return res.status(400).json({ error: "invalid portfolio id" });
  const result = await previewOrder(brokerRegistry, { portfolioId, order: req.body?.order, cause: USER });
  if (!result.ok) return sendRefusal(res, result);
  const { clientOrderId, environment, preview, expiresAt } = result;
  res.json({ clientOrderId, environment, preview, expiresAt });
});

ordersRouter.post("/:id/orders", async (req, res) => {
  const portfolioId = portfolioIdOf(req.params.id);
  if (portfolioId === null) return res.status(400).json({ error: "invalid portfolio id" });
  const clientOrderId = req.body?.clientOrderId;
  if (typeof clientOrderId !== "string" || clientOrderId === "") {
    return res.status(400).json({ error: "clientOrderId, from the order's Order Preview, is required" });
  }
  const result = await placeOrder(brokerRegistry, { portfolioId, clientOrderId, order: req.body?.order, cause: USER });
  if (!result.ok) return sendRefusal(res, result);
  res.status(201).json({ environment: result.environment, order: result.order });
});
