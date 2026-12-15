// @ts-check
// The paper broker (ADR-0011, eodgooch/OpenTerminal#196): a Broker that simulates accounts and fills in memory. It is
// the reference implementation of the Plugin API's Broker contract, the fixture the core's
// Broker work is tested against, and a paper-trading Broker in its own right.
//
// It has no market data, so it fills simply:
//   - a limit order fills in full at its limit price, at once if the Market Session now (from
//     @crimsoncowlabs/el-dorado-market-calendar, ADR-0012) is one of the order's sessions (`core` when it
//     names none, Plugin API 1.4.0, ADR-0013); otherwise it rests `open` and fills on the first
//     `orders`, `positions` or `fills` call (or a replace or cancel, which then finds it filled)
//     made during one of them. Day orders never expire;
//   - outside `core` it takes only the symbols in PAPER_EXTENDED_HOURS_SYMBOLS, refusing the
//     rest in its Order Preview, as a real Broker refuses a symbol it doesn't trade overnight;
//   - a market order fills at the average price of the account's position in that instrument,
//     and is rejected when the account doesn't hold it (there is no price to fill at);
//   - a stop or stop-limit order stays working until it is replaced or cancelled;
//   - a multi-leg order's net price (limitPrice, a debit or a credit) is booked on its first
//     BUY Leg for a debit or its first SELL Leg for a credit, and its other Legs fill at 0;
//   - option fees are $0.65 a contract, equity trades are free;
//   - its Order Preview warns of an order that needs more buying power than the account has
//     (cash times its margin multiple), which the core then sends only once a person has
//     acknowledged the warning (#26); sent, it still fills;
//   - each fill is also streamed, as it happens, to the account's subscribeFills listeners.
// Positions are valued at their average price. State lives for the life of the server process
// and starts from the same seed every time.

/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").AccountType} AccountType */
/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").Broker} Broker */
/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerFill} BrokerFill */
/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerLimits} BrokerLimits */
/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerOrder} BrokerOrder */
/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerOrderLeg} BrokerOrderLeg */
/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerOrderRequest} BrokerOrderRequest */
/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerPosition} BrokerPosition */
/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerSession} BrokerSession */

import { BROKER_SESSIONS } from "@crimsoncowlabs/el-dorado-plugin-api";
import { marketSession } from "@crimsoncowlabs/el-dorado-market-calendar";

/**
 * @typedef {{
 *   symbol: string;
 *   instrumentType: "EQUITY" | "OPTION";
 *   optionType: "CALL" | "PUT" | null;
 *   strike: number | null;
 *   expiration: string | null;
 *   quantity: number;
 *   averagePrice: number;
 *   multiplier: number;
 * }} Holding
 */

/**
 * @typedef {{
 *   id: string;
 *   name: string;
 *   accountType: AccountType;
 *   cash: number;
 *   marginMultiple: number;
 *   positions: Holding[];
 *   fills: BrokerFill[];
 *   orders: BrokerOrder[];
 *   listeners: Set<(fill: BrokerFill) => void>;
 * }} PaperAccount
 */

/** @type {BrokerLimits} */
export const PAPER_BROKER_LIMITS = Object.freeze({
  maxLegs: 4,
  instrumentTypes: Object.freeze(/** @type {const} */ (["EQUITY", "OPTION"])),
  orderTypes: Object.freeze(/** @type {const} */ (["market", "limit", "stop", "stop_limit"])),
  timeInForce: Object.freeze(/** @type {const} */ (["day", "gtc"])),
  // Plugin API 1.4.0 (ADR-0013): core only, core with early and late, or all four sessions.
  sessions: Object.freeze([
    Object.freeze(/** @type {BrokerSession[]} */ (["core"])),
    Object.freeze(/** @type {BrokerSession[]} */ (["early", "core", "late"])),
    Object.freeze(/** @type {BrokerSession[]} */ (["overnight", "early", "core", "late"])),
  ]),
});

/**
 * The symbols the paper broker trades outside `core`, a small fixed stand-in for a real Broker's
 * list (tastytrade's overnight list is S&P 500 and Nasdaq-100 names and select ETFs).
 */
export const PAPER_EXTENDED_HOURS_SYMBOLS = Object.freeze(["SPY", "QQQ", "IWM", "DIA", "AAPL", "MSFT", "NVDA", "AMZN", "GOOGL", "META", "TSLA"]);

/** Fees per option contract; equity trades are free. */
export const OPTION_FEE_PER_CONTRACT = 0.65;

const OPTION_MULTIPLIER = 100;
const WORKING = new Set(["pending", "open", "partially_filled"]);

/** @param {number} n */
const cents = (n) => Math.round(n * 100) / 100;

/**
 * One seeded opening fill. A spread's two Legs share `orderId`.
 * @param {string} id
 * @param {Omit<BrokerFill, "id" | "optionType" | "strike" | "expiration"> & Partial<BrokerFill>} fill
 * @returns {BrokerFill}
 */
const seedFill = (id, fill) => ({
  optionType: null,
  strike: null,
  expiration: null,
  fees: fill.instrumentType === "OPTION" ? cents(fill.quantity * OPTION_FEE_PER_CONTRACT) : 0,
  ...fill,
  id,
});

/**
 * The accounts every paper broker starts with: one login with a margin account and an IRA, each
 * reporting its Account Type (Plugin API 2.5.0, #54). Their positions are the seed fills, applied in order.
 * @returns {Array<{ id: string; name: string; accountType: AccountType; cash: number; marginMultiple: number; fills: BrokerFill[] }>}
 */
function seedAccounts() {
  const spread = { symbol: "SPY", instrumentType: /** @type {const} */ ("OPTION"), optionType: /** @type {const} */ ("PUT"), expiration: "2027-01-15", quantity: 2, orderId: "SEED-3", executedAt: "2026-04-01T14:30:00.000Z" };
  return [
    {
      id: "PAPER-MARGIN",
      name: "Paper margin",
      accountType: /** @type {const} */ ("taxable"),
      cash: 25_000,
      marginMultiple: 2,
      fills: [
        seedFill("SEED-F1", { orderId: "SEED-1", symbol: "AAPL", instrumentType: "EQUITY", side: "BUY", quantity: 100, price: 185.2, executedAt: "2026-01-15T14:30:00.000Z" }),
        seedFill("SEED-F2", { orderId: "SEED-2", symbol: "MSFT", instrumentType: "EQUITY", side: "BUY", quantity: 20, price: 410, executedAt: "2026-02-10T14:30:00.000Z" }),
        seedFill("SEED-F3", { ...spread, strike: 520, side: "SELL", price: 6.4 }),
        seedFill("SEED-F4", { ...spread, strike: 510, side: "BUY", price: 4.1 }),
      ],
    },
    {
      id: "PAPER-IRA",
      name: "Paper IRA",
      accountType: /** @type {const} */ ("traditional_ira"),
      cash: 10_000,
      marginMultiple: 1,
      fills: [
        seedFill("SEED-F5", { orderId: "SEED-5", symbol: "VTI", instrumentType: "EQUITY", side: "BUY", quantity: 40, price: 250, executedAt: "2026-01-20T14:30:00.000Z" }),
      ],
    },
  ];
}

/** @param {{ instrumentType: string; symbol: string; optionType?: string | null; strike?: number | null; expiration?: string | null }} i */
const instrumentKey = (i) =>
  JSON.stringify(i.instrumentType === "OPTION" ? [i.instrumentType, i.symbol, i.optionType, i.strike, i.expiration] : [i.instrumentType, i.symbol]);

/**
 * Moves a position by one fill: an add averages the price in, a reduce keeps it, and a fill
 * that crosses zero opens the rest at the fill's price. A position that reaches zero is removed.
 * @param {Holding[]} positions
 * @param {BrokerFill} fill
 */
function applyToPositions(positions, fill) {
  const key = instrumentKey(fill);
  const signed = fill.side === "BUY" ? fill.quantity : -fill.quantity;
  const index = positions.findIndex((p) => instrumentKey(p) === key);
  if (index === -1) {
    const isOption = fill.instrumentType === "OPTION";
    positions.push({
      symbol: fill.symbol,
      instrumentType: fill.instrumentType,
      optionType: isOption ? fill.optionType ?? null : null,
      strike: isOption ? fill.strike ?? null : null,
      expiration: isOption ? fill.expiration ?? null : null,
      quantity: signed,
      averagePrice: fill.price,
      multiplier: isOption ? OPTION_MULTIPLIER : 1,
    });
    return;
  }
  const p = positions[index];
  const quantity = p.quantity + signed;
  if (quantity === 0) {
    positions.splice(index, 1);
  } else if (Math.sign(p.quantity) === Math.sign(signed)) {
    p.averagePrice = (p.averagePrice * p.quantity + fill.price * signed) / quantity;
    p.quantity = quantity;
  } else {
    if (Math.sign(quantity) !== Math.sign(p.quantity)) p.averagePrice = fill.price;
    p.quantity = quantity;
  }
}

/** @param {BrokerOrderLeg} leg */
const multiplierOf = (leg) => (leg.instrumentType === "OPTION" ? OPTION_MULTIPLIER : 1);

/** @param {unknown} n */
const isPrice = (n) => typeof n === "number" && Number.isFinite(n) && n >= 0;

/**
 * The first reason the paper broker can't carry `order`, or null when it can.
 * @param {BrokerOrderRequest} order
 * @returns {string | null}
 */
function orderProblem(order) {
  const legs = Array.isArray(order.legs) ? order.legs : [];
  if (legs.length < 1 || legs.length > PAPER_BROKER_LIMITS.maxLegs) return `an order has 1 to ${PAPER_BROKER_LIMITS.maxLegs} Legs`;
  for (const leg of legs) {
    if (!PAPER_BROKER_LIMITS.instrumentTypes.includes(leg.instrumentType)) return `the paper broker doesn't trade ${leg.instrumentType}`;
    if (typeof leg.symbol !== "string" || leg.symbol === "") return "every Leg needs a symbol";
    if (leg.side !== "BUY" && leg.side !== "SELL") return "every Leg is a BUY or a SELL";
    if (typeof leg.quantity !== "number" || !Number.isFinite(leg.quantity) || leg.quantity <= 0) return "every Leg's quantity is more than 0";
    if (leg.instrumentType === "OPTION" && (!leg.optionType || !isPrice(leg.strike) || !leg.expiration)) {
      return "an option Leg needs its option type, strike and expiration";
    }
  }
  if (!PAPER_BROKER_LIMITS.orderTypes.includes(order.type)) return `the paper broker doesn't take ${order.type} orders`;
  if (!PAPER_BROKER_LIMITS.timeInForce.includes(order.timeInForce)) return `the paper broker doesn't take ${order.timeInForce} orders`;
  if ((order.type === "limit" || order.type === "stop_limit") && !isPrice(order.limitPrice)) return `a ${order.type} order needs a limit price`;
  if ((order.type === "stop" || order.type === "stop_limit") && !isPrice(order.stopPrice)) return `a ${order.type} order needs a stop price`;
  return null;
}

/** @param {{ sessions?: readonly BrokerSession[] | null }} order @returns {readonly BrokerSession[]} */
const sessionsOf = (order) => order.sessions ?? ["core"];

/**
 * A set of sessions in BROKER_SESSIONS order, or null when it repeats one or names another.
 * @param {readonly BrokerSession[]} set
 */
const setKey = (set) => {
  const ordered = BROKER_SESSIONS.filter((s) => set.includes(s));
  return ordered.length === set.length ? ordered.join("+") : null;
};

/**
 * Why the paper broker can't take `order` in the sessions it names, or null when it can.
 * @param {BrokerOrderRequest} order
 * @returns {string | null}
 */
function sessionsProblem(order) {
  const sessions = sessionsOf(order);
  if (sessions.length === 1 && sessions[0] === "core") return null;
  const declared = PAPER_BROKER_LIMITS.sessions ?? [];
  const key = setKey(sessions);
  if (key === null || !declared.some((set) => setKey(set) === key)) return `the paper broker doesn't take orders in ${sessions.join("+") || "no session"}`;
  if (order.type !== "limit" || !Array.isArray(order.legs) || order.legs.length !== 1 || order.legs[0].instrumentType !== "EQUITY") {
    return "outside core the paper broker takes only single-leg equity limit orders";
  }
  const { symbol } = order.legs[0];
  if (!PAPER_EXTENDED_HOURS_SYMBOLS.includes(symbol)) return `the paper broker trades ${symbol} only in core, not ${sessions.join("+")}`;
  return null;
}

/**
 * Builds a paper broker with fresh seeded accounts.
 * @param {{ now?: () => Date; accountPrefix?: string }} [options] `now` is the clock fills and
 *   orders are stamped with. `accountPrefix` goes before each account's id, so one User's paper
 *   accounts are never another's (#65).
 * @returns {Broker}
 */
export function createPaperBroker({ now = () => new Date(), accountPrefix = "" } = {}) {
  /** @type {Map<string, PaperAccount>} */
  const accounts = new Map();
  for (const seed of seedAccounts()) {
    /** @type {Holding[]} */
    const positions = [];
    for (const fill of seed.fills) applyToPositions(positions, fill);
    const id = `${accountPrefix}${seed.id}`;
    accounts.set(id, { id, name: seed.name, accountType: seed.accountType, cash: seed.cash, marginMultiple: seed.marginMultiple, positions, fills: seed.fills, orders: [], listeners: new Set() });

  }
  let nextId = 1;

  /** @param {string} accountId */
  function account(accountId) {
    const a = accounts.get(accountId);
    if (!a) throw new Error(`no paper account "${accountId}"`);
    return a;
  }

  /** The price a market order fills at: the average price of the position it trades.
   * @param {PaperAccount} a @param {BrokerOrderLeg} leg */
  function markOf(a, leg) {
    const key = instrumentKey(leg);
    return a.positions.find((p) => instrumentKey(p) === key)?.averagePrice ?? null;
  }

  /** @param {BrokerOrderRequest} order */
  const feesOf = (order) => cents(order.legs.reduce((sum, leg) => sum + (leg.instrumentType === "OPTION" ? leg.quantity * OPTION_FEE_PER_CONTRACT : 0), 0));

  /**
   * Each Leg's fill price, or the reason there's none. A single Leg fills at the limit price
   * (or its mark, for a market order); see the top of this file for a multi-leg order.
   * @param {PaperAccount} a @param {BrokerOrderRequest} order
   * @returns {{ prices: number[] } | { reason: string }}
   */
  function fillPrices(a, order) {
    const net = order.type === "limit" ? order.limitPrice : null;
    if (order.legs.length === 1 || net == null) {
      const prices = [];
      for (const leg of order.legs) {
        const price = order.legs.length === 1 && net != null ? net : markOf(a, leg);
        if (price === null) return { reason: `the paper broker has no price for ${leg.symbol}` };
        prices.push(price);
      }
      return { prices };
    }
    const bookedSide = order.priceEffect === "credit" ? "SELL" : "BUY";
    let booked = order.legs.findIndex((leg) => leg.side === bookedSide);
    if (booked === -1) booked = 0;
    return { prices: order.legs.map((_, i) => (i === booked ? net : 0)) };
  }

  /** @param {BrokerOrderRequest} order @param {number[]} prices */
  const cashEffect = (order, prices) =>
    order.legs.reduce((sum, leg, i) => sum + (leg.side === "BUY" ? -1 : 1) * prices[i] * leg.quantity * multiplierOf(leg), 0);

  /**
   * The warning for an order that needs more buying power than the account has (#26), so the
   * core's rule that a person acknowledges an Order Preview's warnings before the order is sent
   * can be tried without credentials. The paper broker still fills such an order if it is sent.
   * @param {PaperAccount} a @param {number | null} effect
   * @returns {string[]}
   */
  function buyingPowerWarnings(a, effect) {
    const buyingPower = cents(a.cash * a.marginMultiple);
    // An order that frees buying power (a sale) never warns, even from an account already short of it.
    if (effect === null || effect >= 0 || -effect <= buyingPower) return [];
    return [`this order needs $${(-effect).toFixed(2)} of buying power, more than the account's $${buyingPower.toFixed(2)}`];
  }

  /** @param {BrokerOrder} o */
  const copy = (o) => structuredClone(o);

  /**
   * Whether a limit order may fill now: the Market Session now is one of its sessions.
   * @param {BrokerOrder} order
   */
  const inSession = (order) => {
    const { equity } = marketSession(now());
    return sessionsOf(order).some((s) => s === equity);
  };

  /**
   * Takes an order: rejects it, fills it at once, or leaves it working.
   * @param {PaperAccount} a @param {BrokerOrderRequest} request @returns {BrokerOrder}
   */
  function take(a, request) {
    const existing = a.orders.find((o) => o.clientOrderId === request.clientOrderId);
    if (existing) return existing;
    /** @type {BrokerOrder} */
    const order = {
      id: `PAPER-${nextId++}`,
      clientOrderId: request.clientOrderId,
      status: "open",
      legs: structuredClone(request.legs ?? []),
      type: request.type,
      timeInForce: request.timeInForce,
      limitPrice: request.limitPrice ?? null,
      stopPrice: request.stopPrice ?? null,
      priceEffect: request.priceEffect ?? null,
      ...(request.sessions ? { sessions: [...request.sessions] } : {}),
      submittedAt: now().toISOString(),
      rejectReason: null,
    };
    a.orders.push(order);
    const problem = orderProblem(request) ?? sessionsProblem(request);
    if (problem) return Object.assign(order, { status: "rejected", rejectReason: problem });
    if (order.type === "stop" || order.type === "stop_limit") return order;
    const priced = fillPrices(a, order);
    if ("reason" in priced) return Object.assign(order, { status: "rejected", rejectReason: priced.reason });
    if (order.type === "limit" && !inSession(order)) return order;
    fill(a, order, priced.prices);
    return order;
  }

  /**
   * Fills the limit orders resting until one of their sessions, now that it is one.
   * @param {PaperAccount} a
   */
  function fillResting(a) {
    for (const order of a.orders) {
      if (order.status !== "open" || order.type !== "limit" || !inSession(order)) continue;
      const priced = fillPrices(a, order);
      if ("reason" in priced) Object.assign(order, { status: "rejected", rejectReason: priced.reason });
      else fill(a, order, priced.prices);
    }
  }

  /**
   * Books an order's fills now, at `prices`, one per Leg, and marks it filled.
   * @param {PaperAccount} a @param {BrokerOrder} order @param {number[]} prices
   */
  function fill(a, order, prices) {
    const executedAt = now().toISOString();
    order.legs.forEach((leg, i) => {
      /** @type {BrokerFill} */
      const booked = {
        id: `PAPER-F${nextId++}`,
        orderId: order.id,
        symbol: leg.symbol,
        instrumentType: leg.instrumentType,
        optionType: leg.instrumentType === "OPTION" ? leg.optionType ?? null : null,
        strike: leg.instrumentType === "OPTION" ? leg.strike ?? null : null,
        expiration: leg.instrumentType === "OPTION" ? leg.expiration ?? null : null,
        side: leg.side,
        quantity: leg.quantity,
        price: prices[i],
        executedAt,
        fees: leg.instrumentType === "OPTION" ? cents(leg.quantity * OPTION_FEE_PER_CONTRACT) : 0,
      };
      a.fills.push(booked);
      applyToPositions(a.positions, booked);
      for (const listener of a.listeners) {
        try {
          listener(structuredClone(booked));
        } catch {
          // A subscriber's failure is its own; the order has filled either way.
        }
      }
    });
    a.cash = cents(a.cash + cashEffect(order, prices) - feesOf(order));
    order.status = "filled";
  }

  /** @param {PaperAccount} a @param {string} orderId */
  function workingOrder(a, orderId) {
    const order = a.orders.find((o) => o.id === orderId);
    if (!order) throw new Error(`no order "${orderId}" in paper account "${a.id}"`);
    if (!WORKING.has(order.status)) throw new Error(`order "${orderId}" isn't working (it is ${order.status})`);
    return order;
  }

  return {
    name: "Paper broker",
    limits: PAPER_BROKER_LIMITS,
    async accounts() {
      return [...accounts.values()].map((a) => ({ id: a.id, name: a.name, environment: /** @type {const} */ ("sandbox"), accountType: a.accountType }));
    },
    async balances(accountId) {
      const a = account(accountId);
      const positionsValue = a.positions.reduce((sum, p) => sum + p.quantity * p.averagePrice * p.multiplier, 0);
      return { cash: a.cash, buyingPower: cents(a.cash * a.marginMultiple), netLiquidation: cents(a.cash + positionsValue), currency: "USD" };
    },
    // positions, fills and orders first fill the limit orders resting until one of their sessions.
    async positions(accountId) {
      const a = account(accountId);
      fillResting(a);
      return structuredClone(a.positions);
    },
    async fills(accountId, { since, until } = {}) {
      const a = account(accountId);
      fillResting(a);
      return structuredClone(a.fills.filter((f) => (since === undefined || f.executedAt >= since) && (until === undefined || f.executedAt < until)));
    },
    async orders(accountId) {
      const a = account(accountId);
      fillResting(a);
      return a.orders.filter((o) => WORKING.has(o.status)).map(copy);
    },
    async previewOrder(accountId, order) {
      const a = account(accountId);
      // An order it can't take in its sessions is refused outright, as a real Broker's Order
      // Preview refuses a symbol it doesn't trade overnight, so the core never places it.
      const refused = sessionsProblem(order);
      if (refused) throw new Error(refused);
      const problem = orderProblem(order);
      if (problem) return { buyingPowerEffect: null, fees: null, warnings: [problem] };
      const fees = feesOf(order);
      if (order.type === "stop" || order.type === "stop_limit") {
        const atStop = order.legs.length === 1 ? (order.type === "stop" ? order.stopPrice : order.limitPrice) ?? null : null;
        const leg = order.legs[0];
        const effect = atStop === null ? null : cents((leg.side === "BUY" ? -1 : 1) * atStop * leg.quantity * multiplierOf(leg));
        return { buyingPowerEffect: effect, fees, warnings: buyingPowerWarnings(a, effect) };
      }
      const priced = fillPrices(a, order);
      if ("reason" in priced) return { buyingPowerEffect: null, fees, warnings: [priced.reason] };
      const effect = cents(cashEffect(order, priced.prices));
      return { buyingPowerEffect: effect, fees, warnings: buyingPowerWarnings(a, effect) };
    },
    async placeOrder(accountId, order) {
      return copy(take(account(accountId), order));
    },
    async replaceOrder(accountId, orderId, order) {
      const a = account(accountId);
      // A repeated Client Order ID is the same replacement, so a retried replace is harmless.
      const existing = a.orders.find((o) => o.clientOrderId === order.clientOrderId);
      if (existing) return copy(existing);
      // An order whose session has begun has filled by now, as at a real Broker, so it can't be replaced.
      fillResting(a);
      const old = workingOrder(a, orderId);
      old.status = "cancelled";
      return copy(take(a, order));
    },
    async cancelOrder(accountId, orderId) {
      const a = account(accountId);
      fillResting(a);
      const order = workingOrder(a, orderId);
      order.status = "cancelled";
      return copy(order);
    },
    subscribeFills(accountId, onFill) {
      const { listeners } = account(accountId);
      // Wrapped, so subscribing the same function twice gives two independent subscriptions.
      /** @param {BrokerFill} fill */
      const listener = (fill) => onFill(fill);
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
