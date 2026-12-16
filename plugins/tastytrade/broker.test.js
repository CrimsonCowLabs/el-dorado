import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTastytradePlugin } from "./server.js";
import {
  FAKE_TIMERS,
  accountsResponse,
  balance,
  fakeFetch,
  fakeWebSocketClass,
  json,
  order,
  pagedResponse,
  placedOrderResponse,
  position,
  tokenResponse,
  transaction,
} from "./testing/fakeTastytrade.js";

// The tastytrade Broker's read side (eodgooch/OpenTerminal#206), through the plugin's entry as the core loads it:
// accounts, balances, positions and fills from tastytrade's REST API in the Order Environment's
// own host, and the account streamer keeping them live. A fake fetch answers with fixture
// responses shaped like tastytrade's documented ones and a fake WebSocket plays the account
// streamer; nothing here touches tastytrade.

const SANDBOX = { sandbox_client_secret: "sb-secret", sandbox_refresh_token: "sb-refresh" };
const PRODUCTION = { production_client_secret: "prod-secret", production_refresh_token: "prod-refresh" };

/** A stand-in for the core's ServerPluginApi: Settings from a map, registrations captured. */
function fakeApi(values) {
  const registered = { settings: [], broker: undefined };
  const api = {
    pluginId: "tastytrade",
    routePrefix: "/api/plugins/tastytrade",
    registerSetting: (s) => registered.settings.push(s),
    getSetting: (key) => {
      const setting = registered.settings.find((s) => s.key === key);
      if (!setting) throw new Error(`undeclared ${key}`);
      return values[key] ?? setting.default;
    },
    registerMarketDataSource: () => {},
    registerConnectionCheck: (check) => (registered.check = check),
    registerAiTool: () => {},
    registerRouter: () => {},
    registerBroker: (broker) => (registered.broker = broker),
  };
  return { api, registered };
}

/** The plugin with `routes` answering fetch, and its registered Broker. */
function plugin(routes, values = { ...SANDBOX }) {
  const fetch = fakeFetch({ "POST /oauth/token": () => tokenResponse("access-1"), ...routes });
  const { WebSocket, sockets } = fakeWebSocketClass();
  const { api, registered } = fakeApi(values);
  createTastytradePlugin({ fetch, WebSocket, log: () => {} })(api);
  return { fetch, sockets, values, registered, broker: registered.broker };
}

/** The calls made to one path, as URLs. */
const callsTo = (fetch, path) => fetch.calls.filter((c) => new URL(c.url).pathname === path).map((c) => new URL(c.url));

beforeEach(() => vi.useFakeTimers({ now: new Date("2026-12-01T15:00:00.000Z"), toFake: FAKE_TIMERS }));
afterEach(() => vi.useRealTimers());

describe("the Order Environment", () => {
  it("is a select Plugin Setting, sandbox by default", () => {
    const { registered } = plugin({});
    const setting = registered.settings.find((s) => s.key === "order_environment");
    expect(setting).toMatchObject({ type: "select", default: "sandbox" });
    expect(setting.options.map((o) => o.value)).toEqual(["sandbox", "production"]);
  });

  it("lists the sandbox's accounts by default, from the sandbox host with the sandbox's credentials", async () => {
    const { broker, fetch } = plugin({
      "GET /customers/me/accounts": () =>
        accountsResponse([
          { number: "5WT0001", nickname: "Main", type: "Individual", marginOrCash: "Margin" },
          { number: "5WT0002", type: "Roth IRA", marginOrCash: "Cash" },
          { number: "5WT0003", closed: true },
        ]),
    });
    expect(await broker.accounts()).toEqual([
      { id: "sandbox:5WT0001", name: "Main (5WT0001)", environment: "sandbox" },
      { id: "sandbox:5WT0002", name: "Roth IRA (5WT0002)", environment: "sandbox" },
    ]);
    expect(fetch.calls.every((c) => new URL(c.url).host === "api.cert.tastyworks.com")).toBe(true);
    expect(fetch.calls[0].body.client_secret).toBe("sb-secret");
  });

  it("lists production's accounts once it is set to production", async () => {
    const { broker, fetch } = plugin(
      { "GET /customers/me/accounts": () => accountsResponse([{ number: "5WT0001", nickname: "Main" }]) },
      { ...SANDBOX, ...PRODUCTION, order_environment: "production" }
    );
    expect(await broker.accounts()).toEqual([{ id: "production:5WT0001", name: "Main (5WT0001)", environment: "production" }]);
    expect(fetch.calls.every((c) => new URL(c.url).host === "api.tastyworks.com")).toBe(true);
  });

  it("says which credentials to set when the Order Environment has none", async () => {
    const { broker } = plugin({}, { ...PRODUCTION });
    await expect(broker.accounts()).rejects.toThrow(/sandbox client secret and refresh token/);
  });

  it("on invalid_credentials (#30), stops, and tells the user in every Broker error and in the Check", async () => {
    const HINT = "These credentials may belong to the other environment";
    let valid = false;
    const { broker, fetch, registered } = plugin({
      "GET /customers/me/accounts": () =>
        valid ? accountsResponse([{ number: "5WT0001" }]) : json(401, { error: { code: "invalid_credentials", message: "Invalid credentials" } }),
      "GET /customers/me": () => json(200, { data: { id: "me" } }),
    });
    await expect(broker.accounts()).rejects.toThrow(HINT);
    const sent = fetch.calls.length;
    await expect(broker.balances("sandbox:5WT0001")).rejects.toThrow(HINT);
    await expect(broker.accounts()).rejects.toThrow(/Check is pressed in Settings › tastytrade/);
    expect(fetch.calls).toHaveLength(sent);
    // Check tries again, and shows the same reason while it holds.
    const check = await registered.check();
    expect(check.ok).toBe(false);
    expect(check.message).toContain(HINT);
    for (const secret of ["sb-secret", "sb-refresh", "access-1"]) expect(check.message).not.toContain(secret);
    valid = true;
    expect((await registered.check()).ok).toBe(true);
    expect(await broker.accounts()).toEqual([{ id: "sandbox:5WT0001", name: "Individual (5WT0001)", environment: "sandbox" }]);
  });

  it("keeps each account in the environment it was listed from, whatever the setting says now", async () => {
    const { broker, fetch, values } = plugin(
      { "GET /accounts/5WT0001/balances": () => json(200, { data: balance() }) },
      { ...SANDBOX, ...PRODUCTION }
    );
    values.order_environment = "production";
    await broker.balances("sandbox:5WT0001");
    expect(callsTo(fetch, "/accounts/5WT0001/balances")[0].host).toBe("api.cert.tastyworks.com");
  });
});

describe("balances and positions", () => {
  it("maps tastytrade's balances", async () => {
    const { broker } = plugin({ "GET /accounts/5WT0001/balances": () => json(200, { data: balance() }) });
    expect(await broker.balances("sandbox:5WT0001")).toEqual({ cash: 25000.5, buyingPower: 50001, netLiquidation: 41000.25, currency: "USD" });
  });

  it("lists positions with their marks, short ones negative, options by their underlying, and nothing it can't carry", async () => {
    const { broker, fetch } = plugin({
      "GET /accounts/5WT0001/positions": () =>
        json(200, {
          data: {
            items: [
              position({ "mark-price": "171.25", "realized-today": "12.5", "realized-today-effect": "Credit" }),
              position({
                symbol: "SPY   270115P00500000",
                "instrument-type": "Equity Option",
                "underlying-symbol": "SPY",
                quantity: "2",
                "quantity-direction": "Short",
                "average-open-price": "4.5",
                multiplier: 100,
                "mark-price": "3.1",
                "realized-today": "40.0",
                "realized-today-effect": "Debit",
              }),
              position({ symbol: "/ESZ6", "instrument-type": "Future", quantity: "1" }),
              position({ symbol: "MSFT", quantity: "0", "quantity-direction": "Zero" }),
            ],
          },
        }),
    });
    expect(await broker.positions("sandbox:5WT0001")).toEqual([
      { symbol: "AAPL", instrumentType: "EQUITY", optionType: null, strike: null, expiration: null, quantity: 100, averagePrice: 150.5, multiplier: 1, realizedPnl: 12.5, markPrice: 171.25 },
      { symbol: "SPY", instrumentType: "OPTION", optionType: "PUT", strike: 500, expiration: "2027-01-15", quantity: -2, averagePrice: 4.5, multiplier: 100, realizedPnl: -40, markPrice: 3.1 },
    ]);
    expect(callsTo(fetch, "/accounts/5WT0001/positions")[0].searchParams.get("include-marks")).toBe("true");
  });

  it("refuses an account id it never gave out", async () => {
    const { broker } = plugin({});
    await expect(broker.positions("5WT0001")).rejects.toThrow(/isn't a tastytrade account/);
  });
});

describe("fills", () => {
  it("are the account's trade transactions, with their fees and order id", async () => {
    const { broker } = plugin({
      "GET /accounts/5WT0001/transactions": () =>
        pagedResponse([
          transaction(),
          transaction({
            id: 1002,
            symbol: "SPY   270115P00500000",
            "instrument-type": "Equity Option",
            "underlying-symbol": "SPY",
            action: "Sell to Open",
            quantity: "2",
            price: "4.5",
            "order-id": 777,
            "executed-at": "2026-11-03T15:30:00.000+00:00",
            commission: "2.0",
            "commission-effect": "Debit",
            "clearing-fees": "0.2",
            "clearing-fees-effect": "Debit",
            "regulatory-fees": "0.05",
            "regulatory-fees-effect": "Credit",
          }),
          // Not fills: an assignment, a deposit, a futures trade.
          transaction({ id: 1003, "transaction-type": "Receive Deliver", "transaction-sub-type": "Assignment", action: "Buy to Close" }),
          transaction({ id: 1004, "transaction-type": "Money Movement", action: null, symbol: null }),
          transaction({ id: 1005, symbol: "/ESZ6", "instrument-type": "Future" }),
        ]),
    });
    expect(await broker.fills("sandbox:5WT0001", { since: "2026-01-01T00:00:00.000Z" })).toEqual([
      {
        id: "1001",
        orderId: "501",
        symbol: "AAPL",
        instrumentType: "EQUITY",
        optionType: null,
        strike: null,
        expiration: null,
        side: "BUY",
        quantity: 10,
        price: 150.25,
        executedAt: "2026-11-02T15:30:00.000Z",
        fees: 0.1,
      },
      {
        id: "1002",
        orderId: "777",
        symbol: "SPY",
        instrumentType: "OPTION",
        optionType: "PUT",
        strike: 500,
        expiration: "2027-01-15",
        side: "SELL",
        quantity: 2,
        price: 4.5,
        executedAt: "2026-11-03T15:30:00.000Z",
        fees: 2.15,
      },
    ]);
  });

  it("total their fees exactly, a Credit counting against them, with no rounding step", async () => {
    const { broker } = plugin({
      "GET /accounts/5WT0001/transactions": () =>
        pagedResponse([
          transaction({
            commission: "0.1",
            "commission-effect": "Debit",
            "clearing-fees": "0.2",
            "clearing-fees-effect": "Debit",
            "regulatory-fees": "0.035",
            "regulatory-fees-effect": "Credit",
            "proprietary-index-option-fees": "0.0000005",
            "proprietary-index-option-fees-effect": "Debit",
            "currency-conversion-fees": "0",
            "currency-conversion-fees-effect": "None",
          }),
        ]),
    });
    const [fill] = await broker.fills("sandbox:5WT0001", { since: "2026-01-01T00:00:00.000Z" });
    expect(fill.fees).toBe(0.2650005);
  });

  it("asks for trades oldest first in the requested range, and reads every page", async () => {
    const pages = [
      [transaction({ id: 1, "executed-at": "2025-12-02T15:00:00.000Z" })],
      [transaction({ id: 2, "executed-at": "2026-03-02T15:00:00.000Z" })],
      [transaction({ id: 3, "executed-at": "2026-11-30T15:00:00.000Z" })],
    ];
    const { broker, fetch } = plugin({
      "GET /accounts/5WT0001/transactions": (call) => {
        const page = Number(new URL(call.url).searchParams.get("page-offset"));
        return pagedResponse(pages[page], { pageOffset: page, totalPages: 3 });
      },
    });
    // What linking asks for: the last 365 days.
    const reading = broker.fills("sandbox:5WT0001", { since: "2025-12-01T15:00:00.000Z" });
    await vi.advanceTimersByTimeAsync(1_000);
    const fills = await reading;
    expect(fills.map((f) => f.id)).toEqual(["1", "2", "3"]);
    const asked = callsTo(fetch, "/accounts/5WT0001/transactions");
    expect(asked.map((u) => u.searchParams.get("page-offset"))).toEqual(["0", "1", "2"]);
    // Only the parameters tastytrade documents: Eastern dates, padded a day, and `types[]`.
    expect(asked[0].searchParams.getAll("types[]")).toEqual(["Trade"]);
    expect(Object.fromEntries(asked[0].searchParams)).toEqual({
      "types[]": "Trade",
      sort: "Asc",
      "per-page": "250",
      "page-offset": "0",
      "start-date": "2025-11-30",
    });
  });

  it("asks for no dates when the range is open at both ends", async () => {
    const { broker, fetch } = plugin({ "GET /accounts/5WT0001/transactions": () => pagedResponse([transaction()]) });
    await broker.fills("sandbox:5WT0001", {});
    const [asked] = callsTo(fetch, "/accounts/5WT0001/transactions");
    for (const key of ["start-date", "end-date", "start-at", "end-at", "type"]) expect(asked.searchParams.has(key)).toBe(false);
  });

  it.each([
    // 01:30 UTC on 1 Dec is still 30 Nov in New York (EST, UTC-5): the UTC date would be a day late.
    ["a UTC date ahead of the Eastern one", "2026-12-01T01:30:00.000Z", "2026-12-01T03:00:00.000Z", "2026-11-29", "2026-12-01"],
    // 04:30 UTC is 23:30 EST on 7 Mar, before the clocks go forward at 07:00 UTC on 8 Mar.
    ["the start of daylight saving time", "2026-03-08T04:30:00.000Z", "2026-03-08T07:30:00.000Z", "2026-03-06", "2026-03-09"],
    // 04:30 UTC on 1 Nov is 00:30 EDT, still daylight saving time until 06:00 UTC; a fixed UTC-5 would say 31 Oct.
    ["the end of daylight saving time", "2026-10-31T12:00:00.000Z", "2026-11-01T04:30:00.000Z", "2026-10-30", "2026-11-02"],
  ])("asks for the US-Eastern dates around the range, a day either side, across %s", async (_, since, until, startDate, endDate) => {
    const { broker, fetch } = plugin({ "GET /accounts/5WT0001/transactions": () => pagedResponse([]) });
    await broker.fills("sandbox:5WT0001", { since, until });
    const [asked] = callsTo(fetch, "/accounts/5WT0001/transactions");
    expect(asked.searchParams.get("start-date")).toBe(startDate);
    expect(asked.searchParams.get("end-date")).toBe(endDate);
  });

  it("imports older history: only the fills in [since, until), however tastytrade bounds its range", async () => {
    const { broker, fetch } = plugin({
      "GET /accounts/5WT0001/transactions": () =>
        pagedResponse([
          transaction({ id: 1, "executed-at": "2024-12-01T14:59:59.000Z" }),
          transaction({ id: 2, "executed-at": "2024-12-01T15:00:00.000Z" }),
          transaction({ id: 3, "executed-at": "2025-12-01T14:59:59.000Z" }),
          transaction({ id: 4, "executed-at": "2025-12-01T15:00:00.000Z" }),
        ]),
    });
    const fills = await broker.fills("sandbox:5WT0001", { since: "2024-12-01T15:00:00.000Z", until: "2025-12-01T15:00:00.000Z" });
    // The padded dates bring in fills on either side of the range; only those inside it are kept.
    expect(fills.map((f) => f.id)).toEqual(["2", "3"]);
    const [asked] = callsTo(fetch, "/accounts/5WT0001/transactions");
    expect(asked.searchParams.get("start-date")).toBe("2024-11-30");
    expect(asked.searchParams.get("end-date")).toBe("2025-12-02");
  });

  /** `count` trades from id `first`, a second apart, inside the fake clock's last day. */
  const trades = (count, first = 1) =>
    Array.from({ length: count }, (_, i) => transaction({ id: first + i, "executed-at": new Date(Date.parse("2026-11-30T15:00:00.000Z") + (first + i) * 1000).toISOString() }));
  /** A page with no pagination block. */
  const unpaged = (items) => json(200, { data: { items } });
  /** The fills of an open range, timers run along so the pauses between pages pass. */
  async function allFills(broker) {
    const reading = broker.fills("sandbox:5WT0001", {});
    await vi.advanceTimersByTimeAsync(10_000);
    return reading;
  }

  it("pauses between one page of transactions and the next", async () => {
    const { broker, fetch } = plugin({
      "GET /accounts/5WT0001/transactions": (call) => {
        const page = Number(new URL(call.url).searchParams.get("page-offset"));
        return pagedResponse(trades(1, page + 1), { pageOffset: page, totalPages: 2 });
      },
    });
    const reading = broker.fills("sandbox:5WT0001", {});
    await vi.advanceTimersByTimeAsync(0);
    expect(callsTo(fetch, "/accounts/5WT0001/transactions")).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(callsTo(fetch, "/accounts/5WT0001/transactions")).toHaveLength(2);
    expect((await reading).map((f) => f.id)).toEqual(["1", "2"]);
  });

  it("stops when the answer's page-offset + 1 reaches total-pages, even after a full page", async () => {
    const { broker, fetch } = plugin({
      // tastytrade says which page it answered: the last of two, though page 0 was asked for.
      "GET /accounts/5WT0001/transactions": () => pagedResponse(trades(250), { pageOffset: 1, totalPages: 2 }),
    });
    expect(await allFills(broker)).toHaveLength(250);
    expect(callsTo(fetch, "/accounts/5WT0001/transactions")).toHaveLength(1);
  });

  it("without a pagination block, reads on after a full page and stops at a short one", async () => {
    const { broker, fetch } = plugin({
      "GET /accounts/5WT0001/transactions": (call) =>
        new URL(call.url).searchParams.get("page-offset") === "0" ? unpaged(trades(250)) : unpaged(trades(3, 251)),
    });
    expect(await allFills(broker)).toHaveLength(253);
    expect(callsTo(fetch, "/accounts/5WT0001/transactions").map((u) => u.searchParams.get("page-offset"))).toEqual(["0", "1"]);
  });

  it("without a pagination block, stops at an empty page", async () => {
    const { broker, fetch } = plugin({
      "GET /accounts/5WT0001/transactions": (call) => (new URL(call.url).searchParams.get("page-offset") === "0" ? unpaged(trades(250)) : unpaged([])),
    });
    expect(await allFills(broker)).toHaveLength(250);
    expect(callsTo(fetch, "/accounts/5WT0001/transactions")).toHaveLength(2);
  });

  it("refuses a range bound that isn't a date-time", async () => {
    const { broker, fetch } = plugin({});
    await expect(broker.fills("sandbox:5WT0001", { since: "last year" })).rejects.toThrow(/isn't a date-time/);
    expect(callsTo(fetch, "/accounts/5WT0001/transactions")).toHaveLength(0);
  });

  it("fails rather than answering part of the range when a page fails", async () => {
    const { broker } = plugin({
      "GET /accounts/5WT0001/transactions": (call) =>
        new URL(call.url).searchParams.get("page-offset") === "0"
          ? pagedResponse([transaction()], { totalPages: 2 })
          : json(500, { error: { code: "internal", message: "boom" } }),
    });
    const settled = expect(broker.fills("sandbox:5WT0001", {})).rejects.toThrow(/HTTP 500/);
    // The failing page is read again after each backoff (#21) before the read gives up.
    // Four waits of at most 1.25s, 2.5s, 5s and 10s.
    await vi.advanceTimersByTimeAsync(20_000);
    await settled;
  });
});

describe("the account streamer", () => {
  /** The plugin with a sandbox account whose REST reads answer `state`, and a token minted afresh each time. */
  function streamed() {
    const state = {
      positions: [position()],
      balance: balance(),
      transactions: [],
      minted: 0,
    };
    const env = plugin({
      "POST /oauth/token": () => tokenResponse(`access-${++state.minted}`),
      "GET /accounts/5WT0001/positions": () => json(200, { data: { items: state.positions } }),
      "GET /accounts/5WT0001/balances": () => json(200, { data: state.balance }),
      "GET /accounts/5WT0001/transactions": () => pagedResponse(state.transactions),
    });
    const fills = [];
    const stop = env.broker.subscribeFills("sandbox:5WT0001", (fill) => fills.push(fill));
    return { ...env, state, fills, stop };
  }

  /** The server's side: accept the socket, acknowledge its connect and (unless told not to) answer its heartbeats. */
  async function accept(ws, { answerHeartbeats = true } = {}) {
    if (answerHeartbeats) {
      const send = ws.send.bind(ws);
      ws.send = (data) => {
        send(data);
        const message = JSON.parse(data);
        if (message.action === "heartbeat") ws.server({ status: "ok", action: "heartbeat", "request-id": message["request-id"] });
      };
    }
    ws.open();
    await vi.advanceTimersByTimeAsync(0);
    const connect = ws.sentOf(undefined).filter((m) => m.action === "connect").at(-1);
    ws.server({ status: "ok", action: "connect", "web-socket-session-id": "s1", value: connect.value, "request-id": connect["request-id"] });
    return connect;
  }

  const sentActions = (ws) => ws.sent.map((m) => m.action);
  const restCalls = (fetch, path) => callsTo(fetch, path).length;

  it("subscribes the account on the sandbox's streamer with a current access token, then heartbeats", async () => {
    const { sockets } = streamed();
    expect(sockets).toHaveLength(1);
    expect(sockets[0].url).toBe("wss://streamer.cert.tastyworks.com");
    const connect = await accept(sockets[0]);
    expect(connect).toMatchObject({ action: "connect", value: ["5WT0001"], "auth-token": "Bearer access-1" });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(sockets[0].sent.at(-1)).toMatchObject({ action: "heartbeat", "auth-token": "Bearer access-1" });
  });

  it("hands on each new fill once, read from the transactions after a fill notification", async () => {
    const { sockets, state, fills } = streamed();
    const ws = sockets[0];
    await accept(ws);
    await vi.advanceTimersByTimeAsync(30_000);
    fills.length = 0;

    state.transactions = [transaction({ id: 9001, "executed-at": "2026-12-01T15:00:40.000Z" })];
    ws.server({
      type: "Order",
      data: { id: 501, "account-number": "5WT0001", status: "Filled", legs: [{ symbol: "AAPL", fills: [{ "fill-id": "x" }] }] },
      timestamp: 1,
    });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(fills.map((f) => f.id)).toEqual(["9001"]);
    // The later check finds the same transaction, and hands on nothing new.
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fills.map((f) => f.id)).toEqual(["9001"]);
  });

  it("keeps positions and balances live between reads, re-reading marks and balances every minute", async () => {
    const { sockets, broker, fetch, state } = streamed();
    const ws = sockets[0];
    await accept(ws);
    state.positions = [position({ "mark-price": "170" })];
    expect((await broker.positions("sandbox:5WT0001"))[0]).toMatchObject({ quantity: 100, markPrice: 170 });
    expect((await broker.balances("sandbox:5WT0001")).cash).toBe(25000.5);

    // A trade: the stream sends the whole position and balance, without a mark.
    ws.server({ type: "CurrentPosition", data: position({ quantity: "150", "average-open-price": "155" }), timestamp: 2 });
    ws.server({ type: "CurrentPosition", data: position({ symbol: "MSFT", "underlying-symbol": "MSFT", quantity: "5" }), timestamp: 2 });
    ws.server({ type: "AccountBalance", data: balance({ "cash-balance": "17000" }), timestamp: 2 });
    expect(await broker.positions("sandbox:5WT0001")).toMatchObject([
      { symbol: "AAPL", quantity: 150, averagePrice: 155, markPrice: 170 },
      { symbol: "MSFT", quantity: 5, markPrice: null },
    ]);
    expect((await broker.balances("sandbox:5WT0001")).cash).toBe(17000);
    expect(restCalls(fetch, "/accounts/5WT0001/positions")).toBe(1);
    expect(restCalls(fetch, "/accounts/5WT0001/balances")).toBe(1);

    // A position closed out goes.
    ws.server({ type: "CurrentPosition", data: position({ symbol: "MSFT", quantity: "0", "quantity-direction": "Zero" }), timestamp: 3 });
    expect((await broker.positions("sandbox:5WT0001")).map((p) => p.symbol)).toEqual(["AAPL"]);

    await vi.advanceTimersByTimeAsync(60_000);
    await broker.positions("sandbox:5WT0001");
    await broker.balances("sandbox:5WT0001");
    expect(restCalls(fetch, "/accounts/5WT0001/positions")).toBe(2);
    expect(restCalls(fetch, "/accounts/5WT0001/balances")).toBe(2);
  });

  it("reads from REST while the stream isn't subscribed", async () => {
    const { broker, fetch } = streamed();
    await broker.positions("sandbox:5WT0001");
    await broker.positions("sandbox:5WT0001");
    expect(restCalls(fetch, "/accounts/5WT0001/positions")).toBe(2);
  });

  it("re-authenticates with the new access token once the old one is 10 minutes old", async () => {
    const { sockets } = streamed();
    const ws = sockets[0];
    await accept(ws);
    // Heartbeats until then carry the first token.
    await vi.advanceTimersByTimeAsync(9 * 60_000 + 40_000);
    expect(ws.sent.filter((m) => m.action === "connect").at(-1)["auth-token"]).toBe("Bearer access-1");
    expect(ws.sent.at(-1)).toMatchObject({ action: "heartbeat", "auth-token": "Bearer access-1" });
    // The first heartbeat at 10 minutes mints a new one, and re-sends connect with it.
    await vi.advanceTimersByTimeAsync(20_000);
    const lastConnect = ws.sent.filter((m) => m.action === "connect").at(-1);
    expect(lastConnect).toMatchObject({ value: ["5WT0001"], "auth-token": "Bearer access-2" });
    ws.server({ status: "ok", action: "connect", value: ["5WT0001"], "request-id": lastConnect["request-id"] });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(ws.sent.at(-1)).toMatchObject({ action: "heartbeat", "auth-token": "Bearer access-2" });
  });

  it("reconnects after a drop, reads positions afresh and looks for fills missed meanwhile", async () => {
    const { sockets, broker, fetch, state, fills } = streamed();
    await accept(sockets[0]);
    await broker.positions("sandbox:5WT0001");
    sockets[0].drop();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sockets).toHaveLength(2);
    state.transactions = [transaction({ id: 9100, "executed-at": "2026-12-01T15:00:10.000Z" })];
    await accept(sockets[1]);
    await broker.positions("sandbox:5WT0001");
    expect(restCalls(fetch, "/accounts/5WT0001/positions")).toBe(2);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(fills.map((f) => f.id)).toContain("9100");
  });

  it("drops a session that has gone silent and opens a new one", async () => {
    const { sockets } = streamed();
    await accept(sockets[0], { answerHeartbeats: false });
    // Heartbeats unanswered: nothing heard for over 65 seconds.
    await vi.advanceTimersByTimeAsync(80_000);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sockets.length).toBeGreaterThanOrEqual(2);
    expect(sentActions(sockets[0])).toContain("heartbeat");
  });

  it("gives up on a socket whose handshake never finishes, and opens a new one", async () => {
    const { sockets } = streamed();
    // The server never accepts the first socket, nor closes it.
    await vi.advanceTimersByTimeAsync(80_000);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sockets.length).toBeGreaterThanOrEqual(2);
    expect(sockets[0].readyState).toBe(3);
  });

  it("closes the stream when the last subscriber stops", async () => {
    const { sockets, stop } = streamed();
    await accept(sockets[0]);
    stop();
    expect(sockets[0].readyState).toBe(3);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(sockets).toHaveLength(1);
  });
});

// Orders (#1): previewed with tastytrade's dry-run, placed, replaced and cancelled over its
// order API at an explicit Accept-Version, each order carrying its Client Order ID as its
// external-identifier, which is looked up before every send.

const ACCOUNT = "sandbox:5WT0001";
const ORDERS = "/accounts/5WT0001/orders";

/** A single-leg equity order as the core sends it. */
const equityOrder = (over = {}) => ({
  clientOrderId: "coid-1",
  legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "BUY", quantity: 10 }],
  type: "limit",
  timeInForce: "day",
  limitPrice: 150.25,
  ...over,
});

/** An option Leg as the core sends it. */
const optionLeg = (over = {}) => ({
  instrumentType: "OPTION",
  symbol: "SPY",
  optionType: "PUT",
  strike: 500,
  expiration: "2027-01-15",
  side: "SELL",
  quantity: 1,
  ...over,
});

/** The calls made with `method` to `path`. */
const sent = (fetch, method, path) => fetch.calls.filter((c) => c.method === method && new URL(c.url).pathname === path);
/** The JSON body of the last call made with `method` to `path`. */
const sentBody = (fetch, method, path) => sent(fetch, method, path).at(-1)?.body;

const LIVE = `${ORDERS}/live`;
/** Routes for the lookup by Client Order ID that find nothing. */
const noOrders = () => ({
  [`GET ${LIVE}`]: () => pagedResponse([], { totalPages: 0 }),
  [`GET ${ORDERS}`]: () => pagedResponse([], { totalPages: 0 }),
});
/** Routes answering the account's positions with `items` (none by default) and no earlier order. */
const accountRoutes = (items = []) => ({
  "GET /accounts/5WT0001/positions": () => json(200, { data: { items } }),
  ...noOrders(),
});

describe("orders: limits", () => {
  it("declares tastytrade's limits: 4 option Legs, equities and equity options, no crypto or futures", () => {
    const { broker } = plugin({});
    expect(broker.limits).toEqual({
      maxLegs: 4,
      instrumentTypes: ["EQUITY", "OPTION"],
      orderTypes: ["market", "limit", "stop", "stop_limit"],
      timeInForce: ["day", "gtc"],
    });
  });
});

describe("orders: working orders", () => {
  it("lists today's working orders from …/orders/live, every page, mapped, at the order API's version", async () => {
    const pages = [
      [
        order(),
        order({
          id: "771050",
          "external-identifier": "coid-2",
          "price-effect": "Credit",
          price: "1.51",
          status: "Received",
          "time-in-force": "GTC",
          legs: [
            { "instrument-type": "Equity Option", symbol: "SPY   270115P00500000", quantity: "1", action: "Sell to Open", fills: [] },
            { "instrument-type": "Equity Option", symbol: "SPY   270115P00490000", quantity: "1", action: "Buy to Open", fills: [] },
          ],
        }),
      ],
      [
        order({ id: "771060", status: "Filled" }),
        order({
          id: "771061",
          "external-identifier": undefined,
          "order-type": "Stop",
          price: undefined,
          "price-effect": undefined,
          "stop-trigger": "140.0",
          legs: [
            {
              "instrument-type": "Equity",
              symbol: "AAPL",
              quantity: "10",
              "remaining-quantity": "4",
              action: "Sell to Close",
              fills: [{ "fill-id": "f1", quantity: "6", "fill-price": "141.0" }],
            },
          ],
        }),
        order({ id: "771062", legs: [{ "instrument-type": "Future", symbol: "/ESZ6", quantity: "1", action: "Buy", fills: [] }] }),
        order({ id: "771063", status: "Cancel Requested" }),
      ],
    ];
    const { broker, fetch } = plugin({
      [`GET ${ORDERS}/live`]: (call) => {
        const page = Number(new URL(call.url).searchParams.get("page-offset"));
        return pagedResponse(pages[page], { pageOffset: page, perPage: 200, totalPages: 2 });
      },
    });
    expect(await broker.orders(ACCOUNT)).toEqual([
      {
        id: "771043",
        clientOrderId: "coid-1",
        status: "open",
        legs: [{ instrumentType: "EQUITY", symbol: "AAPL", optionType: null, strike: null, expiration: null, side: "BUY", quantity: 10, positionEffect: "open" }],
        type: "limit",
        timeInForce: "day",
        limitPrice: 150.25,
        stopPrice: null,
        priceEffect: "debit",
        submittedAt: "2026-12-01T14:59:00.000Z",
        rejectReason: null,
      },
      expect.objectContaining({
        id: "771050",
        clientOrderId: "coid-2",
        status: "pending",
        timeInForce: "gtc",
        limitPrice: 1.51,
        priceEffect: "credit",
        legs: [
          { instrumentType: "OPTION", symbol: "SPY", optionType: "PUT", strike: 500, expiration: "2027-01-15", side: "SELL", quantity: 1, positionEffect: "open" },
          { instrumentType: "OPTION", symbol: "SPY", optionType: "PUT", strike: 490, expiration: "2027-01-15", side: "BUY", quantity: 1, positionEffect: "open" },
        ],
      }),
      expect.objectContaining({ id: "771061", clientOrderId: "", status: "partially_filled", type: "stop", stopPrice: 140, limitPrice: null, priceEffect: null }),
      // A cancel tastytrade hasn't confirmed yet: still working, but on its way out.
      expect.objectContaining({ id: "771063", status: "pending" }),
    ]);
    const calls = sent(fetch, "GET", `${ORDERS}/live`);
    expect(calls.map((c) => new URL(c.url).searchParams.get("page-offset"))).toEqual(["0", "1"]);
    expect(calls.every((c) => c.headers["accept-version"] === "20261012")).toBe(true);
    expect(new URL(calls[0].url).host).toBe("api.cert.tastyworks.com");
  });

  // An extended-hours time-in-force placed in tastytrade's own platform, read with its natural
  // meaning, unverified (#36; #6 confirms or corrects it).
  it.each([
    ["Ext", "day", ["early", "core", "late"]],
    ["GTC Ext", "gtc", ["early", "core", "late"]],
    ["Ext Overnight", "day", ["overnight", "early", "core", "late"]],
    ["GTC Ext Overnight", "gtc", ["overnight", "early", "core", "late"]],
  ])("reads a working %s order as %s in its likely sessions", async (tif, timeInForce, sessions) => {
    const { broker } = plugin({ [`GET ${ORDERS}/live`]: () => pagedResponse([order({ "time-in-force": tif })]) });
    const [read] = await broker.orders(ACCOUNT);
    expect(read).toMatchObject({ id: "771043", timeInForce, sessions });
  });

  it.each([
    ["Day", "day"],
    ["GTC", "gtc"],
  ])("reads a working %s order as %s with no sessions, so core only", async (tif, timeInForce) => {
    const { broker } = plugin({ [`GET ${ORDERS}/live`]: () => pagedResponse([order({ "time-in-force": tif })]) });
    const [read] = await broker.orders(ACCOUNT);
    expect(read.timeInForce).toBe(timeInForce);
    expect(read).not.toHaveProperty("sessions");
  });
});

describe("orders: the Order Preview", () => {
  it("dry-runs the order and answers its buying-power effect, fees and warnings", async () => {
    const { broker, fetch } = plugin({
      ...accountRoutes(),
      [`POST ${ORDERS}/dry-run`]: () => json(201, { data: placedOrderResponse({ warnings: [{ code: "market_closed", message: "The market is closed." }] }) }),
    });
    expect(await broker.previewOrder(ACCOUNT, equityOrder())).toEqual({ buyingPowerEffect: -1502.5, fees: 0.1, warnings: ["The market is closed."] });
    expect(sentBody(fetch, "POST", `${ORDERS}/dry-run`)).toEqual({
      "order-type": "Limit",
      "time-in-force": "Day",
      price: "150.25",
      "price-effect": "Debit",
      "external-identifier": "coid-1",
      legs: [{ "instrument-type": "Equity", symbol: "AAPL", quantity: 10, action: "Buy to Open" }],
    });
    expect(sent(fetch, "POST", `${ORDERS}/dry-run`)[0].headers["accept-version"]).toBe("20261012");
  });

  it("closes a position the account holds on the other side, and opens otherwise", async () => {
    const { broker, fetch } = plugin({
      ...accountRoutes([position({ quantity: "100", "quantity-direction": "Long" })]),
      [`POST ${ORDERS}/dry-run`]: () => json(201, { data: placedOrderResponse() }),
    });
    const action = () => sentBody(fetch, "POST", `${ORDERS}/dry-run`).legs[0].action;
    await broker.previewOrder(ACCOUNT, equityOrder({ legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "SELL", quantity: 10 }] }));
    expect(sentBody(fetch, "POST", `${ORDERS}/dry-run`)["price-effect"]).toBe("Credit");
    expect(action()).toBe("Sell to Close");
    await broker.previewOrder(ACCOUNT, equityOrder({ legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "BUY", quantity: 10 }] }));
    expect(action()).toBe("Buy to Open");
    // More than it holds would cross zero, which a close can't: tastytrade says so on the dry-run.
    await broker.previewOrder(ACCOUNT, equityOrder({ legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "SELL", quantity: 200 }] }));
    expect(action()).toBe("Sell to Open");
  });

  it("sends a multi-leg option order with OCC symbols at its net price, using each Leg's positionEffect when given", async () => {
    const { broker, fetch } = plugin({
      ...accountRoutes(),
      [`POST ${ORDERS}/dry-run`]: () =>
        json(201, {
          data: placedOrderResponse({
            "buying-power-effect": { "change-in-buying-power": "850", "change-in-buying-power-effect": "Debit" },
            "fee-calculation": { "total-fees": "2.4", "total-fees-effect": "Debit" },
          }),
        }),
    });
    const preview = await broker.previewOrder(
      ACCOUNT,
      equityOrder({
        legs: [
          optionLeg({ positionEffect: "open" }),
          optionLeg({ strike: 490, side: "BUY", positionEffect: "open" }),
          optionLeg({ symbol: "QQQ", optionType: "CALL", strike: 512.5, side: "BUY", positionEffect: "close" }),
        ],
        limitPrice: 1.51,
        priceEffect: "credit",
      })
    );
    expect(preview).toEqual({ buyingPowerEffect: -850, fees: 2.4, warnings: [] });
    expect(sentBody(fetch, "POST", `${ORDERS}/dry-run`)).toMatchObject({
      price: "1.51",
      "price-effect": "Credit",
      legs: [
        { "instrument-type": "Equity Option", symbol: "SPY   270115P00500000", quantity: 1, action: "Sell to Open" },
        { "instrument-type": "Equity Option", symbol: "SPY   270115P00490000", quantity: 1, action: "Buy to Open" },
        { "instrument-type": "Equity Option", symbol: "QQQ   270115C00512500", quantity: 1, action: "Buy to Close" },
      ],
    });
    // Every Leg said whether it opens or closes: no need to read the positions.
    expect(callsTo(fetch, "/accounts/5WT0001/positions")).toHaveLength(0);
  });

  it("sends a stop-limit order's trigger, and a market order without a price", async () => {
    const { broker, fetch } = plugin({ ...accountRoutes(), [`POST ${ORDERS}/dry-run`]: () => json(201, { data: placedOrderResponse() }) });
    await broker.previewOrder(ACCOUNT, equityOrder({ type: "stop_limit", limitPrice: 149, stopPrice: 150, timeInForce: "gtc" }));
    expect(sentBody(fetch, "POST", `${ORDERS}/dry-run`)).toMatchObject({
      "order-type": "Stop Limit",
      "time-in-force": "GTC",
      price: "149",
      "price-effect": "Debit",
      "stop-trigger": "150",
    });
    await broker.previewOrder(ACCOUNT, equityOrder({ type: "market", limitPrice: null }));
    const market = sentBody(fetch, "POST", `${ORDERS}/dry-run`);
    expect(market["order-type"]).toBe("Market");
    expect(market).not.toHaveProperty("price");
    expect(market).not.toHaveProperty("price-effect");
  });

  it("sends its prices as the exact decimal strings they read as", async () => {
    const { broker, fetch } = plugin({ ...accountRoutes(), [`POST ${ORDERS}/dry-run`]: () => json(201, { data: placedOrderResponse() }) });
    await broker.previewOrder(ACCOUNT, equityOrder({ type: "stop_limit", limitPrice: 0.85, stopPrice: 0.1 + 0.2 }));
    expect(sentBody(fetch, "POST", `${ORDERS}/dry-run`)).toMatchObject({ price: "0.85", "stop-trigger": "0.3" });
    await broker.previewOrder(ACCOUNT, equityOrder({ limitPrice: 1e-7 * 15 + 2 }));
    expect(sentBody(fetch, "POST", `${ORDERS}/dry-run`).price).toBe("2.000002");
  });

  it("refuses, without calling tastytrade, an order tastytrade documents it won't take", async () => {
    const { broker, fetch } = plugin({});
    await expect(broker.previewOrder(ACCOUNT, equityOrder({ type: "market", timeInForce: "gtc", limitPrice: null }))).rejects.toThrow(/market order.*day/i);
    await expect(broker.previewOrder(ACCOUNT, equityOrder({ legs: [optionLeg(), optionLeg()], priceEffect: "credit" }))).rejects.toThrow(/same option/i);
    await expect(
      broker.previewOrder(ACCOUNT, equityOrder({ legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "BUY", quantity: 1.5 }] }))
    ).rejects.toThrow(/whole number/i);
    expect(fetch.calls.filter((c) => c.url.includes("/orders"))).toHaveLength(0);
  });

  it("passes on tastytrade's reasons when the dry-run fails", async () => {
    const { broker } = plugin({
      ...accountRoutes(),
      [`POST ${ORDERS}/dry-run`]: () =>
        json(422, {
          error: {
            code: "preflight_check_failure",
            message: "One or more preflight checks failed",
            errors: [{ code: "insufficient_buying_power", message: "Insufficient buying power." }],
          },
        }),
    });
    await expect(broker.previewOrder(ACCOUNT, equityOrder())).rejects.toThrow(
      "tastytrade refused it (HTTP 422, preflight_check_failure): One or more preflight checks failed: Insufficient buying power."
    );
  });
});

describe("orders: placing", () => {
  it("looks for the Client Order ID first, then sends the order with it as its external-identifier", async () => {
    const { broker, fetch } = plugin({
      ...accountRoutes(),
      [`POST ${ORDERS}`]: () => json(201, { data: placedOrderResponse() }),
    });
    expect(await broker.placeOrder(ACCOUNT, equityOrder())).toMatchObject({ id: "771043", clientOrderId: "coid-1", status: "pending", type: "limit" });
    const [live] = sent(fetch, "GET", LIVE);
    const [search] = sent(fetch, "GET", ORDERS);
    // Today's orders first, then the order list from the Eastern day before the order could
    // first have been sent (the fake clock is 10:00 in New York on 1 December).
    expect(Object.fromEntries(new URL(search.url).searchParams)).toEqual({ "start-date": "2026-11-30", "per-page": "200", "page-offset": "0" });
    expect(live.headers["accept-version"]).toBe("20261012");
    expect(search.headers["accept-version"]).toBe("20261012");
    const [post] = sent(fetch, "POST", ORDERS);
    expect(post.headers["accept-version"]).toBe("20261012");
    expect(post.body).toMatchObject({ "external-identifier": "coid-1", "order-type": "Limit", legs: [{ action: "Buy to Open" }] });
    expect(fetch.calls.indexOf(live)).toBeLessThan(fetch.calls.indexOf(search));
    expect(fetch.calls.indexOf(search)).toBeLessThan(fetch.calls.indexOf(post));
  });

  it("searches from the Eastern day before the earliest first send, just after Eastern midnight", async () => {
    // 00:30 in New York on 2 December: a first send up to the core's resend window ago may have
    // been on 1 December, so the search starts on 30 November.
    vi.setSystemTime(new Date("2026-12-02T05:30:00.000Z"));
    const { broker, fetch } = plugin({ ...accountRoutes(), [`POST ${ORDERS}`]: () => json(201, { data: placedOrderResponse() }) });
    await broker.placeOrder(ACCOUNT, equityOrder());
    expect(new URL(sent(fetch, "GET", ORDERS)[0].url).searchParams.get("start-date")).toBe("2026-11-30");
  });

  it("answers the order found among today's orders, without searching further or sending", async () => {
    const { broker, fetch } = plugin({
      "GET /accounts/5WT0001/positions": () => json(200, { data: { items: [] } }),
      [`GET ${LIVE}`]: () => pagedResponse([order({ id: "9", "external-identifier": "someone-else" }), order({ id: "771043", "external-identifier": "coid-1" })]),
    });
    expect(await broker.placeOrder(ACCOUNT, equityOrder())).toMatchObject({ id: "771043", clientOrderId: "coid-1" });
    expect(sent(fetch, "GET", ORDERS)).toHaveLength(0);
    expect(sent(fetch, "POST", ORDERS)).toHaveLength(0);
  });

  it("answers the order already placed under the Client Order ID, sending nothing, when a send is retried", async () => {
    const { broker, fetch } = plugin({
      "GET /accounts/5WT0001/positions": () => json(200, { data: { items: [] } }),
      [`GET ${LIVE}`]: () => pagedResponse([order({ id: "8", "external-identifier": "someone-else" })]),
      [`GET ${ORDERS}`]: (call) => {
        const page = Number(new URL(call.url).searchParams.get("page-offset"));
        const items = page === 0 ? [order({ id: "9", "external-identifier": "someone-else" })] : [order({ id: "771043", "external-identifier": "coid-1" })];
        return pagedResponse(items, { pageOffset: page, perPage: 200, totalPages: 2 });
      },
    });
    expect(await broker.placeOrder(ACCOUNT, equityOrder())).toMatchObject({ id: "771043", clientOrderId: "coid-1", status: "open" });
    expect(sent(fetch, "POST", ORDERS)).toHaveLength(0);
  });

  it("sends once when the core resends while the first send is still under way", async () => {
    let answer;
    const { broker, fetch } = plugin({
      ...accountRoutes(),
      [`POST ${ORDERS}`]: () => new Promise((resolve) => (answer = () => resolve(json(201, { data: placedOrderResponse() })))),
    });
    const first = broker.placeOrder(ACCOUNT, equityOrder());
    await vi.advanceTimersByTimeAsync(0);
    const retry = broker.placeOrder(ACCOUNT, equityOrder());
    await vi.advanceTimersByTimeAsync(0);
    answer();
    expect(await first).toMatchObject({ id: "771043" });
    expect(await retry).toMatchObject({ id: "771043" });
    expect(sent(fetch, "POST", ORDERS)).toHaveLength(1);
  });

  it("passes on tastytrade's reasons when it refuses the order", async () => {
    const { broker } = plugin({
      ...accountRoutes(),
      [`POST ${ORDERS}`]: () =>
        json(422, {
          error: {
            code: "preflight_check_failure",
            message: "One or more preflight checks failed",
            errors: [{ code: "cant_buy_for_credit", message: "You cannot buy for a credit." }],
          },
        }),
    });
    await expect(broker.placeOrder(ACCOUNT, equityOrder())).rejects.toThrow(/You cannot buy for a credit/);
  });

  // A read that gates a send doesn't back off (#21): an order sent long after the core gave up
  // waiting would surprise the user. The core's resend under the same Client Order ID retries it.
  it("fails at once, sending nothing, when the lookup by Client Order ID is rate limited", async () => {
    const { broker, fetch } = plugin({
      ...accountRoutes(),
      [`GET ${ORDERS}`]: () => json(429, {}),
      [`POST ${ORDERS}`]: () => json(201, { data: placedOrderResponse() }),
    });
    await expect(broker.placeOrder(ACCOUNT, equityOrder())).rejects.toThrow(/rate limiting/);
    expect(sent(fetch, "GET", ORDERS)).toHaveLength(1);
    expect(sent(fetch, "POST", ORDERS)).toHaveLength(0);
  });
});

describe("orders: replacing and cancelling", () => {
  const original = () =>
    order({
      id: "771043",
      "external-identifier": "coid-1",
      "price-effect": "Credit",
      price: "1.5",
      legs: [
        { "instrument-type": "Equity Option", symbol: "SPY   270115P00500000", quantity: "1", action: "Sell to Open", fills: [] },
        { "instrument-type": "Equity Option", symbol: "SPY   270115P00490000", quantity: "1", action: "Buy to Open", fills: [] },
      ],
    });
  const replacement = (over = {}) =>
    equityOrder({ clientOrderId: "coid-2", legs: [optionLeg(), optionLeg({ strike: 490, side: "BUY" })], limitPrice: 1.45, priceEffect: "credit", ...over });

  it("replaces a working order: its own Legs, the new price, and the replacement's Client Order ID", async () => {
    const { broker, fetch } = plugin({
      ...noOrders(),
      [`GET ${ORDERS}/771043`]: () => json(200, { data: original() }),
      [`PUT ${ORDERS}/771043`]: (call) =>
        json(200, {
          data: { ...original(), id: "771044", "external-identifier": call.body["external-identifier"], price: call.body.price, status: "Contingent" },
        }),
    });
    expect(await broker.replaceOrder(ACCOUNT, "771043", replacement())).toMatchObject({
      id: "771044",
      clientOrderId: "coid-2",
      status: "pending",
      limitPrice: 1.45,
    });
    const [put] = sent(fetch, "PUT", `${ORDERS}/771043`);
    expect(put.headers["accept-version"]).toBe("20261012");
    expect(put.body).toEqual({
      "order-type": "Limit",
      "time-in-force": "Day",
      price: "1.45",
      "price-effect": "Credit",
      "external-identifier": "coid-2",
      legs: [
        { "instrument-type": "Equity Option", symbol: "SPY   270115P00500000", quantity: 1, action: "Sell to Open" },
        { "instrument-type": "Equity Option", symbol: "SPY   270115P00490000", quantity: 1, action: "Buy to Open" },
      ],
    });
    expect(new URL(sent(fetch, "GET", ORDERS)[0].url).searchParams.get("start-date")).toBe("2026-11-30");
  });

  it("answers the replacement already made under the Client Order ID, sending nothing, when a replace is retried", async () => {
    const { broker, fetch } = plugin({
      [`GET ${LIVE}`]: () => pagedResponse([]),
      [`GET ${ORDERS}`]: () => pagedResponse([{ ...original(), id: "771044", "external-identifier": "coid-2", status: "Contingent" }]),
      // The original can't be read now, which doesn't matter: its replacement is found.
      [`GET ${ORDERS}/771043`]: () => json(500, {}),
    });
    expect(await broker.replaceOrder(ACCOUNT, "771043", replacement())).toMatchObject({ id: "771044", clientOrderId: "coid-2" });
    expect(sent(fetch, "PUT", `${ORDERS}/771043`)).toHaveLength(0);
  });

  it("refuses a replacement with other Legs: tastytrade changes only the price, type and time-in-force", async () => {
    const { broker, fetch } = plugin({
      ...noOrders(),
      [`GET ${ORDERS}/771043`]: () => json(200, { data: original() }),
    });
    const bigger = replacement({ legs: [optionLeg({ quantity: 2 }), optionLeg({ strike: 490, side: "BUY", quantity: 2 })] });
    await expect(broker.replaceOrder(ACCOUNT, "771043", bigger)).rejects.toThrow(/only an order's price, type and time-in-force/);
    expect(sent(fetch, "PUT", `${ORDERS}/771043`)).toHaveLength(0);
  });

  it.each([
    ["Ext", "day"],
    ["Ext Overnight", "day"],
    ["GTC Ext", "gtc"],
    ["GTC Ext Overnight", "gtc"],
  ])(
    "refuses to replace an order whose time-in-force is %s rather than narrow it to core hours, sending no replacement",
    async (tif, shownAs) => {
      const { broker, fetch } = plugin({
        ...noOrders(),
        [`GET ${ORDERS}/771043`]: () => json(200, { data: { ...original(), "time-in-force": tif } }),
      });
      const refusal = broker.replaceOrder(ACCOUNT, "771043", replacement({ timeInForce: shownAs }));
      await expect(refusal).rejects.toThrow(`time-in-force is "${tif}"`);
      await expect(refusal).rejects.toThrow(/change it in tastytrade/);
      expect(sent(fetch, "PUT", `${ORDERS}/771043`)).toHaveLength(0);
    }
  );

  it("reads an Ext order back with its sessions, and still refuses to replace it, even with those sessions", async () => {
    const ext = { ...original(), "time-in-force": "Ext" };
    const { broker, fetch } = plugin({
      ...noOrders(),
      [`GET ${ORDERS}/live`]: () => pagedResponse([ext]),
      [`GET ${ORDERS}/771043`]: () => json(200, { data: ext }),
    });
    const [read] = await broker.orders(ACCOUNT);
    expect(read).toMatchObject({ id: "771043", timeInForce: "day", sessions: ["early", "core", "late"] });
    const refusal = broker.replaceOrder(ACCOUNT, read.id, replacement({ timeInForce: read.timeInForce, sessions: read.sessions }));
    await expect(refusal).rejects.toThrow(`This order's tastytrade time-in-force is "Ext" (extended hours), and replacing it here would narrow it to core hours; change it in tastytrade instead.`);
    expect(sent(fetch, "PUT", `${ORDERS}/771043`)).toHaveLength(0);
  });

  it.each([
    ["Day", "day"],
    ["GTC", "gtc"],
  ])("still replaces an order whose time-in-force is %s", async (tif, timeInForce) => {
    const { broker, fetch } = plugin({
      ...noOrders(),
      [`GET ${ORDERS}/771043`]: () => json(200, { data: { ...original(), "time-in-force": tif } }),
      [`PUT ${ORDERS}/771043`]: () => json(200, { data: { ...original(), id: "771044", "external-identifier": "coid-2", "time-in-force": tif } }),
    });
    expect(await broker.replaceOrder(ACCOUNT, "771043", replacement({ timeInForce }))).toMatchObject({ id: "771044" });
    expect(sentBody(fetch, "PUT", `${ORDERS}/771043`)["time-in-force"]).toBe(tif);
  });

  it("cancels a working order and answers it as tastytrade has it then", async () => {
    const { broker, fetch } = plugin({
      [`DELETE ${ORDERS}/771043`]: () => json(200, { data: order({ status: "Cancel Requested", cancellable: false }) }),
    });
    expect(await broker.cancelOrder(ACCOUNT, "771043")).toMatchObject({ id: "771043", status: "pending" });
    expect(sent(fetch, "DELETE", `${ORDERS}/771043`)[0].headers["accept-version"]).toBe("20261012");
  });

  it("says why tastytrade won't cancel an order that is already done", async () => {
    const { broker } = plugin({
      [`DELETE ${ORDERS}/771043`]: () => json(422, { error: { code: "cannot_update_order", message: "the order could not be cancelled" } }),
    });
    await expect(broker.cancelOrder(ACCOUNT, "771043")).rejects.toThrow("tastytrade refused it (HTTP 422, cannot_update_order): the order could not be cancelled.");
  });
});

describe("accounts: authority level", () => {
  /** The account list with one account at `authority`, a level or a function giving it at each read. */
  const listing = (authority) => ({
    "GET /customers/me/accounts": () =>
      accountsResponse([{ number: "5WT0001", nickname: "Joint", authority: typeof authority === "function" ? authority() : authority }]),
  });

  it.each([
    ["owner", "Joint (5WT0001)"],
    ["trade-only", "Joint (5WT0001) · trade-only"],
    ["read-only", "Joint (5WT0001) · read-only"],
    // One tastytrade adds later is shown as it comes; one left out shows nothing.
    ["custodian", "Joint (5WT0001) · custodian"],
    [null, "Joint (5WT0001)"],
  ])("names a %s account %j in the account list", async (authority, name) => {
    const { broker } = plugin(listing(authority));
    expect(await broker.accounts()).toEqual([{ id: ACCOUNT, name, environment: "sandbox" }]);
  });

  it("refuses a read-only account's Order Preview, place, replace and cancel before any request", async () => {
    const { broker, fetch } = plugin(listing("read-only"));
    await broker.accounts();
    const before = fetch.calls.length;
    const reason = "This tastytrade account is read-only for your login.";
    await expect(broker.previewOrder(ACCOUNT, equityOrder())).rejects.toThrow(reason);
    await expect(broker.placeOrder(ACCOUNT, equityOrder())).rejects.toThrow(reason);
    await expect(broker.replaceOrder(ACCOUNT, "771043", equityOrder({ clientOrderId: "coid-2" }))).rejects.toThrow(reason);
    await expect(broker.cancelOrder(ACCOUNT, "771043")).rejects.toThrow(reason);
    expect(fetch.calls).toHaveLength(before);
  });

  it("still reads a read-only account's balances, positions and fills", async () => {
    const { broker } = plugin({
      ...listing("read-only"),
      ...accountRoutes([position()]),
      "GET /accounts/5WT0001/balances": () => json(200, { data: balance() }),
      "GET /accounts/5WT0001/transactions": () => pagedResponse([transaction()]),
    });
    await broker.accounts();
    expect(await broker.balances(ACCOUNT)).toMatchObject({ cash: 25000.5 });
    expect(await broker.positions(ACCOUNT)).toHaveLength(1);
    expect(await broker.fills(ACCOUNT, {})).toHaveLength(1);
  });

  it.each([["owner"], ["trade-only"], ["custodian"], [null]])("sends orders for a %s account as before", async (authority) => {
    const { broker } = plugin({
      ...listing(authority),
      ...accountRoutes(),
      [`POST ${ORDERS}/dry-run`]: () => json(201, { data: placedOrderResponse() }),
    });
    await broker.accounts();
    await expect(broker.previewOrder(ACCOUNT, equityOrder())).resolves.toMatchObject({ buyingPowerEffect: -1502.5 });
  });

  it("follows a change in the next account list", async () => {
    let authority = "owner";
    const { broker } = plugin({
      ...listing(() => authority),
      ...accountRoutes(),
      [`POST ${ORDERS}/dry-run`]: () => json(201, { data: placedOrderResponse() }),
    });
    await broker.accounts();
    await expect(broker.previewOrder(ACCOUNT, equityOrder())).resolves.toBeDefined();
    authority = "read-only";
    await broker.accounts();
    await expect(broker.previewOrder(ACCOUNT, equityOrder())).rejects.toThrow(/read-only/);
    authority = "owner";
    await broker.accounts();
    await expect(broker.previewOrder(ACCOUNT, equityOrder())).resolves.toBeDefined();
  });

  it("after a restart, reads the account list once to learn the level, sending no order request for a read-only account", async () => {
    const { broker, fetch } = plugin(listing("read-only"));
    // Nothing has listed the accounts since start-up: the first order call does, once.
    await expect(broker.previewOrder(ACCOUNT, equityOrder())).rejects.toThrow("This tastytrade account is read-only for your login.");
    await expect(broker.cancelOrder(ACCOUNT, "771043")).rejects.toThrow(/read-only/);
    expect(callsTo(fetch, "/customers/me/accounts")).toHaveLength(1);
    expect(fetch.calls.filter((c) => c.url.includes("/orders"))).toHaveLength(0);
  });

  it("doesn't refuse when the account list can't be read, nor an account the list leaves out", async () => {
    const answers = [() => json(500, {}), () => accountsResponse([])];
    const { broker, fetch } = plugin({
      "GET /customers/me/accounts": () => answers.shift()(),
      ...accountRoutes(),
      [`POST ${ORDERS}/dry-run`]: () => json(201, { data: placedOrderResponse() }),
    });
    await expect(broker.previewOrder(ACCOUNT, equityOrder())).resolves.toBeDefined();
    await expect(broker.previewOrder(ACCOUNT, equityOrder())).resolves.toBeDefined();
    await expect(broker.previewOrder(ACCOUNT, equityOrder())).resolves.toBeDefined();
    // A failed read is tried again on the next order; a list that leaves the account out isn't.
    expect(callsTo(fetch, "/customers/me/accounts")).toHaveLength(2);
    expect(sent(fetch, "POST", `${ORDERS}/dry-run`)).toHaveLength(3);
  });
});
