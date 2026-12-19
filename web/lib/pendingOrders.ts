// The Pending Orders widget's logic (ADR-0011, eodgooch/OpenTerminal#202), kept free of React. A Pending Order is an
// order the AI assistant proposed for a Linked Portfolio (GET /api/pending-orders). The user
// edits it in the order ticket's own fields (orderTicket.ts), previews it, then confirms or
// rejects it; the server re-previews a confirmed one and places it through the core order path.
import type { BrokerOrderLeg, BrokerOrderPreview } from "@crimsoncowlabs/el-dorado-plugin-api";
import type { OrderEnvironment } from "./linkedPortfolio";
import type { AnsweredOrder } from "./orderStatus";
import { CORE_ONLY, EMPTY_TICKET, type BrokerSession, type MultiLegForm, type OrderTicketForm, type OrderType, type TimeInForce } from "./orderTicket";

/** A Pending Order's order, in the server's checked form. */
export type PendingOrderOrder = {
  legs: BrokerOrderLeg[];
  type: OrderType;
  timeInForce: TimeInForce;
  limitPrice: number | null;
  stopPrice: number | null;
  priceEffect: "debit" | "credit" | null;
  /** The Market Sessions it works in (ADR-0013); left out, `core` only. */
  sessions?: BrokerSession[];
};

/** A Pending Order as GET /api/pending-orders lists it. */
export type PendingOrder = {
  id: number;
  portfolioId: number;
  portfolioName: string;
  status: "pending" | "confirmed" | "rejected";
  order: PendingOrderOrder;
  rationale: string | null;
  environment: OrderEnvironment | null;
  brokerId: string | null;
  brokerAvailable: boolean;
  clientOrderId: string | null;
  brokerOrderId: string | null;
  createdAt: string;
};

/** What POST /api/pending-orders/:id/confirm answers. */
export type ConfirmedPendingOrder = {
  environment: OrderEnvironment;
  order: AnsweredOrder;
  preview: BrokerOrderPreview | null;
  pendingOrder: PendingOrder;
};

export const PENDING_ORDERS_QUERY_KEY = ["pending-orders"] as const;

/** How often the list is fetched again, so a newly proposed order shows up without a reload. */
export const PENDING_ORDERS_REFRESH_MS = 5_000;

const str = (n: number | null | undefined) => (n == null ? "" : String(n));

/**
 * The order ticket's fields filled in with `order`: the single-leg ticket for one Leg, the
 * multi-leg ticket for option Legs on one underlying at a net limit price. Null for an order the
 * ticket can't show without changing it (a Leg's position effect, Legs on more than one
 * underlying, …), which the user can still preview and confirm as proposed, or reject.
 */
export function editFormFor(order: PendingOrderOrder): { mode: "single"; form: OrderTicketForm } | { mode: "multi"; form: MultiLegForm } | null {
  if (order.legs.some((l) => l.positionEffect != null)) return null;
  if (order.legs.length === 1) {
    if (order.priceEffect != null) return null;
    const [leg] = order.legs;
    return {
      mode: "single",
      form: {
        ...EMPTY_TICKET,
        instrumentType: leg.instrumentType,
        symbol: leg.symbol,
        side: leg.side,
        quantity: String(leg.quantity),
        type: order.type,
        timeInForce: order.timeInForce,
        limitPrice: str(order.limitPrice),
        stopPrice: str(order.stopPrice),
        sessions: order.sessions ?? CORE_ONLY,
        ...(leg.instrumentType === "OPTION" ? { optionType: leg.optionType ?? "CALL", strike: str(leg.strike), expiration: leg.expiration ?? "" } : {}),
      },
    };
  }
  const symbol = order.legs[0]?.symbol;
  const sameUnderlying = order.legs.every((l) => l.instrumentType === "OPTION" && l.symbol === symbol);
  if (!sameUnderlying || order.type !== "limit" || order.priceEffect == null) return null;
  return {
    mode: "multi",
    form: {
      symbol,
      legs: order.legs.map((l) => ({ side: l.side, optionType: l.optionType ?? "PUT", strike: str(l.strike), expiration: l.expiration ?? "", quantity: String(l.quantity) })),
      limitPrice: str(order.limitPrice),
      priceEffect: order.priceEffect,
      timeInForce: order.timeInForce,
    },
  };
}

/** Where a Pending Order came from, always shown beside it. */
export function pendingOrderOrigin(po: Pick<PendingOrder, "id" | "rationale">): string {
  return `Proposed by the AI assistant (Pending Order #${po.id})${po.rationale ? `: ${po.rationale}` : ""}`;
}
