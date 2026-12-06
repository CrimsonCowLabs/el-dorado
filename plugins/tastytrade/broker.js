// @ts-check
// The tastytrade Broker (ADR-0011, #206): the read side. Accounts, balances and positions (with
// marks) from tastytrade's REST API, fills from its transactions, and the account streamer
// keeping a Linked Portfolio's positions, balances and fills live. Orders come with #207: until
// then every order method refuses with a reason the core shows as it is.
//
// The Order Environment Plugin Setting picks which environment's accounts `accounts()` lists.
// Each account id names its environment ("sandbox:5WT0001"), so a Linked Portfolio stays in
// the environment it was linked in, as its link records, and every call is routed by the id.
//
// Facts relied on are in docs/research/tastytrade-api.md ("Accounts, balances, positions and
// transactions", "Account streamer").
import { parseAccountId, toAccount, toBalances, toFill, toPosition } from "./accountData.js";

/** @typedef {import("@openterminal/plugin-api").Broker} Broker */
/** @typedef {import("@openterminal/plugin-api").BrokerBalances} BrokerBalances */
/** @typedef {import("@openterminal/plugin-api").BrokerFill} BrokerFill */
/** @typedef {import("@openterminal/plugin-api").BrokerPosition} BrokerPosition */
/** @typedef {import("./tastytradeApi.js").TastytradeApi} TastytradeApi */
/** @typedef {import("./tastytradeApi.js").TastytradeEnvironment} TastytradeEnvironment */
/** @typedef {import("./accountStreamer.js").AccountStreamer} AccountStreamer */

/** What every order method answers until #207. */
export const ORDERS_NOT_YET =
  "Orders through tastytrade come in a later release of the tastytrade plugin; this one reads accounts, positions, balances and fills only.";

/** Transactions per page: tastytrade allows up to 2,000; fewer keeps each request quick. */
export const TRANSACTIONS_PER_PAGE = 1_000;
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

const refuseOrders = async () => {
  throw new Error(ORDERS_NOT_YET);
};

/**
 * @param {{
 *   apis: Record<TastytradeEnvironment, TastytradeApi>;
 *   streamers: Record<TastytradeEnvironment, AccountStreamer>;
 *   orderEnvironment: () => TastytradeEnvironment;
 *   log?: (line: string) => void;
 *   now?: () => number;
 * }} options
 * @returns {Broker}
 */
export function createTastytradeBroker({ apis, streamers, orderEnvironment, log = () => {}, now = Date.now }) {
  /** Each account with a live-fill subscription, by account id. @type {Map<string, LiveAccount>} */
  const liveAccounts = new Map();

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

  /** @param {string} id */
  async function readPositions(id) {
    const { api, number } = route(id);
    const items = itemsOf(await api.get(`/accounts/${number}/positions?include-marks=true`));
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
      const query = new URLSearchParams({ type: "Trade", sort: "Asc", "per-page": String(TRANSACTIONS_PER_PAGE), "page-offset": String(page) });
      if (since) query.set("start-at", new Date(from).toISOString());
      if (until) query.set("end-at", new Date(to).toISOString());
      const { data, pagination } = await api.getPage(`/accounts/${number}/transactions?${query}`);
      const items = itemsOf(data);
      for (const raw of items) {
        const fill = toFill(raw);
        if (!fill) continue;
        const at = Date.parse(fill.executedAt);
        if (at >= from && at < to) fills.push(fill);
      }
      const totalPages = Number(pagination?.["total-pages"]);
      const more = Number.isFinite(totalPages) ? page + 1 < totalPages : items.length >= TRANSACTIONS_PER_PAGE;
      if (!more || items.length === 0) break;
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
    // What the order ticket may offer once orders arrive (#207); until then every order is refused.
    limits: {
      maxLegs: 4,
      instrumentTypes: ["EQUITY", "OPTION"],
      orderTypes: ["market", "limit", "stop", "stop_limit"],
      timeInForce: ["day", "gtc"],
    },

    async accounts() {
      const environment = orderEnvironment();
      const items = itemsOf(await apis[environment].get("/customers/me/accounts"));
      return items.flatMap((/** @type {any} */ item) => toAccount(item, environment) ?? []);
    },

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

    orders: refuseOrders,
    previewOrder: refuseOrders,
    placeOrder: refuseOrders,
    replaceOrder: refuseOrders,
    cancelOrder: refuseOrders,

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

