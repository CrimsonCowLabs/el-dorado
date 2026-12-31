// The order ticket's form logic (ADR-0011, eodgooch/OpenTerminal#199), kept free of React. The ticket places a
// single-leg equity or option order, or a multi-leg option order at a net debit or credit
// (eodgooch/OpenTerminal#201), against one Linked Portfolio, through the server's order path
// (server/src/orders.ts), which does every safety check itself; what's here only shapes
// the order, offers what the Broker declared it can carry, and keeps Place disabled until the
// order on screen is the one last previewed and that preview is still fresh.
import type { OrderEnvironment, Portfolio, PortfolioLink } from "./linkedPortfolio";
import type { SettingView } from "./settingsForm";

import {
  BROKER_MAX_LEGS,
  BROKER_SESSIONS,
  type BrokerInstrumentType,
  type BrokerLimits,
  type BrokerOrderType,
  type BrokerSession,
  type BrokerTimeInForce,
} from "@crimsoncowlabs/el-dorado-plugin-api";

export type OrderType = BrokerOrderType;
export type TimeInForce = BrokerTimeInForce;
export type InstrumentType = BrokerInstrumentType;
export type { BrokerSession };

/** An order that works in `core` only, which is what an order naming no sessions means (ADR-0013). */
export const CORE_ONLY: readonly BrokerSession[] = Object.freeze(["core"] as const);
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
  /** The Market Sessions the order works in (ADR-0013); only a single-leg equity limit order goes beyond `core`. */
  sessions: readonly BrokerSession[];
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
  sessions: CORE_ONLY,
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
 * one net limit price with its `priceEffect`, a debit or a credit (eodgooch/OpenTerminal#201).
 */
export type TicketOrder = {
  legs: OrderLeg[];
  type: OrderType;
  timeInForce: TimeInForce;
  limitPrice: number | null;
  stopPrice: number | null;
  priceEffect?: "debit" | "credit";
  /** Only a set beyond `core`; left out, the order works in `core` only, as the server checks it. */
  sessions?: BrokerSession[];
};

/** The server's Order Preview of an order, with the Client Order ID it will be placed under. */
export type OrderPreviewResponse = {
  clientOrderId: string;
  environment: OrderEnvironment;
  preview: { buyingPowerEffect: number | null; fees: number | null; warnings: string[]; notes?: string[] };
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
  const sessions = effectiveSessions(form);
  return {
    order: { legs: [leg], type: form.type, timeInForce: form.timeInForce, limitPrice, stopPrice, ...(isCoreOnly(sessions) ? {} : { sessions: [...sessions] }) },
  };
}

/** One Leg of the multi-leg ticket (eodgooch/OpenTerminal#201), as typed: an option on the ticket's underlying. */
export type LegForm = { side: "BUY" | "SELL"; optionType: "CALL" | "PUT"; strike: string; expiration: string; quantity: string };

/**
 * The multi-leg ticket's fields (eodgooch/OpenTerminal#201): Legs on one underlying, at one net limit price that is a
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
 * widget (eodgooch/OpenTerminal#200) shows a replacement's preview the same way, with its own order shape.
 */
export type PreviewedOrder<O = TicketOrder> = {
  order: O;
  portfolioId: number;
  response: OrderPreviewResponse;
  sent?: boolean;
  /** Whether the person ticked "I've read these warnings" for this preview's warnings (#26). */
  acknowledged?: boolean;
};

/**
 * Whether `order` is the order `previewed` was made for, and that preview is still fresh. An
 * order already sent once may be sent again however old its preview (the server allows it too),
 * since it goes with the same Client Order ID and can't make a second order. A preview with
 * warnings needs them acknowledged first (#26), as the server does.
 */
export function canPlace<O = TicketOrder>(order: O | null, previewed: PreviewedOrder<O> | null, portfolioId: number | null, now: Date): boolean {
  if (!order || !previewed || previewed.portfolioId !== portfolioId) return false;
  if (JSON.stringify(order) !== JSON.stringify(previewed.order)) return false;
  if (previewed.response.preview.warnings.length > 0 && previewed.acknowledged !== true) return false;
  return previewed.sent === true || now.getTime() < Date.parse(previewed.response.expiresAt);
}

/**
 * The acknowledgement a send carries (#26): the preview's warnings, once the person ticked that
 * they read them, as `acknowledgedWarnings`; nothing when there are none or the box isn't ticked.
 */
export function acknowledgementOf<O>(previewed: PreviewedOrder<O> | null): { acknowledgedWarnings?: string[] } {
  const warnings = previewed?.response.preview.warnings ?? [];
  return previewed?.acknowledged && warnings.length > 0 ? { acknowledgedWarnings: warnings } : {};
}

/**
 * `previewed` with the warnings a `preview_warnings` refusal named (a confirmed Pending Order is
 * previewed again, and its warnings may have changed), unticked, so they must be read again.
 */
export function withRefusedWarnings<O>(previewed: PreviewedOrder<O>, warnings: string[]): PreviewedOrder<O> {
  return { ...previewed, acknowledged: false, response: { ...previewed.response, preview: { ...previewed.response.preview, warnings } } };
}

/** The warnings a `preview_warnings` refusal names (an ApiError's answer), or null for any other error. */
export function refusedWarnings(err: unknown): string[] | null {
  const data = (err as { data?: { reason?: unknown; warnings?: unknown } } | null)?.data;
  if (data?.reason !== "preview_warnings" || !Array.isArray(data.warnings)) return null;
  return data.warnings.filter((w): w is string => typeof w === "string");
}

/** Whether `previewed` has warnings the person hasn't ticked as read yet (#26). */
export function awaitsAcknowledgement<O>(previewed: PreviewedOrder<O> | null): boolean {
  return !!previewed && previewed.response.preview.warnings.length > 0 && previewed.acknowledged !== true;
}

/** The Portfolios an order can target: the Linked ones, but for those whose Broker declares that it takes no orders (#125). */
export function orderablePortfolios(
  portfolios: readonly Portfolio[],
  brokers: ReadonlyArray<{ id: string; limits?: BrokerLimits }>
): Array<Portfolio & { link: PortfolioLink }> {
  const viewOnly = new Set(brokers.filter((b) => b.limits?.orderTypes.length === 0).map((b) => b.id));
  return portfolios.filter((p): p is Portfolio & { link: PortfolioLink } => p.link !== null && !viewOnly.has(p.link.brokerId));
}

/** Why no order can be placed though there is a Linked Portfolio: every one's Broker takes none (#125). Null otherwise. */
export function viewOnlyNotice(...[portfolios, brokers]: Parameters<typeof orderablePortfolios>): string | null {
  return portfolios.some((p) => p.link !== null) && orderablePortfolios(portfolios, brokers).length === 0 ? "Your Linked Portfolios are view only: their Brokers take no orders through El Dorado." : null;
}

/** Why no order can be placed with no Linked Portfolio at all. */
export const NO_LINKED_PORTFOLIO_NOTICE = "Orders go to a Linked Portfolio. Link a Broker account in the Portfolio widget (LINK ACCOUNT) first.";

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
    // Plugin API 1.4.0 (ADR-0013): a Broker that declares no sets takes `core` orders only.
    sessions: limits?.sessions ?? [CORE_ONLY],
  };
}

const isCoreOnly = (set: readonly BrokerSession[]) => set.length === 1 && set[0] === "core";

/** Whether an order's sessions go beyond `core`; left out, they don't. */
export const beyondCore = (set: readonly BrokerSession[] | null | undefined): set is readonly BrokerSession[] => !!set && !isCoreOnly(set);

/** Whether an order of this shape may work beyond `core`: a single-leg equity limit order (ADR-0013). */
const mayGoBeyondCore = (form: Pick<OrderTicketForm, "instrumentType" | "type">) => form.instrumentType === "EQUITY" && form.type === "limit";

/**
 * Whether the ticket offers a session choice: only when the Broker declared more than `["core"]`,
 * and only for a single-leg equity limit order.
 */
export function sessionsOffered(choices: ReturnType<typeof offeredChoices>, form: Pick<OrderTicketForm, "instrumentType" | "type">): boolean {
  return mayGoBeyondCore(form) && choices.sessions.some((set) => !isCoreOnly(set));
}

/**
 * The form with its sessions narrowed to what the Broker declared: a set it didn't declare (the
 * ticket moved to another Linked Portfolio's Broker) goes back to `core`, so the order never
 * carries sessions the ticket isn't showing.
 */
export function withDeclaredSessions(form: OrderTicketForm, choices: ReturnType<typeof offeredChoices>): OrderTicketForm {
  return isDeclaredSessions(form.sessions, choices.sessions) ? form : { ...form, sessions: CORE_ONLY };
}

/** Whether `set` is one of the session sets a Broker declared (`declared`, as offeredChoices gives them). */
export function isDeclaredSessions(set: readonly BrokerSession[], declared: ReadonlyArray<readonly BrokerSession[]>): boolean {
  const key = sessionsKey(set);
  return declared.some((d) => sessionsKey(d) === key);
}

/** The sessions the ticket's order works in: its chosen set for an equity limit order, else `core`. */
export function effectiveSessions(form: Pick<OrderTicketForm, "instrumentType" | "type" | "sessions">): readonly BrokerSession[] {
  return mayGoBeyondCore(form) ? form.sessions : CORE_ONLY;
}

/** A set of Market Sessions as the UI names it, e.g. "Core only" or "Early + core + late". */
export function sessionsLabel(set: readonly BrokerSession[]): string {
  if (isCoreOnly(set)) return "Core only";
  const text = set.join(" + ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * A set's key, for a select's value and for comparing sets: its sessions in `BROKER_SESSIONS`
 * order, as the server compares them, so a set declared in another order is the same set.
 */
export const sessionsKey = (set: readonly BrokerSession[]) => BROKER_SESSIONS.filter((s) => set.includes(s)).join("+");

const BEYOND_CORE_WARNING = "Outside core hours liquidity is thin, spreads are wider, and prices can move sharply on news.";
const OVERNIGHT_WARNING =
  "Overnight, an order may be routed to an alternative trading system (ATS) with no price protection, and a fill before midnight ET is dated the next trading day.";

/** The fixed warning for an order working beyond `core` (#3, Decision 3), or null for a `core` order. */
export function sessionsWarning(set: readonly BrokerSession[] | undefined): string | null {
  if (!beyondCore(set)) return null;
  return set.includes("overnight") ? `${BEYOND_CORE_WARNING} ${OVERNIGHT_WARNING}` : BEYOND_CORE_WARNING;
}

/**
 * Why the Broker can't take the ticket's order as it stands: an instrument type or an order type
 * it didn't declare, as an order filled in elsewhere (a chart's stop, #215) may have. Null when it
 * declared both; the server checks the Broker's limits again either way.
 */
export function unofferedType(form: Pick<OrderTicketForm, "instrumentType" | "type">, choices: ReturnType<typeof offeredChoices>): { error: string } | null {
  if (!choices.instrumentTypes.includes(form.instrumentType)) return { error: `This Broker takes no ${form.instrumentType === "EQUITY" ? "equity" : "option"} orders.` };
  if (!choices.orderTypes.includes(form.type)) return { error: `This Broker takes no ${ORDER_TYPE_LABELS[form.type].toLowerCase()} orders: pick another order type.` };
  return null;
}
