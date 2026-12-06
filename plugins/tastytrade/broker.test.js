import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTastytradePlugin } from "./server.js";
import {
  accountsResponse,
  balance,
  fakeFetch,
  fakeWebSocketClass,
  json,
  pagedResponse,
  position,
  tokenResponse,
  transaction,
} from "./testing/fakeTastytrade.js";

// The tastytrade Broker's read side (#206), through the plugin's entry as the core loads it:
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
    registerConnectionCheck: () => {},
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

beforeEach(() => vi.useFakeTimers({ now: new Date("2026-12-01T15:00:00.000Z") }));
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
    const fills = await broker.fills("sandbox:5WT0001", { since: "2025-12-01T15:00:00.000Z" });
    expect(fills.map((f) => f.id)).toEqual(["1", "2", "3"]);
    const asked = callsTo(fetch, "/accounts/5WT0001/transactions");
    expect(asked.map((u) => u.searchParams.get("page-offset"))).toEqual(["0", "1", "2"]);
    expect(Object.fromEntries(asked[0].searchParams)).toMatchObject({ type: "Trade", sort: "Asc", "start-at": "2025-12-01T15:00:00.000Z" });
    expect(asked[0].searchParams.has("end-at")).toBe(false);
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
    expect(fills.map((f) => f.id)).toEqual(["2", "3"]);
    expect(callsTo(fetch, "/accounts/5WT0001/transactions")[0].searchParams.get("end-at")).toBe("2025-12-01T15:00:00.000Z");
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
    await expect(broker.fills("sandbox:5WT0001", {})).rejects.toThrow(/HTTP 500/);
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

  it("re-authenticates with the new access token once the 15-minute one is refreshed", async () => {
    const { sockets } = streamed();
    const ws = sockets[0];
    await accept(ws);
    // The token is minted again a minute before its 15 minutes run out.
    await vi.advanceTimersByTimeAsync(14 * 60_000 + 20_000);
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

describe("orders", () => {
  it("are refused until a later release, each with a reason the core passes on", async () => {
    const { broker } = plugin({});
    for (const call of [
      () => broker.orders("sandbox:5WT0001"),
      () => broker.previewOrder("sandbox:5WT0001", {}),
      () => broker.placeOrder("sandbox:5WT0001", {}),
      () => broker.replaceOrder("sandbox:5WT0001", "1", {}),
      () => broker.cancelOrder("sandbox:5WT0001", "1"),
    ]) {
      await expect(call()).rejects.toThrow(/Orders through tastytrade come in a later release/);
    }
  });
});
