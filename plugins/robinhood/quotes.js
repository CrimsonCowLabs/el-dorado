// @ts-check
// The Robinhood Plugin's quote Market Data Source (#127): `get_equity_quotes` with the first Admin's
// sign-in, which every User shares (ADR-0026).
//
// It has no timer of its own. The core asks for the quotes the open widgets need, about once a second
// for each set of symbols, and gives a source 5 seconds. That is answered with as few calls as it
// can be, since the first Admin's own Broker shares the sign-in's calls and its pause after a 429:
// - a quote is given again for FRESH_MS before Robinhood is asked anew;
// - whatever is asked for meanwhile goes into one call, of up to MAX_SYMBOLS;
// - one call at a time, PACE_MS apart, the only pace seen to work (docs/research/robinhood-mcp.md);
// - after a failure nothing is asked for a while, twice as long after each one that follows. After a
//   429 that starts when Robinhood's own pause is over, so the Broker goes first.
// While it can't ask, a request fails at once with the reason, which the core shows in its feed
// status while the next source answers.
//
// Only US stocks and ETFs are served. Whatever Robinhood has no usable price for (an unknown
// symbol, an index, one never traded or not in its normal trading state) is left out of the answer,
// and so goes to the next source.
import { decimal, newestTrade, toRobinhoodSymbol, unreadable } from "./accountData.js";
import { RobinhoodError } from "./http.js";

/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").MarketDataQuote} MarketDataQuote */

/**
 * What the connection check says of how fresh the quotes are. Robinhood calls them real-time, but
 * that isn't confirmed: once the live checks (#135) settle it, say so here.
 */
export const QUOTE_FRESHNESS = "Whether Robinhood's quotes are real-time or delayed isn't confirmed.";

/** How long a quote is given again before Robinhood is asked afresh. */
export const FRESH_MS = 5_000;
/** The least time between one call's answer and the next call. */
export const PACE_MS = 1_000;
/** The most symbols in one call. Robinhood publishes no limit; the Broker asks for as many. */
export const MAX_SYMBOLS = 100;
/** How long a request waits for its quotes: under the core's 5 seconds, which would lose them all. */
export const WAIT_MS = 4_000;
/** How long a symbol Robinhood has no quote for isn't asked about again. */
export const NOT_SERVED_MS = 60_000;
/** The first hold after a 429, on top of Robinhood's own pause, and after any other failure. */
export const RATE_LIMIT_HOLD_MS = 30_000;
export const FAILURE_HOLD_MS = 5_000;
/** This many calls in a row turned down by the tool is more than one bad symbol, so it holds too. */
const TOOL_ERRORS_TO_HOLD = 3;
/** The longest holds grow to. */
const MAX_RATE_LIMIT_HOLD_MS = 5 * 60_000;
const MAX_FAILURE_HOLD_MS = 60_000;
/** This long after the last failure, the next one's hold starts small again. */
const CALM_MS = 10 * 60_000;

/**
 * The tickers the core takes for a coin, not a stock (its CRYPTO_SYMBOLS). Some are also a fund's
 * (BTC, ETH), whose price must never be shown as the coin's.
 */
export const CRYPTO_TICKERS = new Set(["BTC", "ETH", "SOL", "BNB", "XRP", "ADA", "DOGE", "AVAX", "DOT", "LINK", "LTC", "MATIC"]);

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
 *   calledAt: number;
 *   calling: boolean;
 *   hold: { until: number; error: unknown } | null;
 *   failures: number;
 *   toolErrors: number;
 *   failedAt: number;
 * }} State
 */

/** @param {number} n */
const round4 = (n) => Math.round(n * 10_000) / 10_000;
/** @param {unknown} value */
const positive = (value) => {
  const n = decimal(value);
  return n !== null && n > 0 ? n : null;
};
/** @param {number} ms */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

/** A failure as the feed status says it, which every User can read. @param {unknown} err */
function explained(err) {
  if (!(err instanceof RobinhoodError) || (err.reason !== "refused" && err.reason !== "signed-out")) return err;
  const why = err.reason === "refused" ? `Robinhood refused the first Admin's sign-in. ${err.message}` : "The first Admin isn't signed in to Robinhood.";
  return new RobinhoodError(err.reason, `No quotes from Robinhood: they come from the first Admin's sign-in. ${why}`);
}

/**
 * @param {{ robinhood: import("./client.js").RobinhoodCaller; now?: () => number }} options
 *   `robinhood` calls as the first Admin.
 */
export function createQuoteSource({ robinhood, now = Date.now }) {
  /** By the client's own session, which lasts as long as the sign-in. @type {WeakMap<object, State>} */
  const states = new WeakMap();

  /** @param {object} signIn @returns {State} */
  function stateOf(signIn) {
    let state = states.get(signIn);
    if (!state) states.set(signIn, (state = { latest: new Map(), wanted: new Map(), batchLimits: new Map(), calledAt: -Infinity, calling: false, hold: null, failures: 0, toolErrors: 0, failedAt: -Infinity }));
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

  /** Stops asking for a while, and fails whatever is waiting. @param {State} state @param {unknown} cause */
  function holdOff(state, cause) {
    if (now() - state.failedAt > CALM_MS) state.failures = 0;
    const doubled = 2 ** Math.min(state.failures, 10);
    const limited = cause instanceof RobinhoodError && cause.reason === "rate-limited";
    const ms = limited
      ? Math.min(cause.retryAfterMs ?? 0, MAX_RATE_LIMIT_HOLD_MS) + Math.min(RATE_LIMIT_HOLD_MS * doubled, MAX_RATE_LIMIT_HOLD_MS)
      : Math.min(FAILURE_HOLD_MS * doubled, MAX_FAILURE_HOLD_MS);
    state.failures++;
    state.failedAt = now();
    const error = explained(cause);
    state.hold = { until: now() + ms, error };
    for (const symbol of [...state.wanted.keys()]) settle(state, symbol, null, error);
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

  /** @param {State} state @param {string[]} batch */
  async function ask(state, batch) {
    try {
      const data = await robinhood.callTool("get_equity_quotes", { symbols: batch });
      if (data?.results !== null && !Array.isArray(data?.results)) throw unreadable("quotes");
      state.toolErrors = 0;
      const found = new Map((data.results ?? []).map((/** @type {any} */ r) => [r?.symbol, r?.quote]));
      for (const symbol of batch) {
        const quote = toQuote(found.get(symbol));
        state.latest.set(symbol, { quote, until: now() + (found.has(symbol) ? FRESH_MS : NOT_SERVED_MS) });
        state.batchLimits.delete(symbol);
        settle(state, symbol, quote);
      }
    } catch (err) {
      const turnedDown = err instanceof RobinhoodError && (err.reason === "tool" || err.reason === "failed");
      if (turnedDown) {
        // Perhaps for one symbol of it: the halves are asked apart, down to that one, so it doesn't
        // cost the others their quotes for long.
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
      // The tool's own answer may be about what was asked; anything else is about asking at all.
      const onlyThis = turnedDown && err.reason === "tool" && ++state.toolErrors < TOOL_ERRORS_TO_HOLD;
      if (!onlyThis) holdOff(state, err);
    } finally {
      // Not when it was asked: the call may have waited behind the Broker's.
      state.calledAt = now();
    }
  }

  /** Asks for what is wanted, call after call, until nothing is. @param {object} signIn @param {State} state */
  async function run(signIn, state) {
    if (state.calling) return;
    state.calling = true;
    try {
      while (nextBatch(state).length > 0) {
        const wait = state.calledAt + PACE_MS - now();
        if (wait > 0) {
          await sleep(wait);
          continue; // More may be wanted by now, or less.
        }
        // Signed out, or in again, since: what is wanted now is asked with the new sign-in.
        if (robinhood.session() !== signIn) return holdOff(state, new RobinhoodError("signed-out", ""));
        await ask(state, nextBatch(state));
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
        const theirs = CRYPTO_TICKERS.has(symbol) ? null : toRobinhoodSymbol(symbol);
        return theirs === null ? [] : [{ symbol, theirs }];
      });
      if (served.length === 0) return [];
      const signIn = robinhood.session();
      if (!signIn) throw explained(new RobinhoodError("signed-out", ""));
      const state = stateOf(signIn);
      const held = state.hold && state.hold.until > now() ? state.hold : null;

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
        run(signIn, state).catch((err) => holdOff(state, err));
        /** @type {ReturnType<typeof setTimeout> | undefined} */
        let timer;
        const deadline = new Promise((resolve) => (timer = setTimeout(() => resolve((late = true)), WAIT_MS)));
        await Promise.race([Promise.all(waiting.map((entry) => entry.done)), deadline]);
        clearTimeout(timer);
        for (const entry of waiting) entry.waiters--;
      }
      const quotes = served.flatMap(({ symbol, theirs }) => {
        const quote = answers.get(theirs)?.quote;
        return quote ? [{ symbol, ...quote }] : [];
      });
      if (quotes.length > 0) return quotes;
      if (held && answers.size === 0) throw held.error;
      const error = waiting.find((entry) => entry.error)?.error ?? (late ? new RobinhoodError("unreachable", "Robinhood didn't answer in time.") : null);
      if (error) throw error;
      return [];
    },
  };
}
