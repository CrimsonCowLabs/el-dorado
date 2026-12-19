// @ts-check
// Previewing, placing, cancelling and listing equity orders in the MCP account (ADR-0026, #130).
// These are real orders with real money, so:
//
// - **An order is sent in one place**, `sendOrder`, always with the core's Client Order ID as its
//   `ref_id`. Robinhood takes a repeated `ref_id` for the same order, so whatever sends it again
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
import { approvalAsOrder, approvalState, isWorking, notSent, plainlyRefused, reviewsOrder, termsOf, toBrokerOrder, toOrderArgs, toStatus, toWarnings } from "./orderData.js";
import { everyPage, listOf } from "./toolLists.js";

/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerOrder} BrokerOrder */
/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerOrderPreview} BrokerOrderPreview */
/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerOrderRequest} BrokerOrderRequest */
/** @typedef {import("./toolLists.js").CallTool} CallTool */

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
   * Orders previewed since El Dorado started, by User and Client Order ID: what was previewed, and
   * whether it was ever sent.
   * @type {Map<string, { args: string; sent: boolean; at: number }>}
   */
  const previewed = new Map();
  /** Sends under way, by User and Client Order ID. @type {Map<string, Promise<BrokerOrder>>} */
  const sending = new Map();
  /** Each User's account that can trade, for listing. @type {Map<number, { number: string | null; until: number }>} */
  const mcpAccounts = new Map();

  /** The numbers of the accounts that can trade, asked of Robinhood now: the MCP account's, or none. @param {CallTool} call @param {number} userId */
  async function readMcpAccounts(call, userId) {
    const accounts = listOf(await call("get_accounts"), "accounts").filter((raw) => raw?.agentic_allowed === true);
    mcpAccounts.set(userId, { number: accounts[0]?.account_number ?? null, until: now() + MCP_ACCOUNT_TTL_MS });
    return accounts.map((raw) => raw.account_number);
  }

  /** Refuses any account but the MCP one, from a fresh read. @param {CallTool} call @param {number} userId @param {string} accountNumber */
  async function checkCanTrade(call, userId, accountNumber) {
    if ((await readMcpAccounts(call, userId)).includes(accountNumber)) return;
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

  /** @param {CallTool} call @param {number} userId @param {string} accountNumber @param {BrokerOrderRequest} order @returns {Promise<BrokerOrderPreview>} */
  async function preview(call, userId, accountNumber, order) {
    const args = toOrderArgs(accountNumber, order);
    await checkCanTrade(call, userId, accountNumber);
    await checkHeld(call, args, order);
    const review = await call("review_equity_order", args);
    if (!reviewsOrder(review, args)) throw new RobinhoodError("failed", "Robinhood previewed a different order from the one asked for.");
    const warnings = toWarnings(review.order_checks)?.map((warning) => maskedIn(warning, accountNumber));
    if (!warnings) throw unreadable("order checks");

    for (const [key, { at }] of previewed) if (now() - at > REMEMBER_MS) previewed.delete(key);
    previewed.set(`${userId} ${order.clientOrderId}`, { args: JSON.stringify(args), sent: false, at: now() });

    const why = review.customer_approval_required_reason === "account_setting" ? ", because approvals are on for this account" : "";
    const notes = [
      ...(review.customer_approval_required === true ? [`You'll have to approve this order in the Robinhood app before it is placed${why}.`] : []),
      ...(args.market_hours === "extended_hours" ? ["Robinhood's extended hours run from 7:00 AM to 8:00 PM ET: before 7:00 the order waits."] : []),
    ];
    return { buyingPowerEffect: null, fees: null, warnings, notes };
  }

  /** The order an approval became, or null while there is none. @param {CallTool} call @param {string} accountNumber @param {any} approval */
  async function orderOfApproval(call, accountNumber, approval) {
    const since = Number.isNaN(Date.parse(approval.created_at)) ? {} : { created_at_gte: approval.created_at };
    const orders = await everyPage(call, "get_equity_orders", { account_number: accountNumber, ...since }, "orders");
    return orders.find((raw) => raw?.ref_id === approval.approval_id) ?? null;
  }

  /**
   * What place_equity_order answered, as the order it stands for. Throws when it can't tell.
   * @param {CallTool} call @param {string} accountNumber @param {any} answer @param {BrokerOrderRequest} order
   * @returns {Promise<BrokerOrder>}
   */
  async function placedOrder(call, accountNumber, answer, order) {
    let raw = answer?.order;
    if (!raw && answer?.approval) {
      const waiting = approvalAsOrder(answer.approval, order);
      if (waiting) return waiting;
      if (["APPROVED", "AUTO_APPROVED"].includes(approvalState(answer.approval))) raw = await orderOfApproval(call, accountNumber, answer.approval);
    }
    if (!raw?.id) throw new RobinhoodError("failed", "Robinhood took the order but didn't say where it stands.");
    const placed = toBrokerOrder(raw);
    // Placed, whatever else of it can't be read: it must not look as if it failed.
    if (!placed) return { id: String(raw.id), ...termsOf(order), clientOrderId: order.clientOrderId, status: "pending", submittedAt: "" };
    return { ...placed, clientOrderId: order.clientOrderId };
  }

  /** @param {BrokerOrderRequest} order @param {string} rejectReason @returns {BrokerOrder} An order Robinhood never took has no id of its own. */
  const rejected = (order, rejectReason) => ({ id: order.clientOrderId, clientOrderId: order.clientOrderId, ...termsOf(order), status: "rejected", submittedAt: new Date(now()).toISOString(), rejectReason });

  /** Checks the order once more and sends it. The only call of place_equity_order. @param {CallTool} call @param {number} userId @param {string} accountNumber @param {BrokerOrderRequest} order */
  async function sendOrder(call, userId, accountNumber, order) {
    const startedAt = now();
    const known = previewed.get(`${userId} ${order.clientOrderId}`);
    // Without its preview (El Dorado restarted since), it may have been sent before.
    const neverSent = known?.sent === false;
    let asked = false;
    try {
      const args = toOrderArgs(accountNumber, order);
      if (known && known.args !== JSON.stringify(args)) throw notSent("This isn't the order that was previewed. Preview it again.");
      await checkCanTrade(call, userId, accountNumber);
      // Sent before, it may have sold the shares already: only Robinhood knows, by its ref_id.
      if (!known?.sent) await checkHeld(call, args, order);
      if (now() - startedAt > SEND_BY_MS) throw new RobinhoodError("unreachable", "Robinhood took too long to answer, so the order wasn't sent this time.");
      if (known) known.sent = true;
      asked = true;
      return await placedOrder(call, accountNumber, await call("place_equity_order", { ...args, ref_id: order.clientOrderId }), order);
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

  /** One stock order by its id, or null. @param {CallTool} call @param {string} accountNumber @param {string} orderId */
  async function readOrder(call, accountNumber, orderId) {
    const orders = listOf(await call("get_equity_orders", { account_number: accountNumber, order_id: orderId }), "orders");
    return orders.find((raw) => raw?.id === orderId) ?? null;
  }

  /** @param {CallTool} call @param {string} accountNumber @param {string} approvalId */
  async function readApproval(call, accountNumber, approvalId) {
    const approvals = listOf(await call("get_trade_approvals", { account_number: accountNumber, approval_ids: [approvalId] }), "approvals");
    return approvals.find((raw) => raw?.approval_id === approvalId) ?? null;
  }

  /**
   * Asks for a stock order's cancel and answers it as it then stands: `pending` while the cancel is
   * under way, and filled if a fill came first.
   * @param {CallTool} call @param {string} accountNumber @param {any} raw
   */
  async function cancelPlaced(call, accountNumber, raw) {
    /** @param {any} current */
    const done = (current) => {
      const order = toBrokerOrder(current);
      if (!order) throw unreadable("an order");
      return order;
    };
    const ended = (/** @type {any} */ current) => !isWorking(done(current).status);
    if (ended(raw)) return done(raw);
    if (raw.state !== "pending_cancelled") {
      const isLeg = (await advancedStockOrders(call, accountNumber, Promise.resolve([]), (a) => JSON.stringify(a?.advanced_order_links ?? []).includes(raw.id)).catch(() => [])).length > 0;
      if (isLeg) throw notSent("This order is linked to another, so that one cancels the other. Cancel them together in the Robinhood app.");
      try {
        const answer = await call("cancel_equity_order", { account_number: accountNumber, order_id: raw.id });
        if (answer?.accepted !== true) throw new RobinhoodError("tool", "Robinhood didn't accept the cancel.");
      } catch (err) {
        // It may have filled or been cancelled first, or the answer was lost: the order itself tells.
        const current = await readOrder(call, accountNumber, raw.id).catch(() => null);
        if (current && (ended(current) || current.state === "pending_cancelled")) return done(current);
        throw err;
      }
    }
    let latest = raw;
    for (let i = 0; i < CANCEL_CHECKS; i++) {
      if (i > 0) await sleep(CANCEL_CHECK_MS);
      // Accepted already: a look that fails leaves the last state seen.
      latest = (await readOrder(call, accountNumber, raw.id).catch(() => null)) ?? latest;
      if (ended(latest)) break;
    }
    return done(latest);
  }

  /** @param {CallTool} call @param {number} userId @param {string} accountNumber @param {string} orderId @returns {Promise<BrokerOrder>} */
  async function cancel(call, userId, accountNumber, orderId) {
    await checkCanTrade(call, userId, accountNumber);
    const raw = await readOrder(call, accountNumber, orderId);
    if (raw) return cancelPlaced(call, accountNumber, raw);

    let approval = await readApproval(call, accountNumber, orderId);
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
    const placed = await orderOfApproval(call, accountNumber, approval);
    if (!placed) throw new RobinhoodError("failed", "The order was approved before it could be withdrawn. Look for it in the open orders and cancel it there.");
    return cancelPlaced(call, accountNumber, placed);
  }

  /**
   * The account's working stock orders, whoever placed them, and those waiting for approval. One
   * the contract can't carry is left out and logged; a list that can't be read whole fails.
   * @param {CallTool} call @param {number} userId @param {string} accountNumber
   * @returns {Promise<BrokerOrder[]>}
   */
  async function list(call, userId, accountNumber) {
    const kept = mcpAccounts.get(userId);
    if (!kept || kept.until <= now()) await readMcpAccounts(call, userId);
    const args = { account_number: accountNumber };
    const listed = everyPage(call, "get_equity_orders", { ...args, state_group: "open" }, "orders");
    const open = (/** @type {any} */ raw) => isWorking(toStatus(raw?.state));
    const [orders, legs, approvals] = await Promise.all([
      listed,
      advancedStockOrders(call, accountNumber, listed, open),
      // Robinhood answers this one only for the MCP account, the only one whose orders can wait.
      mcpAccounts.get(userId)?.number === accountNumber ? everyPage(call, "get_trade_approvals", { ...args, asset_class: "ASSET_CLASS_EQUITY" }, "approvals") : [],
    ]);
    /** @param {any} raw @param {BrokerOrder | null} order @param {string} id */
    const orSkip = (raw, order, id) => {
      if (!order && raw) logOnce(`[robinhood] The order ${id} can't be shown in El Dorado: see it in the Robinhood app.`);
      return order ? [order] : [];
    };
    const waiting = approvals.filter((raw) => approvalState(raw) === "PENDING").flatMap((raw) => orSkip(raw, approvalAsOrder(raw), raw?.approval_id));
    const working = [...orders, ...legs].flatMap((raw) => orSkip(raw, toBrokerOrder(raw), raw?.id)).filter((order) => isWorking(order.status));
    return [...new Map([...waiting, ...working].map((order) => [order.id, order])).values()];
  }

  /** Forgets what is kept of a User who signed in or out, or was deleted. @param {number} userId */
  const forget = (userId) => void mcpAccounts.delete(userId);

  return { preview, place, cancel, list, forget };
}
