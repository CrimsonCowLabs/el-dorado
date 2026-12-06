// Test fakes for the tastytrade plugin: a fetch that answers from recorded-style fixture
// responses, and a WebSocket that plays DXLink's side of the protocol. No test touches the
// network or needs real credentials.

/** A JSON answer. */
export function json(status, body) {
  return { status, text: JSON.stringify(body) };
}

/** POST /oauth/token's answer, shaped like tastytrade's (docs/authentication/oauth2). */
export function tokenResponse(accessToken, expiresIn = 900) {
  return json(200, { access_token: accessToken, token_type: "Bearer", expires_in: expiresIn });
}

/** GET /api-quote-tokens' answer, shaped like tastytrade's. */
export function quoteTokenResponse(token = "quote-token-1", { url = "wss://dxlink.test/realtime", level = "api" } = {}) {
  return json(200, { data: { token, "dxlink-url": url, level }, context: "/api-quote-tokens" });
}

/**
 * A fetch answering "<METHOD> <path>" routes (the path without its query). Each handler gets
 * the recorded call and returns `{ status, text }`. An unrouted call answers 404. Every call is
 * kept in `calls`, with its headers lower-cased and its JSON body parsed.
 */
export function fakeFetch(routes) {
  const calls = [];
  async function fetch(url, init = {}) {
    const method = init.method ?? "GET";
    const headers = Object.fromEntries(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    const call = { url: String(url), method, headers, body: init.body ? JSON.parse(init.body) : undefined };
    calls.push(call);
    const handler = routes[`${method} ${new URL(url).pathname}`];
    const answer = handler ? await handler(call) : json(404, { error: { code: "not_found", message: "Not found" } });
    return new Response(answer.text, { status: answer.status });
  }
  fetch.calls = calls;
  return fetch;
}

/**
 * A WebSocket class whose instances are kept in `sockets`. A test plays DXLink: `server(msg)`
 * delivers a message to the client, `sent` holds what the client sent (parsed), and `drop()`
 * closes it from the server's side.
 */
export function fakeWebSocketClass() {
  const sockets = [];
  class FakeWebSocket {
    static OPEN = 1;
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      this.sent = [];
      this.onopen = null;
      this.onmessage = null;
      this.onclose = null;
      this.onerror = null;
      sockets.push(this);
    }
    send(data) {
      this.sent.push(JSON.parse(data));
    }
    close() {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.onclose?.({ code: 1000, reason: "" });
    }
    /** The server accepts the connection. */
    open() {
      this.readyState = 1;
      this.onopen?.({});
    }
    server(message) {
      this.onmessage?.({ data: JSON.stringify(message) });
    }
    drop() {
      this.readyState = 3;
      this.onclose?.({ code: 1006, reason: "dropped" });
    }
    /** The messages of one type the client sent. */
    sentOf(type) {
      return this.sent.filter((m) => m.type === type);
    }
    /**
     * Plays DXLink's handshake up to an open FEED channel: SETUP, AUTH_STATE UNAUTHORIZED,
     * then after the client's AUTH, AUTHORIZED, then CHANNEL_OPENED and FEED_CONFIG.
     */
    handshake() {
      this.open();
      this.server({ type: "SETUP", channel: 0, keepaliveTimeout: 60, acceptKeepaliveTimeout: 60, version: "1.0-test" });
      this.server({ type: "AUTH_STATE", channel: 0, state: "UNAUTHORIZED" });
      this.server({ type: "AUTH_STATE", channel: 0, state: "AUTHORIZED", userId: "u" });
      const request = this.sentOf("CHANNEL_REQUEST").at(-1);
      this.server({ type: "CHANNEL_OPENED", channel: request.channel, service: "FEED", parameters: { contract: "AUTO" } });
      this.server({ type: "FEED_CONFIG", channel: request.channel, dataFormat: "COMPACT", aggregationPeriod: 0.1 });
    }
  }
  return { WebSocket: FakeWebSocket, sockets };
}
