// @ts-check
// Robinhood's orders as the Broker contract's fills (#126). Pure mapping, no I/O.
//
// Facts relied on (docs/research/robinhood-mcp-tools.json, the output schemas of get_equity_orders,
// get_option_orders and get_advanced_orders; no order has been seen live yet, #135):
// - A fill is one of an order's `executions`: a stock order's own, or those of each leg of an
//   option order. Any order can have them, one cancelled after filling in part included.
// - An execution's `id` is a UUID, so it is the fill's id as it stands: a stock's, an option's and
//   another account's can't be the same.
// - An option execution's `price` is described as "per contract", but an order's premium as "price
//   × quantity × multiplier": so the price is per share, as the contract wants it, and isn't divided.
// - A stock execution has its own `fees`; the order's `fees` are their sum, so they aren't read. An
//   option order says nothing of fees, on the execution or the order, so those are null: unknown.
// - A leg names its contract itself (`option_type`, `strike_price`, `expiration_date`). Its
//   `option_id` may be missing on an old order, so it isn't used.
// - An advanced order (an OCO order, say) links to its legs' stock orders (#137), each as
//   get_equity_orders gives it, or by `order_id` alone when Robinhood couldn't fetch it. A null
//   `order_id` is a leg that isn't stock. An OCO order's two legs are both stock.
//
// A fill El Dorado can't read is an error, never left out: the core would record its time as
// imported and not ask again.
import { decimal, fromRobinhoodSymbol, toContract, unreadable } from "./accountData.js";
import { RobinhoodError } from "./http.js";

/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerFill} BrokerFill */
/** Executed at `from` <= time < `to`, in epoch ms. @typedef {{ from: number; to: number }} Range */

/** One of Robinhood's times as epoch ms, or null. It is UTC when it names no zone. @param {unknown} value */
function time(value) {
  if (typeof value !== "string") return null;
  const ms = Date.parse(/T.*(Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : `${value}Z`);
  return Number.isNaN(ms) ? null : ms;
}

/**
 * The executions in a list that fall in the range, each as a fill of `order`'s `instrument`.
 * @param {any} order @param {unknown} list
 * @param {unknown} filled How much Robinhood says has filled: if any has, the list can't be empty.
 * @param {unknown} rawSide
 * @param {Pick<BrokerFill, "symbol" | "instrumentType" | "optionType" | "strike" | "expiration"> | null} instrument null when it can't be read.
 * @param {Range} range
 * @returns {BrokerFill[]}
 */
function fillsIn(order, list, filled, rawSide, instrument, { from, to }) {
  const executions = list ?? [];
  if (!Array.isArray(executions)) throw unreadable("an order's fills");
  const mayBeInRange = (time(order.last_transaction_at) ?? Infinity) >= from && (time(order.created_at) ?? -Infinity) < to;
  if (executions.length === 0 && (decimal(filled) ?? 0) > 0 && mayBeInRange) {
    throw new RobinhoodError("failed", "Robinhood says an order has filled but didn't list its fills, so this account's fills can't be imported.");
  }
  const side = rawSide === "buy" ? "BUY" : rawSide === "sell" || rawSide === "sell_short" ? "SELL" : null;
  return executions.flatMap((raw) => {
    const at = time(raw?.timestamp);
    if (at === null) throw unreadable("a fill");
    if (at < from || at >= to) return [];
    const quantity = decimal(raw.quantity);
    if (quantity === 0) return [];
    const price = decimal(raw.price);
    if (!raw.id || !side || !instrument?.symbol || quantity === null || quantity < 0 || price === null || price < 0) throw unreadable("a fill");
    // An order that waited for approval has the approval's id as its ref_id (#130).
    const approvalId = typeof order.ref_id === "string" && order.ref_id ? { approvalId: order.ref_id } : {};
    return [{ id: String(raw.id), orderId: order.id, ...instrument, side, quantity, price, executedAt: new Date(at).toISOString(), fees: decimal(raw.fees), ...approvalId }];
  });
}

/** The fills in the range of one of get_equity_orders' orders. @param {any} raw @param {Range} range */
export function toStockFills(raw, range) {
  if (!raw?.id) throw unreadable("an order");
  const instrument = { symbol: fromRobinhoodSymbol(String(raw.symbol ?? "")), instrumentType: /** @type {const} */ ("EQUITY"), optionType: null, strike: null, expiration: null };
  return fillsIn(raw, raw.executions, raw.cumulative_quantity, raw.side, instrument, range);
}

/** States of an advanced order that never reached the market, so it can't have filled. */
const NEVER_PLACED = ["rejected", "failed", "voided"];

/**
 * The stock orders one of get_advanced_orders' orders links to: each as Robinhood gave it, or its
 * id when it didn't. `hasNonStockLeg` is whether it also has a leg that isn't stock.
 * @param {any} raw
 * @returns {{ orders: any[]; missingIds: string[]; hasNonStockLeg: boolean }}
 */
export function linkedStockOrders(raw) {
  const links = raw?.advanced_order_links ?? [];
  const isOco = raw?.contingency_type === "oco";
  if (!raw?.id || !Array.isArray(links) || (links.length < (isOco ? 2 : 1) && !NEVER_PLACED.includes(raw.state))) throw unreadable("an order");
  const unfetched = links.filter((link) => !link?.order);
  const isStock = (/** @type {any} */ link) => isOco || link?.order_id !== null;
  const missingIds = unfetched.filter(isStock).map((link) => link?.order_id);
  if (missingIds.some((id) => !id)) throw unreadable("an order");
  return { orders: links.flatMap((link) => link?.order ?? []), missingIds, hasNonStockLeg: !unfetched.every(isStock) };
}

/** The fills in the range of one of get_option_orders' orders, every leg's. @param {any} raw @param {Range} range */
export function toOptionFills(raw, range) {
  if (!raw?.id) throw unreadable("an order");
  // With no legs there are no executions either, which is an error if any of it filled.
  const legs = Array.isArray(raw.legs) && raw.legs.length > 0 ? raw.legs : [{}];
  return legs.flatMap((/** @type {any} */ leg) => {
    const contract = toContract({ ...leg, type: leg.option_type });
    const instrument = contract && { symbol: fromRobinhoodSymbol(String(raw.chain_symbol ?? "")), instrumentType: /** @type {const} */ ("OPTION"), ...contract };
    return fillsIn(raw, leg.executions, raw.processed_quantity, leg.side, instrument, range);
  });
}
