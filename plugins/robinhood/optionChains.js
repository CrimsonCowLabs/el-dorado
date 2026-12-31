// @ts-check
// The Robinhood Plugin's option chain Market Data Source (#129), with the first Admin's sign-in and at
// the pace all market data shares (marketDataCalls.js).
//
// One expiration takes three tools: `get_option_chains` for a stock's expirations,
// `get_option_instruments` for the expiration's contracts, 100 to a page, and `get_option_quotes` for
// their prices, greeks, volume and open interest. At a call a second a big chain can't come within the
// core's 5 seconds, so it is read over more than one request:
// - the expirations and contracts are kept for the (ET) day, and read again behind the answers every
//   LISTED_MS;
// - a request has the contracts' quotes read afresh, nearest the money first. What isn't read when its
//   time is up is read after it, for as long as the chain has been asked for within WANTED_MS;
// - an answer always has every contract, none of them with a quote older than MAX_AGE_MS. Until there
//   is such an answer the request fails, so the core asks the next source, and the one after it finds
//   the chain read. A part of a chain is never an answer.
//
// It uses only the official MCP server's option chain and quote tools (ADR-0026), the stock's price
// from get_equity_quotes through the Plugin's quotes. A chain says it is delayed (#191): whether
// Robinhood's quotes are real-time isn't confirmed (#135).
//
// Only the standard chain of a US stock or ETF is served. One adjusted after a corporate action
// delivers something else than 100 shares, so its prices would be wrong beside the others, and an
// index's chain needs the index's value, from a tool whose answer isn't known yet.
import { EQUITY_SESSION_MINUTES, etClock, optionsSession } from "@crimsoncowlabs/el-dorado-market-calendar";
import { decimal, toContract, unreadable } from "./accountData.js";
import { RobinhoodError } from "./http.js";
import { NOT_SERVED_MS, inTime, marketDataSymbol, tooLate } from "./marketDataCalls.js";

/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").MarketDataOptionChain} MarketDataOptionChain */
/** @typedef {Omit<import("@crimsoncowlabs/el-dorado-plugin-api").MarketDataOptionContract, "strike">} OptionQuote */

const KIND = "option chains";
/** How long expirations and contracts are kept before they are read again. New strikes can be listed during the day. */
export const LISTED_MS = 60 * 60_000;
/** The oldest quote in an answer. The core asks for a watched chain about once a minute. */
export const MAX_AGE_MS = 2 * 60_000;
/** A quote younger than this isn't read again for a new request. */
export const FRESH_MS = 15_000;
/** How long after the last request a chain is still read. */
export const WANTED_MS = 60_000;
/** The most contracts in one get_option_quotes call. Robinhood publishes no limit; this is its own page. */
export const MAX_IDS = 100;
/** The most it is known to answer in full. */
export const SURE_IDS = 20;
/** More pages than any expiration has: a listing that never ends. */
const MAX_PAGES = 50;
/** A page's cursor isn't used after this. */
const CURSOR_MS = 60_000;

/** A stock's standard chains: one, unless Robinhood splits it. @typedef {{ day: string; readAt: number; chains: { id: string; dates: string[] }[] }} Stock */
/**
 * A contract and its last quote, null when Robinhood had none, read at `at`. `small` when a call of
 * more than SURE_IDS left it out or was turned down.
 * @typedef {{ id: string; type: "call" | "put"; strike: number; quote: OptionQuote | null; at: number; small: boolean }} Contract
 */
/** One expiration's contracts. @typedef {{ day: string; readAt: number; contracts: Contract[] }} Listing */
/** A listing being read, page by page. @typedef {{ startedAt: number; cursor: string; seen: Set<string>; contracts: Map<string, Contract> }} Pages */
/**
 * A chain being read, for quotes from `since` or later. `done` once they are there, or never will be.
 * @typedef {{ key: string; symbol: string; expiry: string | undefined; since: number; askedAt: number; waiters: number; done: Promise<void>; finish: () => void; finished: boolean; error: unknown }} Wanted
 */
/** One call towards a chain. `read` answers what is wrong with this chain alone, and throws for an answer of another shape altogether, which holds every chain. `behind` when its answer doesn't need it; `turnedDown` says whether to go on after the tool turned it down. @typedef {{ tool: string; args: Record<string, unknown>; read: (data: any) => RobinhoodError | null; behind?: boolean; turnedDown?: () => boolean }} Step */
/**
 * What is kept for one sign-in, so a new one starts afresh.
 * @typedef {{
 *   stocks: Map<string, Stock>;
 *   listings: Map<string, Listing>;
 *   pages: Map<string, Pages>;
 *   prices: Map<string, { price: number; at: number }>;
 *   failed: Map<string, { until: number; error: unknown }>;
 *   wanted: Map<string, Wanted>;
 *   running: boolean;
 * }} State
 */

/** @param {unknown} value @param {(n: number) => boolean} fits */
const numberThat = (value, fits) => {
  const n = decimal(value);
  return n !== null && fits(n) ? n : null;
};
const positive = (/** @type {unknown} */ value) => numberThat(value, (n) => n > 0);
const notNegative = (/** @type {unknown} */ value) => numberThat(value, (n) => n >= 0);

/**
 * One of get_option_quotes' quotes. Whatever Robinhood has no value for is null, never 0. Its units are
 * the contract's: implied volatility as a fraction, theta a day, vega a point of volatility.
 *
 * A bid of 0 with an ask is real: nobody bids for a far out-of-the-money contract. With no ask either,
 * the book is closed or unavailable, as the tool says. There is no last trade, only a mark between bid
 * and ask, so none is given.
 * @param {any} raw @returns {OptionQuote}
 */
export function toOptionQuote(raw) {
  const ask = positive(raw.ask_price);
  const bid = notNegative(raw.bid_price);
  return {
    bid: bid === 0 && ask === null ? null : bid,
    ask,
    volume: notNegative(raw.volume),
    openInterest: notNegative(raw.open_interest),
    delta: decimal(raw.delta),
    gamma: decimal(raw.gamma),
    theta: decimal(raw.theta),
    vega: decimal(raw.vega),
    impliedVolatility: positive(raw.implied_volatility),
  };
}

/** A ticker without its punctuation: a class share's chain may be written without it. @param {unknown} symbol */
const bare = (symbol) => String(symbol).replace(/[^A-Z0-9]/gi, "");

/**
 * get_option_chains' standard chains of a stock: 100 of its own shares a contract, no cash, and under
 * its own ticker, since an adjusted chain's has a digit more (XYZ1). An index's has no underlying stock.
 * @param {any} data @param {string} symbol @returns {{ id: string; dates: string[] }[]}
 */
export function standardChains(data, symbol) {
  if (data?.chains !== null && !Array.isArray(data?.chains)) throw unreadable("option chains");
  return (data.chains ?? []).flatMap((/** @type {any} */ raw) => {
    const stocks = raw?.underlying_instruments ?? [];
    const standard = decimal(raw?.trade_value_multiplier) === 100 && !decimal(raw.cash_component) && stocks.length === 1 && stocks[0].symbol === symbol && bare(raw.symbol) === bare(symbol);
    return standard ? [{ id: String(raw.id), dates: /** @type {string[]} */ (raw.expiration_dates ?? []) }] : [];
  });
}

/** A chain as it is asked for; without an expiry, the soonest. @param {string} symbol @param {string | undefined} expiry */
const keyOf = (symbol, expiry) => `${symbol}|${expiry ?? ""}`;

/** @param {{ calls: import("./marketDataCalls.js").MarketDataCalls; quotes: ReturnType<typeof import("./quotes.js").createQuoteSource>["quotes"]; now?: () => number }} options `quotes` for the stock's own price. */
export function createOptionChainSource({ calls, quotes, now = Date.now }) {
  /** By the client's own session, which lasts as long as the sign-in. @type {WeakMap<object, State>} */
  const states = new WeakMap();

  const today = () => etClock(new Date(now())).date;

  /** @param {object} signIn @returns {State} */
  function stateOf(signIn) {
    let state = states.get(signIn);
    if (!state) states.set(signIn, (state = { stocks: new Map(), listings: new Map(), pages: new Map(), prices: new Map(), failed: new Map(), wanted: new Map(), running: false }));
    return state;
  }

  /** Forgets what is too old to use: yesterday's contracts may have been adjusted overnight. @param {State} state */
  function tidy(state) {
    const day = today();
    for (const kept of [state.stocks, state.listings]) for (const [key, value] of kept) if (value.day !== day) kept.delete(key);
    for (const [key, { startedAt }] of state.pages) if (startedAt <= now() - CURSOR_MS) state.pages.delete(key);
    for (const [key, { at }] of state.prices) if (at < now() - MAX_AGE_MS) state.prices.delete(key);
    for (const [key, { until }] of state.failed) if (until <= now()) state.failed.delete(key);
    for (const [key, { askedAt }] of state.wanted) if (askedAt <= now() - WANTED_MS) state.wanted.delete(key);
  }

  /**
   * The expirations a stock's chains can be served for, soonest first, each with its chain: not one that
   * is over, today's after regular hours included (an expiring contract has no Curb session), nor one of two chains at once, whose strikes
   * couldn't be told apart.
   * @param {Stock} stock @param {string} symbol
   */
  function expirations(stock, symbol) {
    const at = new Date(now());
    const { date, minutes } = etClock(at);
    const todayIsOver = minutes >= EQUITY_SESSION_MINUTES.coreOpen && optionsSession(at, symbol).phase !== "rth";
    /** @type {Map<string, string | null>} */
    const byDate = new Map();
    for (const { id, dates } of stock.chains) {
      for (const d of dates) if (d > date || (d === date && !todayIsOver)) byDate.set(d, byDate.has(d) ? null : id);
    }
    return [...byDate].flatMap(([d, chainId]) => (chainId === null ? [] : [{ date: d, chainId }])).sort((a, b) => (a.date < b.date ? -1 : 1));
  }

  /** @param {Stock} stock @param {string} symbol @param {string | undefined} expiry */
  function choose(stock, symbol, expiry) {
    const all = expirations(stock, symbol);
    const chosen = expiry === undefined ? all[0] : all.find(({ date }) => date === expiry);
    return chosen ? { ...chosen, key: `${chosen.chainId}|${chosen.date}`, dates: all.map(({ date }) => date) } : null;
  }

  /** Whether a stock's expirations are due to be read again. One without options is asked about sooner. @param {Stock} stock */
  const stockIsOld = ({ readAt, chains }) => readAt <= now() - (chains.length > 0 ? LISTED_MS : NOT_SERVED_MS);
  /** The same of an expiration's contracts. @param {Listing} listing */
  const listingIsOld = ({ readAt, contracts }) => readAt <= now() - (contracts.length > 0 ? LISTED_MS : NOT_SERVED_MS);

  /** @param {State} state @param {string} symbol @returns {Step} */
  const readChains = (state, symbol) => ({
    tool: "get_option_chains",
    args: { underlying_symbol: symbol },
    read: (data) => {
      state.stocks.set(symbol, { day: today(), readAt: now(), chains: standardChains(data, symbol) });
      return null;
    },
  });

  /** The next page of an expiration's contracts. @param {State} state @param {{ key: string; chainId: string; date: string }} chosen @returns {Step} */
  function readPage(state, { key, chainId, date }) {
    const pages = state.pages.get(key) ?? { startedAt: now(), cursor: "", seen: new Set(), contracts: new Map() };
    return {
      tool: "get_option_instruments",
      args: { chain_id: chainId, expiration_dates: date, ...(pages.cursor ? { cursor: pages.cursor } : {}) },
      read: (data) => {
        // Put back once this page is read, so one that can't be starts over.
        state.pages.delete(key);
        if (data?.instruments !== null && !Array.isArray(data?.instruments)) throw unreadable("option contracts");
        const before = new Map(state.listings.get(key)?.contracts.map((c) => [c.id, c]));
        for (const raw of data.instruments ?? []) {
          const contract = toContract(raw);
          if (!contract || typeof raw.id !== "string" || raw.chain_id !== chainId || contract.expiration !== date) return unreadable("option contracts");
          if (decimal(raw.trade_value_multiplier) !== 100) continue; // An adjusted one.
          const { quote = null, at = -Infinity } = before.get(raw.id) ?? {};
          pages.contracts.set(raw.id, { id: raw.id, type: contract.optionType === "CALL" ? "call" : "put", strike: contract.strike, quote, at, small: false });
        }
        const { next } = data;
        if (!next) {
          state.listings.set(key, { day: today(), readAt: now(), contracts: [...pages.contracts.values()].sort((a, b) => a.strike - b.strike) });
          return null;
        }
        if (typeof next !== "string" || pages.seen.has(next) || pages.seen.size >= MAX_PAGES) return unreadable("pages");
        pages.seen.add(next);
        state.pages.set(key, { ...pages, cursor: next });
        return null;
      },
    };
  }

  /** @param {Contract[]} due @param {number | undefined} price the stock's @returns {Step} */
  function readQuotes(due, price) {
    const small = due.filter((c) => c.small);
    const nearest = price === undefined ? due : [...due].sort((a, b) => Math.abs(a.strike - price) - Math.abs(b.strike - price));
    const batch = small.length > 0 ? small.slice(0, SURE_IDS) : nearest.slice(0, MAX_IDS);
    const sure = batch.length <= SURE_IDS;
    return {
      tool: "get_option_quotes",
      args: { instrument_ids: batch.map((c) => c.id) },
      read: (data) => {
        if (data?.results !== null && !Array.isArray(data?.results)) throw unreadable("option quotes");
        const found = new Map((data.results ?? []).map((/** @type {any} */ r) => [r?.quote?.instrument_id, r?.quote]));
        for (const contract of batch) {
          const raw = found.get(contract.id);
          // Left out of a big call, it may have been one too many: only a small one says it has no quote.
          if (!raw && !sure) contract.small = true;
          else Object.assign(contract, { quote: raw ? toOptionQuote(raw) : null, at: now() });
        }
        return null;
      },
      turnedDown: () => {
        for (const contract of batch) contract.small = true;
        return !sure;
      },
    };
  }

  /** The next call for a chain, or null when nothing more is to be read. @param {State} state @param {Wanted} want @returns {Step | null} */
  function nextStep(state, { symbol, expiry, since }) {
    const stock = state.stocks.get(symbol);
    if (!stock) return readChains(state, symbol);
    const chosen = choose(stock, symbol, expiry);
    if (!chosen) return stockIsOld(stock) ? readChains(state, symbol) : null;
    const listing = state.listings.get(chosen.key);
    if (!listing || (listing.contracts.length === 0 && listingIsOld(listing))) return readPage(state, chosen);
    const due = listing.contracts.filter((c) => c.at < since);
    if (due.length > 0) return readQuotes(due, state.prices.get(symbol)?.price);
    if (stockIsOld(stock)) return { ...readChains(state, symbol), behind: true };
    if (listingIsOld(listing)) return { ...readPage(state, chosen), behind: true };
    return null;
  }

  /** Lets a chain's requests go on. @param {Wanted} want */
  function finish(want) {
    want.finished = true;
    want.finish();
  }

  /** The next call to make: for a chain a request waits for first, then for the last one asked for. @param {State} state */
  function nextCall(state) {
    tidy(state);
    const inOrder = [...state.wanted.values()].sort((a, b) => Number(b.waiters > 0) - Number(a.waiters > 0) || b.askedAt - a.askedAt);
    /** @type {{ want: Wanted; step: Step } | null} */
    let next = null;
    for (const want of inOrder) {
      const step = nextStep(state, want);
      if (!step || step.behind) finish(want);
      if (!step) state.wanted.delete(want.key);
      else next ??= { want, step };
    }
    return next;
  }

  /** @param {State} state @param {Wanted} want @param {unknown} error */
  function giveUp(state, want, error) {
    want.error = error;
    state.wanted.delete(want.key);
    finish(want);
  }

  /** One chain's failure. It isn't asked again at once, so it doesn't stop the others. @param {State} state @param {Wanted} want @param {Step} step @param {unknown} error */
  function failed(state, want, step, error) {
    // Read behind an answer, nothing is lost: the next request tries again.
    if (step.behind) return void state.wanted.delete(want.key);
    state.failed.set(want.key, { until: now() + NOT_SERVED_MS, error });
    giveUp(state, want, error);
  }

  /** Reads what is wanted, call after call, until nothing is. @param {object} signIn @param {State} state */
  async function run(signIn, state) {
    if (state.running) return;
    state.running = true;
    try {
      for (let next = nextCall(state); next; next = nextCall(state)) {
        const { want, step } = next;
        try {
          const wrong = await calls.call(signIn, KIND, step.tool, () => (want.askedAt > now() - WANTED_MS ? step.args : null), step.read);
          if (wrong) failed(state, want, step, wrong);
        } catch (err) {
          if (calls.heldOff(signIn, KIND)) {
            for (const each of [...state.wanted.values()]) giveUp(state, each, err);
          } else if (!step.turnedDown?.()) failed(state, want, step, err);
        }
      }
    } finally {
      state.running = false;
    }
  }

  /** Has a chain read, or joins the reading of it. @param {State} state @param {string} symbol @param {string | undefined} expiry @returns {Wanted} */
  function ask(state, symbol, expiry) {
    const key = keyOf(symbol, expiry);
    const since = now() - FRESH_MS;
    const under = state.wanted.get(key);
    if (under && !(under.finished && under.since < since)) return Object.assign(under, { askedAt: now() });
    let finish = () => {};
    const done = new Promise((/** @type {(value: void) => void} */ resolve) => (finish = resolve));
    /** @type {Wanted} */
    const want = { key, symbol, expiry, since, askedAt: now(), waiters: 0, done, finish, finished: false, error: null };
    state.wanted.set(key, want);
    return want;
  }

  /**
   * The whole chain from what has been read, null when Robinhood has none, or undefined when it hasn't
   * all been read lately.
   * @param {State} state @param {string} symbol @param {string | undefined} expiry
   * @returns {Omit<MarketDataOptionChain, "symbol"> | null | undefined}
   */
  function answer(state, symbol, expiry) {
    tidy(state);
    const stock = state.stocks.get(symbol);
    if (!stock) return undefined;
    const chosen = choose(stock, symbol, expiry);
    if (!chosen) return stockIsOld(stock) ? undefined : null;
    const listing = state.listings.get(chosen.key);
    if (!listing) return undefined;
    const { contracts } = listing;
    if (contracts.length === 0) return listingIsOld(listing) ? undefined : null;
    if (contracts.some((c) => c.at < now() - MAX_AGE_MS)) return undefined;
    // As when every book is closed: the next source may still have some.
    if (!contracts.some(({ quote }) => (quote?.bid ?? quote?.ask ?? null) !== null)) throw new RobinhoodError("failed", "Robinhood has no prices for these options.");
    // Without it the core would call every contract out of the money.
    const price = state.prices.get(symbol)?.price;
    if (price === undefined) throw new RobinhoodError("failed", "Robinhood has no price for these options' stock.");
    const side = (/** @type {"call" | "put"} */ type) => contracts.flatMap((c) => (c.type === type ? [{ strike: c.strike, ...c.quote }] : []));
    // get_option_quotes calls its quotes real-time, but that isn't confirmed (#135, QUOTE_FRESHNESS in
    // quotes.js), so the chain says it is delayed until a live check shows otherwise.
    return { underlyingPrice: price, expirationDates: chosen.dates, expiration: chosen.date, calls: side("call"), puts: side("put"), delayed: true };
  }

  return {
    /**
     * @param {import("@crimsoncowlabs/el-dorado-plugin-api").MarketDataOptionChainRequest} request
     * @returns {Promise<MarketDataOptionChain | null>}
     */
    async optionChains({ symbol, expiry }) {
      const theirs = marketDataSymbol(symbol);
      if (theirs === null || (expiry !== undefined && expiry < today())) return null;
      const signIn = calls.signIn(KIND);
      const state = stateOf(signIn);
      tidy(state);
      const stock = state.stocks.get(theirs);
      if (stock && !choose(stock, theirs, expiry) && !stockIsOld(stock)) return null;
      const failure = state.failed.get(keyOf(theirs, expiry));
      if (failure) throw failure.error;

      const price = quotes([symbol]).then(
        ([quote]) => void (quote?.price && state.prices.set(theirs, { price: quote.price, at: now() })),
        () => {}
      );
      const held = calls.heldOff(signIn, KIND);
      const want = held ? null : ask(state, theirs, expiry);
      if (want) {
        want.waiters++;
        void run(signIn, state);
      }
      const read = await inTime(Promise.all([want?.done, price]));
      if (want) want.waiters--;
      const chain = answer(state, theirs, expiry);
      if (chain === undefined) throw want?.error ?? held ?? (read ? unreadable("an option chain") : tooLate());
      return chain && { symbol, ...chain };
    },
  };
}
