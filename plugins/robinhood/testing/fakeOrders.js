// @ts-check
// Robinhood's order tools for the fake MCP server (#130, #131): reviewing, placing and cancelling
// stock and option orders, and the approvals some of them wait for. It refuses what Robinhood's
// descriptions say it refuses (an account that isn't the MCP one, an option order of a shape it has
// no tool for), takes a repeated `ref_id` for the same order, and places an approved order under its
// approval's id. Nothing here reaches a network. All numbers are made up.
import { leg, optionOrder, optionQuote, stockOrder, stockQuote } from "./fakeAccounts.js";

/** @param {Record<string, unknown>} over */
export const approval = (over) => ({ approval_id: "approval-1", account_number: "", state: "APPROVAL_STATE_PENDING", created_at: "2026-12-21T15:00:00Z", ...over });

/** An order's terms as an approval holds them. @param {any} args @param {any} [contract] The contract of an option order. */
function proposed(args, contract) {
  const price = (/** @type {string} */ amount) => ({ amount, currency_code: "USD" });
  const limitPrice = args.limit_price ?? args.price;
  const limit = limitPrice ? { limit_price: price(limitPrice) } : {};
  const stop = args.stop_price ? { stop_price: price(args.stop_price) } : {};
  if (contract) {
    const { option_id: _id, ...asked } = args.legs[0];
    const legs = [{ ...asked, strike_price: price(contract.strike_price), expiration_date: contract.expiration_date, option_type: contract.type }];
    return { option: { chain_symbol: contract.chain_symbol, underlying_type: "equity", legs, quantity: args.quantity, direction: asked.side === "buy" ? "debit" : "credit", order_type: { [args.type]: { ...limit, ...stop } }, time_in_force: args.time_in_force, market_hours: args.market_hours } };
  }
  return { equity: { symbol: args.symbol, side: args.side, quantity: args.quantity, order_type: { [args.type]: { ...limit, ...stop } }, time_in_force: args.time_in_force, market_hours: args.market_hours } };
}

/**
 * @typedef {{
 *   approvals: boolean | "auto";
 *   checks: Record<string, unknown>;
 *   placedState: string;
 *   review: Record<string, unknown>;
 *   cancelTakes: number;
 *   onPlace: (args: any) => void;
 * }} DeskOptions `approvals`: every order waits for approval, or with "auto" is approved at
 *   once. `checks`: what a review's order_checks say. `review`: what an option review says over the
 *   plain answer.
 *   `placedState`: the state an order starts in. `cancelTakes`: how many reads an order stays
 *   pending_cancelled for. `onPlace` may throw the tool's error, before anything is placed.
 */

/** @param {Partial<DeskOptions>} [over] */
export function createOrderDesk(over = {}) {
  /** @type {DeskOptions} */
  const options = { approvals: false, checks: {}, review: {}, placedState: "confirmed", cancelTakes: 1, onPlace: () => {}, ...over };
  /** What each ref_id was answered with. @type {Map<string, { order?: any; approvalId?: string }>} */
  const byRefId = new Map();
  /** @type {Map<string, { raw: any; args: any }>} */
  const approvals = new Map();
  /** Reads left before a cancelled order says so. @type {Map<string, number>} */
  const cancelling = new Map();
  let placed = 0;

  /** The contract an option order names. @param {import("./fakeAccounts.js").Book} held @param {any} args */
  function contractOf(held, args) {
    const found = held.contracts.find((c) => c.id === args.legs[0].option_id);
    if (!found) throw new Error("Unknown option_id.");
    return found;
  }

  /** @param {import("./fakeAccounts.js").Book} held @param {any} args @param {string} refId */
  function place(held, args, refId) {
    if (args.legs) {
      const contract = contractOf(held, args);
      const [asked] = args.legs;
      const total = String(Number(args.price ?? 0) * Number(args.quantity) * 100);
      const order = optionOrder(
        `order-${++placed}`,
        [leg(`leg-${placed}`, { ...asked, expiration_date: contract.expiration_date, strike_price: contract.strike_price, option_type: contract.type })],
        {
          ref_id: refId,
          chain_id: contract.chain_id,
          chain_symbol: contract.chain_symbol,
          state: options.placedState,
          type: args.type.endsWith("limit") ? "limit" : "market",
          trigger: args.type.startsWith("stop") ? "stop" : "immediate",
          direction: asked.side === "buy" ? "debit" : "credit",
          quantity: `${args.quantity}.00000`,
          processed_quantity: options.placedState === "filled" ? `${args.quantity}.00000` : "0.00000",
          pending_quantity: `${args.quantity}.00000`,
          price: args.price ?? "",
          stop_price: args.stop_price ?? null,
          premium: total,
          processed_premium: "0",
          time_in_force: args.time_in_force,
          market_hours: args.market_hours,
          placed_agent: "agentic",
          agent_initiated: true,
          created_at: new Date().toISOString(),
          last_transaction_at: null,
        }
      );
      (held.optionOrders[args.account_number] ??= []).push(order);
      return order;
    }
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

  /** What Robinhood's descriptions say of one option Leg. @param {import("./fakeAccounts.js").Book} held @param {any} args */
  function checkOptionArgs(held, args) {
    if (args.legs.length !== 1) throw new Error("The fake takes one leg.");
    const [{ side, position_effect: effect }] = args.legs;
    const { min_ticks: ticks } = contractOf(held, args);
    const limit = args.type.endsWith("limit");
    const stop = args.type.startsWith("stop");
    if (limit !== (args.price !== undefined) || stop !== (args.stop_price !== undefined)) throw new Error("The prices don't fit the type.");
    for (const price of [args.price, args.stop_price]) {
      if (price === undefined) continue;
      const tick = Number(Number(price) < Number(ticks.cutoff_price) ? ticks.below_tick : ticks.above_tick);
      if (!/^\d+\.\d{2,4}$/.test(price) || Math.round(Number(price) * 10_000) % Math.round(tick * 10_000) !== 0) throw new Error(`Bad price ${price}.`);
    }
    if (!limit && args.time_in_force !== "gfd") throw new Error("Only good for day.");
    if (args.type === "stop_market" && (side !== "sell" || effect !== "close")) throw new Error("stop_market is sell-to-close only.");
    if (args.market_hours !== "regular_hours") throw new Error("Regular hours only.");
  }

  return {
    options,
    /** The orders placed here, approved ones included. */
    placedCount: () => placed,
    /** An approval as Robinhood holds it, to change. @param {string} id */
    approval: (id) => approvals.get(id)?.raw,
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
            customer_approval_required: options.approvals === true,
            ...(options.approvals === true ? { customer_approval_required_reason: "account_setting" } : {}),
          };
        }
        case "review_option_order": {
          onlyMcp(held, args.account_number);
          checkOptionArgs(held, args);
          return {
            ...args,
            direction: args.legs[0].side === "buy" ? "debit" : "credit",
            order_checks: options.checks,
            option_quotes: [optionQuote(args.legs[0].option_id, "2.50")],
            customer_approval_required: options.approvals === true,
            ...(options.approvals === true ? { customer_approval_required_reason: "account_setting" } : {}),
            ...options.review,
          };
        }
        case "place_option_order":
        case "place_equity_order": {
          onlyMcp(held, args.account_number);
          if (name === "place_option_order") checkOptionArgs(held, args);
          else checkArgs(args);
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
            title: "An order",
            proposed_order: args.legs ? proposed(args, contractOf(held, args)) : proposed(args),
            created_at: new Date().toISOString(),
            expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
            approval_url: `https://applink.robinhood.com/approvals/${id}`,
          });
          approvals.set(id, { raw, args });
          byRefId.set(args.ref_id, { approvalId: id });
          if (options.approvals === "auto") {
            place(held, args, id);
            Object.assign(raw, { state: "APPROVAL_STATE_AUTO_APPROVED", approval_url: undefined });
          }
          return { approval: raw };
        }
        case "cancel_option_order":
        case "cancel_equity_order": {
          onlyMcp(held, args.account_number);
          const order = held[name === "cancel_option_order" ? "optionOrders" : "stockOrders"][args.account_number]?.find((o) => o.id === args.order_id);
          if (!order) throw new Error("Order not found.");
          if (["filled", "cancelled", "rejected"].includes(order.state)) throw new Error(`Order is already ${order.state}.`);
          order.state = "pending_cancelled";
          cancelling.set(order.id, options.cancelTakes);
          return { accepted: true };
        }
        case "get_trade_approvals": {
          onlyMcp(held, args.account_number);
          const all = [...approvals.values()].map((a) => a.raw).filter((a) => a.account_number === args.account_number);
          const ofClass = (/** @type {any} */ a) => !args.asset_class || a.proposed_order?.[args.asset_class === "ASSET_CLASS_OPTION" ? "option" : "equity"] !== undefined;
          return { approvals: all.filter((a) => (args.approval_ids ? args.approval_ids.includes(a.approval_id) : a.state === "APPROVAL_STATE_PENDING" && ofClass(a))) };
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
