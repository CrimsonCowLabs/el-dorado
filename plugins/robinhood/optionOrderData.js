// @ts-check
// An order for one option contract, as Robinhood's review_option_order and place_option_order take
// it (#131). Pure mapping and rules, no I/O; what must be asked of Robinhood first is in
// optionOrders.js, and reading its option orders is in orderData.js.
//
// Facts relied on (docs/research/robinhood-mcp-tools.json; no order has been seen live yet, #135):
// - **Prices are per share**, as the Broker contract's are: $2.50 for a contract that costs $250.
//   The order tools say "per contract", but get_option_instruments calls its multiplier what turns
//   "a per-contract price to a total dollar amount: price × quantity × this", an order's `premium`
//   is "price × quantity × multiplier", the order tools' own example is '1.50', and an approval's
//   option prices are "per share and unsigned". fillData.js reads a fill's price the same way. So a
//   price is passed on as it is, never multiplied or divided by 100.
// - A price must be on the contract's own `min_ticks`.
// - `market` and `stop_market` are for the day. `stop_market` is sell-to-close only, with its stop
//   below the ask. The review's guide says a stop triggers "when the underlying reaches stop_price",
//   though `stop_price` is described as "per contract" and held against the option's ask. El Dorado
//   takes it for the option's price and warns (STOP_WARNING) until #135 has settled it. Any type but an immediate limit is for regular hours, and the longer sessions are
//   an index's only, so El Dorado asks for `regular_hours` always.
// - `direction` is left out: for one Leg it follows from the side.
import { decimal, toRobinhoodSymbol } from "./accountData.js";
import { notSent, TYPES } from "./orderData.js";

/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerOrder} BrokerOrder */
/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerOrderRequest} BrokerOrderRequest */
/** @typedef {{ above: number; below: number; cutoff: number }} Ticks in dollars */
/**
 * The one contract an order names. `selloutAt` is when Robinhood may start to close positions in it, in epoch ms.
 * @typedef {{ id: string; chainSymbol: string; optionType: "CALL" | "PUT"; strike: number; expiration: string; canOpen: boolean; selloutAt: number; ticks: Ticks }} OptionContract
 */
/** What an order asks for, before its contract is looked up. `effect` is null when the order doesn't say. @typedef {{ symbol: string; optionType: "CALL" | "PUT"; strike: number; expiration: string; side: "buy" | "sell"; quantity: number; effect: "open" | "close" | null }} OptionTerms */

/** Every standard contract's: an adjusted one isn't ordered. */
export const MULTIPLIER = 100;

/** What the preview of every order with a stop warns of. */
export const STOP_WARNING = "Robinhood's documentation contradicts itself on whether an option order's stop is the option's price or the stock's. El Dorado sends it as the option's price, so it may not trigger when you expect.";

/** @param {{ expiration: string; strike: number; optionType: string }} contract @param {string} symbol */
export const contractName = ({ expiration, strike, optionType }, symbol) => `${symbol} ${expiration} ${strike} ${optionType}`;

/**
 * What the order asks for, or throws `not-sent` for one Robinhood doesn't take, or El Dorado won't
 * send, whatever the contract and the account.
 *
 * **Selling to open is refused altogether.** Level 2 allows covered calls and cash-secured puts, but
 * nothing Robinhood publishes says it turns down an uncovered one: a review only reports it
 * (`collateral.cash.infinite`, `uncovered_shares`), telling the agent to warn the user. How it counts
 * shares and cash already promised to other orders hasn't been seen either. So a sell always closes.
 * @param {BrokerOrderRequest} order @returns {OptionTerms}
 */
export function toOptionTerms(order) {
  const legs = Array.isArray(order?.legs) ? order.legs : [];
  const [leg] = legs;
  if (legs.length !== 1 || leg.instrumentType !== "OPTION") throw notSent("El Dorado orders one option contract at a time at Robinhood, not spreads.");
  const symbol = toRobinhoodSymbol(leg.symbol.trim().toUpperCase());
  if (!symbol) throw notSent(`"${leg.symbol}" isn't a US stock or ETF, so El Dorado can't order its options at Robinhood.`);
  const { optionType, strike, expiration } = leg;
  if (optionType !== "CALL" && optionType !== "PUT") throw notSent("An option is a call or a put.");
  if (typeof strike !== "number" || !(strike > 0) || Math.abs(Number(strike.toFixed(4)) - strike) > 1e-9) throw notSent("The option's strike isn't one Robinhood can have.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(expiration))) throw notSent("The option needs its expiration.");
  if (leg.side !== "BUY" && leg.side !== "SELL") throw notSent("An order is a buy or a sell.");
  if (!Number.isSafeInteger(leg.quantity) || leg.quantity <= 0) throw notSent("Options trade in whole contracts.");
  const effect = leg.positionEffect ?? null;
  if (effect !== null && effect !== "open" && effect !== "close") throw notSent("An option order opens or closes a position.");
  if (leg.side === "SELL" && effect === "open") {
    throw notSent("El Dorado doesn't sell options to open at Robinhood, covered or not, since it can't be sure Robinhood would refuse an uncovered one. Do it in the Robinhood app.");
  }
  if (order.priceEffect && order.priceEffect !== (leg.side === "BUY" ? "debit" : "credit")) throw notSent("Buying an option is a debit, and selling one a credit.");
  if (!Object.hasOwn(TYPES, order.type)) throw notSent(`Robinhood doesn't take ${order.type} orders.`);
  if (order.timeInForce !== "day" && order.timeInForce !== "gtc") throw notSent(`Robinhood doesn't take ${order.timeInForce} orders.`);
  if ((order.type === "market" || order.type === "stop") && order.timeInForce !== "day") throw notSent(`Robinhood takes ${order.type} orders for options only for the day.`);
  if (order.type === "stop" && (leg.side !== "SELL")) throw notSent("Robinhood takes a stop order for an option only to sell one you hold. Use a stop-limit order to buy.");
  if (order.sessions && order.sessions.join() !== "core") throw notSent("El Dorado orders options at Robinhood for regular hours only.");
  // A sell always closes, since none opens.
  return { symbol, optionType, strike, expiration: String(expiration), side: leg.side === "BUY" ? "buy" : "sell", quantity: leg.quantity, effect: leg.side === "SELL" ? "close" : effect };
}

/** A contract's `min_ticks`, or null when they can't be read. @param {any} raw @returns {Ticks | null} */
export function toTicks(raw) {
  const [above, below, cutoff] = [raw?.above_tick, raw?.below_tick, raw?.cutoff_price].map(decimal);
  return above !== null && above > 0 && below !== null && below > 0 && cutoff !== null && cutoff >= 0 ? { above, below, cutoff } : null;
}

/** Prices and ticks are compared in whole hundredths of a cent. @param {number} n */
const units = (n) => Math.round(n * 10_000);

/**
 * An option's price as the exact decimal string it was written with. One between two of the
 * contract's ticks is refused, never rounded.
 * @param {number | null | undefined} price @param {"limit" | "stop"} what @param {Ticks} ticks
 */
export function optionPriceText(price, what, { above, below, cutoff }) {
  if (typeof price !== "number" || !Number.isFinite(price) || price <= 0 || price >= 1e6) throw notSent(`The order needs a ${what} price more than 0.`);
  const tick = price < cutoff ? below : above;
  // A float worked out elsewhere may miss its decimal by a hair: that is noise, not a finer price.
  const isExact = Math.abs(units(price) / 10_000 - price) < 1e-9;
  if (!isExact || units(tick) <= 0 || units(price) % units(tick) !== 0 || units(price) <= 0) {
    throw notSent(`This option's ${what} price goes in steps of $${tick} ${price < cutoff ? "below" : "from"} $${cutoff.toFixed(2)}, so $${price} isn't one it can have.`);
  }
  return (units(price) / 10_000).toFixed(units(price) % 100 === 0 ? 2 : 4);
}

/**
 * The order as both tools take it, so what is placed is what was previewed. Every choice is spelled out.
 * @param {string} accountNumber @param {BrokerOrderRequest} order @param {OptionTerms} terms
 * @param {OptionContract} contract @param {"open" | "close"} effect
 */
export function toOptionArgs(accountNumber, order, terms, contract, effect) {
  return {
    account_number: accountNumber,
    legs: [{ option_id: contract.id, side: terms.side, position_effect: effect, ratio_quantity: 1 }],
    type: TYPES[order.type],
    quantity: String(terms.quantity),
    ...(order.type === "limit" || order.type === "stop_limit" ? { price: optionPriceText(order.limitPrice, "limit", contract.ticks) } : {}),
    ...(order.type === "stop" || order.type === "stop_limit" ? { stop_price: optionPriceText(order.stopPrice, "stop", contract.ticks) } : {}),
    time_in_force: order.timeInForce === "day" ? "gfd" : "gtc",
    market_hours: "regular_hours",
  };
}
/** @typedef {ReturnType<typeof toOptionArgs>} OptionOrderArgs */

/** Whether a review's answer echoes the order it was asked about, its contract included. @param {any} review @param {OptionOrderArgs} args */
export function reviewsOptionOrder(review, args) {
  const [leg] = args.legs;
  const echoed = Array.isArray(review?.legs) && review.legs.length === 1 ? review.legs[0] : null;
  const quotes = Array.isArray(review?.option_quotes) ? review.option_quotes.filter(Boolean) : [];
  const sameIfSaid = (/** @type {unknown} */ said, /** @type {unknown} */ asked) => said === undefined || said === "" || said === asked;
  return (
    review?.account_number === args.account_number &&
    echoed?.option_id === leg.option_id &&
    echoed.side === leg.side &&
    echoed.position_effect === leg.position_effect &&
    (echoed.ratio_quantity ?? 1) === 1 &&
    quotes.every((/** @type {any} */ quote) => quote.instrument_id === leg.option_id) &&
    review.type === args.type &&
    review.direction === (leg.side === "buy" ? "debit" : "credit") &&
    decimal(review.quantity) === decimal(args.quantity) &&
    decimal(review.price) === decimal(args.price) &&
    decimal(review.stop_price) === decimal(args.stop_price) &&
    sameIfSaid(review.time_in_force, args.time_in_force) &&
    sameIfSaid(review.market_hours, args.market_hours)
  );
}

/**
 * Whether what Robinhood answered a place with, read as an order's terms, is the order sent.
 * @param {Pick<BrokerOrder, "legs" | "type" | "limitPrice" | "stopPrice" | "timeInForce" | "sessions">} answered @param {BrokerOrderRequest} order @param {OptionOrderArgs} args
 */
export function isOptionOrderSent({ legs, type, limitPrice, stopPrice, timeInForce, sessions }, order, args) {
  const [leg] = legs;
  const [sent] = order.legs;
  return (
    legs.length === 1 &&
    leg.symbol.replace(/\W/g, "") === sent.symbol.trim().toUpperCase().replace(/\W/g, "") &&
    leg.optionType === sent.optionType &&
    leg.strike === sent.strike &&
    leg.expiration === sent.expiration &&
    leg.side === sent.side &&
    leg.quantity === sent.quantity &&
    (leg.positionEffect ?? args.legs[0].position_effect) === args.legs[0].position_effect &&
    type === order.type &&
    timeInForce === order.timeInForce &&
    // Regular hours read back as none named.
    !sessions &&
    (limitPrice ?? null) === decimal(args.price) &&
    (stopPrice ?? null) === decimal(args.stop_price)
  );
}

const money = (/** @type {number} */ n) => `$${Math.abs(n).toFixed(2)}`;

/**
 * What a review says of the order's collateral, each as a line, and whether it would leave a short
 * option uncovered. An estimate Robinhood didn't give says nothing.
 * @param {any} collateral
 */
export function collateralLines(collateral) {
  /** @type {string[]} */
  const notes = [];
  /** @type {string[]} */
  const warnings = [];
  const { cash, equities } = collateral ?? {};
  if (cash?.infinite === true) warnings.push("Robinhood says this account's position in this option would have unlimited risk.");
  const amount = decimal(cash?.amount);
  if (amount) notes.push(`Robinhood would ${cash.direction === "credit" ? "release" : "hold"} ${money(amount)} of collateral.`);
  for (const held of equities ?? []) {
    notes.push(`Robinhood would ${held.direction === "credit" ? "release" : "hold"} ${decimal(held.quantity)} ${held.symbol} shares as collateral.`);
    if (decimal(held.uncovered_shares) !== 0) warnings.push(`Robinhood says ${decimal(held.uncovered_shares) ?? "some"} ${held.symbol} shares this account doesn't have would be needed to cover this option.`);
  }
  return { notes, warnings };
}

/** What the order is and what it can cost, in words. @param {OptionOrderArgs} args @param {OptionContract} contract */
export function optionOrderLines(args, contract) {
  const [{ side, position_effect: effect }] = args.legs;
  const price = decimal(args.price);
  const total = price === null ? null : money(price * Number(args.quantity) * MULTIPLIER);
  return [
    `This ${side}s to ${effect} ${args.quantity} ${contractName(contract, contract.chainSymbol)}.`,
    ...(total ? [`${side === "buy" ? "It costs at most" : "It brings in at least"} ${total} before fees, if it fills whole: ${args.quantity} × $${args.price} × ${MULTIPLIER}.`] : ["It has no limit price, so it can fill at any price."]),
  ];
}
