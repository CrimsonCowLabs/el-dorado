// @ts-check
// The check script's market-data mode (#35, for #4), on production, read-only:
// - two REST reads: GET /market-data/by-type?equity=SPY and GET /market-time/equities/sessions/current;
// - DXLink Candles `SPY{=5m}` without `tho` from the most recent Sunday 20:00 ET, and `SPY{=1d}`
//   beside `SPY{=1d,tho=true}`;
// - the plugin's own 1h Candle, `SPY{=1h,a=s,tho=true}`, beside `SPY{=1h,tho=true}`, from the same
//   Sunday, with a tally of the ET times their bars start at (#179): `a=s` should put them at
//   09:30, 10:30, ... 15:30, which the core's 4h bars count on;
// - DXLink `Trade` and `TradeETH` for SPY for about a minute.
// It reuses the plugin's REST client (token handling included), quote token and DXLink stream.
// Every request goes through `createMarketDataApi`'s client, whose fetch is guarded: production's
// host, GETs only besides the token call, and never an orders path (guard.js).
import { candleSymbol, canonicalCandleSymbol } from "../candles.js";
import { createDxLinkStream, EVENT_FLAGS } from "../dxlink.js";
import { fetchQuoteToken } from "../quoteToken.js";
import { createTastytradeApi } from "../tastytradeApi.js";
import { guardMarketDataFetch } from "./guard.js";
import { createSecretKeeper, errorText, exchangeLog, recordingFetch } from "./secrets.js";
import { etText, inOvernightWindow, lastSundayEvening } from "./time.js";
import { marketSession } from "@crimsoncowlabs/el-dorado-market-calendar";

const SYMBOL = "SPY";
/** How far back the daily comparison reaches before the Sunday the 5m bars start from. */
const DAILY_LOOKBACK_MS = 14 * 86_400_000;
/**
 * The Candle subscriptions, each with how long before the most recent Sunday 20:00 ET its
 * history starts: 5m bars without `tho` from then, 1d bars with and without `tho` from two
 * weeks before, and 1h bars from then, as the plugin asks for them (`a=s`) and without `a=s`.
 * `startTimes` subscriptions are recorded with a tally of the ET times their bars start at.
 */
const CANDLES = /** @type {const} */ ([
  { symbol: `${SYMBOL}{=5m}`, lookbackMs: 0, startTimes: false },
  { symbol: `${SYMBOL}{=1d}`, lookbackMs: DAILY_LOOKBACK_MS, startTimes: false },
  { symbol: `${SYMBOL}{=1d,tho=true}`, lookbackMs: DAILY_LOOKBACK_MS, startTimes: false },
  { symbol: candleSymbol(SYMBOL, "1h"), lookbackMs: 0, startTimes: true },
  { symbol: `${SYMBOL}{=1h,tho=true}`, lookbackMs: 0, startTimes: true },
]);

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
 * @typedef {{ fromTime: number; startTimes: boolean; events: import("../dxlink.js").DxEvent[]; bars: Map<number, any>; snapshot: "complete" | "snipped" | "unfinished"; done: () => void }} CandleCollection
 */

/**
 * How many bars start at each ET time of day (such as 09:30), in time-of-day order: where an
 * interval's bars are aligned, read at a glance.
 * @param {Array<{ et: string }>} bars
 */
export function startTimeTally(bars) {
  /** @type {Record<string, number>} */
  const tally = {};
  for (const { et } of bars) {
    const clock = et.slice(et.indexOf(" ") + 1);
    tally[clock] = (tally[clock] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(tally).sort(([a], [b]) => a.localeCompare(b)));
}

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
    marketSession: marketSession(instant).equity,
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
  /** @type {Map<string, CandleCollection & { symbol: string }>} by canonical Candle symbol */
  const candles = new Map();
  /** @type {Array<Promise<void>>} */
  const snapshotsDone = [];
  for (const { symbol, lookbackMs, startTimes } of CANDLES) {
    /** @type {() => void} */
    let done = () => {};
    snapshotsDone.push(new Promise((resolve) => (done = () => resolve(undefined))));
    candles.set(canonicalCandleSymbol(symbol), { symbol, fromTime: sunday - lookbackMs, startTimes, events: [], bars: new Map(), snapshot: "unfinished", done });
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
  stream.setSubscriptions("check-script", [
    ...[...candles.values()].map(({ symbol, fromTime }) => ({ type: "Candle", symbol, fromTime })),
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
  for (const { symbol, fromTime, startTimes, events, bars, snapshot } of candles.values()) {
    const sorted = [...bars.values()].sort((a, b) => a.time - b.time);
    candleResults[symbol] = {
      fromTime,
      from: { utc: new Date(fromTime).toISOString(), et: etText(new Date(fromTime)) },
      snapshot,
      ...(startTimes && { startTimes: startTimeTally(sorted) }),
      bars: sorted,
      events,
    };
  }

  const { requests, http } = exchangeLog(exchanges);
  return secrets.value({
    requests,
    marketDataByType,
    sessionsCurrent,
    candles: candleResults,
    trades,
    tradeWaitMs,
    stream: { status: streamStatus, error: streamError === undefined ? null : errorText(streamError), dxlinkSetupError: quoteTokenError ?? null, log: streamLog },
    http,
  });
}
