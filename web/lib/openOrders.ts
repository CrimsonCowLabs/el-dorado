// The open-orders widget's logic (ADR-0011, eodgooch/OpenTerminal#200), kept free of React. The widget lists a Linked
// Portfolio's working orders as its Broker reports them (GET /api/portfolios/:id/orders) and
// replaces or cancels them through the server's order path (server/src/orders.ts), which does
// every safety check itself. A replacement keeps the order's Legs, type and Market Sessions; the
// user changes its prices, its time-in-force and, for a single-Leg order, its quantity.
import type { BrokerLimits, BrokerOrder, BrokerSession } from "@crimsoncowlabs/el-dorado-plugin-api";
import { apiGet, fmt } from "./api";
import type { OrderEnvironment } from "./linkedPortfolio";
import {
  beyondCore,
  environmentLabel,
  needsLimitPrice,
  needsStopPrice,
  isDeclaredSessions,
  ORDER_TYPE_LABELS,
  sessionsLabel,
  TIME_IN_FORCE_LABELS,
  type TimeInForce,
  offeredChoices,
} from "./orderTicket";

/** How often the open orders are fetched again while the widget is on screen. */
export const OPEN_ORDERS_REFRESH_MS = 5_000;

/** Who caused an order, as the server names it (OrderCause in server/src/orders.ts). */
export type OrderCause = { kind: "user" } | { kind: "pending_order"; pendingOrderId: number } | { kind: "plugin"; pluginId: string };

/** A working order as GET /api/portfolios/:id/orders lists it. */
export type OpenOrder = BrokerOrder & { placedBy: OrderCause | null };

export type OpenOrdersResponse = { environment: OrderEnvironment; orders: OpenOrder[] };

/**
 * The query of a Linked Portfolio's working orders, refetched every few seconds: the Open Orders
 * widget and a chart's order lines (#214) both read it, so they share one cache and one fetch.
 */
export function openOrdersQuery(portfolioId: number | undefined, enabled: boolean) {
  return {
    queryKey: ["open-orders", portfolioId] as const,
    queryFn: () => apiGet<OpenOrdersResponse>(`/api/portfolios/${portfolioId}/orders`),
    enabled: enabled && portfolioId !== undefined,
    refetchInterval: OPEN_ORDERS_REFRESH_MS,
  };
}

/** A replacement for a working order, as the replace routes take it. */
export type ReplacementOrder = Pick<BrokerOrder, "legs" | "type" | "timeInForce" | "sessions"> & {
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

/**
 * How the widget reads an order, e.g. "SELL 10 AAPL · Stop 120.00 · GTC", naming its Market
 * Sessions when they go beyond `core` (ADR-0013), e.g. "… · Day · Early + core + late".
 */
export function describeOpenOrder(order: Pick<BrokerOrder, "legs" | "type" | "timeInForce" | "limitPrice" | "stopPrice" | "priceEffect" | "sessions">): string {
  const prices = [
    needsStopPrice(order.type) && order.stopPrice != null ? fmt(order.stopPrice) : null,
    needsLimitPrice(order.type) && order.limitPrice != null ? fmt(order.limitPrice) : null,
  ].filter(Boolean);
  const price = [ORDER_TYPE_LABELS[order.type], ...prices, order.priceEffect ?? null].filter(Boolean).join(" ");
  const sessions = beyondCore(order.sessions) ? sessionsLabel(order.sessions) : null;
  return [order.legs.map(legText).join(" / "), price, TIME_IN_FORCE_LABELS[order.timeInForce], sessions].filter(Boolean).join(" · ");
}

/**
 * Why REPLACE isn't offered for `order`, or null when it is. A replacement keeps the order's
 * Market Sessions, so one working in sessions its Broker didn't declare it takes (`declared`, as
 * offeredChoices gives it) would only be refused by the core (`outside_limits`): e.g. a
 * tastytrade `Ext` order placed in tastytrade's own platform (#36).
 */
export function replaceBlockedBySessions(order: Pick<BrokerOrder, "sessions">, declared: ReadonlyArray<readonly BrokerSession[]>): string | null {
  if (!beyondCore(order.sessions) || isDeclaredSessions(order.sessions, declared)) return null;
  return `This Broker doesn't take orders in ${sessionsLabel(order.sessions)}; change it at the Broker instead.`;
}

/**
 * Why REPLACE isn't offered for `order` whatever its sessions, or null when it may be (Plugin API
 * 2.11.0, #130): its Broker can't replace orders, or it still waits for the user's approval.
 */
export function replaceBlocked(order: Pick<BrokerOrder, "status">, limits: BrokerLimits | undefined): string | null {
  if (limits?.replace === false) return "This Broker can't replace an order: cancel it, then place a new one.";
  return order.status === "awaiting_approval" ? "This order waits for your approval: cancel it, then place a new one." : null;
}

/** Why REPLACE isn't offered for `order` at a Broker with `limits`, for any reason above, or null when it is. */
export function replaceRefusal(order: Pick<BrokerOrder, "status" | "sessions">, limits: BrokerLimits | undefined): string | null {
  return replaceBlocked(order, limits) ?? replaceBlockedBySessions(order, offeredChoices(limits).sessions);
}

/** Who placed an order, for its row in the list. */
export function placedByLabel(cause: OrderCause | null): string {
  if (!cause) return "Outside El Dorado";
  if (cause.kind === "user") return "You";
  if (cause.kind === "pending_order") return `Pending Order #${cause.pendingOrderId}`;
  return `Plugin ${cause.pluginId}`;
}

/**
 * `value` when the Broker declared it (`declared`, as offeredChoices gives it), or else the first
 * value it declared, since the core refuses any other.
 */
export function declaredTimeInForce(value: TimeInForce, declared: readonly TimeInForce[]): TimeInForce {
  return declared.includes(value) || declared.length === 0 ? value : declared[0];
}

/** The replace form, filled in with the order as it stands, on a time-in-force the Broker declared. */
export function replaceFormFor(order: OpenOrder, timeInForce: readonly TimeInForce[]): ReplaceForm {
  return {
    quantity: order.legs.length === 1 ? String(order.legs[0].quantity) : "",
    limitPrice: order.limitPrice != null ? String(order.limitPrice) : "",
    stopPrice: order.stopPrice != null ? String(order.stopPrice) : "",
    timeInForce: declaredTimeInForce(order.timeInForce, timeInForce),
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
  // The replacement works in the same Market Sessions as the order (ADR-0013).
  const sessions = beyondCore(order.sessions) ? { sessions: [...order.sessions] } : {};
  return { order: { legs, type: order.type, timeInForce: form.timeInForce, limitPrice, stopPrice, priceEffect: order.priceEffect ?? null, ...sessions } };
}

/** The question the widget asks before it cancels an order. */
export function cancelConfirmation(order: OpenOrder, environment: OrderEnvironment): string {
  return `Cancel order ${order.id} (${describeOpenOrder(order)}) in ${environmentLabel(environment)}?`;
}
