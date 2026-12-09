// Test fakes for the tastytrade plugin: a fetch that answers from recorded-style fixture
// responses, and a WebSocket that plays DXLink's side of the protocol. No test touches the
// network or needs real credentials.

/**
 * What `vi.useFakeTimers` fakes for the plugin: vitest's defaults plus `performance`, the
 * monotonic clock the REST client times its access tokens by.
 */
export const FAKE_TIMERS = ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "setImmediate", "clearImmediate", "Date", "performance"];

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
 * GET /customers/me/accounts' answer, shaped like tastytrade's (accounts-and-customers). Each
 * account's `authority` is its `authority-level`, `owner` by default; null leaves it out.
 */
export function accountsResponse(accounts) {
  return json(200, {
    data: {
      items: accounts.map((a) => ({
        account: {
          "account-number": a.number,
          nickname: a.nickname ?? "",
          "account-type-name": a.type ?? "Individual",
          "margin-or-cash": a.marginOrCash ?? "Margin",
          "is-closed": a.closed ?? false,
        },
        ...(a.authority === null ? {} : { "authority-level": a.authority ?? "owner" }),
      })),
    },
    context: "/customers/me/accounts",
  });
}

/** A paged list answer (`data.items` plus `pagination`), like GET /accounts/{n}/transactions'. */
export function pagedResponse(items, { pageOffset = 0, perPage = 250, totalPages = 1 } = {}) {
  return json(200, {
    data: { items },
    context: "/accounts/x/transactions",
    pagination: { "per-page": perPage, "page-offset": pageOffset, "total-pages": totalPages, "current-item-count": items.length },
  });
}

/**
 * One tastytrade transaction (the Transaction schema in openapi/transactions.json): a trade by
 * default, decimals as strings, as tastytrade sends them.
 */
export function transaction(over = {}) {
  return {
    id: 1001,
    "account-number": "5WT0001",
    "transaction-type": "Trade",
    "transaction-sub-type": "Buy to Open",
    action: "Buy to Open",
    symbol: "AAPL",
    "instrument-type": "Equity",
    "underlying-symbol": "AAPL",
    quantity: "10.0",
    price: "150.25",
    "executed-at": "2026-11-02T15:30:00.000+00:00",
    "transaction-date": "2026-11-02",
    "order-id": 501,
    commission: "0.0",
    "commission-effect": "None",
    "clearing-fees": "0.08",
    "clearing-fees-effect": "Debit",
    "regulatory-fees": "0.02",
    "regulatory-fees-effect": "Debit",
    "proprietary-index-option-fees": "0.0",
    "proprietary-index-option-fees-effect": "None",
    ...over,
  };
}

/** One tastytrade position (the CurrentPosition schema in openapi/balances-and-positions.json). */
export function position(over = {}) {
  return {
    "account-number": "5WT0001",
    symbol: "AAPL",
    "instrument-type": "Equity",
    "underlying-symbol": "AAPL",
    quantity: "100",
    "quantity-direction": "Long",
    "average-open-price": "150.5",
    "close-price": "160.0",
    multiplier: 1,
    "realized-today": "0.0",
    "realized-today-effect": "None",
    ...over,
  };
}

/** One tastytrade balance (the AccountBalance schema in openapi/balances-and-positions.json). */
export function balance(over = {}) {
  return {
    "account-number": "5WT0001",
    currency: "USD",
    "cash-balance": "25000.5",
    "equity-buying-power": "50001.0",
    "derivative-buying-power": "25000.5",
    "net-liquidating-value": "41000.25",
    ...over,
  };
}

/**
 * One tastytrade order (the Order schema in openapi/orders.json): a working single-leg equity
 * limit order by default, decimals as strings, as tastytrade sends them.
 */
export function order(over = {}) {
  return {
    id: "771043",
    "account-number": "5WT0001",
    "external-identifier": "coid-1",
    "order-type": "Limit",
    "time-in-force": "Day",
    price: "150.25",
    "price-effect": "Debit",
    status: "Live",
    cancellable: true,
    editable: true,
    edited: false,
    "received-at": "2026-12-01T14:59:00.000+00:00",
    "underlying-symbol": "AAPL",
    "underlying-instrument-type": "Equity",
    size: "10",
    legs: [{ "instrument-type": "Equity", symbol: "AAPL", quantity: "10", "remaining-quantity": "10", action: "Buy to Open", fills: [] }],
    ...over,
  };
}

/**
 * A PlacedOrderResponse (openapi/orders.json): what POST …/orders and …/orders/dry-run answer,
 * with the order, its buying-power effect, fee calculation and warnings.
 */
export function placedOrderResponse(over = {}) {
  return {
    order: order({ status: "Routed" }),
    "buying-power-effect": {
      "change-in-buying-power": "1502.5",
      "change-in-buying-power-effect": "Debit",
      "current-buying-power": "50001.0",
      "current-buying-power-effect": "Credit",
      "new-buying-power": "48498.5",
      "new-buying-power-effect": "Credit",
      "is-spread": false,
      impact: "1502.5",
      effect: "Debit",
    },
    "fee-calculation": {
      "regulatory-fees": "0.02",
      "regulatory-fees-effect": "Debit",
      "clearing-fees": "0.08",
      "clearing-fees-effect": "Debit",
      commission: "0.0",
      "commission-effect": "None",
      "total-fees": "0.1",
      "total-fees-effect": "Debit",
    },
    warnings: [],
    ...over,
  };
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
