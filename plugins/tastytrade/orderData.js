// @ts-check
// tastytrade's orders as the Broker contract's shapes, and the contract's orders as tastytrade's
// order JSON (#207). Pure mapping, no I/O.
//
// Facts relied on (docs/research/tastytrade-api.md, "Orders"):
// - An order is `order-type` (Market, Limit, Stop, Stop Limit), `time-in-force` (Day, GTC; one
//   placed elsewhere may also be IOC, GTD, or extended-hours Ext, Ext Overnight, GTC Ext, GTC Ext Overnight),
//   `price` with `price-effect` (Debit or Credit) for Limit and Stop Limit, `stop-trigger` for
//   Stop and Stop Limit, `external-identifier`, and `legs`, each `instrument-type` (Equity,
//   Equity Option), `symbol`, `quantity` and `action` (Buy to Open, Sell to Open, Buy to Close,
//   Sell to Close). Prices go as decimal strings.
// - A Market order has no price, has one Leg, and isn't GTC. No two Legs share a symbol.
// - An equity option's symbol is its OCC symbol: the root padded to six characters, YYMMDD,
//   C or P, and the strike times 1,000 in eight digits.
// - A dry-run's (and a placed order's) answer carries `buying-power-effect` and
//   `fee-calculation`, each amount with its own `-effect`, and `warnings` (and, per the schema,
//   `errors`), each with a `message`.
import { decimal, instrumentOf, signed } from "./accountData.js";
import { decimalOfNumber, parseDecimal, toDecimalString, toNumber, withSign } from "./decimal.js";

/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerOrder} BrokerOrder */
/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerOrderLeg} BrokerOrderLeg */
/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerOrderPreview} BrokerOrderPreview */
/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerOrderRequest} BrokerOrderRequest */
/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerPosition} BrokerPosition */
/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerSession} BrokerSession */

const ORDER_TYPES = /** @type {const} */ ({ market: "Market", limit: "Limit", stop: "Stop", stop_limit: "Stop Limit" });
const TIME_IN_FORCE = /** @type {const} */ ({ day: "Day", gtc: "GTC" });

/**
 * tastytrade's order types as the contract's. Marketable Limit and Notional Market (placed
 * elsewhere) are shown as their nearest kind, so such a working order is still listed.
 * @type {Record<string, BrokerOrder["type"]>}
 */
const FROM_ORDER_TYPE = { Market: "market", Limit: "limit", Stop: "stop", "Stop Limit": "stop_limit", "Marketable Limit": "limit", "Notional Market": "market" };

/**
 * tastytrade's time-in-force as the contract's: what lasts past today is `gtc`, the rest `day`
 * (an IOC order placed elsewhere is shown as `day`, a GTD one as `gtc`; an extended-hours one
 * also carries its likely sessions, `LIKELY_SESSIONS`).
 * @param {unknown} tif
 * @returns {BrokerOrder["timeInForce"] | null}
 */
function fromTimeInForce(tif) {
  if (typeof tif !== "string") return null;
  if (tif === "GTC" || tif === "GTD" || tif.startsWith("GTC ")) return "gtc";
  if (tif === "Day" || tif === "IOC" || tif.startsWith("Ext")) return "day";
  return null;
}

/**
 * The Market Sessions (ADR-0013) a working order placed in tastytrade's own platform with an
 * extended-hours time-in-force likely works in, in `BROKER_SESSIONS` order. UNVERIFIED (#36):
 * this is the natural reading of each name, shown until the hand check (#5) is done; #6
 * replaces it with the confirmed table. Read side only: tastytrade's `limits` still declare no
 * sessions, so the core sends it `core` orders only, and `replaceOrder` still refuses these.
 * @type {Readonly<Record<string, readonly BrokerSession[]>>}
 */
const LIKELY_SESSIONS = {
  Ext: ["early", "core", "late"],
  "GTC Ext": ["early", "core", "late"],
  "Ext Overnight": ["overnight", "early", "core", "late"],
  "GTC Ext Overnight": ["overnight", "early", "core", "late"],
};

/**
 * A working order's `sessions` field for tastytrade time-in-force `tif`: its likely sessions
 * when it is extended-hours, else nothing, so the order works in `core` only.
 * @param {unknown} tif
 * @returns {{ sessions?: BrokerSession[] }}
 */
function likelySessions(tif) {
  return typeof tif === "string" && Object.hasOwn(LIKELY_SESSIONS, tif) ? { sessions: [...LIKELY_SESSIONS[tif]] } : {};
}

/**
 * tastytrade's statuses as the contract's. Received, Routed, In Flight and Contingent haven't
 * reached the exchange yet; Cancel Requested and Replace Requested are still working, but a
 * change to them is under way, so they are `pending` too.
 * @type {Record<string, BrokerOrder["status"]>}
 */
const FROM_STATUS = {
  Received: "pending",
  Routed: "pending",
  "In Flight": "pending",
  Contingent: "pending",
  "Cancel Requested": "pending",
  "Replace Requested": "pending",
  Live: "open",
  Filled: "filled",
  Cancelled: "cancelled",
  Expired: "expired",
  Rejected: "rejected",
  Removed: "cancelled",
  "Partially Removed": "cancelled",
};

/** The statuses `Broker.orders` lists. */
export const WORKING_STATUSES = new Set(["pending", "open", "partially_filled"]);

/**
 * A price from the core (a contract number) as tastytrade takes one: the exact decimal string
 * of its Decimal, so 0.85 goes as "0.85".
 * @param {number} n
 */
const decimalString = (n) => toDecimalString(decimalOfNumber(n));

/**
 * An option Leg's OCC symbol, "SPY   270115P00500000".
 * @param {BrokerOrderLeg} leg
 */
function occSymbol(leg) {
  const [yyyy, mm, dd] = String(leg.expiration).split("-");
  const strike = String(Math.round(Number(leg.strike) * 1000)).padStart(8, "0");
  return `${leg.symbol.trim().toUpperCase().padEnd(6, " ")}${yyyy.slice(2)}${mm}${dd}${leg.optionType === "CALL" ? "C" : "P"}${strike}`;
}

/** The symbol tastytrade knows a Leg's instrument by. @param {BrokerOrderLeg} leg */
const legSymbol = (leg) => (leg.instrumentType === "OPTION" ? occSymbol(leg) : leg.symbol.trim().toUpperCase());

/**
 * The first reason tastytrade won't take `order`, as its docs say, or null. The core has
 * already checked the order against the Broker's limits and its own shape rules.
 * @param {BrokerOrderRequest} order
 * @returns {string | null}
 */
export function orderProblem(order) {
  const legs = Array.isArray(order?.legs) ? order.legs : [];
  if (legs.length === 0) return "An order needs at least one Leg.";
  for (const leg of legs) {
    if (leg.instrumentType !== "EQUITY" && leg.instrumentType !== "OPTION") return `tastytrade's plugin doesn't trade ${leg.instrumentType}.`;
    if (!Number.isInteger(leg.quantity) || leg.quantity <= 0) return "tastytrade takes whole numbers of shares and contracts.";
    if (leg.instrumentType === "OPTION") {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(leg.expiration)) || !(Number(leg.strike) > 0) || (leg.optionType !== "CALL" && leg.optionType !== "PUT")) {
        return "An option Leg needs its option type, strike and expiration.";
      }
      if (leg.symbol.trim().length > 6) return `"${leg.symbol}" is too long to be an option's root symbol.`;
    }
  }
  if (new Set(legs.map(legSymbol)).size !== legs.length) return "tastytrade doesn't take an order with two Legs in the same option or stock.";
  if (order.type === "market" && order.timeInForce === "gtc") return "tastytrade takes a market order only for the day, not good 'til cancelled.";
  if (order.type === "market" && legs.length > 1) return "tastytrade takes a market order only with one Leg.";
  return null;
}

/**
 * Whether a Leg opens or closes: as the Leg says, or else it closes when the account holds the
 * instrument on the other side, at least as many as the Leg trades, and opens otherwise.
 * @param {BrokerOrderLeg} leg
 * @param {BrokerPosition[]} positions
 */
function opensOrCloses(leg, positions) {
  if (leg.positionEffect === "open" || leg.positionEffect === "close") return leg.positionEffect;
  const held = positions.find(
    (p) =>
      p.instrumentType === leg.instrumentType &&
      p.symbol.toUpperCase() === leg.symbol.trim().toUpperCase() &&
      (leg.instrumentType !== "OPTION" || (p.optionType === leg.optionType && p.strike === Number(leg.strike) && p.expiration === leg.expiration))
  );
  const closing = held && (leg.side === "BUY" ? held.quantity <= -leg.quantity : held.quantity >= leg.quantity);
  return closing ? "close" : "open";
}

/** Whether any Leg leaves open or close to the Broker, so the positions must be read. @param {BrokerOrderRequest} order */
export const needsPositions = (order) => order.legs.some((leg) => leg.positionEffect !== "open" && leg.positionEffect !== "close");

/**
 * The order's price-effect: as the order says, or for one Leg its side (a buy is a debit).
 * @param {BrokerOrderRequest} order
 */
function priceEffectOf(order) {
  if (order.priceEffect === "debit") return "Debit";
  if (order.priceEffect === "credit") return "Credit";
  return order.legs[0]?.side === "SELL" ? "Credit" : "Debit";
}

/**
 * The order-level fields of tastytrade's order JSON: type, time-in-force, prices and the
 * Client Order ID as its `external-identifier`.
 * @param {BrokerOrderRequest} order
 */
function orderFields(order) {
  /** @type {Record<string, unknown>} */
  const body = { "order-type": ORDER_TYPES[order.type], "time-in-force": TIME_IN_FORCE[order.timeInForce] };
  if ((order.type === "limit" || order.type === "stop_limit") && order.limitPrice != null) {
    body.price = decimalString(order.limitPrice);
    body["price-effect"] = priceEffectOf(order);
  }
  if ((order.type === "stop" || order.type === "stop_limit") && order.stopPrice != null) body["stop-trigger"] = decimalString(order.stopPrice);
  body["external-identifier"] = order.clientOrderId;
  return body;
}

/**
 * `order` as tastytrade's order JSON, for POST …/orders and …/orders/dry-run. A Leg that
 * doesn't say whether it opens or closes is decided from `positions`.
 * @param {BrokerOrderRequest} order
 * @param {BrokerPosition[]} positions
 */
export function toOrderBody(order, positions) {
  return {
    ...orderFields(order),
    legs: order.legs.map((leg) => {
      const effect = opensOrCloses(leg, positions);
      return {
        "instrument-type": leg.instrumentType === "OPTION" ? "Equity Option" : "Equity",
        symbol: legSymbol(leg),
        quantity: leg.quantity,
        action: `${leg.side === "BUY" ? "Buy" : "Sell"} to ${effect === "close" ? "Close" : "Open"}`,
      };
    }),
  };
}

/**
 * Whether tastytrade's order `raw` has the same Legs as `order` (instrument, side and
 * quantity, in any order): a replace may change only the price, type and time-in-force.
 * @param {any} raw
 * @param {BrokerOrderRequest} order
 */
export function sameLegs(raw, order) {
  const key = (/** @type {string} */ symbol, /** @type {string} */ side, /** @type {number} */ quantity) => `${symbol}|${side}|${quantity}`;
  const theirs = (Array.isArray(raw?.legs) ? raw.legs : []).map((/** @type {any} */ l) =>
    key(String(l?.symbol ?? "").toUpperCase(), String(l?.action ?? "").startsWith("Buy") ? "BUY" : "SELL", decimal(l?.quantity) ?? NaN)
  );
  const ours = order.legs.map((l) => key(legSymbol(l), l.side, l.quantity));
  return theirs.length === ours.length && [...theirs].sort().join("\n") === [...ours].sort().join("\n");
}

/**
 * Order `raw`'s tastytrade time-in-force if it is an extended-hours one (`Ext`, `Ext Overnight`,
 * `GTC Ext`, `GTC Ext Overnight`), else null. Such an order reads back with its likely sessions
 * (`LIKELY_SESSIONS`, unverified), but tastytrade declares no sessions it takes until #6
 * confirms that mapping, so a replacement would go as `Day` or `GTC` and quietly narrow the
 * order to core hours. Shares its prefixes with `fromTimeInForce`.
 * @param {any} raw
 * @returns {string | null}
 */
export function extendedHoursTimeInForce(raw) {
  const tif = raw?.["time-in-force"];
  return typeof tif === "string" && (tif.startsWith("Ext") || tif.startsWith("GTC Ext")) ? tif : null;
}

/**
 * A replacement for tastytrade's working order `raw`: `order`'s type, time-in-force, prices
 * and Client Order ID, with the original's own Legs, as tastytrade's replace asks.
 * @param {any} raw
 * @param {BrokerOrderRequest} order
 */
export function toReplaceBody(raw, order) {
  const body = orderFields(order);
  if ("price" in body && !order.priceEffect && (raw?.["price-effect"] === "Debit" || raw?.["price-effect"] === "Credit")) {
    body["price-effect"] = raw["price-effect"];
  }
  return {
    ...body,
    legs: raw.legs.map((/** @type {any} */ l) => ({ "instrument-type": l["instrument-type"], symbol: l.symbol, quantity: decimal(l.quantity), action: l.action })),
  };
}

/**
 * One leg of a tastytrade order as a Leg, or null for an instrument the contract doesn't carry.
 * @param {any} raw
 * @returns {BrokerOrderLeg | null}
 */
function toLeg(raw) {
  const instrument = instrumentOf(raw);
  const action = typeof raw?.action === "string" ? raw.action : "";
  const side = action.startsWith("Buy") ? "BUY" : action.startsWith("Sell") ? "SELL" : null;
  const quantity = decimal(raw?.quantity);
  if (!instrument || !side || quantity === null || quantity <= 0) return null;
  return {
    ...instrument,
    side,
    quantity,
    positionEffect: action.endsWith("to Open") ? "open" : action.endsWith("to Close") ? "close" : null,
  };
}

/** Whether any of the order's legs has been partly filled. @param {any[]} legs */
function partlyFilled(legs) {
  return legs.some((l) => {
    const remaining = decimal(l?.["remaining-quantity"]);
    const quantity = decimal(l?.quantity);
    return (Array.isArray(l?.fills) && l.fills.length > 0) || (remaining !== null && quantity !== null && remaining < quantity);
  });
}

/** An ISO 8601 time, normalised, or null. @param {unknown} at */
function isoTime(at) {
  if (typeof at !== "string") return null;
  const ms = Date.parse(at);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

/**
 * One tastytrade order as a BrokerOrder, or null for one the contract can't carry (futures,
 * crypto, an unknown type or status). An order placed outside El Dorado has no
 * external-identifier; its Client Order ID is then "".
 * @param {any} raw
 * @returns {BrokerOrder | null}
 */
export function toBrokerOrder(raw) {
  if (raw?.id === undefined || raw?.id === null) return null;
  /** @type {any[]} */
  const rawLegs = Array.isArray(raw.legs) ? raw.legs : [];
  /** @type {(BrokerOrderLeg | null)[]} */
  const legs = rawLegs.map(toLeg);
  const type = FROM_ORDER_TYPE[raw["order-type"]];
  const timeInForce = fromTimeInForce(raw["time-in-force"]);
  let status = FROM_STATUS[raw.status];
  if (legs.length === 0 || legs.some((l) => l === null) || !type || !timeInForce || !status) return null;
  if (status === "open" && partlyFilled(rawLegs)) status = "partially_filled";
  const effect = raw["price-effect"];
  return {
    id: String(raw.id),
    clientOrderId: typeof raw["external-identifier"] === "string" ? raw["external-identifier"] : "",
    status,
    legs: /** @type {BrokerOrderLeg[]} */ (legs),
    type,
    timeInForce,
    limitPrice: decimal(raw.price),
    stopPrice: decimal(raw["stop-trigger"]),
    priceEffect: effect === "Debit" ? "debit" : effect === "Credit" ? "credit" : null,
    submittedAt: isoTime(raw["received-at"]) ?? isoTime(raw["updated-at"]) ?? "",
    rejectReason: typeof raw["reject-reason"] === "string" && raw["reject-reason"] !== "" ? raw["reject-reason"] : null,
    ...likelySessions(raw["time-in-force"]),
  };
}

/**
 * A dry-run's answer (PlacedOrderResponse) as the Order Preview: the change in buying power
 * (negative when the order uses it), the total fees (a rebate negative), and every warning.
 * @param {any} data
 * @returns {BrokerOrderPreview}
 */
export function toPreview(data) {
  const feeCalculation = data?.["fee-calculation"];
  // A fee is what is charged: positive for a Debit, negative for a Credit (a rebate).
  const total = parseDecimal(feeCalculation?.["total-fees"]);
  const fees = total === null ? null : toNumber(withSign(total, feeCalculation["total-fees-effect"] === "Credit"));
  const messages = (/** @type {unknown} */ list) =>
    (Array.isArray(list) ? list : []).flatMap((w) => (typeof w?.message === "string" && w.message.trim() !== "" ? [w.message.trim()] : []));
  return {
    buyingPowerEffect: signed(data?.["buying-power-effect"], "change-in-buying-power"),
    fees,
    warnings: [...messages(data?.warnings), ...messages(data?.errors)],
  };
}
