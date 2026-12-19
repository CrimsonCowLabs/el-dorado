// The core's order path (ADR-0011, eodgooch/OpenTerminal#199): the one place every order to a Broker goes through,
// whoever asks for it. The order ticket's routes are one caller, a confirmed Pending Order
// (eodgooch/OpenTerminal#202, pendingOrders.ts) another, and a Plugin holding a Trade Grant (eodgooch/OpenTerminal#203, plugins/trading.ts) a
// third, each passing its own cause. Order safety lives here, not in each Broker:
//
//   0. a Plugin's call (cause `plugin`) passes its `admit` check: the Plugin is switched on and
//      holds a Trade Grant from the User whose Portfolio it is, read fresh on every call; a
//      Plugin's call without one is refused;
//   1. the Trading Switch (the TRADING_ENABLED Setting) is on: that of the User whose Portfolio it is;
//   2. the order targets a Linked Portfolio whose Broker is available (isBrokerAvailable);
//   3. the order is well formed and within the Broker's declared limits;
//   4. previewOrder gets the Broker's Order Preview and gives the order its Client Order ID;
//   5. placeOrder sends only an order with a fresh preview (ORDER_PREVIEW_TTL_MS) of exactly
//      that order, under that preview's Client Order ID, and, when that preview has warnings,
//      only with a person's acknowledgement of exactly those warnings (#26): a Plugin's order
//      with warnings is never sent;
//   6. a send that times out or fails is retried with the same Client Order ID, which a Broker
//      must treat as the same order, so a retry never makes a second one;
//   7. every preview, place (or refusal) and fill is an Audit Log Entry naming its cause.
//
// Open orders (eodgooch/OpenTerminal#200) go through the same path. listOpenOrders reads a Linked Portfolio's
// working orders from its Broker (a read, so the Trading Switch doesn't block it).
// replaceOrder sends a replacement exactly as steps 1 to 7 send a new order: its Order Preview
// (previewOrder with `replaces`) gives it its own Client Order ID, and it is sent only fresh and
// unchanged, retried under that id. cancelOrder needs no preview but passes steps 1 and 2.
// Both are Audit Log Entries naming their cause.
//
// Each previewed order is a row of the `orders` table (db.ts), keyed by its Client Order ID.
import { randomUUID } from "node:crypto";
import {
  BROKER_INSTRUMENT_TYPES,
  BROKER_ORDER_TYPES,
  BROKER_SESSIONS,
  BROKER_TIME_IN_FORCE,
  type BrokerLimits,
  type BrokerOrder,
  type BrokerOrderLeg,
  type BrokerOrderPreview,
  type BrokerOrderRequest,
  type BrokerSession,
  type OrderEnvironment,
} from "@crimsoncowlabs/el-dorado-plugin-api";
import { truncateSummary, writeAuditLog } from "./audit.js";
import { getSetting, normalizeFlag } from "./config.js";
import { db } from "./db.js";
import { PORTFOLIO_USER_SQL, portfolioUser } from "./portfolioOwnership.js";
import { getPortfolioLink, isBrokerAvailable, withTimeout, type PortfolioLink } from "./linkedPortfolios.js";
import { declaredSessions, canonicalSessions, type BrokerRegistry } from "./plugins/brokers.js";

/** How long an Order Preview stays fresh: an order is first sent only within this of its preview. */
export const ORDER_PREVIEW_TTL_MS = 2 * 60_000;
/** How long the core waits for a Broker to answer one preview or one send. */
export const ORDER_SEND_TIMEOUT_MS = 10_000;
/** How many times the core sends an order (with the same Client Order ID) before giving up. */
export const ORDER_SEND_ATTEMPTS = 3;
/**
 * How long after its first send an order every attempt of which failed may be sent again
 * under the same Client Order ID with no fresh preview. After that, it is previewed afresh.
 * The tastytrade Plugin's lookup by Client Order ID assumes at most two hours
 * (FIRST_SENT_WITHIN_MS in plugins/tastytrade/broker.js): widen that with this.
 */
export const ORDER_RESEND_WINDOW_MS = 60 * 60_000;

/**
 * Who caused an order (ADR-0011): the user at the order ticket, a confirmed Pending Order
 * (eodgooch/OpenTerminal#202) or a Plugin with a Trade Grant (eodgooch/OpenTerminal#203). Every order event's Audit Log Entry names it.
 */
export type OrderCause = { kind: "user" } | { kind: "pending_order"; pendingOrderId: number } | { kind: "plugin"; pluginId: string };

/** An order as a caller asks for it: a BrokerOrderRequest before the core gives it a Client Order ID. */
export type OrderDraft = Omit<BrokerOrderRequest, "clientOrderId">;

/** Why the core refused an order, or why it failed. */
export type OrderRefusalReason =
  | "no_trade_grant"
  | "plugin_off"
  | "trading_off"
  | "not_linked"
  | "broker_unavailable"
  | "invalid"
  | "outside_limits"
  | "no_preview"
  | "stale_preview"
  | "changed_since_preview"
  | "preview_warnings"
  | "already_placed"
  | "resend_expired"
  | "broker_failed";

export type OrderRefusal = {
  ok: false;
  status: 400 | 403 | 404 | 409 | 502;
  reason: OrderRefusalReason;
  error: string;
  /** With `preview_warnings` (#26): the warnings of the order's latest Order Preview, to show and acknowledge. */
  warnings?: string[];
};

export type PreviewResult =
  | {
      ok: true;
      /** The Client Order ID the order is placed under, if it is placed. */
      clientOrderId: string;
      environment: OrderEnvironment;
      preview: BrokerOrderPreview;
      /** Until when the order may first be sent on this preview, ISO 8601. */
      expiresAt: string;
    }
  | OrderRefusal;

export type PlaceResult = { ok: true; environment: OrderEnvironment; order: BrokerOrder } | OrderRefusal;

/** A working order as the open-orders list shows it: who placed it, or null when it wasn't placed through El Dorado. */
export type OpenOrder = BrokerOrder & { placedBy: OrderCause | null };

export type OpenOrdersResult = { ok: true; environment: OrderEnvironment; orders: OpenOrder[] } | OrderRefusal;

/** Why a Plugin may not trade right now (eodgooch/OpenTerminal#203), or null when it may. */
export type AdmitRefusal = { reason: "no_trade_grant" | "plugin_off"; error: string };

export type OrderOptions = {
  now?: () => Date;
  sendTimeoutMs?: number;
  sendAttempts?: number;
  /**
   * Step 0 (eodgooch/OpenTerminal#203): asked first on every call whose cause is a Plugin, before the Trading Switch.
   * A Plugin's call without one is refused, so no path lets a Plugin trade unchecked. It is
   * asked about the User whose Portfolio the call is on (#63): their Trade Grant is what counts.
   */
  admit?: (userId: number) => AdmitRefusal | null;
};

export const TRADING_OFF_MESSAGE =
  "The Trading Switch is off, so no order can be previewed or placed. Switch it on in Settings › Advanced.";

/** Whether the User's Trading Switch is on (ADR-0021, #63). Anything but a clear yes counts as off. */
export function tradingEnabled(userId: number): boolean {
  return normalizeFlag(getSetting("TRADING_ENABLED", userId)) === "true";
}

const refuse = (status: OrderRefusal["status"], reason: OrderRefusalReason, error: string): OrderRefusal => ({ ok: false, status, reason, error });

const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
const text = (s: unknown): s is string => typeof s === "string" && s.trim() !== "";

function parseLeg(raw: unknown): BrokerOrderLeg | string {
  if (typeof raw !== "object" || raw === null) return "every Leg must be an object";
  const l = raw as Record<string, unknown>;
  if (!(BROKER_INSTRUMENT_TYPES as readonly unknown[]).includes(l.instrumentType)) {
    return `a Leg's instrumentType must be one of ${BROKER_INSTRUMENT_TYPES.join(", ")}`;
  }
  if (!text(l.symbol)) return "every Leg needs a symbol";
  if (l.side !== "BUY" && l.side !== "SELL") return "every Leg is a BUY or a SELL";
  if (!finite(l.quantity) || l.quantity <= 0) return "every Leg's quantity must be more than 0";
  const isOption = l.instrumentType === "OPTION";
  if (isOption) {
    if (l.optionType !== "CALL" && l.optionType !== "PUT") return "an option Leg needs its optionType, CALL or PUT";
    if (!finite(l.strike) || l.strike <= 0) return "an option Leg needs a strike more than 0";
    if (!text(l.expiration) || !/^\d{4}-\d{2}-\d{2}$/.test(l.expiration)) return "an option Leg needs its expiration, YYYY-MM-DD";
    if (!Number.isInteger(l.quantity)) return "an option Leg's quantity must be a whole number of contracts";
  }
  if (l.positionEffect != null && l.positionEffect !== "open" && l.positionEffect !== "close") {
    return "a Leg's positionEffect must be open or close";
  }
  return {
    instrumentType: l.instrumentType as BrokerOrderLeg["instrumentType"],
    symbol: l.symbol.trim().toUpperCase(),
    optionType: isOption ? (l.optionType as "CALL" | "PUT") : null,
    strike: isOption ? (l.strike as number) : null,
    expiration: isOption ? (l.expiration as string) : null,
    side: l.side,
    quantity: l.quantity,
    positionEffect: (l.positionEffect as BrokerOrderLeg["positionEffect"]) ?? null,
  };
}

/**
 * Checks an order as a caller sent it and returns it in the one form the core previews,
 * compares and sends, or why it is refused: not well formed (`invalid`), or outside what the
 * Broker declared it can carry (`outside_limits`). Fields that don't apply are dropped, so two
 * spellings of the same order compare equal.
 */
export function checkOrder(raw: unknown, limits: BrokerLimits): { ok: true; order: OrderDraft } | OrderRefusal {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return refuse(400, "invalid", "an order must be an object");
  const o = raw as Record<string, unknown>;
  if (!Array.isArray(o.legs) || o.legs.length === 0) return refuse(400, "invalid", "an order needs at least one Leg");
  const legs: BrokerOrderLeg[] = [];
  for (const rawLeg of o.legs) {
    const leg = parseLeg(rawLeg);
    if (typeof leg === "string") return refuse(400, "invalid", leg);
    legs.push(leg);
  }
  if (!(BROKER_ORDER_TYPES as readonly unknown[]).includes(o.type)) return refuse(400, "invalid", `an order's type must be one of ${BROKER_ORDER_TYPES.join(", ")}`);
  if (!(BROKER_TIME_IN_FORCE as readonly unknown[]).includes(o.timeInForce)) {
    return refuse(400, "invalid", `an order's timeInForce must be one of ${BROKER_TIME_IN_FORCE.join(", ")}`);
  }
  const type = o.type as OrderDraft["type"];
  const needsLimit = type === "limit" || type === "stop_limit";
  const needsStop = type === "stop" || type === "stop_limit";
  if (needsLimit && (!finite(o.limitPrice) || o.limitPrice <= 0)) return refuse(400, "invalid", `a ${type} order needs a limit price more than 0`);
  if (needsStop && (!finite(o.stopPrice) || o.stopPrice <= 0)) return refuse(400, "invalid", `a ${type} order needs a stop price more than 0`);
  if (o.priceEffect != null && o.priceEffect !== "debit" && o.priceEffect !== "credit") {
    return refuse(400, "invalid", "an order's priceEffect must be debit or credit");
  }
  if (legs.length > 1) {
    // A multi-leg order (eodgooch/OpenTerminal#201) is an options order at one net price, a debit or a credit.
    if (legs.some((l) => l.instrumentType !== "OPTION")) return refuse(400, "invalid", "every Leg of a multi-leg order is an option");
    if (!needsLimit) return refuse(400, "invalid", "a multi-leg order needs a net limit price: make it a limit or stop_limit order");
    if (o.priceEffect == null) return refuse(400, "invalid", "a multi-leg order's net price is a debit or a credit: give its priceEffect");
    const instruments = new Set(legs.map((l) => `${l.symbol}|${l.optionType}|${l.strike}|${l.expiration}`));
    if (instruments.size < legs.length) return refuse(400, "invalid", "two Legs trade the same option: make them one Leg");
  }
  // Order sessions (Plugin API 1.4.0, ADR-0013): left out or `["core"]`, the order works in core
  // only and carries no `sessions`, so both spellings compare equal and a Broker built before
  // 1.4.0 gets the order it always got. Beyond core, only a single-leg EQUITY limit order.
  let sessions: BrokerSession[] | undefined;
  if (o.sessions !== undefined && o.sessions !== null) {
    const set = canonicalSessions(o.sessions);
    if (!set) return refuse(400, "invalid", `an order's sessions must be some of ${BROKER_SESSIONS.join(", ")}, without repeats`);
    if (!isCoreOnly(set)) {
      if (type !== "limit" || legs.length !== 1 || legs[0].instrumentType !== "EQUITY") {
        return refuse(400, "invalid", "only a single-leg EQUITY limit order may work outside core");
      }
      sessions = set;
    }
  }
  const order: OrderDraft = {
    legs,
    type,
    timeInForce: o.timeInForce as OrderDraft["timeInForce"],
    limitPrice: needsLimit ? (o.limitPrice as number) : null,
    stopPrice: needsStop ? (o.stopPrice as number) : null,
    priceEffect: (o.priceEffect as OrderDraft["priceEffect"]) ?? null,
    ...(sessions ? { sessions } : {}),
  };

  if (limits.orderTypes.length === 0) return refuse(400, "outside_limits", "this Broker takes no orders through El Dorado: its Linked Portfolios are view only");
  if (legs.length > limits.maxLegs) return refuse(400, "outside_limits", `this Broker takes orders of at most ${limits.maxLegs} ${limits.maxLegs === 1 ? "Leg" : "Legs"}`);
  const instrument = legs.find((l) => !limits.instrumentTypes.includes(l.instrumentType));
  if (instrument) return refuse(400, "outside_limits", `this Broker doesn't trade ${instrument.instrumentType}`);
  if (!limits.orderTypes.includes(order.type)) return refuse(400, "outside_limits", `this Broker doesn't take ${order.type} orders`);
  if (!limits.timeInForce.includes(order.timeInForce)) {
    return refuse(400, "outside_limits", `this Broker doesn't take ${order.timeInForce.toUpperCase()} orders`);
  }
  if (order.sessions) {
    const declared = declaredSessions(limits);
    const wanted = JSON.stringify(order.sessions);
    if (!declared.some((set) => JSON.stringify(canonicalSessions(set)) === wanted)) {
      const takes = declared.length === 1 ? "orders only in core" : `orders in ${declared.map(sessionLabel).join(", ")}`;
      return refuse(400, "outside_limits", `this Broker doesn't take orders in ${sessionLabel(order.sessions)}: it takes ${takes}`);
    }
  }
  return { ok: true, order };
}

const isCoreOnly = (set: readonly BrokerSession[]) => set.length === 1 && set[0] === "core";

/** A set of Market Sessions as the Audit Log and refusals name it, e.g. "early+core+late". */
const sessionLabel = (set: readonly BrokerSession[]) => set.join("+");

/** How an order reads in the Audit Log, e.g. "BUY 10 AAPL limit 150 day", or for a spread "… limit 1.5 credit day". */
export function describeOrder(order: OrderDraft): string {
  const legs = order.legs
    .map((l) => {
      const instrument = l.instrumentType === "OPTION" ? `${l.symbol} ${l.expiration} ${l.strike} ${l.optionType}` : l.symbol;
      return `${l.side} ${l.quantity} ${instrument}`;
    })
    .join(" / ");
  const price = [order.stopPrice != null ? `stop ${order.stopPrice}` : null, order.limitPrice != null ? `limit ${order.limitPrice}` : null]
    .filter(Boolean)
    .join(" ");
  const sessions = order.sessions && !isCoreOnly(order.sessions) ? sessionLabel(order.sessions) : null;
  return [legs, order.type === "market" ? "market" : price || order.type, order.priceEffect, order.timeInForce, sessions].filter(Boolean).join(" ");
}

type AuditContext = {
  cause: OrderCause;
  portfolioId: number;
  link: PortfolioLink | null;
  clientOrderId?: string;
  order?: OrderDraft;
  /** The Broker's id of the working order this one replaces (eodgooch/OpenTerminal#200). */
  replaces?: string;
  /** The order as the caller sent it, recorded when it couldn't be checked. */
  requested?: unknown;
};

type AuditOutcome =
  | { outcome: "ok"; preview?: BrokerOrderPreview; brokerOrder?: BrokerOrder }
  | { outcome: "refused" | "failed"; reason: OrderRefusalReason; error: string };

/**
 * A send's Order Preview warnings and the person's acknowledgement of them (#26), recorded on
 * its Audit Log Entry when the preview had any.
 */
type WarningsRecord = { warnings: string[]; acknowledgedWarnings: string[] | null };

const VERBS = { order_preview: "Preview", order_place: "Place", order_replace: "Replace" } as const;

const countOf = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

function auditOrder(eventType: keyof typeof VERBS, ctx: AuditContext, outcome: AuditOutcome, warnings?: WarningsRecord): void {
  const verb = VERBS[eventType];
  const what = ctx.order ? describeOrder(ctx.order) : "order";
  const where = `${ctx.replaces ? ` replacing ${ctx.replaces}` : ""}${ctx.link ? ` (${ctx.link.environment})` : ""}`;
  const previewWarnings = outcome.outcome === "ok" && outcome.preview?.warnings.length ? ` with ${countOf(outcome.preview.warnings.length, "warning")}` : "";
  const acknowledged =
    outcome.outcome === "ok" && warnings?.acknowledgedWarnings ? `, acknowledging ${countOf(warnings.acknowledgedWarnings.length, "warning")}` : "";
  // An order that waits for the user's approval isn't placed yet (#130).
  const waiting = outcome.outcome === "ok" && outcome.brokerOrder?.status === "awaiting_approval" ? ", waiting for approval at the Broker" : "";
  const status = outcome.outcome === "ok" ? waiting : ` ${outcome.outcome}: ${outcome.error}`;
  writeAuditLog({
    userId: portfolioUser(ctx.portfolioId),
    eventType,
    summary: truncateSummary(`${verb} ${what}${where}${previewWarnings}${acknowledged}${status}`),
    detail: {
      cause: ctx.cause,
      portfolioId: ctx.portfolioId,
      brokerId: ctx.link?.brokerId ?? null,
      accountId: ctx.link?.accountId ?? null,
      environment: ctx.link?.environment ?? null,
      clientOrderId: ctx.clientOrderId ?? null,
      order: ctx.order ?? null,
      ...(ctx.replaces ? { replaces: ctx.replaces } : {}),
      ...(ctx.order ? {} : { requested: ctx.requested ?? null }),
      ...(warnings ?? {}),
      ...outcome,
    },
  });
}

/** Step 2: a Linked Portfolio's link and its Broker, while the Broker is available. */
function reach(registry: BrokerRegistry, portfolioId: number) {
  const link = getPortfolioLink(portfolioId);
  if (!link) return { refusal: refuse(404, "not_linked", "orders go to a Linked Portfolio, and this Portfolio isn't linked to a Broker"), link };
  const broker = isBrokerAvailable(registry, portfolioId) ? registry.get(link.brokerId, portfolioUser(portfolioId)) : undefined;
  if (!broker) return { refusal: refuse(409, "broker_unavailable", `the Broker "${link.brokerId}" is unavailable, so this Linked Portfolio takes no orders`), link };
  return { refusal: null, link, broker };
}

/** An `admit` check's answer as a refusal, or null when it lets the call in. */
function askAdmit(admit: NonNullable<OrderOptions["admit"]>, portfolioId: number): OrderRefusal | null {
  const refusal = admit(portfolioUser(portfolioId));
  return refusal ? refuse(403, refusal.reason, refusal.error) : null;
}

/** Step 0: whether a Plugin's call is let in (eodgooch/OpenTerminal#203). Every other cause passes. */
function admitted(cause: OrderCause, admit: OrderOptions["admit"], portfolioId: number): OrderRefusal | null {
  if (cause.kind !== "plugin") return null;
  if (!admit) return refuse(403, "no_trade_grant", "a Plugin trades only through its trading API, with a Trade Grant");
  return askAdmit(admit, portfolioId);
}

/** Steps 0 and 1, asked before an order action and again before each retried send. The Trading
 * Switch is that of the User whose Portfolio it is (#63), whoever asks. */
function mayTrade(cause: OrderCause, admit: OrderOptions["admit"], portfolioId: number): OrderRefusal | null {
  return (
    admitted(cause, admit, portfolioId) ??
    (tradingEnabled(portfolioUser(portfolioId)) ? null : refuse(403, "trading_off", TRADING_OFF_MESSAGE))
  );
}

/** Steps 0 to 2, shared by every order action: a Plugin's grant, the Trading Switch, then the link and its Broker. */
function reachToTrade(registry: BrokerRegistry, portfolioId: number, cause: OrderCause, admit: OrderOptions["admit"]) {
  const stopped = mayTrade(cause, admit, portfolioId);
  if (stopped) return { refusal: stopped, link: null };
  return reach(registry, portfolioId);
}

/** The Plugin a cause names, or null for the user or a Pending Order. */
const pluginOf = (cause: OrderCause) => (cause.kind === "plugin" ? cause.pluginId : null);

/** Steps 0 to 3, shared by preview, place and replace: the order's link, its Broker and the order in checked form. */
function gate(registry: BrokerRegistry, portfolioId: number, raw: unknown, cause: OrderCause, admit: OrderOptions["admit"], replaces: string | null) {
  const reached = reachToTrade(registry, portfolioId, cause, admit);
  if (reached.refusal) return { refusal: reached.refusal, link: reached.link };
  const { link, broker } = reached;
  const checked = checkOrder(raw, broker.limits);
  if (!checked.ok) return { refusal: checked, link };
  // Plugin API 2.11.0 (#130): a Broker may be unable to replace an order.
  if (replaces !== null && broker.limits.replace === false) {
    return { refusal: refuse(400, "outside_limits", "this Broker can't replace an order: cancel it, then place a new one"), link };
  }
  return { refusal: null, link, broker, order: checked.order };
}

/** The checked form of an order, for an exact comparison with the one previewed. */
const canonical = (order: OrderDraft) => JSON.stringify(order);

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

function toPreview(raw: unknown): BrokerOrderPreview {
  const p = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const notes = Array.isArray(p.notes) ? p.notes.filter(text) : [];
  return {
    buyingPowerEffect: finite(p.buyingPowerEffect) ? p.buyingPowerEffect : null,
    fees: finite(p.fees) ? p.fees : null,
    warnings: Array.isArray(p.warnings) ? p.warnings.filter((w): w is string => typeof w === "string") : [],
    ...(notes.length > 0 ? { notes } : {}),
  };
}

/**
 * Gets the Broker's Order Preview of an order for a Linked Portfolio and gives the order its
 * Client Order ID, after steps 1 to 3 above. With `replaces`, the Broker's id of a working
 * order, it previews a replacement for that order, which only replaceOrder can send (eodgooch/OpenTerminal#200).
 * Every outcome is an Audit Log Entry naming `cause`.
 */
export async function previewOrder(
  registry: BrokerRegistry,
  { portfolioId, order: raw, cause, replaces }: { portfolioId: number; order: unknown; cause: OrderCause; replaces?: string },
  { now = () => new Date(), sendTimeoutMs = ORDER_SEND_TIMEOUT_MS, admit }: OrderOptions = {}
): Promise<PreviewResult> {
  const g = gate(registry, portfolioId, raw, cause, admit, replaces ?? null);
  if (g.refusal) {
    auditOrder("order_preview", { cause, portfolioId, link: g.link, requested: raw, replaces }, { outcome: "refused", reason: g.refusal.reason, error: g.refusal.error });
    return g.refusal;
  }
  const { link, broker, order } = g;
  const clientOrderId = randomUUID();
  const ctx: AuditContext = { cause, portfolioId, link, clientOrderId, order, replaces };
  let preview: BrokerOrderPreview;
  try {
    preview = toPreview(
      await withTimeout(
        Promise.resolve().then(() => broker.previewOrder(link.accountId, { ...order, clientOrderId })),
        sendTimeoutMs
      )
    );
  } catch (err) {
    const failure = refuse(502, "broker_failed", `the Broker couldn't preview the order: ${message(err)}`);
    auditOrder("order_preview", ctx, { outcome: "failed", reason: failure.reason, error: failure.error });
    return failure;
  }
  const previewedAt = now();
  db.prepare(
    `INSERT INTO orders (client_order_id, portfolio_id, user_id, broker_id, account_id, environment, request, cause, preview, previewed_at, replaces)
     VALUES (?, ?, ${PORTFOLIO_USER_SQL}, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    clientOrderId,
    portfolioId,
    portfolioId,
    link.brokerId,
    link.accountId,
    link.environment,
    canonical(order),
    JSON.stringify(cause),
    JSON.stringify(preview),
    previewedAt.toISOString(),
    replaces ?? null
  );
  auditOrder("order_preview", ctx, { outcome: "ok", preview });
  return {
    ok: true,
    clientOrderId,
    environment: link.environment,
    preview,
    expiresAt: new Date(previewedAt.getTime() + ORDER_PREVIEW_TTL_MS).toISOString(),
  };
}

type OrderRow = {
  client_order_id: string;
  portfolio_id: number;
  broker_id: string;
  account_id: string;
  request: string;
  cause: string;
  preview: string;
  previewed_at: string;
  sent_at: string | null;
  broker_order_id: string | null;
  status: string | null;
  replaces: string | null;
};

/**
 * Sends an order to a Linked Portfolio's Broker under the Client Order ID of its Order Preview,
 * after steps 1 to 3 above. The order must be exactly the one previewed, and, the first time
 * it is sent, the preview must be fresh. A send that fails or times out is tried again, up to
 * `sendAttempts` times, with the same Client Order ID, checking the Trading Switch before each
 * try. An order every attempt failed may be sent again the same way for ORDER_RESEND_WINDOW_MS
 * after its first send, with no fresh preview, because the Broker answers a repeated Client
 * Order ID with the order it already has. An order the Broker has confirmed isn't sent again.
 * Every outcome is an Audit Log Entry naming `cause`.
 */
export function placeOrder(
  registry: BrokerRegistry,
  {
    portfolioId,
    clientOrderId,
    order,
    cause,
    acknowledgedWarnings,
  }: { portfolioId: number; clientOrderId: string; order: unknown; cause: OrderCause; acknowledgedWarnings?: unknown },
  options: OrderOptions = {}
): Promise<PlaceResult> {
  return send(registry, { portfolioId, clientOrderId, order, cause, replaces: null, acknowledgedWarnings }, options);
}

/**
 * Replaces a working order, the Broker's `brokerOrderId`, with the replacement previewed for it
 * (previewOrder with `replaces`), under that preview's Client Order ID (eodgooch/OpenTerminal#200). Sent exactly as
 * placeOrder sends a new order: after steps 1 to 3, only fresh and unchanged, and retried with
 * the same Client Order ID. Every outcome is an `order_replace` Audit Log Entry naming `cause`.
 */
export function replaceOrder(
  registry: BrokerRegistry,
  {
    portfolioId,
    brokerOrderId,
    clientOrderId,
    order,
    cause,
    acknowledgedWarnings,
  }: { portfolioId: number; brokerOrderId: string; clientOrderId: string; order: unknown; cause: OrderCause; acknowledgedWarnings?: unknown },
  options: OrderOptions = {}
): Promise<PlaceResult> {
  return send(registry, { portfolioId, clientOrderId, order, cause, replaces: brokerOrderId, acknowledgedWarnings }, options);
}

/** placeOrder (replaces null) and replaceOrder (replaces the working order's id), as one path. */
async function send(
  registry: BrokerRegistry,
  {
    portfolioId,
    clientOrderId,
    order: raw,
    cause,
    replaces,
    acknowledgedWarnings,
  }: { portfolioId: number; clientOrderId: string; order: unknown; cause: OrderCause; replaces: string | null; acknowledgedWarnings?: unknown },
  { now = () => new Date(), sendTimeoutMs = ORDER_SEND_TIMEOUT_MS, sendAttempts = ORDER_SEND_ATTEMPTS, admit }: OrderOptions
): Promise<PlaceResult> {
  const eventType = replaces === null ? "order_place" : "order_replace";
  const sent = replaces === null ? "placed" : "sent";
  const g = gate(registry, portfolioId, raw, cause, admit, replaces);
  const ctx: AuditContext = { cause, portfolioId, link: g.link, clientOrderId, order: g.order, requested: raw, replaces: replaces ?? undefined };
  let warnings: WarningsRecord | undefined;
  const refused = (refusal: OrderRefusal): OrderRefusal => {
    auditOrder(eventType, ctx, { outcome: "refused", reason: refusal.reason, error: refusal.error }, warnings);
    return refusal;
  };
  if (g.refusal) return refused(g.refusal);
  const { link, broker, order } = g;

  const row = db.prepare("SELECT * FROM orders WHERE client_order_id = ? AND portfolio_id = ?").get(clientOrderId, portfolioId) as
    | OrderRow
    | undefined;
  // A preview is for a new order or for replacing one particular working order, never both. A
  // Plugin sends only its own previews, and no one else sends a Plugin's (eodgooch/OpenTerminal#203).
  if (
    !row ||
    row.broker_id !== link.brokerId ||
    row.account_id !== link.accountId ||
    row.replaces !== replaces ||
    pluginOf(JSON.parse(row.cause) as OrderCause) !== pluginOf(cause)
  ) {
    const what = replaces === null ? "an order is placed" : "a replacement is sent";
    return refused(refuse(409, "no_preview", `${what} only after an Order Preview of it: preview it first`));
  }
  if (row.request !== canonical(order)) {
    return refused(refuse(409, "changed_since_preview", "the order changed since its Order Preview: preview it again"));
  }
  if (row.broker_order_id !== null && row.status === "awaiting_approval") {
    return refused(refuse(409, "already_placed", "this order was already sent, and was left waiting for your approval at the Broker: if it isn't in the open orders, look there for what became of it"));
  }
  if (row.broker_order_id !== null) {
    return refused(refuse(409, "already_placed", `this order was already ${sent}, as the Broker's order ${row.broker_order_id}`));
  }
  const sentAt = now();
  if (row.sent_at === null && sentAt.getTime() - Date.parse(row.previewed_at) > ORDER_PREVIEW_TTL_MS) {
    return refused(refuse(409, "stale_preview", "the Order Preview is no longer fresh: preview the order again"));
  }
  // An Order Preview's warnings stop the first send until a person acknowledges exactly them
  // (#26); a Plugin never can. A resend under the same id is the order already acknowledged.
  const previewWarnings = (JSON.parse(row.preview) as BrokerOrderPreview).warnings ?? [];
  if (previewWarnings.length > 0) {
    const acknowledged = asWarnings(acknowledgedWarnings);
    warnings = { warnings: previewWarnings, acknowledgedWarnings: row.sent_at === null ? acknowledged : null };
    if (row.sent_at === null) {
      const stop = warningsStop(cause, previewWarnings, acknowledged);
      if (stop) return refused(stop);
    }
  }
  if (row.sent_at !== null && sentAt.getTime() - Date.parse(row.sent_at) > ORDER_RESEND_WINDOW_MS) {
    return refused(
      refuse(409, "resend_expired", "this order was first sent too long ago to send again: check the Broker's open orders, then preview it again")
    );
  }
  // Marked as sent before the first attempt, so it can be sent again with the same Client
  // Order ID even if the server stops partway through.
  db.prepare("UPDATE orders SET sent_at = IFNULL(sent_at, ?) WHERE client_order_id = ?").run(sentAt.toISOString(), clientOrderId);

  const request: BrokerOrderRequest = { ...order, clientOrderId };
  const attempt = () => (replaces === null ? broker.placeOrder(link.accountId, request) : broker.replaceOrder(link.accountId, replaces, request));
  let lastError: unknown;
  for (let i = 0; i < sendAttempts; i++) {
    if (i > 0) {
      const stopped = mayTrade(cause, admit, portfolioId);
      if (stopped) return refused(stopped);
    }
    try {
      const placed = await withTimeout(Promise.resolve().then(attempt), sendTimeoutMs);
      recordPlaced(portfolioId, clientOrderId, placed);
      // The order a replacement replaced is no longer working, if it was one of the core's.
      if (replaces !== null && placed.id !== replaces) {
        db.prepare("UPDATE orders SET status = 'cancelled' WHERE portfolio_id = ? AND broker_order_id = ?").run(portfolioId, replaces);
      }
      auditOrder(eventType, ctx, { outcome: "ok", brokerOrder: placed }, warnings);
      return { ok: true, environment: link.environment, order: placed };
    } catch (err) {
      lastError = err;
    }
  }
  const failure = refuse(
    502,
    "broker_failed",
    `the Broker didn't confirm the order after ${sendAttempts} attempts (${message(lastError)}). ` +
      `It may or may not have been ${sent}; sending it again is safe, since it goes with the same Client Order ID.`
  );
  auditOrder(eventType, ctx, { outcome: "failed", reason: failure.reason, error: failure.error }, warnings);
  return failure;
}

/** An acknowledgement as a request carries it: a list of warnings, or null when it is anything else. */
function asWarnings(raw: unknown): string[] | null {
  return Array.isArray(raw) && raw.every((w) => typeof w === "string") ? raw : null;
}

/**
 * Why an order whose Order Preview has `warnings` can't be sent (#26), or null when it can: a
 * person's acknowledgement must name exactly those warnings, in order, and a Plugin's order is
 * never sent past them, whatever it says it acknowledges.
 */
function warningsStop(cause: OrderCause, warnings: string[], acknowledged: string[] | null): OrderRefusal | null {
  const list = warnings.map((w) => `"${w}"`).join("; ");
  if (cause.kind === "plugin") {
    return {
      ...refuse(
        409,
        "preview_warnings",
        `the Order Preview has warnings (${list}), and a Plugin can never send an order past them: change the order so its preview has none, or leave it to a person`
      ),
      warnings,
    };
  }
  if (acknowledged && JSON.stringify(acknowledged) === JSON.stringify(warnings)) return null;
  return {
    ...refuse(409, "preview_warnings", `the Order Preview has warnings, so the order is sent only once you've read them and acknowledged them: ${list}`),
    warnings,
  };
}

/**
 * How far the order previewed under `clientOrderId` got: when it was first sent to its Broker
 * (null if never, so it can't have reached it), and the Broker's id and status once it answered.
 * A caller that keeps a Client Order ID (a Pending Order, eodgooch/OpenTerminal#202) must send a sent order again under
 * that id rather than preview it afresh as a second order. Null for an unknown id.
 */
export function sentOrder(clientOrderId: string): { sentAt: string | null; brokerOrderId: string | null; status: string | null } | null {
  const row = db.prepare("SELECT sent_at, broker_order_id, status FROM orders WHERE client_order_id = ?").get(clientOrderId) as
    | { sent_at: string | null; broker_order_id: string | null; status: string | null }
    | undefined;
  return row ? { sentAt: row.sent_at, brokerOrderId: row.broker_order_id, status: row.status } : null;
}

/**
 * The Order Preview made under `clientOrderId` while it can still be first sent: never sent and
 * fresh (ORDER_PREVIEW_TTL_MS). Null otherwise, or for an unknown id.
 */
export function unsentFreshPreview(clientOrderId: string, now: Date): BrokerOrderPreview | null {
  const row = db.prepare("SELECT preview, previewed_at, sent_at FROM orders WHERE client_order_id = ?").get(clientOrderId) as
    | { preview: string; previewed_at: string; sent_at: string | null }
    | undefined;
  if (!row || row.sent_at !== null || now.getTime() - Date.parse(row.previewed_at) > ORDER_PREVIEW_TTL_MS) return null;
  return JSON.parse(row.preview) as BrokerOrderPreview;
}

/**
 * A Linked Portfolio's working orders as its Broker reports them (eodgooch/OpenTerminal#200), including ones placed
 * outside El Dorado, each with who placed it through the core (null when no one did). A
 * read, so the Trading Switch doesn't block it; it needs the Broker to be available. Given an
 * `admit` check (a Plugin asking, eodgooch/OpenTerminal#203), that is asked first.
 */
export async function listOpenOrders(
  registry: BrokerRegistry,
  portfolioId: number,
  { sendTimeoutMs = ORDER_SEND_TIMEOUT_MS, admit }: OrderOptions = {}
): Promise<OpenOrdersResult> {
  const notAdmitted = admit ? askAdmit(admit, portfolioId) : null;
  if (notAdmitted) return notAdmitted;
  const reached = reach(registry, portfolioId);
  if (reached.refusal) return reached.refusal;
  const { link, broker } = reached;
  let working: BrokerOrder[];
  try {
    working = await withTimeout(Promise.resolve().then(() => broker.orders(link.accountId)), sendTimeoutMs);
  } catch (err) {
    return refuse(502, "broker_failed", `the Broker couldn't list its open orders: ${message(err)}`);
  }
  for (const o of working) followApproval(portfolioId, o.approvalId, o.id, o.status);
  // Matched by the Broker's order id, or by Client Order ID for an order whose send was never answered.
  const causeOf = db.prepare(
    "SELECT cause FROM orders WHERE portfolio_id = ? AND (broker_order_id = ? OR (broker_order_id IS NULL AND client_order_id = ?)) LIMIT 1"
  );
  const orders = working.map((o) => {
    const row = causeOf.get(portfolioId, o.id, o.clientOrderId ?? null) as { cause: string } | undefined;
    return { ...o, placedBy: row ? (JSON.parse(row.cause) as OrderCause) : null };
  });
  return { ok: true, environment: link.environment, orders };
}

function auditCancel(ctx: { cause: OrderCause; portfolioId: number; link: PortfolioLink | null; brokerOrderId: string }, outcome: AuditOutcome): void {
  const where = ctx.link ? ` (${ctx.link.environment})` : "";
  const status = outcome.outcome === "ok" ? "" : ` ${outcome.outcome}: ${outcome.error}`;
  writeAuditLog({
    userId: portfolioUser(ctx.portfolioId),
    eventType: "order_cancel",
    summary: truncateSummary(`Cancel ${ctx.brokerOrderId}${where}${status}`),
    detail: {
      cause: ctx.cause,
      portfolioId: ctx.portfolioId,
      brokerId: ctx.link?.brokerId ?? null,
      accountId: ctx.link?.accountId ?? null,
      environment: ctx.link?.environment ?? null,
      brokerOrderId: ctx.brokerOrderId,
      ...outcome,
    },
  });
}

/**
 * Cancels a working order, the Broker's `brokerOrderId`, at a Linked Portfolio's Broker (eodgooch/OpenTerminal#200),
 * after steps 1 and 2 above (the Trading Switch, the Broker available). Sent once: a cancel
 * that fails is reported, so the user can check the open orders and try again. Every outcome
 * is an `order_cancel` Audit Log Entry naming `cause`.
 */
export async function cancelOrder(
  registry: BrokerRegistry,
  { portfolioId, brokerOrderId, cause }: { portfolioId: number; brokerOrderId: string; cause: OrderCause },
  { sendTimeoutMs = ORDER_SEND_TIMEOUT_MS, admit }: OrderOptions = {}
): Promise<PlaceResult> {
  const reached = reachToTrade(registry, portfolioId, cause, admit);
  const ctx = { cause, portfolioId, link: reached.link, brokerOrderId };
  if (reached.refusal) {
    auditCancel(ctx, { outcome: "refused", reason: reached.refusal.reason, error: reached.refusal.error });
    return reached.refusal;
  }
  const { link, broker } = reached;
  try {
    const cancelled = await withTimeout(Promise.resolve().then(() => broker.cancelOrder(link.accountId, brokerOrderId)), sendTimeoutMs);
    // Approved just before it was cancelled, the order may have a new id (#130).
    followApproval(portfolioId, cancelled.approvalId, cancelled.id, cancelled.status);
    db.prepare("UPDATE orders SET status = ? WHERE portfolio_id = ? AND broker_order_id = ?").run(cancelled.status, portfolioId, brokerOrderId);
    auditCancel(ctx, { outcome: "ok", brokerOrder: cancelled });
    return { ok: true, environment: link.environment, order: cancelled };
  } catch (err) {
    const failure = refuse(
      502,
      "broker_failed",
      `the Broker couldn't cancel the order (${message(err)}). It may or may not have been cancelled: check the open orders.`
    );
    auditCancel(ctx, { outcome: "failed", reason: failure.reason, error: failure.error });
    return failure;
  }
}

type FillRow = { symbol: string; side: string; quantity: number; price: number; executed_at: string; instrument_type: string; option_type: string | null; strike: number | null; expiration: string | null; broker_fill_id: string };

/** Writes a fill's Audit Log Entry, naming the cause of the order it filled. */
function auditFill(portfolioId: number, order: { client_order_id: string; cause: string }, brokerOrderId: string, fill: FillRow): void {
  writeAuditLog({
    userId: portfolioUser(portfolioId),
    eventType: "order_fill",
    summary: truncateSummary(`Fill ${fill.side} ${fill.quantity} ${fill.symbol} @ ${fill.price}`),
    detail: {
      cause: JSON.parse(order.cause) as OrderCause,
      portfolioId,
      clientOrderId: order.client_order_id,
      brokerOrderId,
      fill: {
        id: fill.broker_fill_id,
        symbol: fill.symbol,
        instrumentType: fill.instrument_type,
        optionType: fill.option_type,
        strike: fill.strike,
        expiration: fill.expiration,
        side: fill.side,
        quantity: fill.quantity,
        price: fill.price,
        executedAt: fill.executed_at,
      },
    },
  });
}

const FILL_COLUMNS = "symbol, side, quantity, price, executed_at, instrument_type, option_type, strike, expiration, broker_fill_id";

/**
 * Records the Broker's answer to a placed order. A fill imported before the answer arrived (a
 * Broker that streams a fill while it is still answering) couldn't be tied to the order then,
 * so it is audited now; one imported later is audited by auditImportedFill.
 */
function recordPlaced(portfolioId: number, clientOrderId: string, placed: BrokerOrder): void {
  db.transaction(() => {
    const before = db.prepare("SELECT client_order_id, cause, broker_order_id FROM orders WHERE client_order_id = ?").get(clientOrderId) as
      | { client_order_id: string; cause: string; broker_order_id: string | null }
      | undefined;
    // Gone when its Portfolio was deleted while the order was being sent.
    if (!before) return;
    db.prepare("UPDATE orders SET broker_order_id = ?, status = ? WHERE client_order_id = ?").run(placed.id, placed.status, clientOrderId);
    if (before.broker_order_id === placed.id) return;
    const earlier = db
      .prepare(`SELECT ${FILL_COLUMNS} FROM transactions WHERE portfolio_id = ? AND broker_order_id = ? ORDER BY id`)
      .all(portfolioId, placed.id) as FillRow[];
    for (const fill of earlier) auditFill(portfolioId, before, placed.id, fill);
  })();
}

/**
 * An order the core sent that waited for the user's approval (#130) may get a new id from its
 * Broker once approved, which then names the old one as its `approvalId`: the core's order takes
 * the new id, so its cause and its fills are known by it. Does nothing for any other order.
 */
export function followApproval(portfolioId: number, approvalId: string | null | undefined, brokerOrderId: string, status: string = "open"): void {
  if (!approvalId || approvalId === brokerOrderId) return;
  db.prepare("UPDATE orders SET broker_order_id = ?, status = ? WHERE portfolio_id = ? AND broker_order_id = ? AND status = 'awaiting_approval'").run(
    brokerOrderId,
    status,
    portfolioId,
    approvalId
  );
}

/**
 * Writes the Audit Log Entry for a fill just imported into a Linked Portfolio, when it fills an
 * order the core placed. Called by the fill import (linkedPortfolioFills.ts) once per fill it
 * adds, so a fill fetched again is never audited twice.
 */
export function auditImportedFill(portfolioId: number, brokerFillId: string): void {
  const fill = db
    .prepare(`SELECT ${FILL_COLUMNS}, broker_order_id FROM transactions WHERE portfolio_id = ? AND broker_fill_id = ?`)
    .get(portfolioId, brokerFillId) as (FillRow & { broker_order_id: string | null }) | undefined;
  if (!fill?.broker_order_id) return;
  const order = db
    .prepare("SELECT client_order_id, cause FROM orders WHERE portfolio_id = ? AND broker_order_id = ?")
    .get(portfolioId, fill.broker_order_id) as { client_order_id: string; cause: string } | undefined;
  if (order) auditFill(portfolioId, order, fill.broker_order_id, fill);
}
