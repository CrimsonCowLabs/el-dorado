// @ts-check
// The tastytrade Broker (ADR-0011). The read side (eodgooch/OpenTerminal#206): accounts, balances and positions (with
// marks) from tastytrade's REST API, fills from its transactions, and the account streamer
// keeping a Linked Portfolio's positions, balances and fills live. Orders (#1): the Order
// Preview from tastytrade's dry-run, and place, replace and cancel over its order API, always
// at an explicit `Accept-Version`. tastytrade doesn't refuse a repeated order, so the Client
// Order ID goes in each order's `external-identifier`, and every place and replace first looks
// for an order already made under it and answers that one instead of sending again.
//
// The Order Environment Plugin Setting picks which environment's accounts `accounts()` lists.
// Each account id names its environment ("sandbox:5WT0001"), so a Linked Portfolio stays in
// the environment it was linked in, as its link records, and every call is routed by the id.
//
// Facts relied on are in docs/research/tastytrade-api.md ("Accounts, balances, positions and
// transactions", "Account streamer", "Orders").
import { authorityLevel, parseAccountId, toAccount, toBalances, toFill, toPosition } from "./accountData.js";
import {
  WORKING_STATUSES,
  extendedHoursTimeInForce,
  needsPositions,
  orderProblem,
  sameLegs,
  toBrokerOrder,
  toOrderBody,
  toPreview,
  toReplaceBody,
} from "./orderData.js";

/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").Broker} Broker */
/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerBalances} BrokerBalances */
/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerFill} BrokerFill */
/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerOrderRequest} BrokerOrderRequest */
/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerPosition} BrokerPosition */
/** @typedef {import("./tastytradeApi.js").TastytradeApi} TastytradeApi */
/** @typedef {import("./tastytradeApi.js").TastytradeEnvironment} TastytradeEnvironment */
/** @typedef {import("./accountStreamer.js").AccountStreamer} AccountStreamer */

/** Transactions per page: tastytrade's default, the page size its guidance for API clients uses (it allows up to 2,000). */
export const TRANSACTIONS_PER_PAGE = 250;
/** The pause between one page of transactions and the next, so a long import doesn't hammer tastytrade. */
const TRANSACTION_PAGE_PAUSE_MS = 250;
/** A runaway guard: more pages than this for one request is an error, not an answer. */
const MAX_PAGES = 200;
/**
 * How long a streamed account's positions and balances are answered from what the stream has
 * kept before they are read from REST again: the stream doesn't refresh marks or a balance's
 * market values as prices move, only as the account changes.
 */
export const LIVE_REFRESH_MS = 60_000;
/**
 * After a notification that may mean a fill (an order filled, a position changed), when the
 * account's recent transactions are read for new fills: at once and again a little later, since
 * a trade's transaction may post after its order's notification.
 */
export const FILL_CHECK_DELAYS_MS = /** @type {const} */ ([2_000, 30_000]);
/** How far back a live fill check reads: a day, so fills posted late are still found. */
const FILL_CHECK_LOOKBACK_MS = 24 * 60 * 60 * 1000;

/**
 * @typedef {{
 *   accountNumber: string;
 *   listeners: Set<(fill: BrokerFill) => void>;
 *   seen: Set<string>;
 *   changes: number;
 *   positions: Map<string, BrokerPosition> | null;
 *   positionsAt: number;
 *   balances: BrokerBalances | null;
 *   balancesAt: number;
 *   timers: Map<number, ReturnType<typeof setTimeout>>;
 *   unwatch: () => void;
 * }} LiveAccount
 */

/** A list answer's `data.items`, or none. @param {any} data @returns {any[]} */
const itemsOf = (data) => (Array.isArray(data?.items) ? data.items : []);

/** An ISO 8601 bound of a fills request as epoch ms, `fallback` when absent. @param {string | undefined} at @param {number} fallback */
function bound(at, fallback) {
  if (!at) return fallback;
  const ms = Date.parse(at);
  if (Number.isNaN(ms)) throw new Error(`"${at}" isn't a date-time.`);
  return ms;
}

/** Formats a date as US-Eastern `YYYY-MM-DD` (en-CA's date order). */
const EASTERN_DATE = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });

/**
 * The US-Eastern calendar date of the instant `ms`, moved `days` days, as `YYYY-MM-DD`:
 * tastytrade counts `start-date` and `end-date` in Eastern time, its trading day's zone.
 * @param {number} ms
 * @param {number} [days]
 */
function easternDate(ms, days = 0) {
  const [year, month, day] = EASTERN_DATE.format(ms).split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/**
 * Whether a list page is the last: tastytrade's documented rule, `page-offset + 1 >=
 * total-pages`, or without a pagination block, a page that is empty or short.
 * @param {any} pagination
 * @param {number} page The page asked for, if the answer doesn't say.
 * @param {number} count The page's items.
 * @param {number} perPage
 */
function lastPage(pagination, page, count, perPage) {
  if (count === 0) return true;
  const totalPages = Number(pagination?.["total-pages"]);
  if (!Number.isFinite(totalPages)) return count < perPage;
  const offset = Number(pagination?.["page-offset"]);
  return (Number.isFinite(offset) ? offset : page) + 1 >= totalPages;
}

/** @param {number} ms */
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The order API version every order call asks for with `Accept-Version`. Without the header
 * tastytrade serves its oldest order-api version (20250813, removed on or after 12 April 2027).
 */
export const ORDER_API_VERSION = "20261012";
const ORDER_API = { headers: { "Accept-Version": ORDER_API_VERSION } };
/**
 * A read an order send waits on (the lookup by Client Order ID, the order being replaced, the
 * positions a Leg's open or close is worked out from) doesn't back off (#21): a send that went
 * out long after the core stopped waiting (ORDER_SEND_TIMEOUT_MS, ORDER_SEND_ATTEMPTS) could
 * place an order the user was told had failed. The core's resend under the same Client Order
 * ID is its retry.
 */
const SEND_READ = { backoff: false };
/** Orders per page of an order list: tastytrade's most. */
const ORDERS_PER_PAGE = 200;
/** A runaway guard for an order list. */
const MAX_ORDER_PAGES = 25;
/**
 * How long ago an order may first have been sent, for the lookup by Client Order ID before a
 * resend. The Broker isn't told when the core first sent it, but the core resends under the
 * same Client Order ID only within an hour of its first send (ORDER_RESEND_WINDOW_MS in
 * server/src/orders.ts); twice that leaves room for a send still under way and a clock that
 * is off. Widen this if the core's window grows.
 */
const FIRST_SENT_WITHIN_MS = 2 * 60 * 60 * 1000;

/**
 * What tastytrade takes that the contract carries: up to 4 Legs (an options order; the core
 * allows more than one Leg only when all are options), equities and equity options. Crypto and
 * futures aren't in the contract's instrument types, and linked orders (OCO, OTO, OTOCO) aren't in
 * its order shape, so neither is offered.
 * @type {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerLimits}
 */
export const TASTYTRADE_LIMITS = {
  maxLegs: 4,
  instrumentTypes: ["EQUITY", "OPTION"],
  orderTypes: ["market", "limit", "stop", "stop_limit"],
  timeInForce: ["day", "gtc"],
};

/**
 * @param {{
 *   apis: Record<TastytradeEnvironment, TastytradeApi>;
 *   streamers
: Record<TastytradeEnvironment, AccountStreamer>;
 *   orderEnvironment: () => TastytradeEnvironment;
 *   log?: (line: string) => void;
 *   now?: () => number;
 * }} options
 * @returns {Broker}
 */
export function createTastytradeBroker({ apis, streamers, orderEnvironment, log = () => {}, now = Date.now }) {
  /** Each account with a live-fill subscription, by account id. @type {Map<string, LiveAccount>} */
  const liveAccounts = new Map();
  /** Each place or replace under way, by account id and Client Order ID. @type {Map<string, Promise<unknown>>} */
  const sending = new Map();
  /**
   * Each account's authority level as the last account list gave it, by account id (#27), so
   * an order call is checked without a request of its own once the accounts have been listed.
   * @type {Map<string, string | null>}
   */
  const authorityLevels = new Map();
  /** Each environment's account list being read for an order call, by environment. @type {Map<TastytradeEnvironment, Promise<unknown>>} */
  const listing = new Map();

  /**
   * The environment's open accounts, remembering each one's authority level.
   * @param {TastytradeEnvironment} environment
   * @param {import("./tastytradeApi.js").RequestOptions} [options]
   */
  async function listAccounts(environment, options) {
    const items = itemsOf(await apis[environment].get("/customers/me/accounts", options));
    return items.flatMap((/** @type {any} */ item) => {
      const account = toAccount(item, environment);
      if (!account) return [];
      authorityLevels.set(account.id, authorityLevel(item));
      return [account];
    });
  }

  /**
   * Refuses any order call on an account the login may only read, before any order request
   * (#27). An account not listed since start-up has its environment's account list read once,
   * without backing off (the core waits only briefly for a send). If that read fails, or the
   * list leaves the account out, or its level isn't one the plugin knows, nothing is refused:
   * tastytrade's own 403 is the backstop.
   * @param {string} id
   */
  async function checkTradable(id) {
    const { environment } = route(id);
    if (!authorityLevels.has(id)) {
      let reading = listing.get(environment);
      if (!reading) {
        reading = listAccounts(environment, SEND_READ).finally(() => listing.delete(environment));
        listing.set(environment, reading);
      }
      try {
        await reading;
      } catch (err) {
        log(`[tastytrade] Couldn't read the account list to check ${id}'s authority level: ${err instanceof Error ? err.message : String(err)}`);
        return;
      }
      if (!authorityLevels.has(id)) authorityLevels.set(id, null);
    }
    if (authorityLevels.get(id) === "read-only") throw new Error("This tastytrade account is read-only for your login.");
  }

  /** @param {string} id */
  function route(id) {
    const parsed = parseAccountId(id);
    if (!parsed) throw new Error(`"${id}" isn't a tastytrade account of this plugin.`);
    return { ...parsed, api: apis[parsed.environment], number: encodeURIComponent(parsed.accountNumber) };
  }

  /** The live state of an account whose stream is subscribed now, or null. @param {string} id */
  function liveFor(id) {
    const live = liveAccounts.get(id);
    if (!live) return null;
    return streamers[route(id).environment].isLive(live.accountNumber) ? live : null;
  }

  /** @param {string} id @param {import("./tastytradeApi.js").RequestOptions} [options] */
  async function readPositions(id, options) {
    const { api, number } = route(id);
    const items = itemsOf(await api.get(`/accounts/${number}/positions?include-marks=true`, options));
    /** @type {Map<string, BrokerPosition>} */
    const bySymbol = new Map();
    for (const raw of items) {
      const p = toPosition(raw);
      if (p) bySymbol.set(String(raw.symbol), p);
    }
    return bySymbol;
  }

  /**
   * The account's Trade transactions executed at `since` <= time < `until`, oldest first,
   * every page of them.
   * @param {string} id
   * @param {{ since?: string; until?: string }} request
   */
  async function readFills(id, { since, until }) {
    const { api, number } = route(id);
    const from = bound(since, -Infinity);
    const to = bound(until, Infinity);
    /** @type {BrokerFill[]} */
    const fills = [];
    for (let page = 0; ; page++) {
      if (page >= MAX_PAGES) throw new Error(`tastytrade's transactions ran past ${MAX_PAGES} pages; import a shorter range.`);
      if (page > 0) await pause(TRANSACTION_PAGE_PAUSE_MS);
      // Only the parameters tastytrade documents for an API client: whole US-Eastern dates, a
      // day wider on each side so nothing near midnight is missed (the exact range is kept
      // below), and the repeatable `types[]`.
      const query = new URLSearchParams({ "types[]": "Trade", sort: "Asc", "per-page": String(TRANSACTIONS_PER_PAGE), "page-offset": String(page) });
      if (since) query.set("start-date", easternDate(from, -1));
      if (until) query.set("end-date", easternDate(to, 1));
      const { data, pagination } = await api.getPage(`/accounts/${number}/transactions?${query}`);
      const items = itemsOf(data);
      for (const raw of items) {
        const fill = toFill(raw);
        if (!fill) continue;
        const at = Date.parse(fill.executedAt);
        if (at >= from && at < to) fills.push(fill);
      }
      if (lastPage(pagination, page, items.length, TRANSACTIONS_PER_PAGE)) break;
    }
    // Stable, so fills at the same time keep tastytrade's order.
    return fills.sort((a, b) => Date.parse(a.executedAt) - Date.parse(b.executedAt));
  }

  /** Reads the account's recent fills and hands its subscribers the ones they haven't had. @param {string} id */
  async function checkFills(id) {
    const live = liveAccounts.get(id);
    if (!live) return;
    let fills;
    try {
      fills = await readFills(id, { since: new Date(now() - FILL_CHECK_LOOKBACK_MS).toISOString() });
    } catch (err) {
      log(`[tastytrade] Couldn't read ${live.accountNumber}'s new fills: ${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    if (liveAccounts.get(id) !== live) return;
    const before = live.seen;
    // Only the window's ids are kept: a fill older than the window is never read again.
    live.seen = new Set(fills.map((f) => f.id));
    for (const fill of fills) {
      if (before.has(fill.id)) continue;
      for (const listener of [...live.listeners]) {
        try {
          listener(fill);
        } catch {
          // One subscriber's failure is its own.
        }
      }
    }
  }

  /** Checks for new fills after each of FILL_CHECK_DELAYS_MS, unless a check is already due then. @param {string} id */
  function scheduleFillChecks(id) {
    const live = liveAccounts.get(id);
    if (!live) return;
    for (const delay of FILL_CHECK_DELAYS_MS) {
      if (live.timers.has(delay)) continue;
      live.timers.set(
        delay,
        setTimeout(() => {
          live.timers.delete(delay);
          void checkFills(id);
        }, delay)
      );
    }
  }

  /**
   * Every page of an order list, `query` added to each page's.
   * @param {TastytradeApi} api
   * @param {string} path
   * @param {Record<string, string>} query
   * @param {(raw: any) => boolean} [stopAt] Stops at the first order this is true of.
   * @param {import("./tastytradeApi.js").RequestOptions} [options]
   */
  async function readOrders(api, path, query, stopAt, options = {}) {
    /** @type {any[]} */
    const orders = [];
    for (let page = 0; ; page++) {
      if (page >= MAX_ORDER_PAGES) throw new Error(`tastytrade's order list ran past ${MAX_ORDER_PAGES} pages.`);
      const params = new URLSearchParams({ ...query, "per-page": String(ORDERS_PER_PAGE), "page-offset": String(page) });
      const { data, pagination } = await api.getPage(`${path}?${params}`, { ...ORDER_API, ...options });
      const items = itemsOf(data);
      for (const raw of items) {
        orders.push(raw);
        if (stopAt?.(raw)) return orders;
      }
      if (lastPage(pagination, page, items.length, ORDERS_PER_PAGE)) return orders;
    }
  }

  /**
   * The order tastytrade already has under `clientOrderId` as its external-identifier, or null.
   * tastytrade doesn't refuse a repeated identifier, so this is what makes a resend safe. As
   * tastytrade's idempotency guide says: today's orders first, then the order list from the
   * US-Eastern day before the order could first have been sent.
   * @param {string} id
   * @param {string} clientOrderId
   */
  async function findOrder(id, clientOrderId) {
    const { api, number } = route(id);
    const matches = (/** @type {any} */ raw) => raw?.["external-identifier"] === clientOrderId;
    const todays = await readOrders(api, `/accounts/${number}/orders/live`, {}, matches, SEND_READ);
    const found = todays.find(matches);
    if (found) return found;
    const startDate = easternDate(now() - FIRST_SENT_WITHIN_MS, -1);
    const orders = await readOrders(api, `/accounts/${number}/orders`, { "start-date": startDate }, matches, SEND_READ);
    return orders.find(matches) ?? null;
  }

  /** @param {any} raw */
  function brokerOrder(raw) {
    const order = toBrokerOrder(raw);
    if (!order) throw new Error("tastytrade answered with an order the plugin can't read.");
    return order;
  }

  /**
   * Refuses an order tastytrade documents it won't take, before any call, or one on a
   * read-only account, before any order request.
   * @param {string} id
   * @param {BrokerOrderRequest} order
   */
  async function checkOrder(id, order) {
    const problem = orderProblem(order);
    if (problem) throw new Error(problem);
    await checkTradable(id);
  }

  /** The account's positions when some Leg leaves open or close to the Broker, else none. @param {string} id @param {BrokerOrderRequest} order */
  async function positionsFor(id, order) {
    return needsPositions(order) ? [...(await readPositions(id, SEND_READ)).values()] : [];
  }

  /**
   * A send under one Client Order ID at a time: a resend while the first is still under way
   * (the core gave up waiting on it) waits for that one rather than racing it to tastytrade.
   * @template T
   * @param {string} id
   * @param {string} clientOrderId
   * @param {() => Promise<T>} send
   * @returns {Promise<T>}
   */
  function oneAtATime(id, clientOrderId, send) {
    const key = `${id}\u0000${clientOrderId}`;
    const running = sending.get(key);
    if (running) return /** @type {Promise<T>} */ (running);
    const promise = send().finally(() => sending.delete(key));
    sending.set(key, promise);
    return promise;
  }

  /**
   * @param {string} id
   * @param {string} type
   * @param {any} data
   */
  function onNotification(id, type, data) {
    const live = liveAccounts.get(id);
    if (!live) return;
    live.changes++;
    if (type === "AccountBalance") {
      const balances = toBalances(data);
      if (balances && live.balances) live.balances = balances;
    } else if (type === "CurrentPosition") {
      const key = String(data?.symbol ?? "");
      if (live.positions && key) {
        const p = toPosition(data);
        if (!p) live.positions.delete(key);
        // A streamed position carries no mark; it keeps the last one read until the next read.
        else live.positions.set(key, { ...p, markPrice: p.markPrice ?? live.positions.get(key)?.markPrice ?? null });
      }
      scheduleFillChecks(id);
    } else if (type === "Order") {
      const legs = Array.isArray(data?.legs) ? data.legs : [];
      const filled = data?.status === "Filled" || legs.some((/** @type {any} */ leg) => Array.isArray(leg?.fills) && leg.fills.length > 0);
      if (filled) scheduleFillChecks(id);
    }
  }

  return {
    name: "tastytrade",
    limits: TASTYTRADE_LIMITS,

    accounts: () => listAccounts(orderEnvironment()),

    async balances(id) {
      const live = liveFor(id);
      if (live?.balances && now() - live.balancesAt < LIVE_REFRESH_MS) return live.balances;
      const { api, number } = route(id);
      const changes = live?.changes;
      const balances = toBalances(await api.get(`/accounts/${number}/balances`));
      if (!balances) throw new Error("tastytrade's balance answer had no cash balance.");
      // Kept only if the stream changed nothing meanwhile; otherwise the next read reads again.
      if (live && live.changes === changes) {
        live.balances = balances;
        live.balancesAt = now();
      }
      return balances;
    },

    async positions(id) {
      const live = liveFor(id);
      if (live?.positions && now() - live.positionsAt < LIVE_REFRESH_MS) return [...live.positions.values()];
      const changes = live?.changes;
      const bySymbol = await readPositions(id);
      if (live && live.changes === changes) {
        live.positions = bySymbol;
        live.positionsAt = now();
      }
      return [...bySymbol.values()];
    },

    fills: (id, request) => readFills(id, request ?? {}),

    async orders(id) {
      const { api, number } = route(id);
      // Today's orders in any status, and older GTC orders still working.
      const raws = await readOrders(api, `/accounts/${number}/orders/live`, {});
      return raws.flatMap((raw) => {
        const order = toBrokerOrder(raw);
        return order && WORKING_STATUSES.has(order.status) ? [order] : [];
      });
    },

    async previewOrder(id, order) {
      await checkOrder(id, order);
      const { api, number } = route(id);
      const body = toOrderBody(order, await positionsFor(id, order));
      return toPreview(await api.send("POST", `/accounts/${number}/orders/dry-run`, { ...ORDER_API, body }));
    },

    async placeOrder(id, order) {
      await checkOrder(id, order);
      return oneAtATime(id, order.clientOrderId, async () => {
        const { api, number } = route(id);
        const [existing, positions] = await Promise.all([findOrder(id, order.clientOrderId), positionsFor(id, order)]);
        if (existing) return brokerOrder(existing);
        const data = await api.send("POST", `/accounts/${number}/orders`, { ...ORDER_API, body: toOrderBody(order, positions) });
        return brokerOrder(data?.order);
      });
    },

    async replaceOrder(id, orderId, order) {
      await checkOrder(id, order);
      return oneAtATime(id, order.clientOrderId, async () => {
        const { api, number } = route(id);
        const path = `/accounts/${number}/orders/${encodeURIComponent(orderId)}`;
        // Read alongside the lookup, but needed (and its failure a failure) only if there's
        // no replacement yet.
        const reading = api.get(path, { ...ORDER_API, ...SEND_READ });
        reading.catch(() => {});
        const existing = await findOrder(id, order.clientOrderId);
        if (existing) return brokerOrder(existing);
        const original = await reading;
        const extended = extendedHoursTimeInForce(original);
        if (extended) {
          throw new Error(
            `This order's tastytrade time-in-force is "${extended}" (extended hours), and replacing it here would narrow it to core hours; change it in tastytrade instead.`
          );
        }
        if (!sameLegs(original, order)) {
          throw new Error(
            "tastytrade replaces only an order's price, type and time-in-force: its Legs and quantities must stay as they are; cancel it and place a new order instead."
          );
        }
        return brokerOrder(await api.send("PUT", path, { ...ORDER_API, body: toReplaceBody(original, order) }));
      });
    },

    async cancelOrder(id, orderId) {
      await checkTradable(id);
      const { api, number } = route(id);
      return brokerOrder(await api.send("DELETE", `/accounts/${number}/orders/${encodeURIComponent(orderId)}`, ORDER_API));
    },

    subscribeFills(id, onFill) {
      const { environment, accountNumber } = route(id);
      let live = liveAccounts.get(id);
      if (!live) {
        /** @type {LiveAccount} */
        const created = {
          accountNumber,
          listeners: new Set(),
          seen: new Set(),
          changes: 0,
          positions: null,
          positionsAt: 0,
          balances: null,
          balancesAt: 0,
          timers: new Map(),
          unwatch: () => {},
        };
        liveAccounts.set(id, created);
        created.unwatch = streamers[environment].watch(accountNumber, {
          onNotification: (type, data) => onNotification(id, type, data),
          // A new session may have missed changes: read positions and balances afresh, and look
          // for fills made while the stream was down.
          onLive: () => {
            created.positions = null;
            created.balances = null;
            scheduleFillChecks(id);
          },
        });
        live = created;
      }
      const account = live;
      // Wrapped, so subscribing the same function twice gives two independent subscriptions.
      /** @param {BrokerFill} fill */
      const listener = (fill) => onFill(fill);
      account.listeners.add(listener);
      return () => {
        account.listeners.delete(listener);
        if (account.listeners.size > 0 || liveAccounts.get(id) !== account) return;
        liveAccounts.delete(id);
        for (const timer of account.timers.values()) clearTimeout(timer);
        account.unwatch();
      };
    },
  };
}

