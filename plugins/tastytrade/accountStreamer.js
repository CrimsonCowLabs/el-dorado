// @ts-check
// tastytrade's account streamer for one environment (eodgooch/OpenTerminal#206): a one-directional WebSocket that
// pushes the full object whenever an account's orders, balances or positions change. The
// Broker (broker.js) watches the accounts of its Linked Portfolios through it.
//
// Facts relied on (docs/research/tastytrade-api.md, "Account streamer"):
// - Hosts: wss://streamer.cert.tastyworks.com (sandbox), wss://streamer.tastyworks.com
//   (production).
// - Every message the client sends carries an `auth-token`, the OAuth access token as it goes
//   in the Authorization header ("Bearer <token>"). Access tokens last 15 minutes, so each
//   message takes a currently valid one, and a new token re-sends `connect` to re-authenticate.
// - Order: open, then `connect` with the account numbers, then a `heartbeat` every 2s to 1m
//   (sending one before `connect` may get "not implemented"). The server acknowledges each with
//   `{ status: "ok", action, ... }`, and `connect`'s answer lists the accounts subscribed.
// - Notifications are `{ type, data, timestamp }`, `data` the full object as the REST API
//   shows it, with its `account-number`.
// - Reconnect with backoff on any drop.

/** @typedef {import("./tastytradeApi.js").TastytradeApi} TastytradeApi */
/** @typedef {import("./tastytradeApi.js").TastytradeEnvironment} TastytradeEnvironment */
/** @typedef {import("./dxlink.js").SocketClass} SocketClass */
/** @typedef {import("./dxlink.js").SocketLike} SocketLike */

export const STREAMER_URLS = /** @type {const} */ ({
  production: "wss://streamer.tastyworks.com",
  sandbox: "wss://streamer.cert.tastyworks.com",
});

/** How often a heartbeat is sent: inside tastytrade's 2s to 1m window. */
export const HEARTBEAT_MS = 20_000;
/** A session that has heard nothing, heartbeat answers included, for this long is dropped and reopened. */
export const SILENCE_MS = 65_000;
const FIRST_RETRY_MS = 1_000;
const MAX_RETRY_MS = 60_000;

/**
 * What a watcher of one account hears: each notification about it, and `onLive` each time a
 * session has (re)subscribed it, after which notifications flow again (any missed while it was
 * down are not replayed).
 * @typedef {{ onNotification: (type: string, data: any) => void; onLive: () => void }} AccountWatcher
 */

/**
 * @typedef {object} AccountStreamer
 * @property {(accountNumber: string, watcher: AccountWatcher) => () => void} watch Subscribes an
 *   account; returns a function that stops this watcher. The session opens with the first
 *   watcher and closes with the last.
 * @property {(accountNumber: string) => boolean} isLive Whether a session has the account
 *   subscribed now, so its notifications are arriving.
 * @property {() => void} close Closes the session for good.
 */

/**
 * @param {{
 *   environment: TastytradeEnvironment;
 *   api: Pick<TastytradeApi, "accessToken">;
 *   WebSocket: SocketClass;
 *   log?: (line: string) => void;
 *   now?: () => number;
 * }} options
 * @returns {AccountStreamer}
 */
export function createAccountStreamer({ environment, api, WebSocket, log = () => {}, now = Date.now }) {
  /** @type {Map<string, Set<AccountWatcher>>} */
  const watchers = new Map();
  /** @type {SocketLike | null} */
  let socket = null;
  /** The accounts the current session's last `connect` answer subscribed. */
  let live = new Set();
  /** The token the current session last sent `connect` with. */
  let connectedWith = "";
  let requestId = 0;
  /** Bumped by every teardown, so a stale socket's late events are ignored. */
  let generation = 0;
  let retryMs = FIRST_RETRY_MS;
  let closed = false;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let retryTimer;
  /** @type {ReturnType<typeof setInterval> | undefined} */
  let heartbeatTimer;

  const label = `[tastytrade] ${environment} account streamer`;
  /** The last token failure logged, so a lasting one (no credentials set) is logged once, not every retry. */
  let lastTokenFailure = "";

  /** @param {object} message */
  function send(message) {
    try {
      socket?.send(JSON.stringify(message));
    } catch {
      // The socket is closing; its close handler reconnects.
    }
  }

  function teardown() {
    generation++;
    clearTimeout(retryTimer);
    clearInterval(heartbeatTimer);
    retryTimer = heartbeatTimer = undefined;
    live = new Set();
    connectedWith = "";
    const old = socket;
    socket = null;
    if (old) {
      old.onclose = old.onmessage = old.onerror = old.onopen = null;
      try {
        old.close();
      } catch {
        // Gone already.
      }
    }
  }

  function scheduleRetry() {
    clearTimeout(retryTimer);
    const delay = retryMs;
    retryMs = Math.min(retryMs * 2, MAX_RETRY_MS);
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      if (!closed && watchers.size > 0 && !socket) open();
    }, delay);
  }

  /** Abandons the session and reopens it after the backoff. */
  function dropSession() {
    teardown();
    if (!closed && watchers.size > 0) scheduleRetry();
  }

  /** @param {number} attempt */
  async function token(attempt) {
    try {
      const current = await api.accessToken();
      lastTokenFailure = "";
      return current;
    } catch (err) {
      if (attempt === generation) {
        const why = err instanceof Error ? err.message : String(err);
        if (why !== lastTokenFailure) log(`${label} couldn't get an access token (${why}); retrying.`);
        lastTokenFailure = why;
        dropSession();
      }
      return null;
    }
  }

  /** Subscribes the watched accounts, with a fresh token. @param {number} attempt */
  async function sendConnect(attempt) {
    const current = await token(attempt);
    if (current === null || attempt !== generation) return;
    connectedWith = current;
    send({ action: "connect", value: [...watchers.keys()], "auth-token": `Bearer ${current}`, "request-id": ++requestId });
  }

  function open() {
    const attempt = ++generation;
    let ws;
    try {
      ws = new WebSocket(STREAMER_URLS[environment]);
    } catch (err) {
      log(`${label} couldn't open (${err instanceof Error ? err.message : String(err)}); retrying.`);
      scheduleRetry();
      return;
    }
    socket = ws;
    let lastHeard = now();
    let opened = false;
    let beating = false;

    // Started with the socket, so one whose handshake hangs (never opening or closing) is
    // dropped as silent too.
    heartbeatTimer = setInterval(async () => {
      if (attempt !== generation) return;
      if (now() - lastHeard > SILENCE_MS) {
        log(`${label} went silent; reconnecting.`);
        dropSession();
        return;
      }
      if (!opened || beating) return;
      beating = true;
      try {
        const current = await token(attempt);
        if (current === null || attempt !== generation) return;
        // A new access token re-authenticates the subscription; heartbeats carry it from then on.
        if (current !== connectedWith) return void (await sendConnect(attempt));
        send({ action: "heartbeat", "auth-token": `Bearer ${current}`, "request-id": ++requestId });
      } finally {
        beating = false;
      }
    }, HEARTBEAT_MS);

    ws.onopen = () => {
      if (attempt !== generation) return;
      opened = true;
      lastHeard = now();
      void sendConnect(attempt);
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
      if (typeof message?.type === "string" && message.data && typeof message.data === "object") {
        const account = message.data["account-number"];
        for (const watcher of [...(watchers.get(account) ?? [])]) watcher.onNotification(message.type, message.data);
        return;
      }
      if (message?.action !== "connect") {
        if (message?.status === "error") log(`${label} error: ${message.message ?? message.action ?? ""}`);
        return;
      }
      if (message.status !== "ok") {
        log(`${label} refused the subscription: ${message.message ?? "no reason given"}; retrying.`);
        dropSession();
        return;
      }
      retryMs = FIRST_RETRY_MS;
      const subscribed = Array.isArray(message.value) ? message.value.map(String) : [...watchers.keys()];
      const before = live;
      live = new Set(subscribed);
      for (const account of live) {
        if (before.has(account)) continue;
        for (const watcher of [...(watchers.get(account) ?? [])]) watcher.onLive();
      }
    };

    ws.onerror = () => {};
    ws.onclose = () => {
      if (attempt !== generation) return;
      dropSession();
    };
  }

  return {
    watch(accountNumber, watcher) {
      if (closed) return () => {};
      const set = watchers.get(accountNumber) ?? new Set();
      const isNew = !watchers.has(accountNumber);
      set.add(watcher);
      watchers.set(accountNumber, set);
      if (!socket && !retryTimer) open();
      else if (isNew && socket && connectedWith) void sendConnect(generation);
      else if (live.has(accountNumber)) watcher.onLive();
      return () => {
        const current = watchers.get(accountNumber);
        if (!current?.delete(watcher) || current.size > 0) return;
        watchers.delete(accountNumber);
        live.delete(accountNumber);
        if (watchers.size === 0) {
          teardown();
          retryMs = FIRST_RETRY_MS;
        } else if (socket && connectedWith) {
          void sendConnect(generation);
        }
      };
    },
    isLive: (accountNumber) => socket !== null && live.has(accountNumber),
    close() {
      closed = true;
      teardown();
    },
  };
}
