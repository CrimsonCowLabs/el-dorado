// @ts-check
// One DXLink session to tastytrade's quote feed (eodgooch/OpenTerminal#204, eodgooch/OpenTerminal#205), kept to exactly the
// subscriptions its consumers currently want: the quote source's Quote/Trade/Summary, the
// Price Bar source's Candles and the option chain source's Quote/Greeks/Summary, all on one FEED
// channel. The stream never decides what to subscribe to: it is told.
//
// Protocol (docs/research/tastytrade-api.md): open the `dxlink-url` from an API quote token;
// send SETUP; on AUTH_STATE UNAUTHORIZED send AUTH with the token; on AUTHORIZED open a FEED
// channel with CHANNEL_REQUEST; on CHANNEL_OPENED send FEED_SETUP (COMPACT data, the fields
// below) and FEED_SUBSCRIPTION. FEED_DATA then carries [eventType, values, ...] where values
// is the requested fields of one or more events, flat. A KEEPALIVE goes on channel 0 every 30
// seconds, since DXLink closes a session it hears nothing from for 60.
//
// The quote token lasts 24 hours: it is reused on reconnects and renewed, on a fresh session,
// before then. A dropped session reconnects with backoff while any symbol is wanted; once none
// is, the session is closed, so an idle plugin holds none of tastytrade's 5 sessions.
import { USER_AGENT } from "./tastytradeApi.js";

/** The FEED channel's number; any number but 0 (the control channel) would do. */
export const FEED_CHANNEL = 1;
/** Quote tokens last 24 hours; a fresh one is fetched, and the session reopened, after 23. */
export const QUOTE_TOKEN_RENEW_MS = 23 * 3_600_000;
const KEEPALIVE_MS = 30_000;
/** DXLink's keepalive timeout: a session silent for longer than this is taken as dead. */
const KEEPALIVE_TIMEOUT_S = 60;
const FIRST_RETRY_MS = 1_000;
const MAX_RETRY_MS = 60_000;

/** The fields asked for per event type, in the order COMPACT data carries them. */
export const EVENT_FIELDS = /** @type {const} */ ({
  Quote: ["eventType", "eventSymbol", "bidPrice", "askPrice", "bidSize", "askSize"],
  Trade: ["eventType", "eventSymbol", "price", "dayVolume", "time"],
  Summary: ["eventType", "eventSymbol", "dayOpenPrice", "dayHighPrice", "dayLowPrice", "prevDayClosePrice", "openInterest"],
  Candle: ["eventType", "eventSymbol", "eventFlags", "time", "open", "high", "low", "close", "volume"],
  Greeks: ["eventType", "eventSymbol", "volatility", "delta", "gamma", "theta", "vega"],
});
/** The event types a quote is made of. */
const QUOTE_EVENT_TYPES = /** @type {const} */ (["Quote", "Trade", "Summary"]);

/**
 * dxFeed's snapshot flags on indexed events such as Candle (`eventFlags`): a snapshot starts
 * with SNAPSHOT_BEGIN and ends with SNAPSHOT_END, or SNAPSHOT_SNIP when the history was cut
 * short; REMOVE_EVENT marks an event (a candle) that no longer exists.
 */
export const EVENT_FLAGS = /** @type {const} */ ({ TX_PENDING: 0x01, REMOVE_EVENT: 0x02, SNAPSHOT_BEGIN: 0x04, SNAPSHOT_END: 0x08, SNAPSHOT_SNIP: 0x10 });

/**
 * One DXLink subscription: an event type for a DXLink symbol, and for a Candle the start of
 * its history (`fromTime`, epoch milliseconds).
 * @typedef {{ type: string; symbol: string; fromTime?: number }} Subscription
 */

/**
 * One market event: its type, its DXLink symbol and the fields asked for (a missing or NaN
 * number is null).
 * @typedef {{ type: string; symbol: string; [field: string]: string | number | null }} DxEvent
 */

/**
 * The part of a WebSocket the stream uses: Node 22's global WebSocket in the plugin, a fake in tests.
 * @typedef {{
 *   send(data: string): void;
 *   close(): void;
 *   onopen: ((ev: any) => void) | null;
 *   onmessage: ((ev: { data: any }) => void) | null;
 *   onclose: ((ev: any) => void) | null;
 *   onerror: ((ev: any) => void) | null;
 * }} SocketLike
 * @typedef {new (url: string) => SocketLike} SocketClass
 */

/**
 * Where the stream stands: no session (`idle`), opening one or reopening a dropped one
 * (`connecting`), subscribed (`ready`), failing to get a quote token or open a socket and
 * retrying (`failed`), or stopped for good (`closed`).
 * @typedef {"idle" | "connecting" | "ready" | "failed" | "closed"} StreamPhase
 */

/** @typedef {{ value: import("./quoteToken.js").QuoteToken; fetchedAt: number }} HeldQuoteToken */

/**
 * @typedef {object} DxLinkStream
 * @property {(symbols: Iterable<string>) => void} setSymbols The DXLink symbols to stream quotes for, all of them (the "quotes" group).
 * @property {(group: string, subscriptions: Iterable<Subscription>) => void} setSubscriptions
 *   Everything one consumer (`group`) wants, all of it. The session streams the union of every
 *   group's, and closes when that is empty.
 * @property {() => StreamPhase} status
 * @property {() => unknown} lastError Why the last attempt to connect failed, if it did.
 * @property {() => boolean | null} delayed Whether the quote token the session opened with is for
 *   tastytrade's delayed feed; null before the stream has one.
 * @property {() => void} close Stops for good.
 */

/** A COMPACT value as an event field: a finite number or a string, else (NaN, missing) null. @param {unknown} v */
function finiteOrNull(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") {
    if (v === "NaN" || v === "Infinity" || v === "-Infinity") return null;
    return v;
  }
  return null;
}

/**
 * Turns one FEED_DATA payload into events, COMPACT ([type, flatValues, ...]) or FULL (objects).
 * @param {unknown} data
 * @param {Record<string, readonly string[]>} fieldsByType
 * @returns {DxEvent[]}
 */
export function parseFeedData(data, fieldsByType) {
  /** @type {DxEvent[]} */
  const events = [];
  if (!Array.isArray(data)) return events;
  /** @param {Record<string, unknown>} raw */
  const push = (raw) => {
    const { eventType, eventSymbol, ...rest } = raw;
    if (typeof eventType !== "string" || typeof eventSymbol !== "string") return;
    /** @type {DxEvent} */
    const event = { type: eventType, symbol: eventSymbol };
    for (const [k, v] of Object.entries(rest)) event[k] = finiteOrNull(v);
    events.push(event);
  };
  if (data.every((d) => d !== null && typeof d === "object" && !Array.isArray(d))) {
    for (const raw of data) push(raw);
    return events;
  }
  for (let i = 0; i + 1 < data.length; i += 2) {
    const fields = fieldsByType[data[i]];
    const values = data[i + 1];
    if (!fields || !Array.isArray(values)) continue;
    for (let j = 0; j + fields.length <= values.length; j += fields.length) {
      push(Object.fromEntries(fields.map((f, k) => [f, values[j + k]])));
    }
  }
  return events;
}

/**
 * The subscriptions that make up quotes for these DXLink symbols.
 * @param {Iterable<string>} symbols
 * @returns {Subscription[]}
 */
export function quoteSubscriptions(symbols) {
  return [...symbols].flatMap((symbol) => QUOTE_EVENT_TYPES.map((type) => ({ type, symbol })));
}

/** @param {Subscription} s */
const subscriptionKey = (s) => `${s.type}\u0000${s.symbol}\u0000${s.fromTime ?? ""}`;

/**
 * @param {{
 *   quoteToken: () => Promise<import("./quoteToken.js").QuoteToken>;
 *   WebSocket: SocketClass;
 *   onEvent: (event: DxEvent) => void;
 *   log?: (line: string) => void;
 *   now?: () => number;
 *   eventFields?: Record<string, readonly string[]>;
 * }} options `eventFields` are the fields asked for per event type, EVENT_FIELDS by default.
 * @returns {DxLinkStream}
 */
export function createDxLinkStream({ quoteToken, WebSocket, onEvent, log = () => {}, now = Date.now, eventFields = EVENT_FIELDS }) {
  /** @type {Map<string, Map<string, Subscription>>} each consumer group's subscriptions, by key */
  const groups = new Map();
  /** @type {Map<string, Subscription>} the union of every group's, by key */
  let wanted = new Map();
  /** @type {Map<string, Subscription>} what the current FEED channel is subscribed to, by key */
  const subscribed = new Map();
  /** @type {StreamPhase} */
  let phase = "idle";
  /** @type {unknown} */
  let error;
  /** @type {HeldQuoteToken | null} */
  let token = null;
  /** @type {SocketLike | null} */
  let socket = null;
  let retryMs = FIRST_RETRY_MS;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let retryTimer;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let renewTimer;
  /** @type {ReturnType<typeof setInterval> | undefined} */
  let keepaliveTimer;
  /** @type {Record<string, readonly string[]>} */
  let fieldsByType = { ...eventFields };
  /** Bumped by each connect and teardown, so a stale attempt or socket does nothing. */
  let generation = 0;

  /** @param {Record<string, unknown>} message */
  function send(message) {
    socket?.send(JSON.stringify(message));
  }

  function clearTimers() {
    clearTimeout(retryTimer);
    clearTimeout(renewTimer);
    clearInterval(keepaliveTimer);
    retryTimer = renewTimer = keepaliveTimer = undefined;
  }

  /** Closes the session without reconnecting. */
  function teardown() {
    generation++;
    clearTimers();
    const old = socket;
    socket = null;
    subscribed.clear();
    if (old) {
      old.onclose = old.onmessage = old.onerror = old.onopen = null;
      old.close();
    }
  }

  /**
   * Abandons the session and reconnects after the backoff, without waiting for the socket's
   * close handshake, which a half-open connection may never finish.
   */
  function dropSession() {
    teardown();
    phase = "connecting";
    scheduleRetry();
  }

  function scheduleRetry() {
    clearTimeout(retryTimer);
    const delay = retryMs;
    retryMs = Math.min(retryMs * 2, MAX_RETRY_MS);
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      if (phase !== "closed" && wanted.size > 0 && !socket) void connect();
    }, delay);
  }

  /** @param {boolean} reset */
  function sendSubscriptions(reset) {
    const add = [...wanted].filter(([key]) => !subscribed.has(key));
    const remove = reset ? [] : [...subscribed].filter(([key]) => !wanted.has(key));
    for (const [key, s] of add) subscribed.set(key, s);
    for (const [key] of remove) subscribed.delete(key);
    const added = add.map(([, s]) => s);
    // A removal names only the type and symbol, as DXLink's FEED_SUBSCRIPTION does.
    const removed = remove.map(([, s]) => ({ type: s.type, symbol: s.symbol }));
    if (reset) {
      send({ type: "FEED_SUBSCRIPTION", channel: FEED_CHANNEL, reset: true, add: added });
    } else if (add.length > 0 || remove.length > 0) {
      send({
        type: "FEED_SUBSCRIPTION",
        channel: FEED_CHANNEL,
        ...(remove.length > 0 ? { remove: removed } : {}),
        ...(add.length > 0 ? { add: added } : {}),
      });
    }
  }

  async function freshToken() {
    if (token && now() - token.fetchedAt < QUOTE_TOKEN_RENEW_MS) return token;
    token = { value: await quoteToken(), fetchedAt: now() };
    return token;
  }

  async function connect() {
    const attempt = ++generation;
    if (phase !== "failed") phase = "connecting";
    let current;
    try {
      current = await freshToken();
    } catch (err) {
      if (attempt !== generation) return;
      error = err;
      phase = "failed";
      log(`[tastytrade] Couldn't get a quote token: ${err instanceof Error ? err.message : String(err)}`);
      scheduleRetry();
      return;
    }
    if (attempt !== generation || wanted.size === 0) return;
    phase = "connecting";
    try {
      open(current, attempt);
    } catch (err) {
      error = err;
      phase = "failed";
      log(`[tastytrade] Couldn't open DXLink: ${err instanceof Error ? err.message : String(err)}`);
      teardown();
      scheduleRetry();
    }
  }

  /**
   * @param {HeldQuoteToken} current
   * @param {number} attempt
   */
  function open(current, attempt) {
    const ws = new WebSocket(current.value.url);
    socket = ws;
    let authSent = false;
    let lastHeard = now();
    renewTimer = setTimeout(renew, Math.max(0, current.fetchedAt + QUOTE_TOKEN_RENEW_MS - now()));

    ws.onopen = () => {
      if (attempt !== generation) return;
      lastHeard = now();
      send({
        type: "SETUP",
        channel: 0,
        version: `0.1-${USER_AGENT}`,
        keepaliveTimeout: KEEPALIVE_TIMEOUT_S,
        acceptKeepaliveTimeout: KEEPALIVE_TIMEOUT_S,
      });
      keepaliveTimer = setInterval(() => {
        if (now() - lastHeard > KEEPALIVE_TIMEOUT_S * 1000) {
          log("[tastytrade] DXLink went silent; reconnecting.");
          dropSession();
          return;
        }
        send({ type: "KEEPALIVE", channel: 0 });
      }, KEEPALIVE_MS);
    };

    ws.onmessage = (ev) => {
      if (attempt !== generation) return;
      lastHeard = now();
      let message;
      try {
        message = JSON.parse(typeof ev.data === "string" ? ev.data : String(ev.data));
      } catch {
        return;
      }
      switch (message?.type) {
        case "AUTH_STATE":
          if (message.state === "AUTHORIZED") {
            retryMs = FIRST_RETRY_MS;
            error = undefined;
            send({ type: "CHANNEL_REQUEST", channel: FEED_CHANNEL, service: "FEED", parameters: { contract: "AUTO" } });
          } else if (!authSent) {
            authSent = true;
            send({ type: "AUTH", channel: 0, token: current.value.token });
          } else {
            // DXLink refused the token: drop it, so the reconnect fetches a new one.
            error = new Error("DXLink refused the API quote token.");
            log("[tastytrade] DXLink refused the API quote token; fetching a new one.");
            token = null;
            dropSession();
          }
          break;
        case "CHANNEL_OPENED":
          if (message.channel !== FEED_CHANNEL) break;
          send({
            type: "FEED_SETUP",
            channel: FEED_CHANNEL,
            acceptAggregationPeriod: 0.1,
            acceptDataFormat: "COMPACT",
            acceptEventFields: eventFields,
          });
          phase = "ready";
          subscribed.clear();
          sendSubscriptions(true);
          break;
        case "FEED_CONFIG":
          if (message.eventFields && typeof message.eventFields === "object") {
            fieldsByType = { ...fieldsByType, ...message.eventFields };
          }
          break;
        case "FEED_DATA":
          if (message.channel === FEED_CHANNEL) for (const event of parseFeedData(message.data, fieldsByType)) onEvent(event);
          break;
        case "ERROR":
          log(`[tastytrade] DXLink error: ${message.error ?? ""} ${message.message ?? ""}`.trim());
          break;
      }
    };

    ws.onerror = () => {};
    ws.onclose = () => {
      if (attempt !== generation) return;
      clearTimers();
      socket = null;
      subscribed.clear();
      if (phase === "closed") return;
      if (wanted.size === 0) {
        phase = "idle";
        return;
      }
      phase = "connecting";
      scheduleRetry();
    };
  }

  /** The quote token is near its 24 hours: reopen the session with a new one. */
  function renew() {
    token = null;
    teardown();
    if (phase !== "closed" && wanted.size > 0) void connect();
  }

  /**
   * @param {string} group
   * @param {Iterable<Subscription>} subs
   */
  function setSubscriptions(group, subs) {
    /** @type {Map<string, Subscription>} */
    const mine = new Map([...subs].map((s) => [subscriptionKey(s), { ...s }]));
    if (mine.size > 0) groups.set(group, mine);
    else groups.delete(group);
    wanted = new Map([...groups.values()].flatMap((g) => [...g]));
    if (phase === "closed") return;
    if (wanted.size === 0) {
      if (phase !== "idle") {
        teardown();
        phase = "idle";
      }
      return;
    }
    if (phase === "ready") sendSubscriptions(false);
    else if (phase === "idle") void connect();
  }

  return {
    setSymbols: (symbols) => setSubscriptions("quotes", quoteSubscriptions(symbols)),
    setSubscriptions,
    status: () => phase,
    lastError: () => error,
    delayed: () => (token ? token.value.delayed : null),
    close() {
      phase = "closed";
      teardown();
    },
  };
}

/**
 * One consumer's part of a shared DXLink stream: its own subscriptions, and every event the
 * session delivers (a consumer ignores those it didn't ask for).
 * @typedef {object} DxLinkConsumer
 * @property {(symbols: Iterable<string>) => void} setSymbols The DXLink symbols this consumer wants quotes for.
 * @property {(subscriptions: Iterable<Subscription>) => void} setSubscriptions Everything this consumer wants, all of it.
 * @property {() => StreamPhase} status
 * @property {() => unknown} lastError
 * @property {() => boolean | null} delayed Whether the session's feed is tastytrade's delayed one; null before it has a quote token.
 * @property {() => void} close Releases this consumer's subscriptions; the others' stay.
 */

/**
 * Shares one DXLink stream between several consumers (the quote, Price Bar and option chain
 * sources), so the plugin holds one session of tastytrade's 5, not one per data kind.
 * @param {(onEvent: (event: DxEvent) => void) => DxLinkStream} create
 */
export function shareDxLinkStream(create) {
  /** @type {Set<(event: DxEvent) => void>} */
  const listeners = new Set();
  const stream = create((event) => {
    for (const listener of listeners) listener(event);
  });
  let consumers = 0;
  return {
    /**
     * @param {(event: DxEvent) => void} onEvent
     * @returns {DxLinkConsumer}
     */
    consumer(onEvent) {
      const group = `consumer-${++consumers}`;
      listeners.add(onEvent);
      /** @param {Iterable<Subscription>} subs */
      const set = (subs) => stream.setSubscriptions(group, subs);
      return {
        setSymbols: (symbols) => set(quoteSubscriptions(symbols)),
        setSubscriptions: set,
        status: () => stream.status(),
        lastError: () => stream.lastError(),
        delayed: () => stream.delayed(),
        close() {
          listeners.delete(onEvent);
          set([]);
        },
      };
    },
    close: () => stream.close(),
  };
}
