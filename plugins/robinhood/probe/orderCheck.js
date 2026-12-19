// @ts-check
// The check script's order mode (#130, #131): places one real order far below the market in the MCP
// account, a limit to buy one share, or with --option one option contract, and cancels it at once. Whatever happens after the order may have
// left (an error, a lost answer, Ctrl-C), it looks for the order and cancels it, and it says so
// loudly when it can't confirm that. It never sends the order twice to find out.
import { randomUUID } from "node:crypto";
import { decimal, masked, maskedIn, toContract, toRobinhoodSymbol } from "../accountData.js";
import { standardChains } from "../optionChains.js";
import { contractName, MULTIPLIER, reviewsOptionOrder, toTicks } from "../optionOrderData.js";
import { tradesOptions } from "../optionOrders.js";
import { approvalState, isWorking, plainlyRefused, reviewsOrder, toStatus, toWarnings } from "../orderData.js";
import { everyPage, listOf } from "../toolLists.js";
import { MAX_LIMIT_PRICE, MAX_OPTION_COST } from "./orderGuard.js";

/** The limit, as a part of the last price: too far below it to fill. */
const PRICE_PART = 0.7;
/** An option's bid must be at least this many times the limit, so that the order can't fill. */
const BID_TIMES = 20;
/** The option expires this many days from now, or more: none that Robinhood may be closing. */
const MIN_DAYS = 7;
/** How many contracts, those nearest the stock's price, are looked at for one with such a bid. */
const CANDIDATES = 20;
/** How long one tool call may take. */
const CALL_TIMEOUT_MS = 15_000;
/** How often and how many times the order is looked for and cancelled. */
const LOOK_EVERY_MS = 3_000;
const LOOKS = 20;
/** Looks that must find nothing before an order Robinhood turned down counts as never placed. */
const EMPTY_LOOKS = 4;
/** The cancel is asked for again every so many looks. */
const CANCEL_AGAIN_EVERY = 5;

/** Robinhood's own answer that a call failed, rather than a lost one. */
class ToolRefusal extends Error {}

/** @param {any} result */
function toolData(result) {
  const text = Array.isArray(result?.content) ? result.content.find((/** @type {any} */ c) => c?.type === "text")?.text : undefined;
  if (result?.isError) throw new ToolRefusal(`Robinhood answered: ${text ?? "an error without words"}`);
  const answer = result?.structuredContent ?? JSON.parse(text ?? "null");
  if (!answer || typeof answer !== "object" || !("data" in answer)) throw new Error("Robinhood answered in a way the script doesn't know.");
  return answer.data;
}

/**
 * @param {{
 *   client: import("@modelcontextprotocol/sdk/client/index.js").Client;
 *   guard: import("./orderGuard.js").OrderGuard;
 *   symbol: string;
 *   option?: boolean;
 *   sleep: (ms: number) => Promise<void>;
 *   now: () => Date;
 *   log: (line: string) => void;
 *   stopped: () => boolean;
 *   steps: unknown[];
 * }} run `option`: buy one option contract on the symbol in place of one share.
 *   `stopped`: whether the maintainer asked it to stop (Ctrl-C).
 *   `steps`: filled with every call and its answer, for the record, also when this throws.
 * @returns {Promise<boolean>} true only when the order was placed, or waited for approval, and is confirmed gone.
 */
export async function runOrderCheck({ client, guard, symbol: wanted, option = false, sleep, now, log: print, stopped, steps }) {
  let accountNumber = "";
  const log = (/** @type {string} */ line) => print(accountNumber ? maskedIn(line, accountNumber) : line);
  /** @type {import("../toolLists.js").CallTool} */
  const call = async (name, args = {}) => {
    /** @type {any} */
    const step = { at: now().toISOString(), tool: name, args };
    steps.push(step);
    try {
      const result = await client.callTool({ name, arguments: args }, undefined, { timeout: CALL_TIMEOUT_MS });
      step.result = result;
      return toolData(result);
    } catch (err) {
      step.error = err instanceof Error ? err.message : String(err);
      if (err instanceof Error && accountNumber) err.message = maskedIn(err.message, accountNumber);
      throw err;
    }
  };
  const said = (/** @type {unknown} */ err) => (err instanceof Error ? err.message : String(err));
  const notPlaced = (/** @type {string} */ why) => {
    log(`${why} Nothing was sent.`);
    return false;
  };

  const symbol = toRobinhoodSymbol(wanted.toUpperCase());
  if (!symbol) return notPlaced(`"${wanted}" isn't a US stock or ETF.`);
  const accounts = listOf(await call("get_accounts"), "accounts");
  const mcp = accounts.filter((a) => a?.agentic_allowed === true);
  if (mcp.length !== 1) return notPlaced(`Expected one MCP account (agentic_allowed), found ${mcp.length}.`);
  accountNumber = mcp[0].account_number;

  const { tools } = guard;
  const refId = randomUUID();
  /** @typedef {{ order: any; reviews: (review: any) => boolean; what: string; market: string; gained: string; price: string; orderArgs: Record<string, unknown>; isSame: (raw: any) => boolean; proposes: (proposed: any) => boolean }} Plan */

  /** Settles on one share, and arms the guard with it, or says why not. @param {number} last The stock's price. @returns {Plan | string} */
  function planStock(last) {
    const limit = Math.floor(last * PRICE_PART * 100) / 100;
    if (limit < 1 || limit > MAX_LIMIT_PRICE) return `A limit far below ${symbol}'s price would be $${limit}, outside $1 to $${MAX_LIMIT_PRICE}. Choose another with --symbol.`;
    const order = { account_number: accountNumber, symbol: String(symbol), side: "buy", type: "limit", quantity: "1", limit_price: limit.toFixed(2), time_in_force: "gfd", market_hours: "regular_hours" };
    guard.arm(accounts, order, refId);
    return {
      order,
      reviews: (review) => reviewsOrder(review, /** @type {any} */ (order)),
      what: `buy 1 ${symbol}`,
      market: `last price $${last}`,
      gained: `1 more ${symbol}`,
      price: order.limit_price,
      orderArgs: { symbol },
      isSame: (raw) => raw.side === "buy" && raw.symbol === symbol && decimal(raw.price) === limit,
      proposes: ({ equity: asked }) => asked?.symbol === symbol && asked.side === "buy" && decimal(asked.quantity) === 1 && decimal(asked.order_type?.limit?.limit_price?.amount) === limit,
    };
  }

  /**
   * Settles on one call, the nearest to the stock's price whose bid is far above the smallest price
   * it can have, and arms the guard with an order at that price, or says why not.
   * @param {number} last The stock's price. @returns {Promise<Plan | string>}
   */
  async function planOption(last) {
    if (!tradesOptions(mcp[0])) return "The MCP account isn't approved to trade options: it needs options level 2.";
    const answer = await call("get_option_chains", { underlying_symbol: symbol });
    const chain = standardChains(answer, String(symbol)).find(({ id }) => answer.chains.find((/** @type {any} */ raw) => raw?.id === id)?.can_open_position === true);
    const soonest = new Date(now().getTime() + MIN_DAYS * 24 * 60 * 60_000).toISOString().slice(0, 10);
    const expiration = chain?.dates.filter((date) => date >= soonest).sort()[0];
    if (!chain || !expiration) return `${symbol} has no standard options to open that expire in ${MIN_DAYS} days or more. Choose another with --symbol.`;
    const listed = await everyPage(call, "get_option_instruments", { chain_id: chain.id, expiration_dates: expiration, type: "call" }, "instruments");
    const near = listed
      .flatMap((raw) => {
        const terms = toContract(raw);
        const ticks = toTicks(raw?.min_ticks);
        const usable = raw?.id && raw.chain_id === chain.id && raw.state === "active" && raw.tradability === "tradable" && decimal(raw.trade_value_multiplier) === MULTIPLIER;
        return usable && terms?.optionType === "CALL" && terms.expiration === expiration && ticks && ticks.below < ticks.cutoff && Number(ticks.below.toFixed(2)) === ticks.below ? [{ raw, terms, limit: ticks.below }] : [];
      })
      .sort((a, b) => Math.abs(a.terms.strike - last) - Math.abs(b.terms.strike - last))
      .slice(0, CANDIDATES);
    const quotes = near.length === 0 ? [] : listOf(await call("get_option_quotes", { instrument_ids: near.map(({ raw }) => raw.id) }), "results");
    const bidOf = (/** @type {string} */ id) => decimal(quotes.find((r) => r?.quote?.instrument_id === id)?.quote?.bid_price) ?? 0;
    const chosen = near.find(({ raw, limit }) => bidOf(raw.id) >= limit * BID_TIMES && limit * MULTIPLIER <= MAX_OPTION_COST);
    if (!chosen) return `No ${symbol} call expiring ${expiration} has a bid at least ${BID_TIMES} times the smallest price. Choose another stock with --symbol, or run this in regular hours.`;
    const { raw: contract, terms, limit } = chosen;
    const leg = { option_id: contract.id, side: "buy", position_effect: "open", ratio_quantity: 1 };
    const order = { account_number: accountNumber, legs: [leg], type: "limit", quantity: "1", price: limit.toFixed(2), time_in_force: "gfd", market_hours: "regular_hours" };
    guard.armOption(accounts, contract, order, refId);
    const name = contractName(terms, String(symbol));
    /** Whether an order's or an approval's only leg is this one. @param {any[] | null | undefined} legs */
    const isLeg = (legs) => {
      const found = toContract({ type: legs?.[0]?.option_type, expiration_date: legs?.[0]?.expiration_date, strike_price: legs?.[0]?.strike_price?.amount ?? legs?.[0]?.strike_price });
      return legs?.length === 1 && legs[0].side === "buy" && legs[0].position_effect === "open" && found?.strike === terms.strike && found.expiration === expiration && found.optionType === "CALL";
    };
    return {
      order,
      reviews: (review) => reviewsOptionOrder(review, /** @type {any} */ (order)),
      what: `buy to open 1 ${name}`,
      market: `bid $${bidOf(contract.id)}, $${(limit * MULTIPLIER).toFixed(2)} in all`,
      gained: `1 more ${name}`,
      price: order.price,
      orderArgs: { chain_ids: chain.id },
      isSame: (raw) => isLeg(raw.legs) && decimal(raw.price) === limit,
      proposes: ({ option: asked }) => asked?.chain_symbol === contract.chain_symbol && isLeg(asked.legs) && decimal(asked.quantity) === 1 && decimal(asked.order_type?.limit?.limit_price?.amount) === limit,
    };
  }

  const quotes = listOf(await call("get_equity_quotes", { symbols: [symbol] }), "results");
  const last = decimal(quotes.find((r) => r?.symbol === symbol)?.quote?.last_trade_price);
  if (last === null || last <= 0) return notPlaced(`No price for ${symbol}.`);
  const plan = option ? await planOption(last) : planStock(last);
  if (typeof plan === "string") return notPlaced(plan);
  const { order } = plan;
  const review = await call(tools.review, order);
  const checks = toWarnings(review?.order_checks);
  if (!plan.reviews(review) || !checks) return notPlaced("Robinhood's review isn't of this order.");
  for (const check of checks) log(check);
  if (review.customer_approval_required === true) log("Robinhood says this order will need your approval in its app. Don't approve it: the script withdraws it.");

  // What was there before isn't this run's, whatever its terms.
  const listOrders = () => everyPage(call, tools.orders, { account_number: accountNumber, ...plan.orderArgs, created_at_gte: since }, "orders");
  const listApprovals = () => everyPage(call, "get_trade_approvals", { account_number: accountNumber, asset_class: option ? "ASSET_CLASS_OPTION" : "ASSET_CLASS_EQUITY" }, "approvals");
  // A day back, so a clock that is off hides nothing.
  const since = new Date(now().getTime() - 24 * 60 * 60_000).toISOString();
  const before = new Set([...(await listOrders()).map((o) => o?.id), ...(await listApprovals()).map((a) => a?.approval_id)]);
  if (stopped()) return notPlaced("Stopped.");

  log(`Placing: ${plan.what} at $${plan.price} (${plan.market}), for the day, in the MCP account ${masked(accountNumber)}.`);
  /** @type {Set<string>} */
  const orders = new Set();
  /** @type {Set<string>} */
  const approvals = new Set();
  const ownOrder = (/** @type {string} */ id) => {
    if (!orders.has(id)) log(`The order is ${id}.`);
    orders.add(id);
    guard.ownOrder(id);
  };
  const ownApproval = (/** @type {string} */ id) => {
    if (!approvals.has(id)) log(`The order waits for approval in the Robinhood app (${id}). It isn't placed. Don't approve it.`);
    approvals.add(id);
    guard.ownApproval(id);
  };
  let turnedDown = false;
  try {
    const answer = await call(tools.place, { ...order, ref_id: refId });
    if (answer?.order?.id) ownOrder(answer.order.id);
    if (answer?.approval?.approval_id) ownApproval(answer.approval.approval_id);
    if (orders.size + approvals.size === 0) log("Robinhood's answer names no order. Looking for it.");
  } catch (err) {
    turnedDown = err instanceof ToolRefusal && plainlyRefused(err.message);
    log(`${turnedDown ? "Robinhood turned the order down" : "The order's answer was lost or unclear, so it may have been placed"}: ${said(err)} Looking for it.`);
  }

  /** Whether an order is this run's: by its ref_id, or, after a lost answer, by its terms. @param {any} raw */
  const isOwnOrder = (raw) =>
    orders.has(raw?.id) ||
    raw?.ref_id === refId ||
    approvals.has(raw?.ref_id) ||
    (orders.size === 0 && !before.has(raw?.id) && raw?.agent_initiated === true && decimal(raw.quantity) === 1 && plan.isSame(raw));
  /** @param {any} raw */
  const isOwnApproval = (raw) => approvals.has(raw?.approval_id) || (approvals.size + orders.size === 0 && !before.has(raw?.approval_id) && plan.proposes(raw?.proposed_order ?? {}));
  /** Tries a step of the clean-up, which goes on whatever fails. @template T @param {string} what @param {() => Promise<T>} step @returns {Promise<T | null>} */
  const attempt = async (what, step) => {
    try {
      return await step();
    } catch (err) {
      log(`${what} failed: ${said(err)}`);
      return null;
    }
  };

  let emptyLooks = 0;
  for (let look = 0; look < LOOKS; look++) {
    if (look > 0) await sleep(LOOK_EVERY_MS);
    const cancelNow = look % CANCEL_AGAIN_EVERY === 0;
    // Known from the answer: cancelled before anything else is asked.
    if (look === 0) for (const id of orders) await attempt("The cancel", () => call(tools.cancel, { account_number: accountNumber, order_id: id }));

    const listed = await attempt("Reading the orders", listOrders);
    const own = (listed ?? []).filter(isOwnOrder);
    const newlySeen = own.filter((raw) => !orders.has(raw.id));
    for (const raw of own) ownOrder(raw.id);
    const working = own.filter((raw) => isWorking(toStatus(raw.state)));
    for (const raw of working) {
      if (newlySeen.includes(raw) || (look > 0 && cancelNow)) await attempt("The cancel", () => call(tools.cancel, { account_number: accountNumber, order_id: raw.id }));
    }

    const pending = await attempt("Reading the approvals", listApprovals);
    for (const raw of (pending ?? []).filter(isOwnApproval)) {
      ownApproval(raw.approval_id);
      await attempt("Withdrawing it", () => call("decline_trade_approval", { account_number: accountNumber, approval_id: raw.approval_id }));
    }
    const asked = [...approvals];
    const settled = asked.length === 0 ? [] : await attempt("Reading the approval", async () => listOf(await call("get_trade_approvals", { account_number: accountNumber, approval_ids: asked }), "approvals"));

    if (!listed || !pending || !settled) continue;
    const bought = own.find((raw) => (decimal(raw.cumulative_quantity ?? raw.processed_quantity) ?? 0) > 0 || raw.state === "filled");
    if (bought && working.length === 0) {
      log(`WARNING: THE ORDER FILLED. The MCP account now holds ${plan.gained}. Sell it in the Robinhood app if you don't want it.`);
      return false;
    }
    const withdrawn = asked.every((id) => ["DECLINED", "EXPIRED"].includes(approvalState(settled.find((raw) => raw?.approval_id === id))) || own.some((raw) => raw.ref_id === id));
    const everyOrderSeen = [...orders].every((id) => own.some((raw) => raw.id === id));
    if (orders.size + approvals.size > 0 && everyOrderSeen && working.length === 0 && withdrawn) {
      for (const raw of own) log(`Confirmed: the order ${raw.id} is ${raw.state}.`);
      if (own.length === 0) log("Confirmed: the order was withdrawn before it was placed.");
      const refused = own.some((raw) => toStatus(raw.state) === "rejected");
      return !refused;
    }
    if (orders.size + approvals.size === 0 && turnedDown && ++emptyLooks >= EMPTY_LOOKS) {
      log("No order was placed: Robinhood turned it down, and lists none.");
      return false;
    }
  }
  log("WARNING: COULDN'T CONFIRM THAT THE ORDER IS CANCELLED.");
  log(`Open the Robinhood app now, and cancel any order to ${plan.what} at $${plan.price} and decline any approval for one.`);
  return false;
}
