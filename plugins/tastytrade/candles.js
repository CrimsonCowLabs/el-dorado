// @ts-check
// The tastytrade plugin's Price Bar Market Data Source (Plugin API 1.2.0, ADR-0011, eodgooch/OpenTerminal#205).
//
// The core asks for one symbol's bars at one Bar Interval (1m, 5m, 1h, 1d) over a range, and gives
// a source about 5 seconds. A DXLink Candle subscription is history plus live updates from its
// `fromTime`: dxFeed sends the history as a snapshot, newest first, the first event flagged
// SNAPSHOT_BEGIN and the last SNAPSHOT_END (or SNAPSHOT_SNIP when the history was cut short).
// So each request subscribes on the shared DXLink session, collects until the snapshot ends,
// answers, and unsubscribes at once. A snapshot that hasn't ended by `waitMs`, or that DXLink
// cut short, fails the request rather than answering a part of it, since the part missing
// would be the oldest bars and the core would record the range as complete; the core then
// asks the built-in sources.
//
// tastytrade allows 100 Candle subscriptions a session (docs/research/tastytrade-api.md); this
// source holds at most `maxCandles` at once and fails any request beyond them. Its Price Bars
// are regular trading hours only (`tho=true`), and 1h bars are aligned to the session (`a=s`),
// so they start at 9:30 like Yahoo's. It doesn't declare `priceBarSessions` (Plugin API 1.3.0,
// eodgooch/OpenTerminal#215), so the core takes it as `core`-only and keeps the extended-hours bars Yahoo stored.
import { EVENT_FLAGS } from "./dxlink.js";
import { toStreamerSymbol } from "./quotes.js";

/** How long a request collects its snapshot: under the core's 5s timeout. */
const DEFAULT_WAIT_MS = 4_500;
/** The most Candle subscriptions held at once; tastytrade's limit is 100 a session. */
const DEFAULT_MAX_CANDLES = 50;

/** The dxFeed candle attributes for each Bar Interval the core stores. */
const CANDLE_ATTRIBUTES = /** @type {const} */ ({
  "1m": "=1m,tho=true",
  "5m": "=5m,tho=true",
  "1h": "=1h,a=s,tho=true",
  "1d": "=1d,tho=true",
});

/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").MarketDataBarInterval} BarInterval */
/** @typedef {import("@crimsoncowlabs/el-dorado-plugin-api").MarketDataBar} Bar */

/**
 * The DXLink Candle symbol for a DXLink symbol at a Bar Interval.
 * @param {string} streamerSymbol
 * @param {BarInterval} interval
 */
export function candleSymbol(streamerSymbol, interval) {
  return `${streamerSymbol}{${CANDLE_ATTRIBUTES[interval]}}`;
}

/**
 * A candle symbol in one spelling, so DXLink's (which may write `=h` for `=1h`, or order the
 * attributes differently) matches the one subscribed to.
 * @param {string} symbol
 */
export function canonicalCandleSymbol(symbol) {
  const match = /^(.*)\{(.*)\}$/.exec(symbol);
  if (!match) return symbol;
  const attributes = match[2].split(",").map((a) => a.trim());
  const period = attributes.find((a) => a.startsWith("=")) ?? "";
  const rest = attributes.filter((a) => !a.startsWith("=")).sort();
  return `${match[1]}{${[period.replace(/^=1(?=[a-z]+$)/i, "="), ...rest].join(",")}}`;
}

/** @param {unknown} v */
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/**
 * How a candle snapshot ended: in full (SNAPSHOT_END), cut short by DXLink (SNAPSHOT_SNIP),
 * or not by the deadline.
 * @typedef {"complete" | "snipped" | "unfinished"} Outcome
 */

/**
 * One request's collection of a candle snapshot. `from` is in epoch seconds, as the core asks;
 * `fromTimeMs` is the same time in the epoch milliseconds DXLink's `fromTime` takes.
 * @typedef {{
 *   symbol: string;
 *   from: number;
 *   fromTimeMs: number;
 *   bars: Map<number, Bar>;
 *   done: Promise<Outcome>;
 *   finish: (outcome: Outcome) => void;
 * }} Collection
 */

/**
 * Why a snapshot that didn't end in full can't be answered.
 * @param {Outcome} outcome
 * @param {string} symbol
 * @param {number} waitMs
 */
function incomplete(outcome, symbol, waitMs) {
  return outcome === "snipped"
    ? new Error(`tastytrade cut short the Candle history for ${symbol}; the built-in sources have the rest.`)
    : new Error(`tastytrade's Candle history for ${symbol} didn't finish within ${Math.round(waitMs / 1000)}s.`);
}

/**
 * @param {{
 *   createStream: (onEvent: (event: import("./dxlink.js").DxEvent) => void) => import("./dxlink.js").DxLinkConsumer;
 *   waitMs?: number;
 *   maxCandles?: number;
 * }} options
 */
export function createPriceBarSource({ createStream, waitMs = DEFAULT_WAIT_MS, maxCandles = DEFAULT_MAX_CANDLES }) {
  /** @type {Map<string, Collection>} by canonical Candle symbol */
  const collecting = new Map();

  /** @param {import("./dxlink.js").DxEvent} event */
  function onEvent(event) {
    if (event.type !== "Candle") return;
    const collection = collecting.get(canonicalCandleSymbol(event.symbol));
    if (!collection) return;
    const flags = num(event.eventFlags) ?? 0;
    if (flags & EVENT_FLAGS.SNAPSHOT_BEGIN) collection.bars.clear();
    const time = num(event.time);
    if (time !== null) {
      const bar = {
        time: Math.floor(time / 1000),
        open: num(event.open),
        high: num(event.high),
        low: num(event.low),
        close: num(event.close),
        volume: num(event.volume),
      };
      if (flags & EVENT_FLAGS.REMOVE_EVENT || bar.open === null || bar.high === null || bar.low === null || bar.close === null) {
        collection.bars.delete(time);
      } else {
        collection.bars.set(time, /** @type {Bar} */ (bar));
      }
    }
    if (flags & EVENT_FLAGS.SNAPSHOT_SNIP) collection.finish("snipped");
    else if (flags & EVENT_FLAGS.SNAPSHOT_END) collection.finish("complete");
  }

  const stream = createStream(onEvent);

  function subscribe() {
    stream.setSubscriptions([...collecting.values()].map(({ symbol, fromTimeMs }) => ({ type: "Candle", symbol, fromTime: fromTimeMs })));
  }

  /**
   * Collects one Candle snapshot from `from` (epoch seconds), sharing one already under way
   * from as far back.
   * @param {string} symbol DXLink Candle symbol
   * @param {number} from
   * @returns {Promise<Bar[]>}
   */
  async function collect(symbol, from) {
    const key = canonicalCandleSymbol(symbol);
    const current = collecting.get(key);
    if (current) {
      if (current.from > from) throw new Error(`tastytrade is already fetching ${symbol} from a later time; try again shortly.`);
      const outcome = await current.done;
      if (outcome !== "complete") throw incomplete(outcome, symbol, waitMs);
      return [...current.bars.values()];
    }
    if (collecting.size >= maxCandles) {
      throw new Error(`tastytrade's Candle subscriptions are all in use (${maxCandles}); try again shortly.`);
    }
    /** @type {(outcome: Outcome) => void} */
    let finish = () => {};
    /** @type {Promise<Outcome>} */
    const done = new Promise((resolve) => (finish = resolve));
    /** @type {Collection} */
    const collection = { symbol, from, fromTimeMs: from * 1000, bars: new Map(), done, finish };
    collecting.set(key, collection);
    subscribe();
    const timer = setTimeout(() => finish("unfinished"), waitMs);
    timer.unref?.();
    try {
      const outcome = await done;
      if (outcome !== "complete") throw incomplete(outcome, symbol, waitMs);
      return [...collection.bars.values()];
    } finally {
      clearTimeout(timer);
      collecting.delete(key);
      subscribe();
    }
  }

  return {
    /**
     * @param {import("@crimsoncowlabs/el-dorado-plugin-api").MarketDataBarsRequest} request
     * @returns {Promise<Bar[]>}
     */
    async priceBars({ symbol, interval, from, to }) {
      const dx = toStreamerSymbol(symbol);
      if (dx === null || !Object.hasOwn(CANDLE_ATTRIBUTES, interval)) return [];
      if (stream.status() === "failed") throw stream.lastError() ?? new Error("tastytrade's quote stream can't connect.");
      const bars = await collect(candleSymbol(dx, interval), from);
      const end = to ?? Infinity;
      /** @type {Map<number, Bar>} */
      const byTime = new Map();
      for (const bar of bars) {
        // A 1d bar's time is the UTC midnight of its trading day, whatever time of day dxFeed stamps it with.
        const time = interval === "1d" ? Math.floor(bar.time / 86_400) * 86_400 : bar.time;
        if (time >= from && time < end) byTime.set(time, { ...bar, time });
      }
      return [...byTime.values()].sort((a, b) => a.time - b.time);
    },
    close() {
      stream.close();
    },
  };
}
