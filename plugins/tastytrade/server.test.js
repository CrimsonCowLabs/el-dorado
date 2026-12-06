import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTastytradePlugin } from "./server.js";
import { USER_AGENT } from "./tastytradeApi.js";
import { fakeFetch, fakeWebSocketClass, json, quoteTokenResponse, tokenResponse } from "./testing/fakeTastytrade.js";

/** A stand-in for the core's ServerPluginApi: Settings from a map, registrations captured. */
function fakeApi(values = {}) {
  const registered = { settings: [], source: undefined, check: undefined };
  const api = {
    pluginId: "tastytrade",
    routePrefix: "/api/plugins/tastytrade",
    registerSetting: (s) => registered.settings.push(s),
    getSetting: (key) => {
      if (!registered.settings.some((s) => s.key === key)) throw new Error(`undeclared ${key}`);
      return values[key];
    },
    registerMarketDataSource: (source) => (registered.source = source),
    registerConnectionCheck: (check) => (registered.check = check),
    registerAiTool: () => {},
    registerRouter: () => {},
    registerBroker: (broker) => (registered.broker = broker),
  };
  return { api, registered };
}

const PRODUCTION = { production_client_secret: "prod-secret", production_refresh_token: "prod-refresh" };

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("the tastytrade plugin", () => {
  it("declares the Order Environment, and a secret client secret and refresh token for production and for the sandbox", () => {
    const { api, registered } = fakeApi();
    createTastytradePlugin({ fetch: fakeFetch({}), WebSocket: fakeWebSocketClass().WebSocket })(api);
    expect(registered.settings.map((s) => [s.key, s.type])).toEqual([
      ["order_environment", "select"],
      ["production_client_secret", "secret"],
      ["production_refresh_token", "secret"],
      ["sandbox_client_secret", "secret"],
      ["sandbox_refresh_token", "secret"],
    ]);
    expect(Object.keys(registered.source)).toEqual(["quotes", "priceBars", "optionChains"]);
    expect(typeof registered.check).toBe("function");
    expect(registered.broker.name).toBe("tastytrade");
  });

  it("streams quotes from production over DXLink, even with sandbox credentials set too", async () => {
    const fetch = fakeFetch({
      "POST /oauth/token": () => tokenResponse("access-1"),
      "GET /api-quote-tokens": () => quoteTokenResponse("quote-1", { url: "wss://dxlink.test/realtime" }),
    });
    const { WebSocket, sockets } = fakeWebSocketClass();
    const { api, registered } = fakeApi({ ...PRODUCTION, sandbox_client_secret: "sb-secret", sandbox_refresh_token: "sb-refresh" });
    createTastytradePlugin({ fetch, WebSocket })(api);

    const pending = registered.source.quotes(["AAPL", "^GSPC"]);
    await vi.advanceTimersByTimeAsync(0);
    const ws = sockets[0];
    ws.handshake();
    expect(ws.sentOf("AUTH")[0].token).toBe("quote-1");
    ws.server({ type: "FEED_DATA", channel: 1, data: ["Trade", ["Trade", "AAPL", 210.5, 1000, 1714426405535]] });
    expect(await pending).toMatchObject([{ symbol: "AAPL", price: 210.5, volume: 1000 }]);

    expect(fetch.calls.map((c) => new URL(c.url).host)).toEqual(["api.tastyworks.com", "api.tastyworks.com"]);
    expect(fetch.calls[0].body.client_secret).toBe("prod-secret");
    expect(fetch.calls.every((c) => c.headers["user-agent"] === USER_AGENT)).toBe(true);
  });

  it("throws the missing-credentials reason for quotes when production isn't set up", async () => {
    const fetch = fakeFetch({});
    const { api, registered } = fakeApi({ sandbox_client_secret: "s", sandbox_refresh_token: "r" });
    createTastytradePlugin({ fetch, WebSocket: fakeWebSocketClass().WebSocket, log: () => {} })(api);
    const pending = registered.source.quotes(["AAPL"]);
    const settled = expect(pending).rejects.toThrow(/production client secret and refresh token/);
    await vi.advanceTimersByTimeAsync(5_000);
    await settled;
    expect(fetch.calls).toHaveLength(0);
  });

  it("checks the connection with the Settings as they are now", async () => {
    const fetch = fakeFetch({
      "POST /oauth/token": () => tokenResponse("a"),
      "GET /customers/me": () => json(200, { data: {} }),
      "GET /customers/me/accounts": () => json(200, { data: { items: [{ account: { "account-number": "5WT1" } }] } }),
      "GET /api-quote-tokens": () => quoteTokenResponse(),
    });
    const values = {};
    const { api, registered } = fakeApi(values);
    createTastytradePlugin({ fetch, WebSocket: fakeWebSocketClass().WebSocket })(api);
    expect((await registered.check()).ok).toBe(false);
    Object.assign(values, PRODUCTION);
    expect(await registered.check()).toEqual({
      ok: true,
      message: 'Production: connected, 1 account; quotes stream in real time (DXLink level "api"). Sandbox: not set up.',
    });
  });
});

describe("the tastytrade plugin's Price Bars and option chains", () => {
  function plugin() {
    const fetch = fakeFetch({
      "POST /oauth/token": () => tokenResponse("access-1"),
      "GET /api-quote-tokens": () => quoteTokenResponse("quote-1"),
      "GET /option-chains/SPY/nested": () =>
        json(200, {
          data: {
            items: [
              {
                "underlying-symbol": "SPY",
                "root-symbol": "SPY",
                "option-chain-type": "Standard",
                "shares-per-contract": 100,
                expirations: [
                  {
                    "expiration-type": "Regular",
                    "expiration-date": "2025-01-17",
                    "days-to-expiration": 10,
                    "settlement-type": "PM",
                    strikes: [
                      {
                        "strike-price": "500.0",
                        call: "SPY   250117C00500000",
                        "call-streamer-symbol": ".SPY250117C500",
                        put: "SPY   250117P00500000",
                        "put-streamer-symbol": ".SPY250117P500",
                      },
                    ],
                  },
                ],
              },
            ],
          },
          context: "/option-chains/SPY/nested",
        }),
    });
    const { WebSocket, sockets } = fakeWebSocketClass();
    const { api, registered } = fakeApi(PRODUCTION);
    createTastytradePlugin({ fetch, WebSocket, log: () => {} })(api);
    return { fetch, sockets, source: registered.source };
  }

  it("serves Price Bars from DXLink Candles on the quotes' one session", async () => {
    const { sockets, source } = plugin();
    const quotes = source.quotes(["AAPL"]);
    const bars = source.priceBars({ symbol: "AAPL", interval: "1d", from: 1_714_348_800 });
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets).toHaveLength(1);
    const ws = sockets[0];
    ws.handshake();
    expect(ws.sentOf("FEED_SUBSCRIPTION")[0].add).toContainEqual({ type: "Candle", symbol: "AAPL{=1d,tho=true}", fromTime: 1_714_348_800_000 });
    ws.server({
      type: "FEED_DATA",
      channel: 1,
      data: [
        "Trade",
        ["Trade", "AAPL", 210.5, 1000, 1714426405535],
        "Candle",
        // SNAPSHOT_BEGIN | SNAPSHOT_END: the whole snapshot in one candle, stamped midnight New York time.
        ["Candle", "AAPL{=1d,tho=true}", 4 | 8, 1714363200000, 173.37, 176.03, 173.1, 173.5, 68169419],
      ],
    });
    expect(await bars).toEqual([{ time: 1_714_348_800, open: 173.37, high: 176.03, low: 173.1, close: 173.5, volume: 68169419 }]);
    expect(await quotes).toMatchObject([{ symbol: "AAPL", price: 210.5 }]);
    expect(ws.sentOf("FEED_SUBSCRIPTION").at(-1)).toMatchObject({ remove: [{ type: "Candle", symbol: "AAPL{=1d,tho=true}" }] });
  });

  it("serves an option chain from the nested chain endpoint, with bid/ask and greeks from DXLink", async () => {
    const { fetch, sockets, source } = plugin();
    const pending = source.optionChains({ symbol: "SPY" });
    await vi.advanceTimersByTimeAsync(0);
    const ws = sockets[0];
    ws.handshake();
    // The underlying's price (through the quote source) picks the strikes to stream.
    ws.server({ type: "FEED_DATA", channel: 1, data: ["Trade", ["Trade", "SPY", 501, 1000, 1714426405535]] });
    await vi.advanceTimersByTimeAsync(0);
    expect(ws.sentOf("FEED_SUBSCRIPTION").at(-1).add).toEqual([
      { type: "Quote", symbol: ".SPY250117C500" },
      { type: "Greeks", symbol: ".SPY250117C500" },
      { type: "Quote", symbol: ".SPY250117P500" },
      { type: "Greeks", symbol: ".SPY250117P500" },
    ]);
    ws.server({
      type: "FEED_DATA",
      channel: 1,
      data: [
        "Quote",
        ["Quote", ".SPY250117C500", 5.1, 5.2, 10, 12, "Quote", ".SPY250117P500", 4.2, 4.3, 8, 9],
        "Greeks",
        ["Greeks", ".SPY250117C500", 0.15, 0.55, 0.02, -0.21, 0.33, "Greeks", ".SPY250117P500", 0.16, -0.45, 0.02, -0.19, 0.32],
      ],
    });
    expect(await pending).toEqual({
      symbol: "SPY",
      underlyingPrice: 501,
      expirationDates: ["2025-01-17"],
      expiration: "2025-01-17",
      calls: [{ strike: 500, bid: 5.1, ask: 5.2, delta: 0.55, gamma: 0.02, theta: -0.21, vega: 0.33, impliedVolatility: 0.15 }],
      puts: [{ strike: 500, bid: 4.2, ask: 4.3, delta: -0.45, gamma: 0.02, theta: -0.19, vega: 0.32, impliedVolatility: 0.16 }],
    });
    expect(fetch.calls.map((c) => new URL(c.url).pathname)).toContain("/option-chains/SPY/nested");
  });
});
