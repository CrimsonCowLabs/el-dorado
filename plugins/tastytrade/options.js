// @ts-check
// The tastytrade plugin's option chain Market Data Source (Plugin API 1.2.0, ADR-0011, eodgooch/OpenTerminal#205).
//
// The core asks for one symbol's chain at one expiration (the nearest without one), gives a
// source about 5 seconds, and caches the answer for a minute. The chain's structure (its
// expirations, strikes and each contract's DXLink symbol) comes from tastytrade's nested
// option-chain endpoint, GET /option-chains/{symbol}/nested, kept for `structureTtlMs`. Its
// prices, greeks and open interest come from DXLink Quote, Greeks and Summary events on the
// plugin's one session, for the `strikesPerChain` strikes nearest the underlying's price only
// (each strike a call and a put, each contract three subscriptions), so a chain of hundreds of
// strikes doesn't become hundreds of subscriptions. Only the streamed contracts are in the
// answer: the core caches it as the whole chain for a minute, and a row with no price can't
// even have its delta worked out. A call answers once every streamed contract has its quote
// and greeks, or at `waitMs` with whatever has arrived, leaving out what hasn't; if nothing at
// all has, it fails, so the core asks the built-in sources. Open interest (from Summary) is
// waited for only `summaryGraceMs` more, within `waitMs`, so a feed that sends no Summary for
// a contract costs a moment, not the whole wait.
//
// Like the quote source, a contract nobody has asked for in `idleMs` is unsubscribed, at most
// `maxContracts` stream at once, and values from before a dropped session are never served.
// Greeks are passed on as dxFeed computes them; `volatility` is the implied volatility, a
// fraction (docs/research/tastytrade-api.md).
//
// A chain is real-time (`delayed: false`, #190) when the session's quote token is for
// tastytrade's real-time feed, as a funded production account's is; with a delayed token, or
// none yet, it says it is delayed, so it never claims real-time it can't back up.
import { parseDecimal, toNumber } from "./decimal.js";
import { toStreamerSymbol } from "./quotes.js";
import { TastytradeError } from "./tastytradeApi.js";

/** How long a chain call waits for its contracts' events. Under the core's 5s timeout. */
const DEFAULT_WAIT_MS = 4_000;
/** How long a chain call waits for the underlying's price before choosing strikes without it. */
const UNDERLYING_WAIT_MS = 1_500;
/** How long, once every contract has its quote and greeks, a chain call waits on for open interest. */
const DEFAULT_SUMMARY_GRACE_MS = 500;
/** The strikes streamed per chain, nearest the money. */
const DEFAULT_STRIKES_PER_CHAIN = 40;
/** The most option contracts streamed at once (three subscriptions each). */
const DEFAULT_MAX_CONTRACTS = 1_000;
const DEFAULT_IDLE_MS = 5 * 60_000;
/** How long a chain's structure from REST is reused. */
const DEFAULT_STRUCTURE_TTL_MS = 10 * 60_000;
const SWEEP_MS = 60_000;

/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").MarketDataOptionContract} OptionContract */
/** @typedef {{ strike: number; call: string | null; put: string | null }} Strike */
/** @typedef {Map<string, Strike[]>} ChainStructure strikes by expiration date (YYYY-MM-DD), ascending */

/**
 * The latest values streamed for one option contract.
 * @typedef {{ quote?: { bid: number | null; ask: number | null }; greeks?: { delta: number | null; gamma: number | null; theta: number | null; vega: number | null; impliedVolatility: number | null }; summary?: { openInterest: number | null } }} Latest
 */

/** @param {unknown} v */
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
/** A price, where 0 is a real bid. @param {unknown} v */
const price = (v) => {
  const n = num(v);
  return n !== null && n >= 0 ? n : null;
};

/**
 * The nested chain's standard roots as strikes by expiration. Non-standard (adjusted) roots,
 * whose contracts deliver something other than 100 shares, are left out.
 * @param {any} data
 * @returns {ChainStructure}
 */
function toStructure(data) {
  /** @type {ChainStructure} */
  const byDate = new Map();
  const items = Array.isArray(data?.items) ? data.items : [];
  for (const item of items) {
    if (item?.["option-chain-type"] !== "Standard") continue;
    for (const expiration of Array.isArray(item.expirations) ? item.expirations : []) {
      const date = expiration?.["expiration-date"];
      if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) || byDate.has(date)) continue;
      /** @type {Strike[]} */
      const strikes = [];
      for (const s of Array.isArray(expiration.strikes) ? expiration.strikes : []) {
        const exact = parseDecimal(s?.["strike-price"]);
        if (exact === null) continue;
        const strike = toNumber(exact);
        const call = typeof s["call-streamer-symbol"] === "string" && s["call-streamer-symbol"] ? s["call-streamer-symbol"] : null;
        const put = typeof s["put-streamer-symbol"] === "string" && s["put-streamer-symbol"] ? s["put-streamer-symbol"] : null;
        strikes.push({ strike, call, put });
      }
      if (strikes.length > 0) byDate.set(date, strikes.sort((a, b) => a.strike - b.strike));
    }
  }
  return new Map([...byDate].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/**
 * The `count` strikes nearest `underlying`, or the middle ones without it.
 * @param {Strike[]} strikes ascending
 * @param {number | null} underlying
 * @param {number} count
 */
function nearestStrikes(strikes, underlying, count) {
  if (underlying === null) {
    const start = Math.max(0, Math.floor((strikes.length - count) / 2));
    return strikes.slice(start, start + count);
  }
  return [...strikes].sort((a, b) => Math.abs(a.strike - underlying) - Math.abs(b.strike - underlying)).slice(0, count);
}

/**
 * @param {number} strike
 * @param {Latest | undefined} latest
 * @returns {OptionContract}
 */
function toContract(strike, latest) {
  return { strike, ...(latest?.quote ?? {}), ...(latest?.summary ?? {}), ...(latest?.greeks ?? {}) };
}

/**
 * @param {{
 *   api: Pick<import("./tastytradeApi.js").TastytradeApi, "get">;
 *   createStream: (onEvent: (event: import("./dxlink.js").DxEvent) => void) => import("./dxlink.js").DxLinkConsumer;
 *   underlyingPrice: (symbol: string) => Promise<number | null>;
 *   waitMs?: number;
 *   summaryGraceMs?: number;
 *   strikesPerChain?: number;
 *   maxContracts?: number;
 *   idleMs?: number;
 *   structureTtlMs?: number;
 *   now?: () => number;
 * }} options
 */
export function createOptionChainSource({
  api,
  createStream,
  underlyingPrice,
  waitMs = DEFAULT_WAIT_MS,
  summaryGraceMs = DEFAULT_SUMMARY_GRACE_MS,
  strikesPerChain = DEFAULT_STRIKES_PER_CHAIN,
  maxContracts = DEFAULT_MAX_CONTRACTS,
  idleMs = DEFAULT_IDLE_MS,
  structureTtlMs = DEFAULT_STRUCTURE_TTL_MS,
  now = Date.now,
}) {
  /** @type {Map<string, Latest>} by DXLink option symbol */
  const latest = new Map();
  /** When a chain call last asked for each streamed contract. Its keys are what is streamed. */
  const lastAsked = new Map();
  /** @type {Set<() => void>} */
  const waiters = new Set();
  /** @type {Map<string, { at: number; structure: Promise<ChainStructure | null> }>} by DXLink underlying */
  const structures = new Map();

  /** @param {import("./dxlink.js").DxEvent} event */
  function onEvent(event) {
    if (!lastAsked.has(event.symbol)) return;
    const values = latest.get(event.symbol) ?? {};
    if (event.type === "Quote") {
      values.quote = { bid: price(event.bidPrice), ask: price(event.askPrice) };
    } else if (event.type === "Greeks") {
      values.greeks = {
        delta: num(event.delta),
        gamma: num(event.gamma),
        theta: num(event.theta),
        vega: num(event.vega),
        impliedVolatility: num(event.volatility),
      };
    } else if (event.type === "Summary") {
      const openInterest = num(event.openInterest);
      values.summary = { openInterest: openInterest !== null && openInterest >= 0 ? openInterest : null };
    } else {
      return;
    }
    latest.set(event.symbol, values);
    for (const wake of waiters) wake();
  }

  const stream = createStream(onEvent);

  function subscribe() {
    stream.setSubscriptions([...lastAsked.keys()].flatMap((symbol) => [
        { type: "Quote", symbol },
        { type: "Greeks", symbol },
        { type: "Summary", symbol },
      ]));
  }

  function sweep() {
    const cutoff = now() - idleMs;
    let dropped = false;
    for (const [symbol, at] of lastAsked) {
      if (at <= cutoff) {
        lastAsked.delete(symbol);
        latest.delete(symbol);
        dropped = true;
      }
    }
    if (dropped) subscribe();
  }
  const sweeper = setInterval(sweep, SWEEP_MS);
  sweeper.unref?.();

  /**
   * The chain's structure, from REST or reused; null when tastytrade has no chain for it.
   * @param {string} dx
   */
  function structureOf(dx) {
    const cached = structures.get(dx);
    if (cached && now() - cached.at < structureTtlMs) return cached.structure;
    const structure = api.get(`/option-chains/${encodeURIComponent(dx)}/nested`).then(toStructure, (err) => {
      if (err instanceof TastytradeError && err.status === 404) return null;
      throw err;
    });
    structures.set(dx, { at: now(), structure });
    // A failure isn't kept: the next call asks again.
    structure.catch(() => {
      if (structures.get(dx)?.structure === structure) structures.delete(dx);
    });
    return structure;
  }

  /**
   * Resolves with `promise`'s value, or with `fallback` after `ms`.
   * @template T
   * @param {Promise<T>} promise
   * @param {number} ms
   * @param {T} fallback
   * @returns {Promise<T>}
   */
  function within(promise, ms, fallback) {
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    return Promise.race([
      promise,
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(fallback), Math.max(0, ms));
        timer.unref?.();
      }),
    ]).finally(() => clearTimeout(timer));
  }

  /**
   * Resolves once every one of `symbols` has the values `has` asks for, or at `deadline`.
   * @param {string[]} symbols
   * @param {(values: Latest) => unknown} has
   * @param {number} deadline
   */
  function waitForValues(symbols, has, deadline) {
    const ready = () =>
      symbols.every((s) => {
        const values = latest.get(s);
        return values !== undefined && has(values);
      });
    if (ready() || deadline <= now()) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        waiters.delete(check);
        resolve(undefined);
      };
      const check = () => {
        if (ready()) done();
      };
      const timer = setTimeout(done, Math.max(0, deadline - now()));
      timer.unref?.();
      waiters.add(check);
    });
  }

  return {
    /**
     * @param {import("@crimsoncowlabs/el-dorado-plugin-api").MarketDataOptionChainRequest} request
     * @returns {Promise<import("@crimsoncowlabs/el-dorado-plugin-api").MarketDataOptionChain | null>}
     */
    async optionChains({ symbol, expiry }) {
      const deadline = now() + waitMs;
      const dx = toStreamerSymbol(symbol);
      if (dx === null) return null;
      if (stream.status() === "failed") throw stream.lastError() ?? new Error("tastytrade's quote stream can't connect.");
      const underlyingPromise = underlyingPrice(symbol).catch(() => null);
      const structure = await structureOf(dx);
      if (!structure || structure.size === 0) return null;
      const expiration = expiry ?? structure.keys().next().value;
      const strikes = expiration === undefined ? undefined : structure.get(expiration);
      if (expiration === undefined || !strikes) return null;
      const underlying = await within(underlyingPromise, Math.min(UNDERLYING_WAIT_MS, deadline - now()), null);

      // Values from before a drop are stale; the resubscription brings fresh ones.
      if (stream.status() !== "ready") latest.clear();
      const at = now();
      /** @type {string[]} */
      const streamed = [];
      const chosen = nearestStrikes(strikes, underlying, strikesPerChain).sort((a, b) => a.strike - b.strike);
      for (const { call, put } of chosen) {
        for (const contract of [call, put]) {
          if (contract === null) continue;
          if (!lastAsked.has(contract) && lastAsked.size >= maxContracts) sweep();
          if (!lastAsked.has(contract) && lastAsked.size >= maxContracts) continue;
          lastAsked.set(contract, at);
          streamed.push(contract);
        }
      }
      subscribe();
      await waitForValues(streamed, (v) => v.quote && v.greeks, deadline);
      await waitForValues(streamed, (v) => v.summary, Math.min(deadline, now() + summaryGraceMs));
      if (!streamed.some((s) => latest.has(s))) {
        throw new Error(`tastytrade sent no quotes or greeks for ${symbol}'s ${expiration} options in time.`);
      }
      const asked = new Set(streamed);
      return {
        symbol,
        underlyingPrice: underlying,
        expirationDates: [...structure.keys()],
        expiration,
        calls: chosen.flatMap(({ strike, call }) => (call !== null && asked.has(call) ? [toContract(strike, latest.get(call))] : [])),
        puts: chosen.flatMap(({ strike, put }) => (put !== null && asked.has(put) ? [toContract(strike, latest.get(put))] : [])),
        delayed: stream.delayed() !== false,
      };
    },
    close() {
      clearInterval(sweeper);
      stream.close();
    },
  };
}
