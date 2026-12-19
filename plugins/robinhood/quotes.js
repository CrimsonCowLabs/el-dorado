// @ts-check
// The Robinhood Plugin's quote Market Data Source (#127): `get_equity_quotes` with the first Admin's
// sign-in, which every User shares (ADR-0026).
//
// It has no timer of its own. The core asks for the quotes the open widgets need, about once a second
// for each set of symbols, and gives a source 5 seconds. That is answered with as few calls as it
// can be, at the pace all market data shares (marketDataCalls.js):
// - a quote is given again for FRESH_MS before Robinhood is asked anew;
// - whatever is asked for meanwhile goes into one call, of up to MAX_SYMBOLS.
// While it can't ask, a request fails at once with the reason, which the core shows in its feed
// status while the next source answers.
//
// Only US stocks and ETFs are served. Whatever Robinhood has no usable price for (an unknown
// symbol, an index, one never traded or not in its normal trading state) is left out of the answer,
// and so goes to the next source.
import { decimal, newestTrade, unreadable } from "./accountData.js";
import { NOT_SERVED_MS, aboutTheCall, inTime, marketDataSymbol, tooLate } from "./marketDataCalls.js";

/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").MarketDataQuote} MarketDataQuote */

/**
 * What the connection check says of how fresh the quotes are. Robinhood calls them real-time, but
 * that isn't confirmed: once the live checks (#135) settle it, say so here.
 */
export const QUOTE_FRESHNESS = "Whether Robinhood's quotes are real-time or delayed isn't confirmed.";

/** How long a quote is given again before Robinhood is asked afresh. */
export const FRESH_MS = 5_000;
/** The most symbols in one call. Robinhood publishes no limit; the Broker asks for as many. */
export const MAX_SYMBOLS = 100;

/**
 * A symbol being asked for, and its answer once `done`. `waiters` are the requests still waiting.
 * @typedef {{ done: Promise<void>; finish: () => void; waiters: number; quote: RawQuote | null; error: unknown }} Wanted
 */
/** A quote without its symbol, which the core may spell in more than one way. @typedef {Omit<MarketDataQuote, "symbol">} RawQuote */
/**
 * What is kept for one sign-in, so a new one starts afresh. `batchLimits` is the most symbols a
 * call may have with a symbol in it, when the tool turned down a call that had it.
 * @typedef {{
 *   latest: Map<string, { quote: RawQuote | null; until: number }>;
 *   wanted: Map<string, Wanted>;
 *   batchLimits: Map<string, number>;
 *   calling: boolean;
 * }} State
 */

/** @param {number} n */
const round4 = (n) => Math.round(n * 10_000) / 10_000;
/** @param {unknown} value */
const positive = (value) => {
  const n = decimal(value);
  return n !== null && n > 0 ? n : null;
};

/**
 * One of get_equity_quotes' quotes, or null for one that isn't a price to show. The change is from
 * `adjusted_previous_close`, as Robinhood's guide says. `close`, the last completed session's
 * official close, isn't read: in the evening that is today's, and it is left out above 20 symbols.
 * @param {any} raw @returns {RawQuote | null}
 */
export function toQuote(raw) {
  const trade = newestTrade(raw);
  if (!trade || raw.state !== "active") return null;
  const { price } = trade;
  const previousClose = positive(raw.adjusted_previous_close);
  const change = previousClose === null ? null : round4(price - previousClose);
  return {
    price,
    bid: positive(raw.bid_price),
    ask: positive(raw.ask_price),
    previousClose,
    change,
    changePercent: change === null || previousClose === null ? null : round4((change / previousClose) * 100),
    currency: "USD",
    time: trade.at,
  };
}

/** get_equity_quotes' answer: each symbol it has, with its quote. @param {any} data @returns {Map<unknown, RawQuote | null>} */
function readQuotes(data) {
  if (data?.results !== null && !Array.isArray(data?.results)) throw unreadable("quotes");
  return new Map((data.results ?? []).map((/** @type {any} */ r) => [r?.symbol, toQuote(r?.quote)]));
}

/** @param {{ calls: import("./marketDataCalls.js").MarketDataCalls; now?: () => number }} options */
export function createQuoteSource({ calls, now = Date.now }) {
  /** By the client's own session, which lasts as long as the sign-in. @type {WeakMap<object, State>} */
  const states = new WeakMap();

  /** @param {object} signIn @returns {State} */
  function stateOf(signIn) {
    let state = states.get(signIn);
    if (!state) states.set(signIn, (state = { latest: new Map(), wanted: new Map(), batchLimits: new Map(), calling: false }));
    return state;
  }

  /** Answers everyone waiting for a symbol. @param {State} state @param {string} symbol @param {RawQuote | null} quote @param {unknown} [error] */
  function settle(state, symbol, quote, error = null) {
    const entry = state.wanted.get(symbol);
    if (!entry) return;
    state.wanted.delete(symbol);
    Object.assign(entry, { quote, error });
    entry.finish();
  }

  /**
   * The symbols of the next call, dropping any nobody waits for any more. Those that may go in the
   * biggest call come first, so the ones a call was turned down for hold nobody up.
   * @param {State} state
   */
  function nextBatch(state) {
    for (const [symbol, { waiters }] of state.wanted) if (waiters === 0) state.wanted.delete(symbol);
    const limitOf = (/** @type {string} */ symbol) => state.batchLimits.get(symbol) ?? MAX_SYMBOLS;
    const symbols = [...state.wanted.keys()];
    const limit = Math.max(0, ...symbols.map(limitOf));
    return symbols.filter((symbol) => limitOf(symbol) === limit).slice(0, limit);
  }

  /**
   * A call the tool turned down, perhaps for one symbol of it: the halves are asked apart, down to
   * that one, so it doesn't cost the others their quotes for long.
   * @param {State} state @param {string[]} batch @param {unknown} err
   */
  function turnedDown(state, batch, err) {
    for (const symbol of batch) {
      state.batchLimits.set(symbol, Math.max(1, Math.floor(batch.length / 2)));
      const entry = state.wanted.get(symbol);
      if (entry) entry.error = err;
    }
    if (batch.length === 1) {
      state.latest.set(batch[0], { quote: null, until: now() + NOT_SERVED_MS });
      settle(state, batch[0], null, err);
    }
  }

  /** Asks for what is wanted, call after call, until nothing is. @param {object} signIn @param {State} state */
  async function run(signIn, state) {
    if (state.calling) return;
    state.calling = true;
    try {
      while (nextBatch(state).length > 0) {
        /** Chosen when the call's turn comes: more may be wanted by then, or less. @type {string[]} */
        let batch = [];
        const argsOf = () => ((batch = nextBatch(state)).length > 0 ? { symbols: batch } : null);
        try {
          const found = await calls.call(signIn, "quotes", "get_equity_quotes", argsOf, readQuotes);
          if (!found) continue;
          for (const symbol of batch) {
            const quote = found.get(symbol) ?? null;
            state.latest.set(symbol, { quote, until: now() + (found.has(symbol) ? FRESH_MS : NOT_SERVED_MS) });
            state.batchLimits.delete(symbol);
            settle(state, symbol, quote);
          }
        } catch (err) {
          const onlyThis = aboutTheCall(err) && !calls.heldOff(signIn, "quotes");
          if (aboutTheCall(err)) turnedDown(state, batch, err);
          if (!onlyThis) for (const symbol of [...state.wanted.keys()]) settle(state, symbol, null, err);
        }
      }
    } finally {
      state.calling = false;
    }
  }

  return {
    /**
     * @param {readonly string[]} symbols
     * @returns {Promise<MarketDataQuote[]>}
     */
    async quotes(symbols) {
      const served = symbols.flatMap((symbol) => {
        const theirs = marketDataSymbol(symbol);
        return theirs === null ? [] : [{ symbol, theirs }];
      });
      if (served.length === 0) return [];
      const signIn = calls.signIn("quotes");
      const state = stateOf(signIn);
      const held = calls.heldOff(signIn, "quotes");

      for (const [symbol, { until }] of state.latest) if (until <= now()) state.latest.delete(symbol);
      /** @type {Map<string, { quote: RawQuote | null }>} */
      const answers = new Map();
      /** @type {Wanted[]} */
      const waiting = [];
      for (const { theirs } of served) {
        if (answers.has(theirs)) continue;
        const known = state.latest.get(theirs);
        if (known) {
          answers.set(theirs, known);
          continue;
        }
        if (held) continue;
        let entry = state.wanted.get(theirs);
        if (!entry) {
          let finish = () => {};
          const done = new Promise((/** @type {(value: void) => void} */ resolve) => (finish = resolve));
          state.wanted.set(theirs, (entry = { done, finish, waiters: 0, quote: null, error: null }));
        }
        entry.waiters++;
        waiting.push(entry);
        answers.set(theirs, entry);
      }
      let late = false;
      if (waiting.length > 0) {
        void run(signIn, state);
        late = !(await inTime(Promise.all(waiting.map((entry) => entry.done))));
        for (const entry of waiting) entry.waiters--;
      }
      const quotes = served.flatMap(({ symbol, theirs }) => {
        const quote = answers.get(theirs)?.quote;
        return quote ? [{ symbol, ...quote }] : [];
      });
      if (quotes.length > 0) return quotes;
      if (held && answers.size === 0) throw held;
      const error = waiting.find((entry) => entry.error)?.error ?? (late ? tooLate() : null);
      if (error) throw error;
      return [];
    },
  };
}
