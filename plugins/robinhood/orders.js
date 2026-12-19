// @ts-check
// Previewing, placing, cancelling and listing orders in the MCP account (ADR-0026): for one stock
// (#130) or one option contract (#131). Each kind has its own tools and its own checks (`equity`
// and `option` below, and optionOrders.js); everything that keeps an order from being sent twice, or wrongly
// reported, is the same for both. These are real orders with real money, so:
//
// - **An order is sent in one place**, `sendOrder`, whatever its kind, always with the core's
//   Client Order ID as its `ref_id`. Robinhood takes a repeated `ref_id` for the same order, so whatever sends it again
//   (the core's retries, a User pressing PLACE again, client.js after a 401 or a lost MCP session)
//   sends the same one. Nothing here makes up a `ref_id`, and two sends of one order wait for each
//   other.
// - **The account is checked afresh** in the preview and again just before sending, and named in
//   every call, never left to the tool's default.
// - **An unknown outcome stays unknown.** A place that failed throws, and the core then says it may
//   or may not have been placed. Only a refusal of an order never sent before is a rejection.
// - **An order waiting for approval isn't placed.** It is `awaiting_approval`, under its approval's
//   id, until the order it becomes turns up with that id as its `ref_id`.
import { decimal, masked, maskedIn, unreadable } from "./accountData.js";
import { RobinhoodError } from "./http.js";
import { collateralLines, optionOrderLines, STOP_WARNING, reviewsOptionOrder, toOptionTerms } from "./optionOrderData.js";
import { checkOptionOrder, isOptionAnswer, selloutNotes, tradesOptions } from "./optionOrders.js";
import { approvalAsOrder, approvalState, isWorking, notSent, plainlyRefused, proposedTerms, reviewsOrder, termsOf, toBrokerOrder, toOptionBrokerOrder, toOrderArgs, toStatus, toWarnings } from "./orderData.js";
import { everyPage, listOf } from "./toolLists.js";

/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerOrder} BrokerOrder */
/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerOrderPreview} BrokerOrderPreview */
/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerOrderRequest} BrokerOrderRequest */
/** @typedef {import("./toolLists.js").CallTool} CallTool */

/** What a preview settled on, and whether the order was ever sent. @typedef {{ args: string; terms: string; sent: boolean; at: number }} Previewed */
/**
 * One kind of order: Robinhood's tools for it, and what differs between them.
 * - `check`: every check made before a review or a send, refusing with `not-sent`, and the
 *   arguments both tools take. `known` is its preview, when it is being sent and that is known.
 * - `reviews`: whether a review echoes the order asked about.
 * - `describe`: what the review says besides its alerts.
 * - `answers`: whether what a place was answered with is the order sent. A stock order's answer isn't
 *   compared: it was asked for by its symbol, not by an id that was looked up.
 * - `linked`: whether a working order is part of another, so it can't be cancelled alone.
 * @typedef {{
 *   tools: { review: string; place: string; cancel: string; orders: string };
 *   assetClass: string;
 *   toBrokerOrder: (raw: any) => BrokerOrder | null;
 *   check: (call: CallTool, userId: number, accountNumber: string, order: BrokerOrderRequest, sending: boolean, known?: Previewed) => Promise<{ args: any; contract?: import("./optionOrderData.js").OptionContract }>;
 *   reviews: (review: any, args: any) => boolean;
 *   describe: (review: any, args: any, contract?: import("./optionOrderData.js").OptionContract) => { fees: number | null; warnings: string[]; notes: string[] };
 *   answers: (raw: any, read: any, order: BrokerOrderRequest, args: any) => boolean;
 *   linked: (call: CallTool, accountNumber: string, orderId: string) => Promise<boolean>;
 * }} Kind
 */

/** How long the checks before a send may take: after that the core has stopped waiting, so it isn't sent. */
export const SEND_BY_MS = 8_000;
/** How long a preview's order is remembered: longer than the core may send it for (ORDER_RESEND_WINDOW_MS). */
const REMEMBER_MS = 2 * 60 * 60_000;
/** How long which account can trade is kept for listing orders. Sending one always asks afresh. */
const MCP_ACCOUNT_TTL_MS = 5 * 60_000;
/** After a cancel, how often and how many times its order is looked at for its final state. */
const CANCEL_CHECK_MS = 400;
const CANCEL_CHECKS = 4;

/**
 * @param {{
 *   advancedStockOrders: (call: CallTool, accountNumber: string, listed: Promise<any[]>, which?: (raw: any) => boolean) => Promise<any[]>;
 *   logOnce: (line: string) => void;
 *   now: () => number;
 *   sleep?: (ms: number) => Promise<void>;
 * }} deps
 */
export function createOrders({ advancedStockOrders, logOnce, now, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
  /**
   * Orders previewed since El Dorado started, by User and Client Order ID.
   * @type {Map<string, Previewed>}
   */
  const previewed = new Map();
  /** Sends under way, by User and Client Order ID. @type {Map<string, Promise<BrokerOrder>>} */
  const sending = new Map();
  /** Each User's account that can trade, for listing. @type {Map<number, { number: string | null; until: number }>} */
  const mcpAccounts = new Map();

  /** The accounts that can trade, asked of Robinhood now: the MCP account's, or none. @param {CallTool} call @param {number} userId */
  async function readMcpAccounts(call, userId) {
    const accounts = listOf(await call("get_accounts"), "accounts").filter((raw) => raw?.agentic_allowed === true);
    mcpAccounts.set(userId, { number: accounts[0]?.account_number ?? null, until: now() + MCP_ACCOUNT_TTL_MS });
    return accounts;
  }

  /** The MCP account, from a fresh read. Refuses any other. @param {CallTool} call @param {number} userId @param {string} accountNumber */
  async function checkCanTrade(call, userId, accountNumber) {
    const account = (await readMcpAccounts(call, userId)).find((raw) => raw.account_number === accountNumber);
    if (account) return account;
    throw notSent(`Only your Robinhood MCP account can trade through El Dorado. It can only view this account (${masked(accountNumber)}).`);
  }

  /**
   * Refuses a sell of more shares than the account can sell now, which would be a short sale, and a
   * buy "to close" more than it is short.
   * @param {CallTool} call @param {import("./orderData.js").OrderArgs} args @param {BrokerOrderRequest} order
   */
  async function checkHeld(call, args, order) {
    const closesShort = args.side === "buy" && order.legs[0].positionEffect === "close";
    if (args.side !== "sell" && !closesShort) return;
    const positions = await everyPage(call, "get_equity_positions", { account_number: args.account_number, nonzero: true }, "positions");
    const held = positions.filter((raw) => raw?.symbol === args.symbol);
    const sum = (/** @type {string} */ field) => held.reduce((n, raw) => n + (decimal(raw[field]) ?? 0), 0);
    if (closesShort) {
      if (-sum("quantity") < Number(args.quantity)) throw notSent(`This account isn't short ${args.quantity} ${args.symbol}, so there is nothing to buy back.`);
      return;
    }
    const sellable = Math.max(0, sum("shares_available_for_sells"));
    if (sellable < Number(args.quantity)) {
      throw notSent(`This account has ${sellable} ${args.symbol} it can sell now, fewer than ${args.quantity}, and El Dorado doesn't sell short at Robinhood.`);
    }
  }

  /** The order isn't the one its preview was of. */
  const changed = () => notSent("This isn't the order that was previewed. Preview it again.");

  /** @type {Kind} */
  const equity = {
    tools: { review: "review_equity_order", place: "place_equity_order", cancel: "cancel_equity_order", orders: "get_equity_orders" },
    assetClass: "ASSET_CLASS_EQUITY",
    toBrokerOrder,
    async check(call, userId, accountNumber, order, _sending, known) {
      const args = toOrderArgs(accountNumber, order);
      if (known && known.args !== JSON.stringify(args)) throw changed();
      await checkCanTrade(call, userId, accountNumber);
      // Sent before, it may have sold the shares already: only Robinhood knows, by its ref_id.
      if (!known?.sent) await checkHeld(call, args, order);
      return { args };
    },
    reviews: reviewsOrder,
    describe: (_review, args) => ({
      fees: null,
      warnings: [],
      notes: args.market_hours === "extended_hours" ? ["Robinhood's extended hours run from 7:00 AM to 8:00 PM ET: before 7:00 the order waits."] : [],
    }),
    answers: () => true,
    linked: async (call, accountNumber, orderId) =>
      (await advancedStockOrders(call, accountNumber, Promise.resolve([]), (a) => JSON.stringify(a?.advanced_order_links ?? []).includes(orderId)).catch(() => [])).length > 0,
  };

  /** @type {Kind} */
  const option = {
    tools: { review: "review_option_order", place: "place_option_order", cancel: "cancel_option_order", orders: "get_option_orders" },
    assetClass: "ASSET_CLASS_OPTION",
    toBrokerOrder: toOptionBrokerOrder,
    async check(call, userId, accountNumber, order, sending, known) {
      const terms = toOptionTerms(order);
      if (known && known.terms !== JSON.stringify(termsOf(order))) throw changed();
      const previewedArgs = known ? JSON.parse(known.args) : null;
      const at = new Date(now());
      const account = await checkCanTrade(call, userId, accountNumber);
      if (!tradesOptions(account)) throw notSent("Your Robinhood MCP account isn't approved to trade options. It needs options level 2 or above, which you can ask for in the Robinhood app.");
      // Sent before, it goes again exactly as it went: it may have traded what the checks look at.
      if (known?.sent) return { args: previewedArgs };
      const ready = await checkOptionOrder(call, account, order, terms, at, previewedArgs, sending);
      // The contract named by the same terms must still be the one previewed.
      if (known && known.args !== JSON.stringify(ready.args)) throw changed();
      return ready;
    },
    reviews: reviewsOptionOrder,
    describe(review, args, contract) {
      if (!contract) throw unreadable("an option contract");
      const { notes, warnings } = collateralLines(review.collateral);
      // A sell only closes, so this would be a short option it leaves behind, which checkOptionOrder should have seen.
      if (args.legs[0].side === "sell" && warnings.length > 0) throw notSent(`${warnings.join(" ")} El Dorado doesn't send it.`);
      return { fees: decimal(review.fees?.total_fee), warnings: [...warnings, ...(args.stop_price ? [STOP_WARNING] : [])], notes: [...optionOrderLines(args, contract), ...(args.legs[0].position_effect === "open" ? selloutNotes(contract, new Date(now())) : []), ...notes] };
    },
    answers: isOptionAnswer,
    // Only stock orders are linked to others. A multi-leg order is one order, cancelled whole.
    linked: async () => false,
  };

  /** The kind of an order to send. One of several Legs is refused by its own checks. @param {BrokerOrderRequest} order */
  const kindOf = (order) => (Array.isArray(order?.legs) && order.legs.some((leg) => leg?.instrumentType === "OPTION") ? option : equity);

  /** @param {CallTool} call @param {number} userId @param {string} accountNumber @param {BrokerOrderRequest} order @returns {Promise<BrokerOrderPreview>} */
  async function preview(call, userId, accountNumber, order) {
    const kind = kindOf(order);
    const { args, contract } = await kind.check(call, userId, accountNumber, order, false);
    const review = await call(kind.tools.review, args);
    if (!kind.reviews(review, args)) throw new RobinhoodError("failed", "Robinhood previewed a different order from the one asked for.");
    const alerts = toWarnings(review.order_checks)?.map((warning) => maskedIn(warning, accountNumber));
    if (!alerts) throw unreadable("order checks");
    const { fees, warnings, notes } = kind.describe(review, args, contract);

    for (const [key, { at }] of previewed) if (now() - at > REMEMBER_MS) previewed.delete(key);
    previewed.set(`${userId} ${order.clientOrderId}`, { args: JSON.stringify(args), terms: JSON.stringify(termsOf(order)), sent: false, at: now() });

    const why = review.customer_approval_required_reason === "account_setting" ? ", because approvals are on for this account" : "";
    const approval = review.customer_approval_required === true ? [`You'll have to approve this order in the Robinhood app before it is placed${why}.`] : [];
    return { buyingPowerEffect: null, fees, warnings: [...alerts, ...warnings], notes: [...approval, ...notes] };
  }

  /** The order an approval became, or null while there is none. @param {CallTool} call @param {Kind} kind @param {string} accountNumber @param {any} approval */
  async function orderOfApproval(call, kind, accountNumber, approval) {
    const since = Number.isNaN(Date.parse(approval.created_at)) ? {} : { created_at_gte: approval.created_at };
    const orders = await everyPage(call, kind.tools.orders, { account_number: accountNumber, ...since }, "orders");
    return orders.find((raw) => raw?.ref_id === approval.approval_id) ?? null;
  }

  /**
   * What a place was answered with, as the order it stands for. Throws when it can't tell.
   * @param {CallTool} call @param {Kind} kind @param {string} accountNumber @param {any} answer @param {BrokerOrderRequest} order @param {any} args
   * @returns {Promise<BrokerOrder>}
   */
  async function placedOrder(call, kind, accountNumber, answer, order, args) {
    const another = () => new RobinhoodError("failed", "Robinhood answered with a different order from the one sent. Look at it in the Robinhood app now.");
    let raw = answer?.order;
    if (!raw && answer?.approval) {
      const proposed = proposedTerms(answer.approval);
      if (proposed && !kind.answers(null, proposed, order, args)) throw another();
      const waiting = approvalAsOrder(answer.approval, order);
      if (waiting) return waiting;
      if (["APPROVED", "AUTO_APPROVED"].includes(approvalState(answer.approval))) raw = await orderOfApproval(call, kind, accountNumber, answer.approval);
    }
    if (!raw?.id) throw new RobinhoodError("failed", "Robinhood took the order but didn't say where it stands.");
    const placed = kind.toBrokerOrder(raw);
    if (!kind.answers(raw, placed, order, args)) throw another();
    // Placed, whatever else of it can't be read: it must not look as if it failed.
    if (!placed) return { id: String(raw.id), ...termsOf(order), clientOrderId: order.clientOrderId, status: "pending", submittedAt: "" };
    return { ...placed, clientOrderId: order.clientOrderId };
  }

  /** @param {BrokerOrderRequest} order @param {string} rejectReason @returns {BrokerOrder} An order Robinhood never took has no id of its own. */
  const rejected = (order, rejectReason) => ({ id: order.clientOrderId, clientOrderId: order.clientOrderId, ...termsOf(order), status: "rejected", submittedAt: new Date(now()).toISOString(), rejectReason });

  /** Checks the order once more and sends it. The only call of either place tool. @param {CallTool} call @param {number} userId @param {string} accountNumber @param {BrokerOrderRequest} order */
  async function sendOrder(call, userId, accountNumber, order) {
    const startedAt = now();
    const kind = kindOf(order);
    const known = previewed.get(`${userId} ${order.clientOrderId}`);
    // Without its preview (El Dorado restarted since), it may have been sent before.
    const neverSent = known?.sent === false;
    let asked = false;
    try {
      const { args } = await kind.check(call, userId, accountNumber, order, true, known);
      if (now() - startedAt > SEND_BY_MS) throw new RobinhoodError("unreachable", "Robinhood took too long to answer, so the order wasn't sent this time.");
      if (known) known.sent = true;
      asked = true;
      return await placedOrder(call, kind, accountNumber, await call(kind.tools.place, { ...args, ref_id: order.clientOrderId }), order, args);
    } catch (err) {
      if (!(err instanceof RobinhoodError)) throw err;
      const message = maskedIn(err.message, accountNumber);
      // The tool's guide: "On error, the order was NOT placed". That holds for this send alone, and only words that say why are taken for it.
      if (neverSent && (err.reason === "not-sent" || (err.reason === "tool" && asked && plainlyRefused(message)))) return rejected(order, message);
      throw asked ? new RobinhoodError(err.reason, `${message} Whether the order was placed isn't known yet.`, { retryAfterMs: err.retryAfterMs }) : err;
    }
  }

  /** @param {CallTool} call @param {number} userId @param {string} accountNumber @param {BrokerOrderRequest} order @returns {Promise<BrokerOrder>} */
  async function place(call, userId, accountNumber, order) {
    const refId = order?.clientOrderId;
    // Robinhood makes up a ref_id for a blank one, and a retry would then be a second order.
    if (typeof refId !== "string" || refId === "" || refId !== refId.trim() || Buffer.byteLength(refId) > 256) throw notSent("The order has no usable Client Order ID.");
    const key = `${userId} ${refId}`;
    const running = sending.get(key);
    if (running) return running;
    const send = sendOrder(call, userId, accountNumber, order).finally(() => sending.delete(key));
    sending.set(key, send);
    return send;
  }

  /** One order of a kind by its id, or null. @param {CallTool} call @param {Kind} kind @param {string} accountNumber @param {string} orderId */
  async function readOrder(call, kind, accountNumber, orderId) {
    const orders = listOf(await call(kind.tools.orders, { account_number: accountNumber, order_id: orderId }), "orders");
    return orders.find((raw) => raw?.id === orderId) ?? null;
  }

  /** @param {CallTool} call @param {string} accountNumber @param {string} approvalId */
  async function readApproval(call, accountNumber, approvalId) {
    const approvals = listOf(await call("get_trade_approvals", { account_number: accountNumber, approval_ids: [approvalId] }), "approvals");
    return approvals.find((raw) => raw?.approval_id === approvalId) ?? null;
  }

  /**
   * Asks for an order's cancel, with its own kind's tool, and answers it as it then stands:
   * `pending` while the cancel is under way, and filled if a fill came first.
   * @param {CallTool} call @param {Kind} kind @param {string} accountNumber @param {any} raw
   */
  async function cancelPlaced(call, kind, accountNumber, raw) {
    /** @param {any} current */
    const done = (current) => {
      const order = kind.toBrokerOrder(current);
      if (!order) throw unreadable("an order");
      return order;
    };
    const ended = (/** @type {any} */ current) => !isWorking(done(current).status);
    if (ended(raw)) return done(raw);
    if (raw.state !== "pending_cancelled") {
      if (await kind.linked(call, accountNumber, raw.id)) throw notSent("This order is linked to another, so that one cancels the other. Cancel them together in the Robinhood app.");
      try {
        const answer = await call(kind.tools.cancel, { account_number: accountNumber, order_id: raw.id });
        if (answer?.accepted !== true) throw new RobinhoodError("tool", "Robinhood didn't accept the cancel.");
      } catch (err) {
        // It may have filled or been cancelled first, or the answer was lost: the order itself tells.
        const current = await readOrder(call, kind, accountNumber, raw.id).catch(() => null);
        if (current && (ended(current) || current.state === "pending_cancelled")) return done(current);
        throw err;
      }
    }
    let latest = raw;
    for (let i = 0; i < CANCEL_CHECKS; i++) {
      if (i > 0) await sleep(CANCEL_CHECK_MS);
      // Accepted already: a look that fails leaves the last state seen.
      latest = (await readOrder(call, kind, accountNumber, raw.id).catch(() => null)) ?? latest;
      if (ended(latest)) break;
    }
    return done(latest);
  }

  /**
   * An order's id doesn't say its kind, so each kind's orders are asked for it, then the approvals.
   * @param {CallTool} call @param {number} userId @param {string} accountNumber @param {string} orderId @returns {Promise<BrokerOrder>}
   */
  async function cancel(call, userId, accountNumber, orderId) {
    await checkCanTrade(call, userId, accountNumber);
    // A kind that can't be read doesn't keep an order found elsewhere from being cancelled.
    /** @type {unknown[]} */
    const failures = [];
    for (const kind of [equity, option]) {
      const raw = await readOrder(call, kind, accountNumber, orderId).catch((err) => void failures.push(err));
      if (raw) return cancelPlaced(call, kind, accountNumber, raw);
    }

    let approval = await readApproval(call, accountNumber, orderId);
    if (!approval && failures.length > 0) throw failures[0];
    if (!approval) throw new RobinhoodError("failed", "Robinhood has no such order in this account.");
    if (approvalState(approval) === "PENDING") {
      // Its answer's shape isn't published, so whether it worked is read from the approval.
      const failure = await call("decline_trade_approval", { account_number: accountNumber, approval_id: orderId }).then(() => null, (err) => err);
      approval = (await readApproval(call, accountNumber, orderId)) ?? approval;
      if (approvalState(approval) === "PENDING") throw failure ?? new RobinhoodError("failed", "The order still waits for your approval: decline it in the Robinhood app.");
    }
    const ended = approvalAsOrder(approval);
    if (ended) return ended;
    // Approved first: the User wants that order cancelled.
    const { option: proposesOption, equity: proposesStock } = approval.proposed_order ?? {};
    for (const kind of proposesOption ? [option] : proposesStock ? [equity] : [equity, option]) {
      const placed = await orderOfApproval(call, kind, accountNumber, approval);
      if (placed) return cancelPlaced(call, kind, accountNumber, placed);
    }
    throw new RobinhoodError("failed", "The order was approved before it could be withdrawn. Look for it in the open orders and cancel it there.");
  }

  /**
   * The account's working stock and option orders (multi-leg ones too), whoever placed them, and
   * those waiting for approval. One the contract can't carry is left out and logged; a list that
   * can't be read whole fails.
   * @param {CallTool} call @param {number} userId @param {string} accountNumber
   * @returns {Promise<BrokerOrder[]>}
   */
  async function list(call, userId, accountNumber) {
    const kept = mcpAccounts.get(userId);
    if (!kept || kept.until <= now()) await readMcpAccounts(call, userId);
    const args = { account_number: accountNumber };
    const listed = everyPage(call, "get_equity_orders", { ...args, state_group: "open" }, "orders");
    const open = (/** @type {any} */ raw) => isWorking(toStatus(raw?.state));
    const canWait = mcpAccounts.get(userId)?.number === accountNumber;
    const [orders, optionOrders, legs, ...approvals] = await Promise.all([
      listed,
      everyPage(call, option.tools.orders, { ...args, state_group: "open" }, "orders"),
      advancedStockOrders(call, accountNumber, listed, open),
      // Robinhood answers this one only for the MCP account, the only one whose orders can wait.
      ...[equity, option].map((kind) => (canWait ? everyPage(call, "get_trade_approvals", { ...args, asset_class: kind.assetClass }, "approvals") : [])),
    ]);
    /** @param {any} raw @param {BrokerOrder | null} order @param {string} id */
    const orSkip = (raw, order, id) => {
      if (!order && raw) logOnce(`[robinhood] The order ${id} can't be shown in El Dorado: see it in the Robinhood app.`);
      return order ? [order] : [];
    };
    const waiting = approvals.flat().filter((raw) => approvalState(raw) === "PENDING").flatMap((raw) => orSkip(raw, approvalAsOrder(raw), raw?.approval_id));
    const stock = [...orders, ...legs].flatMap((raw) => orSkip(raw, toBrokerOrder(raw), raw?.id));
    const working = [...stock, ...optionOrders.flatMap((raw) => orSkip(raw, toOptionBrokerOrder(raw), raw?.id))].filter((order) => isWorking(order.status));
    return [...new Map([...waiting, ...working].map((order) => [order.id, order])).values()];
  }

  /** Forgets what is kept of a User who signed in or out, or was deleted. @param {number} userId */
  const forget = (userId) => void mcpAccounts.delete(userId);

  return { preview, place, cancel, list, forget };
}
