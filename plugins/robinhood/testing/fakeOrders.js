// @ts-check
// Robinhood's order tools for the fake MCP server (#130): reviewing, placing and cancelling stock
// orders, and the approvals some of them wait for. It refuses what Robinhood's descriptions say it
// refuses (an account that isn't the MCP one, a sell of more than is held), takes a repeated
// `ref_id` for the same order, and places an approved order under its approval's id. Nothing here
// reaches a network. All numbers are made up.
import { stockOrder, stockQuote } from "./fakeAccounts.js";

/** @param {Record<string, unknown>} over */
export const approval = (over) => ({ approval_id: "approval-1", account_number: "", state: "APPROVAL_STATE_PENDING", created_at: "2026-12-21T15:00:00Z", ...over });

/** An order's terms as an approval holds them. @param {any} args */
function proposed(args) {
  const price = (/** @type {string} */ amount) => ({ amount, currency_code: "USD" });
  const limit = args.limit_price ? { limit_price: price(args.limit_price) } : {};
  const stop = args.stop_price ? { stop_price: price(args.stop_price) } : {};
  return { equity: { symbol: args.symbol, side: args.side, quantity: args.quantity, order_type: { [args.type]: { ...limit, ...stop } }, time_in_force: args.time_in_force, market_hours: args.market_hours } };
}

/**
 * @typedef {{
 *   approvals: boolean;
 *   checks: Record<string, unknown>;
 *   placedState: string;
 *   cancelTakes: number;
 *   onPlace: (args: any) => void;
 * }} DeskOptions `approvals`: every order waits for approval. `checks`: what a review's order_checks say.
 *   `placedState`: the state an order starts in. `cancelTakes`: how many reads an order stays
 *   pending_cancelled for. `onPlace` may throw the tool's error, before anything is placed.
 */

/** @param {Partial<DeskOptions>} [over] */
export function createOrderDesk(over = {}) {
  /** @type {DeskOptions} */
  const options = { approvals: false, checks: {}, placedState: "confirmed", cancelTakes: 1, onPlace: () => {}, ...over };
  /** What each ref_id was answered with. @type {Map<string, { order?: any; approvalId?: string }>} */
  const byRefId = new Map();
  /** @type {Map<string, { raw: any; args: any }>} */
  const approvals = new Map();
  /** Reads left before a cancelled order says so. @type {Map<string, number>} */
  const cancelling = new Map();
  let placed = 0;

  /** @param {import("./fakeAccounts.js").Book} held @param {any} args @param {string} refId */
  function place(held, args, refId) {
    const order = stockOrder(`order-${++placed}`, {
      ref_id: refId,
      symbol: args.symbol,
      side: args.side,
      type: args.type.endsWith("limit") ? "limit" : "market",
      trigger: args.type.startsWith("stop") ? "stop" : "immediate",
      state: options.placedState,
      quantity: `${args.quantity}.000000`,
      cumulative_quantity: "0.000000",
      price: args.limit_price ?? null,
      stop_price: args.stop_price ?? null,
      average_price: null,
      time_in_force: args.time_in_force ?? "gfd",
      market_hours: args.market_hours ?? "regular_hours",
      placed_agent: "agentic",
      agent_initiated: true,
      created_at: new Date().toISOString(),
      last_transaction_at: null,
    });
    (held.stockOrders[args.account_number] ??= []).push(order);
    return order;
  }

  /** @param {import("./fakeAccounts.js").Book} held @param {string} accountNumber */
  function onlyMcp(held, accountNumber) {
    if (!held.accounts?.some((a) => a.account_number === accountNumber && a.agentic_allowed)) throw new Error(`Account ${accountNumber} is not agentic_allowed.`);
  }

  /** @param {any} args */
  function checkArgs(args) {
    if (!args.account_number) throw new Error("The fake wants the account named.");
    if (args.market_hours !== "regular_hours" && args.type !== "limit") throw new Error("Only limit orders outside regular hours.");
    if (args.type !== "market" && !/^\d+$/.test(args.quantity)) throw new Error("Whole shares only.");
    for (const price of [args.limit_price, args.stop_price]) if (price !== undefined && !/^\d+\.\d{2,4}$/.test(price)) throw new Error(`Bad price ${price}.`);
  }

  return {
    options,
    /** The stock orders placed here, approved ones included. */
    placedCount: () => placed,
    /** @param {string} id */
    approvalState: (id) => approvals.get(id)?.raw.state,
    /** The User answering an approval in the Robinhood app, or it expiring. @param {import("./fakeAccounts.js").Book} held @param {string} id @param {"APPROVED" | "DECLINED" | "EXPIRED"} state */
    settle(held, id, state) {
      const found = approvals.get(id);
      if (!found) throw new Error(`No approval ${id}.`);
      found.raw.state = `APPROVAL_STATE_${state}`;
      delete found.raw.approval_url;
      return state === "APPROVED" ? place(held, found.args, id) : null;
    },
    /**
     * Answers the order tools, and undefined for any other.
     * @param {import("./fakeAccounts.js").Book} held @param {string} name @param {any} args
     */
    answer(held, name, args) {
      switch (name) {
        case "review_equity_order": {
          onlyMcp(held, args.account_number);
          checkArgs(args);
          const { symbol, side, type, quantity, limit_price, stop_price } = args;
          return {
            symbol,
            side,
            type,
            quantity,
            ...(limit_price ? { limit_price } : {}),
            ...(stop_price ? { stop_price } : {}),
            order_checks: options.checks,
            quote_data: stockQuote(symbol, "150.00"),
            customer_approval_required: options.approvals,
            ...(options.approvals ? { customer_approval_required_reason: "account_setting" } : {}),
          };
        }
        case "place_equity_order": {
          onlyMcp(held, args.account_number);
          checkArgs(args);
          if (!args.ref_id?.trim()) throw new Error("The fake wants a ref_id.");
          const before = byRefId.get(args.ref_id);
          if (before) return before.order ? { order: before.order } : { approval: approvals.get(before.approvalId ?? "")?.raw };
          options.onPlace(args);
          if (!options.approvals) {
            const order = place(held, args, args.ref_id);
            byRefId.set(args.ref_id, { order });
            return { order };
          }
          const id = `approval-${approvals.size + 1}`;
          const raw = approval({
            approval_id: id,
            account_number: args.account_number,
            title: `${args.symbol} ${args.side}`,
            proposed_order: proposed(args),
            created_at: new Date().toISOString(),
            expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
            approval_url: `https://applink.robinhood.com/approvals/${id}`,
          });
          approvals.set(id, { raw, args });
          byRefId.set(args.ref_id, { approvalId: id });
          return { approval: raw };
        }
        case "cancel_equity_order": {
          onlyMcp(held, args.account_number);
          const order = held.stockOrders[args.account_number]?.find((o) => o.id === args.order_id);
          if (!order) throw new Error("Order not found.");
          if (["filled", "cancelled", "rejected"].includes(order.state)) throw new Error(`Order is already ${order.state}.`);
          order.state = "pending_cancelled";
          cancelling.set(order.id, options.cancelTakes);
          return { accepted: true };
        }
        case "get_trade_approvals": {
          onlyMcp(held, args.account_number);
          const all = [...approvals.values()].map((a) => a.raw).filter((a) => a.account_number === args.account_number);
          return { approvals: all.filter((a) => (args.approval_ids ? args.approval_ids.includes(a.approval_id) : a.state === "APPROVAL_STATE_PENDING")) };
        }
        case "decline_trade_approval": {
          const found = approvals.get(args.approval_id);
          if (found?.raw.state !== "APPROVAL_STATE_PENDING") throw new Error("Only a pending approval can be declined.");
          found.raw.state = "APPROVAL_STATE_DECLINED";
          return { declined: true };
        }
        default:
          return undefined;
      }
    },
    /** An order being read: a cancel under way gets one step nearer its end. @param {any} order */
    onRead(order) {
      const left = cancelling.get(order?.id);
      if (left === undefined || order.state !== "pending_cancelled") return;
      if (left > 0) cancelling.set(order.id, left - 1);
      else order.state = "cancelled";
    },
  };
}
/** @typedef {ReturnType<typeof createOrderDesk>} OrderDesk */
