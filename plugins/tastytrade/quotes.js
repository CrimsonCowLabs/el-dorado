// @ts-check
// The tastytrade plugin's quote Market Data Source (Plugin API 1.2.0, ADR-0011, #204).
//
// The core asks for quotes by symbol (only those with no fresh cached quote) and gives a
// source about 5 seconds. This source keeps a DXLink stream subscribed to exactly the symbols
// the core has asked for lately, and answers from their latest events: at once for a symbol
// already streaming, or after waiting briefly for a new symbol's first events. A symbol nobody
// has asked for in `idleMs` is unsubscribed, and at most `maxSymbols` stream at once; tastytrade's
// API terms forbid subscribing to large slices of the market to collect data, and its published
// limit is 25,000 subscriptions a session (docs/research/tastytrade-api.md).
//
// Only plain US equity and ETF symbols are served (a class share like BRK-B as DXLink's BRK/B);
// indices, crypto, FX and futures are left out, so the built-in sources serve them.

/** How long a quote call waits for a new symbol's first events. Under the core's 5s timeout. */
const DEFAULT_WAIT_MS = 2_500;
/** A symbol the core hasn't asked for in this long is unsubscribed. */
const DEFAULT_IDLE_MS = 5 * 60_000;
/** The most symbols streamed at once. */
const DEFAULT_MAX_SYMBOLS = 500;
const SWEEP_MS = 60_000;

/**
 * The DXLink symbol for one of the core's symbols, or null for one this source doesn't serve.
 * @param {string} symbol
 * @returns {string | null}
 */
export function toStreamerSymbol(symbol) {
  if (/^[A-Z]{1,6}$/.test(symbol)) return symbol;
  const share = /^([A-Z]{1,5})[.-]([A-Z])$/.exec(symbol);
  return share ? `${share[1]}/${share[2]}` : null;
}

/**
 * The latest values seen for one DXLink symbol.
 * @typedef {{ bid?: number | null; ask?: number | null; last?: number | null; volume?: number | null; time?: number | null; open?: number | null; high?: number | null; low?: number | null; previousClose?: number | null }} Latest
 */

/** @param {unknown} v */
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
/** @param {unknown} v */
const positive = (v) => {
  const n = num(v);
  return n !== null && n > 0 ? n : null;
};

/**
 * @param {Latest | undefined} latest
 * @returns {number | null}
 */
function priceOf(latest) {
  if (!latest) return null;
  const last = positive(latest.last);
  if (last !== null) return last;
  const bid = positive(latest.bid);
  const ask = positive(latest.ask);
  return bid !== null && ask !== null ? Math.round(((bid + ask) / 2) * 10_000) / 10_000 : null;
}

/**
 * @param {string} symbol the core's spelling
 * @param {Latest} latest
 * @param {number} price
 * @returns {import("@openterminal/plugin-api").MarketDataQuote}
 */
function toQuote(symbol, latest, price) {
  const previousClose = positive(latest.previousClose);
  const change = previousClose !== null ? Math.round((price - previousClose) * 10_000) / 10_000 : null;
  const changePercent = change !== null && previousClose !== null ? Math.round((change / previousClose) * 1_000_000) / 10_000 : null;
  return {
    symbol,
    price,
    bid: positive(latest.bid),
    ask: positive(latest.ask),
    open: positive(latest.open),
    high: positive(latest.high),
    low: positive(latest.low),
    previousClose,
    change,
    changePercent,
    volume: num(latest.volume),
    currency: "USD",
    time: num(latest.time),
  };
}

/**
 * @param {{
 *   createStream: (onEvent: (event: import("./dxlink.js").DxEvent) => void) => import("./dxlink.js").DxLinkStream;
 *   waitMs?: number;
 *   idleMs?: number;
 *   maxSymbols?: number;
 *   now?: () => number;
 * }} options
 */
export function createQuoteSource({
  createStream,
  waitMs = DEFAULT_WAIT_MS,
  idleMs = DEFAULT_IDLE_MS,
  maxSymbols = DEFAULT_MAX_SYMBOLS,
  now = Date.now,
}) {
  /** @type {Map<string, Latest>} by DXLink symbol */
  const latest = new Map();
  /** When the core last asked for each streamed DXLink symbol. Its keys are what is streamed. */
  const lastAsked = new Map();
  /** @type {Set<() => void>} */
  const waiters = new Set();

  /** @param {import("./dxlink.js").DxEvent} event */
  function onEvent(event) {
    if (!lastAsked.has(event.symbol)) return;
    const values = latest.get(event.symbol) ?? {};
    if (event.type === "Quote") {
      values.bid = num(event.bidPrice);
      values.ask = num(event.askPrice);
    } else if (event.type === "Trade") {
      values.last = num(event.price);
      values.volume = num(event.dayVolume);
      values.time = num(event.time);
    } else if (event.type === "Summary") {
      values.open = num(event.dayOpenPrice);
      values.high = num(event.dayHighPrice);
      values.low = num(event.dayLowPrice);
      values.previousClose = num(event.prevDayClosePrice);
    } else {
      return;
    }
    latest.set(event.symbol, values);
    for (const wake of waiters) wake();
  }

  const stream = createStream(onEvent);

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
    if (dropped) stream.setSymbols(lastAsked.keys());
  }
  const sweeper = setInterval(sweep, SWEEP_MS);
  sweeper.unref?.();

  /**
   * Resolves once every one of `symbols` has a price, or after `waitMs`.
   * @param {string[]} symbols
   */
  function waitForPrices(symbols) {
    const ready = () => symbols.every((s) => priceOf(latest.get(s)) !== null);
    if (ready()) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        waiters.delete(check);
        resolve(undefined);
      };
      const check = () => {
        if (ready()) done();
      };
      const timer = setTimeout(done, waitMs);
      waiters.add(check);
    });
  }

  return {
    /**
     * @param {readonly string[]} symbols
     * @returns {Promise<import("@openterminal/plugin-api").MarketDataQuote[]>}
     */
    async quotes(symbols) {
      const at = now();
      /** @type {Array<[string, string]>} core symbol, DXLink symbol */
      const served = [];
      for (const symbol of symbols) {
        const dx = toStreamerSymbol(symbol);
        if (dx === null) continue;
        if (!lastAsked.has(dx) && lastAsked.size >= maxSymbols) sweep();
        if (!lastAsked.has(dx) && lastAsked.size >= maxSymbols) continue;
        lastAsked.set(dx, at);
        served.push([symbol, dx]);
      }
      if (served.length === 0) return [];
      stream.setSymbols(lastAsked.keys());
      await waitForPrices(served.map(([, dx]) => dx));
      /** @type {import("@openterminal/plugin-api").MarketDataQuote[]} */
      const quotes = [];
      for (const [symbol, dx] of served) {
        const values = latest.get(dx);
        const price = priceOf(values);
        if (values && price !== null) quotes.push(toQuote(symbol, values, price));
      }
      if (quotes.length === 0 && stream.status() === "failed") throw stream.lastError() ?? new Error("tastytrade's quote stream isn't connected.");
      return quotes;
    },
    close() {
      clearInterval(sweeper);
      stream.close();
    },
  };
}
