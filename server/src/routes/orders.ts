// The order ticket's (eodgooch/OpenTerminal#199) and open-orders widget's (eodgooch/OpenTerminal#200) routes (ADR-0011). Thin: every
// check lives in the core's order path (orders.ts), which these call with the user as the cause.
//
//   POST /api/portfolios/:id/orders/preview                    { order }                -> the Order Preview and its Client Order ID
//   POST /api/portfolios/:id/orders                            { clientOrderId, order, acknowledgedWarnings? } -> the order as the Broker took it
//   GET  /api/portfolios/:id/orders                                                     -> the Broker's working orders, each with placedBy
//   POST /api/portfolios/:id/orders/:orderId/replace/preview   { order }                -> the replacement's Order Preview and Client Order ID
//   POST /api/portfolios/:id/orders/:orderId/replace           { clientOrderId, order, acknowledgedWarnings? } -> the replacement as the Broker took it
//   POST /api/portfolios/:id/orders/:orderId/cancel                                     -> the order as it stands after the cancel
//
// :orderId is the Broker's id for a working order. A refused or failed order answers its
// status with { error, reason }. An order whose Order Preview has warnings is sent only with
// `acknowledgedWarnings`, exactly those warnings, which the person ticked to say they read
// (#26); refused for want of it, the answer also carries the preview's `warnings`.
import { Router, type Request, type Response } from "express";
import { brokerRegistry } from "../plugins/brokers.js";
import { onlyOwnPortfolio } from "../portfolioOwnership.js";
import { cancelOrder, listOpenOrders, placeOrder, previewOrder, replaceOrder, type OrderRefusal, type PreviewResult } from "../orders.js";

export const ordersRouter = Router();

// Only the current User's own Linked Portfolios take their orders (ADR-0021, #61).
ordersRouter.param("id", onlyOwnPortfolio);

const USER = { kind: "user" } as const;

function portfolioIdOf(raw: string): number | null {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

const sendRefusal = (res: Response, r: OrderRefusal) =>
  res.status(r.status).json({ error: r.error, reason: r.reason, ...(r.warnings ? { warnings: r.warnings } : {}) });

const sendPreview = (res: Response, result: PreviewResult) => {
  if (!result.ok) return sendRefusal(res, result);
  const { clientOrderId, environment, preview, expiresAt } = result;
  res.json({ clientOrderId, environment, preview, expiresAt });
};

/** The request's Client Order ID, or null after answering 400. */
function clientOrderIdOf(req: Request, res: Response): string | null {
  const clientOrderId = req.body?.clientOrderId;
  if (typeof clientOrderId !== "string" || clientOrderId === "") {
    res.status(400).json({ error: "clientOrderId, from the order's Order Preview, is required" });
    return null;
  }
  return clientOrderId;
}

ordersRouter.post("/:id/orders/preview", async (req, res) => {
  const portfolioId = portfolioIdOf(req.params.id);
  if (portfolioId === null) return res.status(400).json({ error: "invalid portfolio id" });
  sendPreview(res, await previewOrder(brokerRegistry, { portfolioId, order: req.body?.order, cause: USER }));
});

ordersRouter.post("/:id/orders", async (req, res) => {
  const portfolioId = portfolioIdOf(req.params.id);
  if (portfolioId === null) return res.status(400).json({ error: "invalid portfolio id" });
  const clientOrderId = clientOrderIdOf(req, res);
  if (clientOrderId === null) return;
  const result = await placeOrder(brokerRegistry, {
    portfolioId,
    clientOrderId,
    order: req.body?.order,
    cause: USER,
    acknowledgedWarnings: req.body?.acknowledgedWarnings,
  });
  if (!result.ok) return sendRefusal(res, result);
  res.status(201).json({ environment: result.environment, order: result.order });
});

ordersRouter.get("/:id/orders", async (req, res) => {
  const portfolioId = portfolioIdOf(req.params.id);
  if (portfolioId === null) return res.status(400).json({ error: "invalid portfolio id" });
  const result = await listOpenOrders(brokerRegistry, portfolioId);
  if (!result.ok) return sendRefusal(res, result);
  res.json({ environment: result.environment, orders: result.orders });
});

ordersRouter.post("/:id/orders/:orderId/replace/preview", async (req, res) => {
  const portfolioId = portfolioIdOf(req.params.id);
  if (portfolioId === null) return res.status(400).json({ error: "invalid portfolio id" });
  sendPreview(res, await previewOrder(brokerRegistry, { portfolioId, order: req.body?.order, cause: USER, replaces: req.params.orderId }));
});

ordersRouter.post("/:id/orders/:orderId/replace", async (req, res) => {
  const portfolioId = portfolioIdOf(req.params.id);
  if (portfolioId === null) return res.status(400).json({ error: "invalid portfolio id" });
  const clientOrderId = clientOrderIdOf(req, res);
  if (clientOrderId === null) return;
  const result = await replaceOrder(brokerRegistry, {
    portfolioId,
    brokerOrderId: req.params.orderId,
    clientOrderId,
    order: req.body?.order,
    cause: USER,
    acknowledgedWarnings: req.body?.acknowledgedWarnings,
  });
  if (!result.ok) return sendRefusal(res, result);
  res.json({ environment: result.environment, order: result.order });
});

ordersRouter.post("/:id/orders/:orderId/cancel", async (req, res) => {
  const portfolioId = portfolioIdOf(req.params.id);
  if (portfolioId === null) return res.status(400).json({ error: "invalid portfolio id" });
  const result = await cancelOrder(brokerRegistry, { portfolioId, brokerOrderId: req.params.orderId, cause: USER });
  if (!result.ok) return sendRefusal(res, result);
  res.json({ environment: result.environment, order: result.order });
});
