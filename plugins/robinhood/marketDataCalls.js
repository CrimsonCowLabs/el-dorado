// @ts-check
// How the Robinhood Plugin's Market Data Source calls Robinhood (#127, #128, #129): one pace for
// quotes, Price Bars and option chains, on the first Admin's sign-in, which every User shares (ADR-0026).
//
// The first Admin's own Broker shares the sign-in's calls and its pause after a 429, so market data:
// - makes one call at a time, PACE_MS apart, the only pace seen to work (docs/research/robinhood-mcp.md);
// - lets quotes and Price Bars take turns, so a long chart holds up quotes by one call at most, and
//   quotes a chart. Option chains, which need the most calls and can do without an answer in time, go
//   when neither waits, or after PASSED_OVER calls of theirs;
// - after a failure asks nothing for a while, twice as long after each one that follows. After a 429
//   that starts when Robinhood's own pause is over, so the Broker goes first.
// A 429 or a refused sign-in stops every kind. Any other failure stops only its own: one tool may be
// slow or in trouble while the other answers.
import { toRobinhoodSymbol } from "./accountData.js";
import { RobinhoodError } from "./http.js";

/** The kinds of data that take turns, as failures name them, in the order they first do. */
const PROMPT_KINDS = /** @type {const} */ (["quotes", "Price Bars"]);
const KINDS = /** @type {const} */ ([...PROMPT_KINDS, "option chains"]);
/** @typedef {typeof KINDS[number]} Kind */
/** After this many calls of the others while option chains wait, one of theirs is made. */
const PASSED_OVER = 3;

/** The least time between one call's answer and the next call. */
export const PACE_MS = 1_000;
/** How long a request waits for its data: under the core's 5 seconds, which would lose it all. */
export const WAIT_MS = 4_000;
/** How long what Robinhood has no data for isn't asked about again. */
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

/** How Robinhood spells a symbol it may be asked for market data of, or null for one it mustn't be. @param {string} symbol */
export const marketDataSymbol = (symbol) => (CRYPTO_TICKERS.has(symbol) ? null : toRobinhoodSymbol(symbol));

/**
 * A call waiting its turn. `argsOf` is asked when the turn comes; null means it isn't wanted any more.
 * @typedef {{
 *   tool: string;
 *   argsOf: () => Record<string, unknown> | null;
 *   read: (data: any) => any;
 *   resolve: (value: any) => void;
 *   reject: (error: unknown) => void;
 * }} Turn
 */
/** A time in which nothing is asked, kept after it is over for the next one's length. @typedef {{ until: number; cause: unknown; failures: number; failedAt: number }} Hold */
/**
 * What is kept for one sign-in, so a new one starts afresh.
 * @typedef {{
 *   turns: Record<Kind, Turn[]>;
 *   toolErrors: Record<Kind, number>;
 *   holds: Map<Kind | "all", Hold>;
 *   last: typeof PROMPT_KINDS[number] | null;
 *   passedOver: number;
 *   calledAt: number;
 *   running: boolean;
 * }} State
 */

/** @param {number} ms */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Whether a failure is about what was asked, and not about asking at all. @param {unknown} err @returns {err is RobinhoodError} */
export const aboutTheCall = (err) => err instanceof RobinhoodError && (err.reason === "tool" || err.reason === "failed");

/** The failure of a request whose data didn't come within WAIT_MS. */
export const tooLate = () => new RobinhoodError("unreachable", "Robinhood didn't answer in time.");

/** Waits for a request's data, at most WAIT_MS. @param {Promise<unknown>} data @returns {Promise<boolean>} whether it came */
export async function inTime(data) {
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  const deadline = new Promise((resolve) => (timer = setTimeout(() => resolve(false), WAIT_MS)));
  try {
    return (await Promise.race([data.then(() => true), deadline])) === true;
  } finally {
    clearTimeout(timer);
  }
}

/** Whether a failure is one tool's: no answer, its own error, or an answer that can't be read. @param {unknown} err */
const ofOneKind = (err) => aboutTheCall(err) || (err instanceof RobinhoodError && err.reason === "unreachable");

/** A failure as the feed status says it, which every User can read. @param {unknown} err @param {Kind} kind */
function explained(err, kind) {
  if (!(err instanceof RobinhoodError) || (err.reason !== "refused" && err.reason !== "signed-out")) return err;
  const why = err.reason === "refused" ? `Robinhood refused the first Admin's sign-in. ${err.message}` : "The first Admin isn't signed in to Robinhood.";
  return new RobinhoodError(err.reason, `No ${kind} from Robinhood: they come from the first Admin's sign-in. ${why}`);
}

/**
 * @param {{ robinhood: import("./client.js").RobinhoodCaller; now?: () => number }} options
 *   `robinhood` calls as the first Admin.
 */
export function createMarketDataCalls({ robinhood, now = Date.now }) {
  /** By the client's own session, which lasts as long as the sign-in. @type {WeakMap<object, State>} */
  const states = new WeakMap();

  /** @param {object} signIn @returns {State} */
  function stateOf(signIn) {
    let state = states.get(signIn);
    if (!state) {
      state = { turns: { quotes: [], "Price Bars": [], "option chains": [] }, toolErrors: { quotes: 0, "Price Bars": 0, "option chains": 0 }, holds: new Map(), last: null, passedOver: 0, calledAt: -Infinity, running: false };
      states.set(signIn, state);
    }
    return state;
  }

  /** Stops asking for one kind, or all, for a while, and fails whatever of it waits. @param {State} state @param {Kind | "all"} stopped @param {unknown} cause */
  function holdOff(state, stopped, cause) {
    const before = state.holds.get(stopped);
    const failures = before && now() - before.failedAt <= CALM_MS ? before.failures : 0;
    const doubled = 2 ** Math.min(failures, 10);
    const limited = cause instanceof RobinhoodError && cause.reason === "rate-limited";
    const ms = limited
      ? Math.min(cause.retryAfterMs ?? 0, MAX_RATE_LIMIT_HOLD_MS) + Math.min(RATE_LIMIT_HOLD_MS * doubled, MAX_RATE_LIMIT_HOLD_MS)
      : Math.min(FAILURE_HOLD_MS * doubled, MAX_FAILURE_HOLD_MS);
    state.holds.set(stopped, { until: now() + ms, cause, failures: failures + 1, failedAt: now() });
    for (const k of stopped === "all" ? KINDS : [stopped]) {
      for (const turn of state.turns[k].splice(0)) turn.reject(explained(cause, k));
    }
  }

  /** The kinds in the order they may go now: the one after the last served first. @param {State} state @returns {Kind[]} */
  function order({ last, passedOver }) {
    const first = last === null ? 0 : PROMPT_KINDS.indexOf(last) + 1;
    const prompt = PROMPT_KINDS.map((_, i) => PROMPT_KINDS[(first + i) % PROMPT_KINDS.length]);
    return passedOver >= PASSED_OVER ? ["option chains", ...prompt] : [...prompt, "option chains"];
  }

  /** The next call still wanted. @param {State} state */
  function nextTurn(state) {
    for (const kind of order(state)) {
      for (let turn = state.turns[kind].shift(); turn; turn = state.turns[kind].shift()) {
        const args = turn.argsOf();
        if (args) return { ...turn, kind, args };
        turn.resolve(null);
      }
    }
    return null;
  }

  /** Makes the calls that wait, one after another, until none does. @param {object} signIn @param {State} state */
  async function run(signIn, state) {
    if (state.running) return;
    state.running = true;
    try {
      while (KINDS.some((kind) => state.turns[kind].length > 0)) {
        const wait = state.calledAt + PACE_MS - now();
        if (wait > 0) {
          await sleep(wait);
          continue; // More may be wanted by now, or less.
        }
        // Signed out, or in again, since: what is wanted now is asked with the new sign-in.
        if (robinhood.session() !== signIn) return holdOff(state, "all", new RobinhoodError("signed-out", ""));
        const turn = nextTurn(state);
        if (turn) await make(state, turn);
      }
    } catch (err) {
      holdOff(state, "all", err);
    } finally {
      state.running = false;
    }
  }

  /** @param {State} state @param {Turn & { kind: Kind; args: Record<string, unknown> }} turn */
  async function make(state, { kind, tool, args, read, resolve, reject }) {
    if (kind === "option chains") state.passedOver = 0;
    else {
      state.last = kind;
      state.passedOver = state.turns["option chains"].length > 0 ? state.passedOver + 1 : 0;
    }
    try {
      const value = read(await robinhood.callTool(tool, args));
      state.toolErrors[kind] = 0;
      resolve(value);
    } catch (err) {
      // The tool's own answer may be about this call alone; anything else is about more than it.
      const onlyThis = err instanceof RobinhoodError && err.reason === "tool" && ++state.toolErrors[kind] < TOOL_ERRORS_TO_HOLD;
      if (!onlyThis) holdOff(state, ofOneKind(err) ? kind : "all", err);
      reject(explained(err, kind));
    } finally {
      // Not when it was asked: the call may have waited behind the Broker's.
      state.calledAt = now();
    }
  }

  return {
    /** What stands for the first Admin's sign-in. Throws, saying why there is no data, without one. @param {Kind} kind @returns {object} */
    signIn(kind) {
      const signIn = robinhood.session();
      if (!signIn) throw explained(new RobinhoodError("signed-out", ""), kind);
      return signIn;
    },
    /** Why nothing of this kind is asked for just now, or null when it may be. @param {object} signIn @param {Kind} kind */
    heldOff(signIn, kind) {
      const { holds } = stateOf(signIn);
      const hold = [holds.get("all"), holds.get(kind)].find((h) => h && h.until > now());
      return hold ? explained(hold.cause, kind) : null;
    },
    /** How many of a kind's calls wait their turn. @param {object} signIn @param {Kind} kind */
    waiting: (signIn, kind) => stateOf(signIn).turns[kind].length,
    /**
     * Calls a tool when this kind's turn comes, and answers what `read` makes of its data: `read`
     * throws for data it can't. Answers null, calling nothing, when `argsOf` then answers null.
     * @template T
     * @param {object} signIn @param {Kind} kind @param {string} tool
     * @param {() => Record<string, unknown> | null} argsOf
     * @param {(data: any) => T} read
     * @returns {Promise<T | null>}
     */
    call(signIn, kind, tool, argsOf, read) {
      const state = stateOf(signIn);
      return new Promise((resolve, reject) => {
        state.turns[kind].push({ tool, argsOf, read, resolve, reject });
        void run(signIn, state);
      });
    },
  };
}
/** @typedef {ReturnType<typeof createMarketDataCalls>} MarketDataCalls */
