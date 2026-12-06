// The open-orders widget's logic (ADR-0011, #200), kept free of React. The widget lists a Linked
// Portfolio's working orders as its Broker reports them (GET /api/portfolios/:id/orders) and
// replaces or cancels them through the server's order path (server/src/orders.ts), which does
// every safety check itself. A replacement keeps the order's Legs and type; the user changes its
// prices, its time-in-force and, for a single-Leg order, its quantity.
import type { BrokerOrder } from "@openterminal/plugin-api";
import { fmt } from "./api";
import type { OrderEnvironment } from "./linkedPortfolio";
import { environmentLabel, needsLimitPrice, needsStopPrice, ORDER_TYPE_LABELS, TIME_IN_FORCE_LABELS, type TimeInForce } from "./orderTicket";

/** How often the open orders are fetched again while the widget is on screen. */
export const OPEN_ORDERS_REFRESH_MS = 5_000;

/** Who caused an order, as the server names it (OrderCause in server/src/orders.ts). */
export type OrderCause = { kind: "user" } | { kind: "pending_order"; pendingOrderId: number } | { kind: "plugin"; pluginId: string };

/** A working order as GET /api/portfolios/:id/orders lists it. */
export type OpenOrder = BrokerOrder & { placedBy: OrderCause | null };

export type OpenOrdersResponse = { environment: OrderEnvironment; orders: OpenOrder[] };

/** A replacement for a working order, as the replace routes take it. */
export type ReplacementOrder = Pick<BrokerOrder, "legs" | "type" | "timeInForce"> & {
  limitPrice: number | null;
  stopPrice: number | null;
  priceEffect: "debit" | "credit" | null;
};

/** The replace form's fields, as typed. `quantity` is used only for a single-Leg order. */
export type ReplaceForm = { quantity: string; limitPrice: string; stopPrice: string; timeInForce: TimeInForce };

const legText = (leg: BrokerOrder["legs"][number]) =>
  leg.instrumentType === "OPTION"
    ? `${leg.side} ${leg.quantity} ${leg.symbol} ${leg.expiration} ${leg.strike}${leg.optionType === "CALL" ? "C" : "P"}`
    : `${leg.side} ${leg.quantity} ${leg.symbol}`;

/** How the widget reads an order, e.g. "SELL 10 AAPL · Stop 120.00 · GTC". */
export function describeOpenOrder(order: Pick<BrokerOrder, "legs" | "type" | "timeInForce" | "limitPrice" | "stopPrice" | "priceEffect">): string {
  const prices = [
    needsStopPrice(order.type) && order.stopPrice != null ? fmt(order.stopPrice) : null,
    needsLimitPrice(order.type) && order.limitPrice != null ? fmt(order.limitPrice) : null,
  ].filter(Boolean);
  const price = [ORDER_TYPE_LABELS[order.type], ...prices, order.priceEffect ?? null].filter(Boolean).join(" ");
  return [order.legs.map(legText).join(" / "), price, TIME_IN_FORCE_LABELS[order.timeInForce]].join(" · ");
}

/** Who placed an order, for its row in the list. */
export function placedByLabel(cause: OrderCause | null): string {
  if (!cause) return "Outside OpenTerminal";
  if (cause.kind === "user") return "You";
  if (cause.kind === "pending_order") return `Pending Order #${cause.pendingOrderId}`;
  return `Plugin ${cause.pluginId}`;
}

/** The replace form, filled in with the order as it stands. */
export function replaceFormFor(order: OpenOrder): ReplaceForm {
  return {
    quantity: order.legs.length === 1 ? String(order.legs[0].quantity) : "",
    limitPrice: order.limitPrice != null ? String(order.limitPrice) : "",
    stopPrice: order.stopPrice != null ? String(order.stopPrice) : "",
    timeInForce: order.timeInForce,
  };
}

const positive = (raw: string): number | null => {
  const n = Number(raw.trim());
  return raw.trim() !== "" && Number.isFinite(n) && n > 0 ? n : null;
};

/** The replacement the form describes for `order`, or the first thing wrong with the form. */
export function buildReplacement(order: OpenOrder, form: ReplaceForm): { order: ReplacementOrder } | { error: string } {
  let legs = order.legs;
  if (legs.length === 1) {
    const quantity = positive(form.quantity);
    if (quantity === null) return { error: "Enter a quantity more than 0." };
    if (legs[0].instrumentType === "OPTION" && !Number.isInteger(quantity)) return { error: "Options trade in whole contracts." };
    legs = [{ ...legs[0], quantity }];
  }
  let limitPrice: number | null = null;
  let stopPrice: number | null = null;
  if (needsLimitPrice(order.type)) {
    limitPrice = positive(form.limitPrice);
    if (limitPrice === null) return { error: "Enter a limit price." };
  }
  if (needsStopPrice(order.type)) {
    stopPrice = positive(form.stopPrice);
    if (stopPrice === null) return { error: "Enter a stop price." };
  }
  return { order: { legs, type: order.type, timeInForce: form.timeInForce, limitPrice, stopPrice, priceEffect: order.priceEffect ?? null } };
}

/** The question the widget asks before it cancels an order. */
export function cancelConfirmation(order: OpenOrder, environment: OrderEnvironment): string {
  return `Cancel order ${order.id} (${describeOpenOrder(order)}) in ${environmentLabel(environment)}?`;
}
