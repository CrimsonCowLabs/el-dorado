// @ts-check
// The Broker contract's equity orders as Robinhood's (#130), and Robinhood's equity and option
// orders as the contract's (#130, #131). An option order as Robinhood takes it is in
// optionOrderData.js. Pure mapping, no I/O.
//
// Facts relied on (docs/research/robinhood-mcp-tools.json; no order has been seen live yet, #135):
// - Types are `market`, `limit`, `stop_market` and `stop_limit` when asked for. An order reads back
//   as `type` market or limit, with `trigger` "stop" for the two stop kinds.
// - Time-in-force is `gfd` or `gtc`. `market_hours` is `regular_hours`, `extended_hours` or
//   `all_day_hours`, the last two for limit orders only.
// - `side` is only ever asked for as buy or sell. A short sale reads back as `sell_short`, and a
//   sell can't be for more than the position's `shares_available_for_sells`: there is no way to ask
//   for a short sale, and El Dorado refuses one.
// - An order that needs the User's approval is answered with an `approval` in place of an order.
//   Once approved, the order has its own id, and the approval's id as its `ref_id`.
// - An option order has 1 to 4 `legs`, each trading `quantity` × its `ratio_quantity` contracts, and
//   its `price` is per share, as in the contract (see optionOrderData.js).
import { decimal, fromRobinhoodSymbol, toContract, toRobinhoodSymbol } from "./accountData.js";
import { RobinhoodError, robinhoodUrl } from "./http.js";

/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerOrder} BrokerOrder */
/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerOrderRequest} BrokerOrderRequest */
/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerOrderStatus} BrokerOrderStatus */
/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerSession} BrokerSession */

/**
 * The Market Sessions `extended_hours` covers. Robinhood's own "Extended hours" choice is 07:00 to
 * 20:00 ET, the regular hours included (docs/research/robinhood-mcp.md, "Orders"): inside `early`,
 * `core` and `late`, though `early` starts at 04:00.
 * @type {readonly BrokerSession[]}
 */
const EXTENDED = ["early", "core", "late"];

/**
 * The session sets an order may name. `all_day_hours` isn't offered: it also works from 20:00 to
 * 21:00 ET, and at weekends for some stocks, when El Dorado counts the market closed, so no set of
 * sessions says what it does.
 * @type {readonly (readonly BrokerSession[])[]}
 */
export const ROBINHOOD_SESSIONS = [["core"], EXTENDED];

/** Robinhood's words for turning an order down for what it asks. Its wording isn't published, so only these count. */
const REFUSED = /buying power|insufficient|not enough|not (be )?(allowed|permitted|tradable|tradeable|eligible|supported|agentic_allowed)|untradable|halted|(limit|stop) price|whole shares|shares available/i;
/** Words for a failure that may have come after it took the order, or that names an earlier send. */
const MAYBE_TAKEN = /time[d\s-]*out|deadline|unavailable|internal|temporar|try again|connection|gateway|upstream|unknown|ref_?id|duplicate|already|idempoten/i;

/** Whether a tool's error plainly says the order was turned down. Any other leaves it unknown. @param {string} message */
export const plainlyRefused = (message) => REFUSED.test(message) && !MAYBE_TAKEN.test(message);

export const TYPES = /** @type {const} */ ({ market: "market", limit: "limit", stop: "stop_market", stop_limit: "stop_limit" });

/** An order El Dorado won't send. @param {string} message */
export const notSent = (message) => new RobinhoodError("not-sent", message);

/**
 * A price from the core as the exact decimal string it was written with: to the cent, or to a
 * hundredth of one below $1, as US stocks are quoted. Any finer price is refused, not rounded.
 * @param {number | null | undefined} price @param {string} what
 */
function priceText(price, what) {
  if (typeof price !== "number" || !Number.isFinite(price) || price <= 0 || price >= 1e9) throw notSent(`The order needs a ${what} price more than 0.`);
  const text = price.toFixed(price < 1 ? 4 : 2);
  // A float worked out elsewhere (0.1 + 0.2) may miss its decimal by a hair: that is noise, not a finer price.
  if (Math.abs(Number(text) - price) > 1e-9 || Number(text) <= 0) throw notSent(`A stock's ${what} price goes to the cent, or to $0.0001 below $1.`);
  return text;
}

/** @param {readonly BrokerSession[] | undefined} sessions @param {BrokerOrderRequest["type"]} type */
function marketHours(sessions, type) {
  const wanted = [...(sessions ?? ["core"])].sort().join();
  if (wanted === "core") return "regular_hours";
  if (wanted !== [...EXTENDED].sort().join()) throw notSent("Robinhood can't be asked for an order in just those Market Sessions.");
  if (type !== "limit") throw notSent("Outside regular hours Robinhood takes only limit orders.");
  return "extended_hours";
}

/**
 * The order as review_equity_order and place_equity_order take it, or throws `not-sent`. Both get
 * the same arguments, so what is placed is what was previewed; every choice is spelled out, so
 * none is left to the tool's defaults.
 * @param {string} accountNumber @param {BrokerOrderRequest} order
 */
export function toOrderArgs(accountNumber, order) {
  const legs = Array.isArray(order?.legs) ? order.legs : [];
  const [leg] = legs;
  if (legs.length !== 1 || leg.instrumentType !== "EQUITY") throw notSent("El Dorado orders one stock, ETF or option contract at a time at Robinhood.");
  const symbol = toRobinhoodSymbol(leg.symbol.trim().toUpperCase());
  if (!symbol) throw notSent(`"${leg.symbol}" isn't a US stock or ETF, so El Dorado can't order it at Robinhood.`);
  if (leg.side !== "BUY" && leg.side !== "SELL") throw notSent("An order is a buy or a sell.");
  if (!Number.isSafeInteger(leg.quantity) || leg.quantity <= 0) throw notSent("El Dorado orders whole shares only at Robinhood.");
  if (leg.side === "SELL" && leg.positionEffect === "open") throw notSent("El Dorado doesn't sell short at Robinhood.");
  if (!Object.hasOwn(TYPES, order.type)) throw notSent(`Robinhood doesn't take ${order.type} orders.`);
  if (order.timeInForce !== "day" && order.timeInForce !== "gtc") throw notSent(`Robinhood doesn't take ${order.timeInForce} orders.`);
  return {
    account_number: accountNumber,
    symbol,
    side: leg.side === "BUY" ? "buy" : "sell",
    type: TYPES[order.type],
    quantity: String(leg.quantity),
    ...(order.type === "limit" || order.type === "stop_limit" ? { limit_price: priceText(order.limitPrice, "limit") } : {}),
    ...(order.type === "stop" || order.type === "stop_limit" ? { stop_price: priceText(order.stopPrice, "stop") } : {}),
    time_in_force: order.timeInForce === "day" ? "gfd" : "gtc",
    market_hours: marketHours(order.sessions, order.type),
  };
}
/** @typedef {ReturnType<typeof toOrderArgs>} OrderArgs */

/** Whether a review's answer echoes the order it was asked about. @param {any} review @param {OrderArgs} args */
export function reviewsOrder(review, args) {
  const sameNumber = (/** @type {unknown} */ echoed, /** @type {string | undefined} */ asked) => echoed === undefined || echoed === "" || decimal(echoed) === decimal(asked);
  return (
    String(review?.symbol).toUpperCase() === args.symbol &&
    review.side === args.side &&
    review.type === args.type &&
    !review.dollar_amount &&
    sameNumber(review.quantity, args.quantity) &&
    sameNumber(review.limit_price, args.limit_price) &&
    sameNumber(review.stop_price, args.stop_price)
  );
}

/** A check's details as one line: each of its values, under its name. @param {unknown} value @param {string} [name] @returns {string[]} */
function detailLines(value, name) {
  if (value === null || value === undefined || value === "") return [];
  if (typeof value === "object") return Object.entries(value).flatMap(([key, v]) => detailLines(v, Array.isArray(value) ? name : key.replaceAll("_", " ")));
  return [name ? `${name}: ${value}` : String(value)];
}

/**
 * A review's `order_checks` as the Order Preview's warnings, or null when it can't be read. Robinhood
 * adds new alerts without notice, so each is shown as it comes: its type, then everything it says.
 * @param {unknown} checks
 * @returns {string[] | null}
 */
export function toWarnings(checks) {
  if (!checks || typeof checks !== "object" || Array.isArray(checks)) return null;
  if (Object.keys(checks).length === 0) return [];
  // A stock review spells it `alert_type`, an option review `alertType`.
  const { alert_type: stockAlert, alertType: optionAlert, ...rest } = /** @type {Record<string, unknown>} */ (checks);
  const type = stockAlert ?? optionAlert;
  const details = Object.values(rest).flatMap((value) => detailLines(value));
  const says = details.length > 0 ? ` (${details.join("; ")})` : "";
  return [`Robinhood's alert ${type ? String(type) : "without a name"}${says}`];
}

/**
 * Robinhood's order states as the contract's. One whose cancel is under way can still fill.
 * @type {Record<string, BrokerOrderStatus>}
 */
const STATUSES = {
  new: "pending",
  queued: "pending",
  unconfirmed: "pending",
  inactive: "pending",
  locating: "pending",
  locate_completed: "pending",
  pending_cancelled: "pending",
  confirmed: "open",
  partially_filled: "partially_filled",
  filled: "filled",
  cancelled: "cancelled",
  partially_filled_rest_cancelled: "cancelled",
  rejected: "rejected",
  failed: "rejected",
  locate_failed: "rejected",
  voided: "cancelled",
};

/** Whether an order in this status can still fill. @param {BrokerOrderStatus} status */
export const isWorking = (status) => status === "pending" || status === "open" || status === "partially_filled";

/** One of get_equity_orders' states. One Robinhood adds later counts as taken, not as done. @param {unknown} state @returns {BrokerOrderStatus} */
export const toStatus = (state) => (typeof state === "string" && Object.hasOwn(STATUSES, state) ? STATUSES[state] : "pending");

/** @param {unknown} value */
const text = (value) => (typeof value === "string" && value.trim() !== "" ? value.trim() : null);

/** @param {unknown} at */
const isoTime = (at) => (text(at) && !Number.isNaN(Date.parse(String(at))) ? new Date(String(at)).toISOString() : "");

/** @param {unknown} hours @returns {{ sessions?: BrokerSession[] }} */
function sessionsOf(hours) {
  if (hours === "extended_hours") return { sessions: [...EXTENDED] };
  // The nearest the contract has to it, for an order placed outside El Dorado.
  if (hours === "all_day_hours" || hours === "regular_curb_overnight_hours") return { sessions: ["overnight", "early", "core", "late"] };
  if (hours === "regular_curb_hours") return { sessions: ["core", "late"] };
  return {};
}

/** @param {unknown} rawSide @param {unknown} rawSymbol @param {unknown} rawQuantity @returns {BrokerOrder["legs"] | null} */
function legsOf(rawSide, rawSymbol, rawQuantity) {
  const side = rawSide === "buy" ? "BUY" : rawSide === "sell" || rawSide === "sell_short" ? "SELL" : null;
  const symbol = text(rawSymbol);
  const quantity = decimal(rawQuantity);
  if (!side || !symbol || quantity === null || quantity <= 0) return null;
  return [{ instrumentType: "EQUITY", symbol: fromRobinhoodSymbol(symbol), optionType: null, strike: null, expiration: null, side, quantity, positionEffect: rawSide === "sell_short" ? "open" : null }];
}

/**
 * An option order's Legs, or null when one of them can't be read.
 * @param {unknown} rawLegs An order's, or an approval's, whose strike is an amount of money.
 * @param {unknown} chainSymbol @param {unknown} rawQuantity
 * @returns {BrokerOrder["legs"] | null}
 */
function optionLegsOf(rawLegs, chainSymbol, rawQuantity) {
  const symbol = text(chainSymbol);
  const quantity = decimal(rawQuantity);
  if (!symbol || quantity === null || quantity <= 0 || !Array.isArray(rawLegs) || rawLegs.length === 0) return null;
  const legs = rawLegs.flatMap((raw) => {
    const contract = toContract({ type: raw?.option_type, expiration_date: raw?.expiration_date, strike_price: raw?.strike_price?.amount ?? raw?.strike_price });
    const side = raw?.side === "buy" ? /** @type {const} */ ("BUY") : raw?.side === "sell" ? /** @type {const} */ ("SELL") : null;
    const ratio = raw?.ratio_quantity ?? 1;
    if (!contract || !side || !(ratio > 0)) return [];
    const positionEffect = raw.position_effect === "open" || raw.position_effect === "close" ? raw.position_effect : null;
    return [{ instrumentType: /** @type {const} */ ("OPTION"), symbol: fromRobinhoodSymbol(symbol), ...contract, side, quantity: quantity * ratio, positionEffect }];
  });
  return legs.length === rawLegs.length ? legs : null;
}

/** A multi-leg order's net price is a debit or a credit; one Leg's side says it. @param {BrokerOrder["legs"]} legs @param {unknown} direction @returns {BrokerOrder["priceEffect"]} */
const priceEffectOf = (legs, direction) => (legs.length > 1 && (direction === "debit" || direction === "credit") ? direction : null);

/**
 * One of get_equity_orders' orders as a BrokerOrder, or null for one the contract can't carry: in
 * dollars, with its shares not known yet.
 * @param {any} raw
 * @returns {BrokerOrder | null}
 */
export function toBrokerOrder(raw) {
  return brokerOrder(raw, legsOf(raw?.side, raw?.symbol, raw?.quantity));
}

/** One of get_option_orders' orders as a BrokerOrder, whatever its number of Legs, or null when a Leg can't be read. @param {any} raw */
export const toOptionBrokerOrder = (raw) => brokerOrder(raw, optionLegsOf(raw?.legs, raw?.chain_symbol, raw?.quantity));

/** What both kinds of order say alike. @param {any} raw @param {BrokerOrder["legs"] | null} legs @returns {BrokerOrder | null} */
function brokerOrder(raw, legs) {
  const id = text(raw?.id);
  if (!id || !legs) return null;
  const kind = String(raw.type ?? "");
  const stop = raw.trigger === "stop" || kind.startsWith("stop");
  const limit = kind.endsWith("limit");
  const status = toStatus(raw.state);
  const refId = text(raw.ref_id);
  return {
    id,
    clientOrderId: refId ?? "",
    status,
    legs,
    type: stop ? (limit ? "stop_limit" : "stop") : limit ? "limit" : "market",
    timeInForce: raw.time_in_force === "gtc" ? "gtc" : "day",
    limitPrice: limit ? decimal(raw.price) : null,
    stopPrice: stop ? decimal(raw.stop_price) : null,
    priceEffect: priceEffectOf(legs, raw.direction),
    ...sessionsOf(raw.market_hours),
    submittedAt: isoTime(raw.created_at),
    rejectReason: status === "rejected" ? (text(raw.reject_reason) ?? `Robinhood says ${raw.state}.`) : null,
    // Its `ref_id` is its approval's id if it had one; the core ignores an id it doesn't know.
    ...(refId ? { approvalId: refId } : {}),
  };
}

/** @param {any} raw */
export const approvalState = (raw) => String(raw?.state ?? "").replace(/^APPROVAL_STATE_/, "");

/** An approval's order, if it is an option order, or one equity order with a number of shares. @param {any} raw */
export function proposedTerms(raw) {
  const { option, equity } = raw?.proposed_order ?? {};
  const order = option ?? equity;
  const kinds = order?.order_type ?? {};
  const type = kinds.stop_limit ? "stop_limit" : kinds.stop_market ? "stop" : kinds.limit ? "limit" : kinds.market ? "market" : null;
  const legs = option ? optionLegsOf(option.legs, option.chain_symbol, option.quantity) : legsOf(order?.side, order?.symbol, order?.quantity);
  if (!type || !legs) return null;
  const prices = kinds.stop_limit ?? kinds.stop_market ?? kinds.limit ?? {};
  return {
    legs,
    type: /** @type {BrokerOrder["type"]} */ (type),
    timeInForce: /** @type {BrokerOrder["timeInForce"]} */ (order.time_in_force === "gtc" ? "gtc" : "day"),
    limitPrice: decimal(prices.limit_price?.amount),
    stopPrice: decimal(prices.stop_price?.amount),
    priceEffect: priceEffectOf(legs, order.direction),
    ...sessionsOf(order.market_hours),
  };
}

/** The terms of an order as El Dorado asked for it. @param {BrokerOrderRequest} order */
export const termsOf = (order) => ({
  legs: order.legs,
  type: order.type,
  timeInForce: order.timeInForce,
  limitPrice: order.limitPrice ?? null,
  stopPrice: order.stopPrice ?? null,
  priceEffect: order.priceEffect ?? null,
  ...(order.sessions ? { sessions: order.sessions } : {}),
});

/** Robinhood's link to an approval, only if it is Robinhood's. @param {unknown} url */
function approvalUrl(url) {
  try {
    return text(url) ? robinhoodUrl(String(url)).href : null;
  } catch {
    return null;
  }
}

/**
 * An approval as the order it stands for, or null when it doesn't stand for one to show: it was
 * approved, so the order has an id of its own, or its state or its terms aren't known.
 * @param {any} raw
 * @param {BrokerOrderRequest} [sent] The order El Dorado sent, if this is the answer to it.
 * @returns {BrokerOrder | null}
 */
export function approvalAsOrder(raw, sent) {
  const id = text(raw?.approval_id);
  const terms = sent ? termsOf(sent) : proposedTerms(raw);
  if (!id || !terms) return null;
  const order = { id, clientOrderId: sent?.clientOrderId ?? "", ...terms, submittedAt: isoTime(raw.created_at) };
  switch (approvalState(raw)) {
    case "PENDING":
      return { ...order, status: "awaiting_approval", approval: { where: "the Robinhood app", url: approvalUrl(raw.approval_url), expiresAt: isoTime(raw.expires_at) || null } };
    case "DECLINED":
      return { ...order, status: "cancelled", rejectReason: "It was declined before it was placed." };
    case "EXPIRED":
      return { ...order, status: "expired", rejectReason: "It wasn't approved in time, so it was never placed." };
    default:
      return null;
  }
}
