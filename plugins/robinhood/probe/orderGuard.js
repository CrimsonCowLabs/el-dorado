// @ts-check
// The guard for the check script's order mode (#130), the one run that may place an order. It is
// apart from guard.js, which still refuses every order tool to every other mode.
//
// It lets through the few tools below and nothing else, and reads each JSON-RPC body itself:
// - one order, armed once: a buy of one share, a limit at most MAX_LIMIT_PRICE, for the day and the
//   regular session, in the account `agentic_allowed` in Robinhood's own answer;
// - that same order sent again only right after a 401, as the MCP client does with its new token,
//   which Robinhood can't have taken;
// - a cancel or decline only of an id this run has shown to be its own.
import { createGuard, MCP_URL, ProbeGuardError } from "./guard.js";

/** The most one share may be bought for, in dollars. */
export const MAX_LIMIT_PRICE = 20;

const READS = new Set(["get_equity_orders", "get_trade_approvals"]);

/** @param {Record<string, unknown>} args */
const canonical = (args) => JSON.stringify(Object.entries(args ?? {}).sort(([a], [b]) => (a < b ? -1 : 1)));

/** @typedef {{ account_number: string; symbol: string; side: string; type: string; quantity: string; limit_price: string; time_in_force: string; market_hours: string }} TestOrder */

export function createOrderGuard() {
  const base = createGuard([]);
  /** @type {{ order: TestOrder; refId: string } | null} */
  let armed = null;
  /** The status of the last send of the order, or null before the first. @type {number | "lost" | null} */
  let lastSend = null;
  /** @type {Set<string>} */
  const ownOrders = new Set();
  /** @type {Set<string>} */
  const ownApprovals = new Set();

  /** Why a call may not be sent, or null. @param {string} name @param {any} args */
  function refusal(name, args) {
    if (name === "get_accounts" || name === "get_equity_quotes") return null;
    if (!armed) return "the order isn't settled yet";
    const { order, refId } = armed;
    if (name === "review_equity_order") return canonical(args) === canonical(order) ? null : "it isn't the order settled on";
    if (name === "place_equity_order") {
      if (canonical(args) !== canonical({ ...order, ref_id: refId })) return "it isn't the order settled on";
      return lastSend === null || lastSend === 401 ? null : "the order was sent already";
    }
    if (args?.account_number !== order.account_number) return "it names another account";
    if (READS.has(name)) return null;
    if (name === "cancel_equity_order") return ownOrders.has(args.order_id) ? null : "this run didn't place that order";
    if (name === "decline_trade_approval") return ownApprovals.has(args.approval_id) ? null : "that approval isn't this run's";
    return "order mode has no use for it";
  }

  return {
    /**
     * Settles the one order this run may place. Throws on any but the smallest of buys.
     * @param {any[]} accounts get_accounts' own answer. @param {TestOrder} order @param {string} refId
     */
    arm(accounts, order, refId) {
      const refuse = (/** @type {string} */ why) => new ProbeGuardError(`Refused the test order: ${why}.`);
      if (armed) throw refuse("this run has settled on one already");
      if (accounts.filter((a) => a?.agentic_allowed === true && a.account_number === order.account_number).length !== 1) throw refuse("its account isn't the MCP account");
      if (order.side !== "buy" || order.quantity !== "1" || order.type !== "limit") throw refuse("it isn't a limit order to buy one share");
      if (order.time_in_force !== "gfd" || order.market_hours !== "regular_hours") throw refuse("it isn't for the day and the regular session");
      if (!/^\d+\.\d\d$/.test(order.limit_price) || !(Number(order.limit_price) > 0) || Number(order.limit_price) > MAX_LIMIT_PRICE) throw refuse(`its limit isn't between $0 and $${MAX_LIMIT_PRICE}`);
      if (!refId.trim()) throw refuse("it has no ref_id");
      armed = { order: { ...order }, refId };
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
        if (name !== "place_equity_order") return fetch(input, init);
        lastSend = "lost";
        const response = await fetch(input, init);
        lastSend = response.status;
        return response;
      };
    },
  };
}
/** @typedef {ReturnType<typeof createOrderGuard>} OrderGuard */
