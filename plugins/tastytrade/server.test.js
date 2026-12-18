import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTastytradePlugin } from "./server.js";
import { USER_AGENT } from "./tastytradeApi.js";
import { FAKE_TIMERS, accountsResponse, fakeFetch, fakeWebSocketClass, json, quoteTokenResponse, tokenResponse } from "./testing/fakeTastytrade.js";

/** A stand-in for the core's ServerPluginApi: Settings from a map, registrations captured. */
function fakeApi(values = {}) {
  const registered = { settings: [], source: undefined, check: undefined, reports: [], setupSteps: undefined };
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
    reportConnectionStatus: (status) => registered.reports.push(status),
    registerSetupSteps: (steps) => (registered.setupSteps = steps),
  };
  return { api, registered };
}

const PRODUCTION = { production_client_secret: "prod-secret", production_refresh_token: "prod-refresh" };

beforeEach(() => vi.useFakeTimers({ toFake: FAKE_TIMERS }));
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

  it("declares five setup steps for a sandbox setup (Plugin API 2.4.0, #42), ticked by the secrets and Check", () => {
    const { api, registered } = fakeApi();
    createTastytradePlugin({ fetch: fakeFetch({}), WebSocket: fakeWebSocketClass().WebSocket })(api);
    expect(registered.setupSteps).toHaveLength(5);
    expect(registered.setupSteps[0]).toMatchObject({ url: "https://developer.tastytrade.com/docs/authentication/oauth2" });
    expect(registered.setupSteps[0].text).toMatch(/read, trade and openid/);
    expect(registered.setupSteps[1]).toMatchObject({ url: "https://developer.tastytrade.com/docs/sandbox" });
    expect(registered.setupSteps[2].text).toMatch(/Create Grant/);
    // It names the board row the credentials are on, the Broker's own (#94).
    expect(registered.setupSteps[3].text).toContain("in Settings › tastytrade,");
    expect([...registered.setupSteps[3].settings].sort()).toEqual(registered.settings.filter((s) => s.type === "secret").map((s) => s.key).sort());
    expect(registered.setupSteps[4]).toMatchObject({ connected: true });
  });

  it("still loads on a core without registerSetupSteps (Plugin API 2.3)", () => {
    const { api, registered } = fakeApi();
    delete api.registerSetupSteps;
    createTastytradePlugin({ fetch: fakeFetch({}), WebSocket: fakeWebSocketClass().WebSocket })(api);
    expect(registered.settings).toHaveLength(5);
  });

  it("links each secret to tastytrade's page on where it comes from (Plugin API 2.4.0, #41)", () => {
    const { api, registered } = fakeApi();
    createTastytradePlugin({ fetch: fakeFetch({}), WebSocket: fakeWebSocketClass().WebSocket })(api);
    const OAUTH = "https://developer.tastytrade.com/docs/authentication/oauth2";
    const SANDBOX = "https://developer.tastytrade.com/docs/sandbox";
    expect(registered.settings.map((s) => [s.key, s.helpUrl])).toEqual([
      ["order_environment", undefined],
      ["production_client_secret", OAUTH],
      ["production_refresh_token", OAUTH],
      ["sandbox_client_secret", SANDBOX],
      ["sandbox_refresh_token", SANDBOX],
    ]);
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

describe("the token lock (#20): nothing on a timer sends a failed login again", () => {
  const BOTH = { ...PRODUCTION, sandbox_client_secret: "sb-secret", sandbox_refresh_token: "sb-refresh" };
  const UNAUTHORIZED = json(401, { error: { code: "unauthorized", message: "expired" } });
  const tokenCalls = (fetch, host) => fetch.calls.filter((c) => c.url === `https://${host}/oauth/token`).length;

  it("the account streamer, fill checks and DXLink reconnects ask for no token while it holds", async () => {
    let sandboxMinted = 0;
    const fetch = fakeFetch({
      // Production refuses every token; the sandbox gives one, then refuses.
      "POST /oauth/token": (call) => {
        if (new URL(call.url).host === "api.tastyworks.com") return json(500, { error: { code: "oops", message: "Down" } });
        return ++sandboxMinted === 1 ? tokenResponse("access-1") : json(401, { error: "invalid_grant" });
      },
      "GET /accounts/5WT0001/transactions": () => UNAUTHORIZED,
      "GET /accounts/5WT0001/positions": () => UNAUTHORIZED,
    });
    const { WebSocket, sockets } = fakeWebSocketClass();
    const { api, registered } = fakeApi(BOTH);
    const logged = [];
    createTastytradePlugin({ fetch, WebSocket, log: (line) => logged.push(line) })(api);

    // DXLink: the quote token's fetch fails, and the subscription stays wanted for minutes, reconnecting with backoff.
    const quotes = registered.source.quotes(["AAPL"]).catch((e) => e);
    // The sandbox's account streamer, subscribed with the one good token.
    registered.broker.subscribeFills("sandbox:5WT0001", () => {});
    await vi.advanceTimersByTimeAsync(0);
    const streamer = sockets.find((s) => s.url.includes("streamer"));
    streamer.open();
    await vi.advanceTimersByTimeAsync(0);
    const connect = streamer.sent.find((m) => m.action === "connect");
    expect(connect["auth-token"]).toBe("Bearer access-1");
    streamer.server({ status: "ok", action: "connect", value: ["5WT0001"], "request-id": connect["request-id"] });
    // The fill check's GET is refused, so it asks for one new token, which is refused: locked.
    await vi.advanceTimersByTimeAsync(2_000);
    expect(tokenCalls(fetch, "api.cert.tastyworks.com")).toBe(2);

    // Half an hour of fill notifications, heartbeats, drops and reconnects of both streams.
    for (let t = 0; t < 30 * 60_000; t += 5_000) {
      for (const ws of sockets) if (ws.readyState === 0) ws.open();
      const live = sockets.filter((s) => s.url.includes("streamer") && s.readyState === 1).at(-1);
      live?.server({ type: "Order", data: { id: 1, "account-number": "5WT0001", status: "Filled", legs: [] }, timestamp: t });
      await vi.advanceTimersByTimeAsync(5_000);
    }
    await expect(registered.broker.positions("sandbox:5WT0001")).rejects.toThrow(/until the credentials change or Check is pressed/);
    await quotes;

    expect(sockets.filter((s) => s.url.includes("streamer")).length).toBeGreaterThan(1);
    expect(tokenCalls(fetch, "api.cert.tastyworks.com")).toBe(2);
    expect(tokenCalls(fetch, "api.tastyworks.com")).toBe(1);
    // What was logged meanwhile names no secret or token.
    expect(logged.length).toBeGreaterThan(0);
    for (const secret of ["prod-secret", "prod-refresh", "sb-secret", "sb-refresh", "access-1"]) {
      expect(logged.join("\n")).not.toContain(secret);
    }
  });

  it("holds for one environment only, and clears when that environment's credentials change", async () => {
    const values = { ...BOTH };
    const fetch = fakeFetch({
      "POST /oauth/token": (call) => (call.body.refresh_token === "prod-refresh" ? json(401, { error: "invalid_grant" }) : tokenResponse("good")),
      "GET /api-quote-tokens": () => quoteTokenResponse(),
      "GET /customers/me/accounts": () => json(200, { data: { items: [] } }),
    });
    const { WebSocket, sockets } = fakeWebSocketClass();
    const { api, registered } = fakeApi(values);
    createTastytradePlugin({ fetch, WebSocket, log: () => {} })(api);

    const refused = registered.source.quotes(["AAPL"]).catch((e) => e);
    await vi.advanceTimersByTimeAsync(5_000);
    await refused;
    expect(tokenCalls(fetch, "api.tastyworks.com")).toBe(1);
    // The sandbox still gets its token and answers.
    expect(await registered.broker.accounts()).toEqual([]);
    expect(tokenCalls(fetch, "api.cert.tastyworks.com")).toBe(1);

    // A new production refresh token in Settings: DXLink's next reconnect asks for a token again, and streams.
    values.production_refresh_token = "prod-refresh-2";
    await vi.advanceTimersByTimeAsync(60_000);
    expect(tokenCalls(fetch, "api.tastyworks.com")).toBe(2);
    const ws = sockets.at(-1);
    ws.handshake();
    const pending = registered.source.quotes(["MSFT"]);
    await vi.advanceTimersByTimeAsync(0);
    ws.server({ type: "FEED_DATA", channel: 1, data: ["Trade", ["Trade", "MSFT", 400, 10, 1714426405535]] });
    expect(await pending).toMatchObject([{ symbol: "MSFT", price: 400 }]);
  });
});

describe("the environments line (#28): which tastytrade hosts the plugin talks to", () => {
  const SANDBOX = { sandbox_client_secret: "sb-secret", sandbox_refresh_token: "sb-refresh" };
  const CREDENTIALS = ["prod-secret", "prod-refresh", "sb-secret", "sb-refresh"];
  const SANDBOX_ORDERS = "[tastytrade] Orders and account data: sandbox (https://api.cert.tastyworks.com).";
  const PRODUCTION_ORDERS = "[tastytrade] Orders and account data: production (https://api.tastyworks.com).";
  const PRODUCTION_QUOTES = "Quotes and Price Bars: production (https://api.tastyworks.com).";

  /** Starts the plugin with these Settings; returns what it logged, and the Settings to change. */
  function start(values) {
    const logged = [];
    const { api, registered } = fakeApi(values);
    createTastytradePlugin({ fetch: fakeFetch({}), WebSocket: fakeWebSocketClass().WebSocket, log: (line) => logged.push(line) })(api);
    return { logged, values, registered };
  }

  it("logs the sandbox for orders and production for quotes once at start, by default", () => {
    expect(start({ ...PRODUCTION, ...SANDBOX }).logged).toEqual([`${SANDBOX_ORDERS} ${PRODUCTION_QUOTES}`]);
  });

  it("logs production for orders when the Order Environment is production", () => {
    expect(start({ ...PRODUCTION, order_environment: "production" }).logged).toEqual([`${PRODUCTION_ORDERS} ${PRODUCTION_QUOTES}`]);
  });

  it("says which environments aren't set up", () => {
    expect(start({}).logged).toEqual([
      "[tastytrade] Orders and account data: sandbox (https://api.cert.tastyworks.com), not set up. Quotes and Price Bars: production (https://api.tastyworks.com), not set up.",
    ]);
    // Half a set of credentials isn't set up either.
    expect(start({ ...SANDBOX, production_client_secret: "prod-secret" }).logged).toEqual([
      `${SANDBOX_ORDERS} Quotes and Price Bars: production (https://api.tastyworks.com), not set up.`,
    ]);
    expect(start({ ...PRODUCTION, sandbox_refresh_token: "sb-refresh" }).logged).toEqual([
      `[tastytrade] Orders and account data: sandbox (https://api.cert.tastyworks.com), not set up. ${PRODUCTION_QUOTES}`,
    ]);
  });

  it("logs again within seconds when the Order Environment changes, and only then", async () => {
    const { logged, values } = start({ ...PRODUCTION, ...SANDBOX });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(logged).toHaveLength(1);

    values.order_environment = "production";
    await vi.advanceTimersByTimeAsync(5_000);
    expect(logged).toEqual([`${SANDBOX_ORDERS} ${PRODUCTION_QUOTES}`, `${PRODUCTION_ORDERS} ${PRODUCTION_QUOTES}`]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(logged).toHaveLength(2);

    values.order_environment = "sandbox";
    await vi.advanceTimersByTimeAsync(5_000);
    expect(logged.at(-1)).toBe(`${SANDBOX_ORDERS} ${PRODUCTION_QUOTES}`);
    expect(logged).toHaveLength(3);
  });

  it("logs the change before the Broker reads accounts from the new environment", async () => {
    const { logged, values, registered } = start({});
    values.order_environment = "production";
    await expect(registered.broker.accounts()).rejects.toThrow(/production client secret and refresh token/);
    expect(logged).toHaveLength(2);
    expect(logged[1]).toMatch(/^\[tastytrade\] Orders and account data: production \(https:\/\/api\.tastyworks\.com\), not set up\./);
  });

  it("never shows a credential, set up or half set up", async () => {
    for (const values of [{ ...PRODUCTION, ...SANDBOX }, { production_client_secret: "prod-secret", sandbox_refresh_token: "sb-refresh" }]) {
      const { logged } = start(values);
      values.order_environment = "production";
      await vi.advanceTimersByTimeAsync(5_000);
      expect(logged).toHaveLength(2);
      for (const credential of CREDENTIALS) expect(logged.join("\n")).not.toContain(credential);
    }
  });
});

describe("the connection report (#34): the Plugins page shows a locked environment without Check", () => {
  const SANDBOX = { sandbox_client_secret: "sb-secret", sandbox_refresh_token: "sb-refresh" };
  const BOTH = { ...PRODUCTION, ...SANDBOX };
  const SECRETS = ["prod-secret", "prod-refresh", "sb-secret", "sb-refresh", "prod-access", "sb-access"];
  const INVALID = json(401, { error: { code: "invalid_credentials", message: "Invalid credentials" } });
  const PERSON = "Nothing is sent to tastytrade until the credentials change or Check is pressed in Settings › tastytrade.";
  const isProduction = (call) => new URL(call.url).host === "api.tastyworks.com";

  /** Starts the plugin with `routes` and `values`; every report it makes is in `reports`. */
  function start(routes, values = { ...BOTH }) {
    const fetch = fakeFetch(routes);
    const { WebSocket, sockets } = fakeWebSocketClass();
    const { api, registered } = fakeApi(values);
    createTastytradePlugin({ fetch, WebSocket, log: () => {} })(api);
    return { fetch, sockets, values, reports: registered.reports, broker: registered.broker, source: registered.source, check: registered.check };
  }

  /** Waits for a promise expected to reject, moving the fake clock along meanwhile. */
  async function failed(promise) {
    const caught = promise.catch((e) => e);
    await vi.advanceTimersByTimeAsync(5_000);
    return caught;
  }

  /** No report holds a secret or token. */
  function expectNoSecrets(reports) {
    const text = JSON.stringify(reports);
    for (const secret of SECRETS) expect(text).not.toContain(secret);
  }

  it("reports a failed token request as failed, with the text callers get", async () => {
    const { broker, reports } = start({ "POST /oauth/token": () => json(401, { error: "invalid_grant", error_description: "sb-refresh is bad" }) });
    const err = await failed(broker.accounts());
    // What every later caller gets: the failure, and that nothing is sent until the person acts.
    expect(reports).toEqual([{ ok: false, message: `Sandbox: ${err.message} ${PERSON}` }]);
    const later = await failed(broker.accounts());
    expect(reports[0].message).toBe(`Sandbox: ${later.message}`);
    expect(reports).toHaveLength(1);
    expectNoSecrets(reports);
  });

  it("reports invalid_credentials on a call other than the token's as failed", async () => {
    const { broker, reports } = start({
      "POST /oauth/token": () => tokenResponse("sb-access"),
      "GET /customers/me/accounts": () => INVALID,
    });
    await failed(broker.accounts());
    expect(reports).toHaveLength(1);
    expect(reports[0].ok).toBe(false);
    expect(reports[0].message).toMatch(/^Sandbox: tastytrade rejected the client secret or refresh token \(HTTP 401, invalid_credentials\): Invalid credentials\./);
    expect(reports[0].message).toContain("may belong to the other environment");
    expect(reports[0].message).toContain(PERSON);
    expectNoSecrets(reports);
  });

  it("reports a network failure with when El Dorado tries again, then ok once its automatic check succeeds", async () => {
    let up = false;
    const { broker, reports } = start({
      "POST /oauth/token": () => {
        if (!up) throw new TypeError("fetch failed");
        return tokenResponse("sb-access");
      },
      "GET /customers/me/accounts": () => json(200, { data: { items: [] } }),
    });
    await failed(broker.accounts());
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ ok: false });
    expect(reports[0].message).toMatch(/^Sandbox: Couldn't reach tastytrade \(fetch failed\)\. El Dorado will try again by itself in about \d+ seconds, or at once/);

    up = true;
    await vi.advanceTimersByTimeAsync(40_000);
    expect(reports).toHaveLength(2);
    expect(reports[1].ok).toBe(true);
    // Unlocked: the next call is answered with no further report.
    expect(await broker.accounts()).toEqual([]);
    expect(reports).toHaveLength(2);
    expectNoSecrets(reports);
  });

  it("reports production locked while the Order Environment is the sandbox, naming production", async () => {
    const { source, broker, reports } = start({
      "POST /oauth/token": (call) => (isProduction(call) ? json(400, { error: "invalid_grant" }) : tokenResponse("sb-access")),
      "GET /customers/me/accounts": () => json(200, { data: { items: [] } }),
    });
    await failed(source.quotes(["AAPL"]));
    expect(reports).toHaveLength(1);
    expect(reports[0].ok).toBe(false);
    expect(reports[0].message).toMatch(/^Production: tastytrade rejected the client secret or refresh token \(HTTP 400, invalid_grant\)\./);
    expect(reports[0].message).not.toContain("Sandbox");
    // The sandbox working says nothing new.
    expect(await broker.accounts()).toEqual([]);
    expect(reports).toHaveLength(1);
    expectNoSecrets(reports);
  });

  it("reports ok after a credentials change and a successful call, but not before the call", async () => {
    const { broker, values, reports } = start({
      "POST /oauth/token": (call) => (call.body.refresh_token === "sb-refresh" ? json(401, { error: "invalid_grant" }) : tokenResponse("sb-access")),
      "GET /customers/me/accounts": () => json(200, { data: { items: [] } }),
    });
    await failed(broker.accounts());
    expect(reports.map((r) => r.ok)).toEqual([false]);

    values.sandbox_refresh_token = "sb-refresh-2";
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reports).toHaveLength(1);
    expect(await broker.accounts()).toEqual([]);
    expect(reports).toHaveLength(2);
    expect(reports[1].ok).toBe(true);
  });

  it("keeps reporting the other environment while it is still locked", async () => {
    const { source, broker, values, reports } = start({
      "POST /oauth/token": (call) => (["prod-refresh", "sb-refresh"].includes(call.body.refresh_token) ? json(401, { error: "invalid_grant" }) : tokenResponse("access")),
      "GET /customers/me/accounts": () => json(200, { data: { items: [] } }),
    });
    await failed(source.quotes(["AAPL"]));
    await failed(broker.accounts());
    expect(reports).toHaveLength(2);
    expect(reports[1].ok).toBe(false);
    expect(reports[1].message).toMatch(/^Production: .* Sandbox: /);

    values.sandbox_refresh_token = "sb-refresh-2";
    expect(await broker.accounts()).toEqual([]);
    expect(reports).toHaveLength(3);
    expect(reports[2].ok).toBe(false);
    expect(reports[2].message).toMatch(/^Production: tastytrade rejected/);
    expect(reports[2].message).not.toContain("Sandbox");
    expectNoSecrets(reports);
  });

  it("reports a lock another caller takes while a Check runs, over the Check's connected answer", async () => {
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    let accountReads = 0;
    const { broker, check, reports } = start(
      {
        "POST /oauth/token": () => tokenResponse("sb-access"),
        "GET /customers/me": async () => {
          await gate;
          return json(200, { data: {} });
        },
        // The Check's read passes; the Broker's, a moment later, is refused.
        "GET /customers/me/accounts": () => (++accountReads === 1 ? json(200, { data: { items: [] } }) : INVALID),
      },
      { ...SANDBOX }
    );
    const answer = check();
    await vi.advanceTimersByTimeAsync(0);
    await failed(broker.accounts());
    expect(reports).toHaveLength(0);
    release();
    expect((await answer).ok).toBe(true);
    expect(reports).toHaveLength(1);
    expect(reports[0].ok).toBe(false);
    expect(reports[0].message).toMatch(/^Sandbox: tastytrade rejected the client secret or refresh token \(HTTP 401, invalid_credentials\)/);
    expectNoSecrets(reports);
  });

  it("leaves Check's own answer in place, then reports the next lock again", async () => {
    let refuse = true;
    const { broker, check, reports } = start(
      {
        "POST /oauth/token": () => (refuse ? json(401, { error: "invalid_grant" }) : tokenResponse("sb-access")),
        "GET /customers/me": () => json(200, { data: {} }),
        "GET /customers/me/accounts": () => json(200, { data: { items: [] } }),
      },
      { ...SANDBOX }
    );
    await failed(broker.accounts());
    expect(reports.map((r) => r.ok)).toEqual([false]);

    // Check lifts the lock and answers ok itself: a report made meanwhile would replace that answer.
    refuse = false;
    expect(await check()).toMatchObject({ ok: true, message: expect.stringContaining("Sandbox: connected, 0 accounts.") });
    expect(reports).toHaveLength(1);
    // A failing Check (once that token is old) is its own answer too.
    refuse = true;
    await vi.advanceTimersByTimeAsync(11 * 60_000);
    expect((await check()).ok).toBe(false);
    expect(reports).toHaveLength(1);
    // Locked by that Check: unlocking it after the credentials work again reports ok.
    refuse = false;
    expect((await check()).ok).toBe(true);
    expect(reports).toHaveLength(1);
    // And a lock after that is reported as before.
    refuse = true;
    await vi.advanceTimersByTimeAsync(11 * 60_000);
    await failed(broker.accounts());
    expect(reports).toHaveLength(2);
    expect(reports[1].ok).toBe(false);
  });
});

describe("each User's own tastytrade (Plugin API 2.6.0, #65)", () => {
  const ANNS = { sandbox_client_secret: "ann-secret", sandbox_refresh_token: "ann-refresh", production_client_secret: "ann-prod", production_refresh_token: "ann-prod-refresh" };
  const BEAS = { sandbox_client_secret: "bea-secret", sandbox_refresh_token: "bea-refresh" };

  /** A core with Users: Ann (1, the first Admin) and Bea (2) each have their own Settings. */
  function usersApi() {
    const { api, registered } = fakeApi();
    const byUser = { 1: ANNS, 2: BEAS };
    /** @type {number | undefined} */
    let acting;
    api.getSetting = (key, options) => {
      if (!registered.settings.some((s) => s.key === key)) throw new Error(`undeclared ${key}`);
      const userId = options?.server ? 1 : options?.userId ?? acting;
      return userId === undefined ? undefined : byUser[userId]?.[key];
    };
    api.actingUserId = () => acting;
    return { api, registered, as: (userId) => (acting = userId) };
  }

  /** tastytrade, where each refresh token's access token reaches its own account. */
  function brokerage() {
    return fakeFetch({
      "POST /oauth/token": (call) => tokenResponse(`access-${call.body.refresh_token}`),
      "GET /customers/me": () => json(200, { data: {} }),

      "GET /customers/me/accounts": (call) =>
        accountsResponse([{ number: call.headers.authorization === "Bearer access-ann-refresh" ? "5WTANN1" : "5WTBEA1" }]),
      "GET /api-quote-tokens": () => quoteTokenResponse(),
    });
  }

  it("declares every Setting per-user: each User signs in to their own tastytrade", () => {
    const { api, registered } = usersApi();
    createTastytradePlugin({ fetch: brokerage(), WebSocket: fakeWebSocketClass().WebSocket, log: () => {} })(api);
    expect(registered.settings.every((s) => s.perUser === true)).toBe(true);
  });

  it("closes and forgets a User's session when they are deleted (Plugin API 2.7.0, #67)", async () => {
    const fetch = brokerage();
    const { api, registered, as } = usersApi();
    /** @type {((userId: number) => void) | undefined} */
    let userRemoved;
    api.onUserRemoved = (listener) => (userRemoved = listener);
    createTastytradePlugin({ fetch, WebSocket: fakeWebSocketClass().WebSocket, log: () => {} })(api);
    as(2);
    await registered.broker.accounts();
    const timers = vi.getTimerCount();

    as(undefined);
    userRemoved?.(2);
    userRemoved?.(3); // A User with no session: nothing to close.
    // Bea's Order Environment timer is gone with her session.
    expect(vi.getTimerCount()).toBe(timers - 1);

    // The closed session isn't reused: a call for that id again starts a fresh one.
    as(2);
    await registered.broker.accounts();
    const minted = fetch.calls.filter((c) => c.url.endsWith("/oauth/token")).map((c) => c.body.client_secret);
    expect(minted).toEqual(["bea-secret", "bea-secret"]);
  });

  it("lists each User only the accounts their own credentials reach", async () => {
    const fetch = brokerage();
    const { api, registered, as } = usersApi();
    createTastytradePlugin({ fetch, WebSocket: fakeWebSocketClass().WebSocket, log: () => {} })(api);
    as(1);
    expect((await registered.broker.accounts()).map((a) => a.id)).toEqual(["sandbox:5WTANN1"]);
    as(2);
    expect((await registered.broker.accounts()).map((a) => a.id)).toEqual(["sandbox:5WTBEA1"]);
    const minted = fetch.calls.filter((c) => c.url.endsWith("/oauth/token")).map((c) => c.body.client_secret);
    expect(minted).toEqual(["ann-secret", "bea-secret"]);
  });

  it("reaches no account outside a User's call", () => {
    const { api, registered } = usersApi();
    createTastytradePlugin({ fetch: brokerage(), WebSocket: fakeWebSocketClass().WebSocket, log: () => {} })(api);
    expect(() => registered.broker.accounts()).toThrow(/only for a User/);
  });

  it("checks each User's own credentials", async () => {
    const fetch = brokerage();
    const { api, registered, as } = usersApi();
    createTastytradePlugin({ fetch, WebSocket: fakeWebSocketClass().WebSocket, log: () => {} })(api);
    as(2);
    const answer = await registered.check();
    expect(answer).toMatchObject({ ok: true });
    expect(answer.message).toMatch(/Production: not set up/);
    expect(fetch.calls.filter((c) => c.url.endsWith("/oauth/token")).map((c) => c.body.client_secret)).toEqual(["bea-secret"]);
  });

  it("serves the server's market data from the first Admin's production credentials, whoever asks", async () => {
    const fetch = brokerage();
    const { WebSocket, sockets } = fakeWebSocketClass();
    const { api, registered, as } = usersApi();
    createTastytradePlugin({ fetch, WebSocket, log: () => {} })(api);
    as(2);
    const pending = registered.source.quotes(["AAPL"]);
    await vi.advanceTimersByTimeAsync(0);
    sockets[0].handshake();
    sockets[0].server({ type: "FEED_DATA", channel: 1, data: ["Trade", ["Trade", "AAPL", 210.5, 1000, 1714426405535]] });
    expect(await pending).toMatchObject([{ symbol: "AAPL", price: 210.5 }]);
    expect(fetch.calls.filter((c) => c.url.endsWith("/oauth/token")).map((c) => c.body.client_secret)).toEqual(["ann-prod"]);
  });

  it("logs each User's hosts under their id, and the server's market data on its own", async () => {
    const logged = [];
    const { api, registered, as } = usersApi();
    createTastytradePlugin({ fetch: brokerage(), WebSocket: fakeWebSocketClass().WebSocket, log: (line) => logged.push(line) })(api);
    expect(logged).toEqual(["[tastytrade] Quotes and Price Bars: production (https://api.tastyworks.com)."]);
    as(2);
    await registered.broker.accounts();
    expect(logged[1]).toBe(
      "[tastytrade] User 2's orders and account data: sandbox (https://api.cert.tastyworks.com). Quotes and Price Bars: production (https://api.tastyworks.com)."
    );
  });
});
