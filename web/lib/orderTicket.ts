// The order ticket's form logic (ADR-0011, #199), kept free of React. The ticket places a
// single-leg equity or option order, or a multi-leg option order at a net debit or credit
// (#201), against one Linked Portfolio, through the server's order path
// (server/src/orders.ts), which does every safety check itself; what's here only shapes
// the order, offers what the Broker declared it can carry, and keeps Place disabled until the
// order on screen is the one last previewed and that preview is still fresh.
import type { OrderEnvironment, Portfolio, PortfolioLink } from "./linkedPortfolio";
import type { SettingView } from "./settingsForm";

import { BROKER_MAX_LEGS, type BrokerInstrumentType, type BrokerLimits, type BrokerOrderType, type BrokerTimeInForce } from "@openterminal/plugin-api";

export type OrderType = BrokerOrderType;
export type TimeInForce = BrokerTimeInForce;
export type InstrumentType = BrokerInstrumentType;
/** What a Broker declared it can carry, as GET /api/brokers lists it. */
export type { BrokerLimits };

export const ORDER_TYPE_LABELS: Record<OrderType, string> = { market: "Market", limit: "Limit", stop: "Stop", stop_limit: "Stop limit" };
export const TIME_IN_FORCE_LABELS: Record<TimeInForce, string> = { day: "Day", gtc: "GTC" };

/** The ticket's fields, as typed. */
export type OrderTicketForm = {
  instrumentType: InstrumentType;
  symbol: string;
  side: "BUY" | "SELL";
  quantity: string;
  type: OrderType;
  timeInForce: TimeInForce;
  limitPrice: string;
  stopPrice: string;
  optionType: "CALL" | "PUT";
  strike: string;
  expiration: string;
};

export const EMPTY_TICKET: OrderTicketForm = {
  instrumentType: "EQUITY",
  symbol: "",
  side: "BUY",
  quantity: "",
  type: "limit",
  timeInForce: "day",
  limitPrice: "",
  stopPrice: "",
  optionType: "CALL",
  strike: "",
  expiration: "",
};

/** One Leg, as POST /api/portfolios/:id/orders/preview takes it. */
export type OrderLeg = {
  instrumentType: InstrumentType;
  symbol: string;
  side: "BUY" | "SELL";
  quantity: number;
  optionType?: "CALL" | "PUT";
  strike?: number;
  expiration?: string;
};

/**
 * An order, as the order routes take it: one Leg, or 2 to the Broker's maxLegs option Legs at
 * one net limit price with its `priceEffect`, a debit or a credit (#201).
 */
export type TicketOrder = {
  legs: OrderLeg[];
  type: OrderType;
  timeInForce: TimeInForce;
  limitPrice: number | null;
  stopPrice: number | null;
  priceEffect?: "debit" | "credit";
};

/** The server's Order Preview of an order, with the Client Order ID it will be placed under. */
export type OrderPreviewResponse = {
  clientOrderId: string;
  environment: OrderEnvironment;
  preview: { buyingPowerEffect: number | null; fees: number | null; warnings: string[] };
  expiresAt: string;
};

const positive = (raw: string): number | null => {
  const n = Number(raw.trim());
  return raw.trim() !== "" && Number.isFinite(n) && n > 0 ? n : null;
};

export const needsLimitPrice = (type: OrderType) => type === "limit" || type === "stop_limit";
export const needsStopPrice = (type: OrderType) => type === "stop" || type === "stop_limit";

/** The order the ticket's fields describe, or the first thing wrong with them. */
export function buildOrder(form: OrderTicketForm): { order: TicketOrder } | { error: string } {
  const symbol = form.symbol.trim().toUpperCase();
  if (!symbol) return { error: "Enter a symbol." };
  const quantity = positive(form.quantity);
  if (quantity === null) return { error: "Enter a quantity more than 0." };
  const leg: OrderLeg = { instrumentType: form.instrumentType, symbol, side: form.side, quantity };
  if (form.instrumentType === "OPTION") {
    if (!Number.isInteger(quantity)) return { error: "Options trade in whole contracts." };
    const strike = positive(form.strike);
    if (strike === null) return { error: "Enter the option's strike." };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(form.expiration)) return { error: "Enter the option's expiration (YYYY-MM-DD)." };
    Object.assign(leg, { optionType: form.optionType, strike, expiration: form.expiration });
  }
  let limitPrice: number | null = null;
  let stopPrice: number | null = null;
  if (needsLimitPrice(form.type)) {
    limitPrice = positive(form.limitPrice);
    if (limitPrice === null) return { error: "Enter a limit price." };
  }
  if (needsStopPrice(form.type)) {
    stopPrice = positive(form.stopPrice);
    if (stopPrice === null) return { error: "Enter a stop price." };
  }
  return { order: { legs: [leg], type: form.type, timeInForce: form.timeInForce, limitPrice, stopPrice } };
}

/** One Leg of the multi-leg ticket (#201), as typed: an option on the ticket's underlying. */
export type LegForm = { side: "BUY" | "SELL"; optionType: "CALL" | "PUT"; strike: string; expiration: string; quantity: string };

/**
 * The multi-leg ticket's fields (#201): Legs on one underlying, at one net limit price that is a
 * debit or a credit. A multi-leg order is always a limit order.
 */
export type MultiLegForm = { symbol: string; legs: LegForm[]; limitPrice: string; priceEffect: "debit" | "credit"; timeInForce: TimeInForce };

export const EMPTY_LEG: LegForm = { side: "BUY", optionType: "PUT", strike: "", expiration: "", quantity: "1" };

/** Starts as a vertical: a sold Leg and a bought one. */
export const EMPTY_MULTI_LEG_TICKET: MultiLegForm = {
  symbol: "",
  legs: [{ ...EMPTY_LEG, side: "SELL" }, EMPTY_LEG],
  limitPrice: "",
  priceEffect: "credit",
  timeInForce: "day",
};

/** The most Legs one order may have at this Broker; the contract's maximum when it declared nothing we know. */
export const maxLegsOf = (limits: BrokerLimits | undefined): number => limits?.maxLegs ?? BROKER_MAX_LEGS;

/** Whether the Broker can carry a multi-leg order: more than one Leg, options, at a limit price. */
export function multiLegOffered(limits: BrokerLimits | undefined): boolean {
  const choices = offeredChoices(limits);
  return maxLegsOf(limits) >= 2 && choices.instrumentTypes.includes("OPTION") && choices.orderTypes.includes("limit");
}

/** The form with one more Leg, or as it is when it already has the Broker's maximum. */
export function addLeg(form: MultiLegForm, maxLegs: number): MultiLegForm {
  return form.legs.length >= maxLegs ? form : { ...form, legs: [...form.legs, EMPTY_LEG] };
}

/** The form without Leg `index`, or as it is when it has only two Legs left. */
export function removeLeg(form: MultiLegForm, index: number): MultiLegForm {
  return form.legs.length <= 2 ? form : { ...form, legs: form.legs.filter((_, i) => i !== index) };
}

/** The multi-leg order the ticket's fields describe, or the first thing wrong with them. */
export function buildMultiLegOrder(form: MultiLegForm, maxLegs: number): { order: TicketOrder } | { error: string } {
  if (form.legs.length > maxLegs) return { error: `This Broker takes at most ${maxLegs} Legs in one order.` };
  if (form.legs.length < 2) return { error: "A multi-leg order has at least 2 Legs." };
  const symbol = form.symbol.trim().toUpperCase();
  if (!symbol) return { error: "Enter a symbol." };
  const legs: OrderLeg[] = [];
  for (const [i, l] of form.legs.entries()) {
    const quantity = positive(l.quantity);
    if (quantity === null) return { error: `Leg ${i + 1}: enter a quantity more than 0.` };
    if (!Number.isInteger(quantity)) return { error: `Leg ${i + 1}: options trade in whole contracts.` };
    const strike = positive(l.strike);
    if (strike === null) return { error: `Leg ${i + 1}: enter the option's strike.` };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(l.expiration)) return { error: `Leg ${i + 1}: enter the option's expiration (YYYY-MM-DD).` };
    const same = legs.findIndex((o) => o.optionType === l.optionType && o.strike === strike && o.expiration === l.expiration);
    if (same !== -1) return { error: `Legs ${same + 1} and ${i + 1} trade the same option.` };
    legs.push({ instrumentType: "OPTION", symbol, side: l.side, quantity, optionType: l.optionType, strike, expiration: l.expiration });
  }
  const limitPrice = positive(form.limitPrice);
  if (limitPrice === null) return { error: "Enter the net limit price." };
  return { order: { legs, type: "limit", timeInForce: form.timeInForce, limitPrice, stopPrice: null, priceEffect: form.priceEffect } };
}

/**
 * An Order Preview on show. `sent` once a send of it was tried and failed. The open-orders
 * widget (#200) shows a replacement's preview the same way, with its own order shape.
 */
export type PreviewedOrder<O = TicketOrder> = { order: O; portfolioId: number; response: OrderPreviewResponse; sent?: boolean };

/**
 * Whether `order` is the order `previewed` was made for, and that preview is still fresh. An
 * order already sent once may be sent again however old its preview (the server allows it too),
 * since it goes with the same Client Order ID and can't make a second order.
 */
export function canPlace<O = TicketOrder>(order: O | null, previewed: PreviewedOrder<O> | null, portfolioId: number | null, now: Date): boolean {
  if (!order || !previewed || previewed.portfolioId !== portfolioId) return false;
  if (JSON.stringify(order) !== JSON.stringify(previewed.order)) return false;
  return previewed.sent === true || now.getTime() < Date.parse(previewed.response.expiresAt);
}

/** The Portfolios an order can target: the Linked ones. */
export function orderablePortfolios(portfolios: readonly Portfolio[]): Array<Portfolio & { link: PortfolioLink }> {
  return portfolios.filter((p): p is Portfolio & { link: PortfolioLink } => p.link !== null);
}

/** How the ticket names an Order Environment, always on show. */
export function environmentLabel(environment: OrderEnvironment): string {
  return environment === "production" ? "PRODUCTION · real money" : "SANDBOX · paper trading";
}

/** Whether the Trading Switch is off, as GET /api/settings reports it. */
export function tradingSwitchOff(settings: readonly SettingView[] | undefined): boolean {
  const s = settings?.find((v) => v.name === "TRADING_ENABLED");
  return !!s && !s.secret && s.value !== "true";
}

/** The choices the ticket offers, narrowed to what the Broker declared; everything when it declared nothing we know. */
export function offeredChoices(limits: BrokerLimits | undefined) {
  return {
    instrumentTypes: limits?.instrumentTypes ?? (["EQUITY", "OPTION"] as readonly InstrumentType[]),
    orderTypes: limits?.orderTypes ?? (Object.keys(ORDER_TYPE_LABELS) as readonly OrderType[]),
    timeInForce: limits?.timeInForce ?? (Object.keys(TIME_IN_FORCE_LABELS) as readonly TimeInForce[]),
  };
}
