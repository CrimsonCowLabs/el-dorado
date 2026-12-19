// @ts-check
// The guard for the check script's order mode (#130, #131), the one run that may place an order. It is
// apart from guard.js, which still refuses every order tool to every other mode.
//
// It lets through the few tools below and nothing else, and reads each JSON-RPC body itself:
// - one order, armed once, in the account `agentic_allowed` in Robinhood's own answer, for the day
//   and the regular session: a limit to buy one share for at most MAX_LIMIT_PRICE, or, only in a run
//   for an option, a limit to buy to open one contract for at most MAX_OPTION_COST in all;
// - that same order sent again only right after a 401, as the MCP client does with its new token,
//   which Robinhood can't have taken;
// - a cancel or decline only of an id this run has shown to be its own.
import { createGuard, MCP_URL, ProbeGuardError } from "./guard.js";

/** The most one share may be bought for, in dollars. */
export const MAX_LIMIT_PRICE = 20;

/** The most one option contract may be bought for, in dollars: its limit × its multiplier. */
export const MAX_OPTION_COST = 25;

/** Each kind of order's tools: `find` reads what settles the order, `orders` lists the account's, and the rest are for that order alone. */
const TOOLS = {
  stock: { find: ["get_accounts", "get_equity_quotes"], review: "review_equity_order", place: "place_equity_order", cancel: "cancel_equity_order", orders: "get_equity_orders" },
  option: { find: ["get_accounts", "get_equity_quotes", "get_option_chains", "get_option_instruments", "get_option_quotes"], review: "review_option_order", place: "place_option_order", cancel: "cancel_option_order", orders: "get_option_orders" },
};

/** @param {Record<string, unknown>} args */
const canonical = (args) => JSON.stringify(Object.entries(args ?? {}).sort(([a], [b]) => (a < b ? -1 : 1)));

/** @typedef {{ account_number: string; symbol: string; side: string; type: string; quantity: string; limit_price: string; time_in_force: string; market_hours: string }} TestOrder */
/** @typedef {{ account_number: string; legs: { option_id: string; side: string; position_effect: string; ratio_quantity: number }[]; type: string; quantity: string; price: string; time_in_force: string; market_hours: string }} TestOptionOrder */

/** @param {"stock" | "option"} [kind] The only kind of order this run may place. */
export function createOrderGuard(kind = "stock") {
  const tools = TOOLS[kind];
  const base = createGuard([]);
  /** @type {{ order: TestOrder | TestOptionOrder; refId: string } | null} */
  let armed = null;
  /** The status of the last send of the order, or null before the first. @type {number | "lost" | null} */
  let lastSend = null;
  /** @type {Set<string>} */
  const ownOrders = new Set();
  /** @type {Set<string>} */
  const ownApprovals = new Set();

  /** Why a call may not be sent, or null. @param {string} name @param {any} args */
  function refusal(name, args) {
    if (tools.find.includes(name)) return null;
    if (!armed) return "the order isn't settled yet";
    const { order, refId } = armed;
    if (name === tools.review) return canonical(args) === canonical(order) ? null : "it isn't the order settled on";
    if (name === tools.place) {
      if (canonical(args) !== canonical({ ...order, ref_id: refId })) return "it isn't the order settled on";
      return lastSend === null || lastSend === 401 ? null : "the order was sent already";
    }
    if (args?.account_number !== order.account_number) return "it names another account";
    if (name === tools.orders || name === "get_trade_approvals") return null;
    if (name === tools.cancel) return ownOrders.has(args.order_id) ? null : "this run didn't place that order";
    if (name === "decline_trade_approval") return ownApprovals.has(args.approval_id) ? null : "that approval isn't this run's";
    return "order mode has no use for it";
  }

  const refuse = (/** @type {string} */ why) => new ProbeGuardError(`Refused the test order: ${why}.`);
  /** What both kinds of order must be. @param {any[]} accounts @param {TestOrder | TestOptionOrder} order @param {string} refId */
  function checkOrder(accounts, order, refId) {
    if (armed) throw refuse("this run has settled on one already");
    if (accounts.filter((a) => a?.agentic_allowed === true && a.account_number === order.account_number).length !== 1) throw refuse("its account isn't the MCP account");
    if (order.time_in_force !== "gfd" || order.market_hours !== "regular_hours") throw refuse("it isn't for the day and the regular session");
    if (!refId.trim()) throw refuse("it has no ref_id");
  }

  return {
    tools,
    /**
     * Settles the one order this run may place. Throws on any but the smallest of buys.
     * @param {any[]} accounts get_accounts' own answer. @param {TestOrder} order @param {string} refId
     */
    arm(accounts, order, refId) {
      checkOrder(accounts, order, refId);
      if (kind !== "stock") throw refuse("this run is for an option");
      if (order.side !== "buy" || order.quantity !== "1" || order.type !== "limit") throw refuse("it isn't a limit order to buy one share");
      if (!/^\d+\.\d\d$/.test(order.limit_price) || !(Number(order.limit_price) > 0) || Number(order.limit_price) > MAX_LIMIT_PRICE) throw refuse(`its limit isn't between $0 and $${MAX_LIMIT_PRICE}`);
      armed = { order: { ...order }, refId };
    },
    /**
     * Settles the one option order this run may place. Throws on any but the smallest of buys to open.
     * @param {any[]} accounts get_accounts' own answer. @param {any} contract get_option_instruments' own answer for it.
     * @param {TestOptionOrder} order @param {string} refId
     */
    armOption(accounts, contract, order, refId) {
      checkOrder(accounts, order, refId);
      if (kind !== "option") throw refuse("this run isn't for an option");
      const [leg, ...others] = order.legs;
      if (others.length > 0 || leg?.side !== "buy" || leg.position_effect !== "open" || leg.ratio_quantity !== 1 || order.quantity !== "1" || order.type !== "limit" || "stop_price" in order) {
        throw refuse("it isn't a limit order to buy to open one contract");
      }
      const multiplier = Number(contract?.trade_value_multiplier);
      if (contract?.id !== leg.option_id || multiplier !== 100) throw refuse("its contract isn't a standard one of 100 shares");
      const cost = Number(order.price) * multiplier;
      if (!/^\d+\.\d\d$/.test(order.price) || !(cost > 0) || cost > MAX_OPTION_COST) throw refuse(`it would cost more than $${MAX_OPTION_COST}, or nothing`);
      armed = { order: structuredClone(order), refId };
    },
    /** @param {string} id An order this run placed. */
    ownOrder: (id) => void ownOrders.add(id),
    /** @param {string} id An approval this run's order waits for. */
    ownApproval: (id) => void ownApprovals.add(id),
    /** @param {typeof globalThis.fetch} fetch @returns {typeof globalThis.fetch} */
    guardFetch(fetch) {
      const guarded = base.guardFetch(fetch);
      return async (input, init = {}) => {
        let message;
        try {
          message = String(input) === MCP_URL && init.method === "POST" && typeof init.body === "string" ? JSON.parse(init.body) : null;
        } catch {
          message = null; // guard.js refuses it
        }
        // Everything but a single tool call is guard.js's to judge, which refuses every tool.
        if (Array.isArray(message) || message?.method !== "tools/call") return guarded(input, init);
        const name = String(message.params?.name);
        const why = refusal(name, message.params?.arguments ?? {});
        if (why) throw new ProbeGuardError(`Refused "${name}": ${why}.`);
        if (name !== tools.place) return fetch(input, init);
        lastSend = "lost";
        const response = await fetch(input, init);
        lastSend = response.status;
        return response;
      };
    },
  };
}
/** @typedef {ReturnType<typeof createOrderGuard>} OrderGuard */
