// @ts-check
// The Robinhood Broker (ADR-0026, #125): every account a User's sign-in can read, and each one's
// balances, positions, fills (#126) and orders, from Robinhood's MCP tools. It takes orders for one
// stock (#130) or one option contract (#131), in the MCP account only (orders.js).
//
// A sync is whole or it fails, and then the core keeps the last one: every page of positions is
// read, and an answer El Dorado can't read, or an option whose contract Robinhood doesn't describe,
// fails it. Only the marks are optional, since a position is complete without one. An import of
// fills is whole or it fails too, so the core never counts a time it wasn't given as imported.
import { decimal, equityMark, fromRobinhoodSymbol, maskedIn, toAccount, toBalances, toContract, toEquityPosition, toUnresolvedOption, unreadable } from "./accountData.js";
import { linkedStockOrders, toOptionFills, toStockFills } from "./fillData.js";
import { RobinhoodError } from "./http.js";
import { ROBINHOOD_SESSIONS } from "./orderData.js";
import { createOrders } from "./orders.js";
import { everyPage, listOf } from "./toolLists.js";

/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").Broker} Broker */
/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerPosition} BrokerPosition */
/** @typedef {import("./accountData.js").Contract} Contract */
/** @typedef {import("./accountData.js").UnresolvedOption} UnresolvedOption */
/** @typedef {import("./toolLists.js").CallTool} CallTool */

/**
 * How long an account's answer is given again before Robinhood is asked afresh. The Portfolio
 * widget asks for positions and balances apart, and each reads both, so this halves the calls.
 */
export const FRESH_MS = 10_000;
/** How long an option contract's terms are kept: a corporate action can change them. */
export const CONTRACT_TTL_MS = 60 * 60_000;
/** How far into a sync marks are still waited for: the core gives it 5 seconds in all. */
const MARKS_BY_MS = 3_500;
/** Contracts or symbols asked about in one call: get_option_instruments answers 100 to a page. */
const PER_CALL = 100;

/** @type {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerLimits} */
export const ROBINHOOD_LIMITS = {
  maxLegs: 1,
  // Option orders are for one contract; spreads are #136.
  instrumentTypes: ["EQUITY", "OPTION"],
  orderTypes: ["market", "limit", "stop", "stop_limit"],
  timeInForce: ["day", "gtc"],
  sessions: ROBINHOOD_SESSIONS,
  // There is no replace tool for stock orders, nor was one for option orders in the recorded list.
  replace: false,
};

/** @template T @param {readonly T[]} items @returns {T[][]} */
function batches(items) {
  const out = [];
  for (let i = 0; i < items.length; i += PER_CALL) out.push(items.slice(i, i + PER_CALL));
  return out;
}

/** A bound of a fills request as epoch ms, or `fallback` when it has none. @param {string | undefined} at @param {number} fallback */
function bound(at, fallback) {
  if (at === undefined) return fallback;
  const ms = Date.parse(at);
  if (Number.isNaN(ms)) throw new Error(`"${at}" isn't a date-time.`);
  return ms;
}

/**
 * @param {{
 *   client: import("./client.js").RobinhoodClient;
 *   actingUserId: () => number | undefined;
 *   log?: (line: string) => void;
 *   now?: () => number;
 *   sleep?: (ms: number) => Promise<void>;
 * }} options
 * @returns {{ broker: Broker; forget: (userId: number) => void }} `forget` drops a User's answers,
 *   when they sign in or out or are deleted.
 */
export function createRobinhoodBroker({ client, actingUserId, log = () => {}, now = Date.now, sleep }) {
  /** Option contracts' terms by Robinhood's id, the same for every User. @type {Map<string, { contract: Contract; until: number }>} */
  const contracts = new Map();
  /** Each User's latest reads, under way or just answered. @type {Map<number, Map<string, { answer: Promise<any>; at: number }>>} */
  const reads = new Map();
  /** What is already logged, so a sync that fails every half minute is logged once. @type {Set<string>} */
  const logged = new Set();

  /** @param {string} line */
  function logOnce(line) {
    if (logged.has(line)) return;
    logged.add(line);
    log(line);
  }

  function userOf() {
    const userId = actingUserId();
    if (userId === undefined) throw new Error("Robinhood accounts are always a User's.");
    return userId;
  }

  /**
   * One read of an account as the acting User, asked of Robinhood every time, its failure masked and logged.
   * @template T
   * @param {string} what @param {string} accountNumber
   * @param {(call: CallTool) => Promise<T>} read
   * @returns {Promise<T>}
   */
  function readAfresh(what, accountNumber, read) {
    return read(client.asUser(userOf()).callTool).catch((err) => {
      if (!(err instanceof RobinhoodError)) throw err;
      // Robinhood's own words may name the account, and the message goes on to the app and its AI.
      const message = maskedIn(err.message, accountNumber);
      // The core shows only that the Broker can't be reached, so what El Dorado couldn't read is logged.
      if (err.reason === "failed") logOnce(`[robinhood] Couldn't read an account's ${what}: ${message}`);
      throw new RobinhoodError(err.reason, message, { retryAfterMs: err.retryAfterMs });
    });
  }

  /**
   * One read of an account as the acting User: the one under way or just answered, or a new one.
   * @template T
   * @param {string} what @param {string} accountNumber
   * @param {(call: CallTool) => Promise<T>} read
   * @returns {Promise<T>}
   */
  async function ofAccount(what, accountNumber, read) {
    const userId = userOf();
    let mine = reads.get(userId);
    if (!mine) reads.set(userId, (mine = new Map()));
    const latest = mine;
    const key = `${what} ${accountNumber}`;
    const found = latest.get(key);
    if (found && now() - found.at < FRESH_MS) return found.answer;

    const answer = readAfresh(what, accountNumber, read);
    // Under way, it is fresh however long it takes.
    const entry = { answer, at: Infinity };
    latest.set(key, entry);
    answer.then(
      () => (entry.at = now()),
      () => latest.get(key) === entry && latest.delete(key)
    );
    return answer;
  }

  /**
   * The terms of every contract held, by option id. get_option_instruments answers only active
   * contracts unless asked, and one just expired is still held until it settles.
   * @param {CallTool} call @param {UnresolvedOption[]} holdings
   */
  async function contractsOf(call, holdings) {
    for (const [id, { until }] of contracts) if (until <= now()) contracts.delete(id);
    /** @type {Map<string, Contract>} */
    const found = new Map();
    for (const { optionId } of holdings) {
      const kept = contracts.get(optionId);
      if (kept) found.set(optionId, kept.contract);
    }
    for (const state of ["active", "expired", "inactive"]) {
      const missing = [...new Set(holdings.map((h) => h.optionId))].filter((id) => !found.has(id));
      if (missing.length === 0) break;
      const pages = await Promise.all(batches(missing).map((ids) => everyPage(call, "get_option_instruments", { ids: ids.join(","), state }, "instruments")));
      for (const raw of pages.flat()) {
        const contract = toContract(raw);
        if (!contract || !missing.includes(raw.id)) continue;
        found.set(raw.id, contract);
        contracts.set(raw.id, { contract, until: now() + CONTRACT_TTL_MS });
      }
    }
    return found;
  }

  /**
   * The marks Robinhood has now, by symbol or option id. A position is complete without one, so a
   * failure or a slow answer only leaves them out.
   * @param {CallTool} call @param {string} tool @param {string} param @param {string[]} keys
   * @param {(result: any) => [string, number | null]} markOf
   * @param {number} by When to stop waiting, in epoch ms.
   * @returns {Promise<Map<string, number>>}
   */
  async function marks(call, tool, param, keys, markOf, by) {
    /** @type {Map<string, number>} */
    const found = new Map();
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    const late = new Promise((resolve) => (timer = setTimeout(resolve, Math.max(0, by - now()))));
    const asked = Promise.all(
      batches([...new Set(keys)]).map(async (batch) => {
        for (const result of listOf(await call(tool, { [param]: batch }), "results")) {
          const [key, mark] = markOf(result);
          if (mark !== null) found.set(key, mark);
        }
      })
    ).catch(() => {});
    await Promise.race([asked, late]);
    clearTimeout(timer);
    return new Map(found);
  }

  /** @param {CallTool} call @param {string} accountNumber @returns {Promise<BrokerPosition[]>} */
  async function readPositions(call, accountNumber) {
    const marksBy = now() + MARKS_BY_MS;
    const args = { account_number: accountNumber, nonzero: true };
    const [rawStocks, rawOptions] = await Promise.all([
      everyPage(call, "get_equity_positions", args, "positions"),
      everyPage(call, "get_option_positions", args, "positions"),
    ]);
    const stocks = rawStocks.flatMap((raw) => {
      const position = toEquityPosition(raw);
      // Robinhood is asked for quotes by its own spelling of a symbol.
      return position ? [{ position, robinhoodSymbol: raw.symbol }] : [];
    });
    const options = rawOptions.flatMap((raw) => toUnresolvedOption(raw) ?? []);
    const [terms, stockMarks, optionMarks] = await Promise.all([
      contractsOf(call, options),
      marks(call, "get_equity_quotes", "symbols", stocks.map((s) => s.robinhoodSymbol), (r) => [fromRobinhoodSymbol(String(r?.symbol)), equityMark(r?.quote)], marksBy),
      marks(call, "get_option_quotes", "instrument_ids", options.map((o) => o.optionId), (r) => [String(r?.quote?.instrument_id), decimal(r?.quote?.mark_price)], marksBy),
    ]);
    return [
      ...stocks.map(({ position }) => ({ ...position, markPrice: stockMarks.get(position.symbol) ?? null })),
      ...options.map(({ optionId, ...holding }) => {
        const contract = terms.get(optionId);
        if (!contract || contract.expiration !== holding.expiration) {
          throw new RobinhoodError("failed", `Robinhood didn't say which ${holding.symbol} contract option ${optionId} is, so this account's positions can't be shown.`);
        }
        return { ...holding, ...contract, instrumentType: /** @type {const} */ ("OPTION"), markPrice: optionMarks.get(optionId) ?? null };
      }),
    ];
  }

  /**
   * The stock orders behind an account's advanced orders (#137), but for those in `listed`, which
   * are read already. All its advanced orders are read every time: they can only be asked for by
   * when they were made, and no limit is known on how long one can wait before it fills. An account
   * with none costs one call.
   * @param {CallTool} call @param {string} accountNumber @param {Promise<any[]>} listed
   * @param {(raw: any) => boolean} [which] The advanced orders wanted: all of them unless given.
   */
  async function advancedStockOrders(call, accountNumber, listed, which = () => true) {
    const args = { account_number: accountNumber };
    const advanced = (await everyPage(call, "get_advanced_orders", args, "advanced_orders")).filter(which).map((raw) => ({ ...linkedStockOrders(raw), raw }));
    for (const { raw, hasNonStockLeg } of advanced) {
      if (hasNonStockLeg) logOnce(`[robinhood] The advanced order ${raw.id} (${raw.contingency_type}) has a leg that isn't stock. If it is an option order, its fills are imported only if Robinhood lists it with the option orders.`);
    }
    const orders = advanced.flatMap((a) => a.orders);
    const read = new Set([...(await listed), ...orders].map((raw) => raw?.id));
    const missing = [...new Set(advanced.flatMap((a) => a.missingIds))].filter((id) => !read.has(id));
    const fetched = missing.map(async (id) => {
      const order = listOf(await call("get_equity_orders", { ...args, order_id: id }), "orders").find((raw) => raw?.id === id);
      if (!order) throw unreadable("an order");
      return order;
    });
    return [...orders, ...(await Promise.all(fetched))];
  }

  /**
   * Every fill in the range, oldest first. Stock and option orders are asked for by when they last changed, not when
   * they were made, since one good till cancelled can fill long after: an order with a fill at or
   * after `since` has changed since then. The tools have no upper bound, so `until` is kept here.
   * Whether get_equity_orders lists an advanced order's stock orders isn't known, so a fill may
   * come twice, and is given once by its id.
   * @param {CallTool} call @param {string} accountNumber
   * @param {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerFillsRequest} request
   */
  async function readFills(call, accountNumber, { since, until }) {
    const range = { from: bound(since, -Infinity), to: bound(until, Infinity) };
    const args = { account_number: accountNumber, ...(since === undefined ? {} : { updated_at_gte: since }) };
    const listed = everyPage(call, "get_equity_orders", args, "orders");
    const [stockOrders, optionOrders, advancedOrders] = await Promise.all([
      listed,
      everyPage(call, "get_option_orders", args, "orders"),
      advancedStockOrders(call, accountNumber, listed),
    ]);
    // Robinhood lists the newest stock or option order first (it doesn't say for advanced ones); reversed, fills at the same time keep their orders' order.
    const fills = [...[...stockOrders.reverse(), ...advancedOrders].flatMap((raw) => toStockFills(raw, range)), ...optionOrders.reverse().flatMap((raw) => toOptionFills(raw, range))];
    return [...new Map(fills.map((fill) => [fill.id, fill])).values()].sort((a, b) => Date.parse(a.executedAt) - Date.parse(b.executedAt));
  }

  const orders = createOrders({ advancedStockOrders, logOnce, now, ...(sleep ? { sleep } : {}) });

  /**
   * An order action as the acting User. It changes the account's orders, positions and balances, so
   * what was read before it is never given again, however it ended.
   * @template T
   * @param {string} what @param {string} accountNumber
   * @param {(call: CallTool, userId: number) => Promise<T>} act
   */
  async function acting(what, accountNumber, act) {
    const userId = userOf();
    try {
      return await readAfresh(what, accountNumber, (call) => act(call, userId));
    } finally {
      reads.delete(userId);
    }
  }

  /** @type {Broker} */
  const broker = {
    name: "Robinhood",
    limits: ROBINHOOD_LIMITS,
    async accounts() {
      const accounts = listOf(await client.asUser(userOf()).callTool("get_accounts"), "accounts");
      return accounts.flatMap((raw) => toAccount(raw) ?? []);
    },
    balances: (id) => ofAccount("balances", id, async (call) => toBalances(await call("get_portfolio", { account_number: id }))),
    positions: (id) => ofAccount("positions", id, (call) => readPositions(call, id)),
    fills: async (id, request) => readAfresh("fills", id, (call) => readFills(call, id, request)),
    orders: async (id) => ofAccount("orders", id, (call) => orders.list(call, userOf(), id)),
    previewOrder: async (id, order) => readAfresh("order preview", id, (call) => orders.preview(call, userOf(), id, order)),
    placeOrder: (id, order) => acting("placed order", id, (call, userId) => orders.place(call, userId, id, order)),
    replaceOrder: async () => {
      throw new RobinhoodError("not-sent", "El Dorado can't replace an order at Robinhood: cancel it, then place a new one.");
    },
    cancelOrder: (id, orderId) => acting("cancelled order", id, (call, userId) => orders.cancel(call, userId, id, orderId)),
  };

  return {
    broker,
    forget: (userId) => {
      reads.delete(userId);
      orders.forget(userId);
    },
  };
}
