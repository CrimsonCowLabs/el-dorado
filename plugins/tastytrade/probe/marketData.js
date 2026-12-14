// @ts-check
// The check script's market-data mode (#35, for #4), on production, read-only:
// - two REST reads: GET /market-data/by-type?equity=SPY and GET /market-time/equities/sessions/current;
// - DXLink Candles `SPY{=5m}` without `tho` from the most recent Sunday 20:00 ET, and `SPY{=1d}`
//   beside `SPY{=1d,tho=true}`;
// - DXLink `Trade` and `TradeETH` for SPY for about a minute.
// It reuses the plugin's REST client (token handling included), quote token and DXLink stream.
// Every request goes through `createMarketDataApi`'s client, whose fetch is guarded: production's
// host, GETs only besides the token call, and never an orders path (guard.js).
import { canonicalCandleSymbol } from "../candles.js";
import { createDxLinkStream, EVENT_FLAGS } from "../dxlink.js";
import { fetchQuoteToken } from "../quoteToken.js";
import { createTastytradeApi } from "../tastytradeApi.js";
import { guardMarketDataFetch } from "./guard.js";
import { createSecretKeeper, recordingFetch } from "./secrets.js";
import { etText, inOvernightWindow, lastSundayEvening } from "./time.js";
import { marketSession } from "@crimsoncowlabs/el-dorado-market-calendar";

const SYMBOL = "SPY";
const FIVE_MINUTE = `${SYMBOL}{=5m}`;
const DAILY = `${SYMBOL}{=1d}`;
const DAILY_THO = `${SYMBOL}{=1d,tho=true}`;
/** How far back the daily comparison reaches before the Sunday the 5m bars start from. */
const DAILY_LOOKBACK_MS = 14 * 86_400_000;

/** The fields asked for per event type: more than the plugin's, and TradeETH. */
const TRADE_FIELDS = ["eventType", "eventSymbol", "time", "sequence", "exchangeCode", "price", "change", "size", "dayVolume", "dayTurnover", "tickDirection", "extendedTradingHours"];
export const PROBE_EVENT_FIELDS = /** @type {const} */ ({
  Candle: ["eventType", "eventSymbol", "eventFlags", "index", "time", "sequence", "count", "open", "high", "low", "close", "volume", "vwap"],
  Trade: TRADE_FIELDS,
  TradeETH: TRADE_FIELDS,
});

/** What the maintainer asked to see from GET /market-data/by-type (#35). */
const BY_TYPE_FIELDS = ["last", "lastExt", "lastMkt", "open", "dayHighPrice", "dayLowPrice", "volume", "summaryDate", "updatedAt", "lastTradeTime"];
/** What the maintainer asked to see of each session from GET /market-time/equities/sessions/current. */
const SESSION_FIELDS = ["start-at", "open-at", "close-at", "close-at-ext", "state"];

/** `lastExt` as tastytrade's JSON may spell it: `lastExt` or `last-ext`. @param {string} name */
const dasherized = (name) => name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
/** `start-at` as `startAt`. @param {string} name */
const camelCased = (name) => name.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

/**
 * The named fields of `item`, each found under its own, dasherized or camelCase spelling and
 * recorded under the name asked for (null when absent).
 * @param {any} item
 * @param {readonly string[]} names
 */
function pick(item, names) {
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const name of names) {
    const found = [name, dasherized(name), camelCased(name)].find((key) => item && typeof item === "object" && Object.hasOwn(item, key));
    out[name] = found === undefined ? null : item[found];
  }
  return out;
}

/** @param {unknown} err */
const errorText = (err) => (err instanceof Error ? err.message : String(err));

/**
 * The REST client market-data mode makes every request with, on production. Its fetch is the
 * guarded one, so a request it refuses is never sent; `exchanges` records the ones it sends.
 * @param {{
 *   fetch: import("../tastytradeApi.js").FetchLike;
 *   credentials: import("../tastytradeApi.js").TastytradeCredentials;
 *   secrets: import("./secrets.js").SecretKeeper;
 *   exchanges: import("./secrets.js").Exchange[];
 * }} options
 */
export function createMarketDataApi({ fetch, credentials, secrets, exchanges }) {
  return createTastytradeApi({
    environment: "production",
    credentials: () => credentials,
    fetch: guardMarketDataFetch(recordingFetch(fetch, exchanges, secrets)),
  });
}

/**
 * GET /market-data/by-type?equity=SPY: SPY's item, and the fields asked for.
 * @param {import("../tastytradeApi.js").TastytradeApi} api
 */
export async function readMarketDataByType(api) {
  try {
    const data = await api.get(`/market-data/by-type?equity=${SYMBOL}`);
    const items = Array.isArray(data?.items) ? data.items : [data];
    const item = items.find((/** @type {any} */ i) => i?.symbol === SYMBOL) ?? items[0];
    return { fields: pick(item, BY_TYPE_FIELDS) };
  } catch (err) {
    return { error: errorText(err) };
  }
}

/**
 * GET /market-time/equities/sessions/current: the session's times and state, and the next and
 * previous sessions'.
 * @param {import("../tastytradeApi.js").TastytradeApi} api
 */
export async function readCurrentSession(api) {
  try {
    const data = await api.get("/market-time/equities/sessions/current");
    return {
      fields: {
        ...pick(data, SESSION_FIELDS),
        "next-session": pickSession(data, "next-session"),
        "previous-session": pickSession(data, "previous-session"),
      },
    };
  } catch (err) {
    return { error: errorText(err) };
  }
}

/** @param {any} data @param {string} name */
function pickSession(data, name) {
  const session = data?.[name] ?? data?.[camelCased(name)];
  if (!session || typeof session !== "object") return null;
  // Only the fields the session carries: a next or previous session may have no `state`.
  return Object.fromEntries(Object.entries(pick(session, SESSION_FIELDS)).filter(([, v]) => v !== null));
}

/**
 * One Candle subscription's collection: every event as it came, the bars it leaves, and how
 * its snapshot ended.
 * @typedef {{ fromTime: number; events: import("../dxlink.js").DxEvent[]; bars: Map<number, any>; snapshot: "complete" | "snipped" | "unfinished"; done: () => void }} CandleCollection
 */

/**
 * A Candle event as a bar: its time in UTC and ET, the calendar's Market Session then, whether
 * it falls between 20:00 and 04:00 ET, and its prices and volume.
 * @param {import("../dxlink.js").DxEvent} event
 */
function toBar(event) {
  const time = /** @type {number} */ (event.time);
  const instant = new Date(time);
  return {
    time,
    utc: instant.toISOString(),
    et: etText(instant),
    session: marketSession(instant).equity,
    overnightWindow: inOvernightWindow(instant),
    open: event.open,
    high: event.high,
    low: event.low,
    close: event.close,
    volume: event.volume,
    count: event.count ?? null,
  };
}

/**
 * Runs market-data mode once. Never throws for a failed read: each part records its error.
 * @param {{
 *   fetch: import("../tastytradeApi.js").FetchLike;
 *   WebSocket: import("../dxlink.js").SocketClass;
 *   credentials: import("../tastytradeApi.js").TastytradeCredentials;
 *   secrets?: import("./secrets.js").SecretKeeper;
 *   log?: (line: string) => void;
 *   now?: () => Date;
 *   tradeWaitMs?: number;
 *   candleWaitMs?: number;
 * }} options `tradeWaitMs` is how long Trade and TradeETH are listened to (about 60s);
 *   `candleWaitMs` the longest the Candle snapshots are waited for.
 */
export async function runMarketData({
  fetch,
  WebSocket,
  credentials,
  secrets = createSecretKeeper(credentials),
  log = () => {},
  now = () => new Date(),
  tradeWaitMs = 60_000,
  candleWaitMs = 60_000,
}) {
  /** @type {import("./secrets.js").Exchange[]} */
  const exchanges = [];
  const api = createMarketDataApi({ fetch, credentials, secrets, exchanges });

  const marketDataByType = await readMarketDataByType(api);
  const sessionsCurrent = await readCurrentSession(api);

  const sunday = lastSundayEvening(now()).getTime();
  /** @type {Map<string, CandleCollection>} by canonical Candle symbol */
  const candles = new Map();
  /** @type {Array<Promise<void>>} */
  const snapshotsDone = [];
  for (const [symbol, fromTime] of [
    [FIVE_MINUTE, sunday],
    [DAILY, sunday - DAILY_LOOKBACK_MS],
    [DAILY_THO, sunday - DAILY_LOOKBACK_MS],
  ]) {
    /** @type {() => void} */
    let done = () => {};
    snapshotsDone.push(new Promise((resolve) => (done = () => resolve(undefined))));
    candles.set(canonicalCandleSymbol(/** @type {string} */ (symbol)), { fromTime: /** @type {number} */ (fromTime), events: [], bars: new Map(), snapshot: "unfinished", done });
  }
  /** @type {Record<string, import("../dxlink.js").DxEvent[]>} */
  const trades = { Trade: [], TradeETH: [] };
  /** @type {string[]} */
  const streamLog = [];

  /** @param {import("../dxlink.js").DxEvent} event */
  function onEvent(event) {
    if (event.type === "Trade" || event.type === "TradeETH") {
      trades[event.type].push({ ...event, receivedAt: now().toISOString() });
      return;
    }
    if (event.type !== "Candle") return;
    const collection = candles.get(canonicalCandleSymbol(event.symbol));
    if (!collection) return;
    collection.events.push(event);
    const flags = typeof event.eventFlags === "number" ? event.eventFlags : 0;
    if (flags & EVENT_FLAGS.SNAPSHOT_BEGIN) collection.bars.clear();
    if (typeof event.time === "number") {
      if (flags & EVENT_FLAGS.REMOVE_EVENT) collection.bars.delete(event.time);
      else collection.bars.set(event.time, toBar(event));
    }
    if (collection.snapshot === "unfinished" && flags & EVENT_FLAGS.SNAPSHOT_SNIP) {
      collection.snapshot = "snipped";
      collection.done();
    } else if (collection.snapshot === "unfinished" && flags & EVENT_FLAGS.SNAPSHOT_END) {
      collection.snapshot = "complete";
      collection.done();
    }
  }

  let quoteTokenError;
  const stream = createDxLinkStream({
    quoteToken: async () => {
      try {
        return await fetchQuoteToken(api);
      } catch (err) {
        quoteTokenError = errorText(err);
        throw err;
      }
    },
    WebSocket,
    onEvent,
    eventFields: PROBE_EVENT_FIELDS,
    log: (line) => {
      streamLog.push(line);
      log(line);
    },
  });
  stream.setSubscriptions("probe", [
    { type: "Candle", symbol: FIVE_MINUTE, fromTime: sunday },
    { type: "Candle", symbol: DAILY, fromTime: sunday - DAILY_LOOKBACK_MS },
    { type: "Candle", symbol: DAILY_THO, fromTime: sunday - DAILY_LOOKBACK_MS },
    { type: "Trade", symbol: SYMBOL },
    { type: "TradeETH", symbol: SYMBOL },
  ]);

  /** @param {number} ms */
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  await Promise.all([Promise.race([Promise.all(snapshotsDone), sleep(candleWaitMs)]), sleep(tradeWaitMs)]);
  const streamStatus = stream.status();
  const streamError = stream.lastError();
  stream.close();

  /** @type {Record<string, unknown>} */
  const candleResults = {};
  for (const [symbol, { fromTime, events, bars, snapshot }] of [
    [FIVE_MINUTE, candles.get(canonicalCandleSymbol(FIVE_MINUTE))],
    [DAILY, candles.get(canonicalCandleSymbol(DAILY))],
    [DAILY_THO, candles.get(canonicalCandleSymbol(DAILY_THO))],
  ].map(([symbol, c]) => /** @type {[string, CandleCollection]} */ ([symbol, c]))) {
    candleResults[symbol] = {
      fromTime,
      from: { utc: new Date(fromTime).toISOString(), et: etText(new Date(fromTime)) },
      snapshot,
      bars: [...bars.values()].sort((a, b) => a.time - b.time),
      events,
    };
  }

  return secrets.value({
    requests: exchanges.map(({ method, path }) => ({ method, path })),
    marketDataByType,
    sessionsCurrent,
    candles: candleResults,
    trades,
    tradeWaitMs,
    stream: { status: streamStatus, error: streamError === undefined ? null : errorText(streamError), dxlinkSetupError: quoteTokenError ?? null, log: streamLog },
    http: exchanges,
  });
}
