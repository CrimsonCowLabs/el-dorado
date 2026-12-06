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
    registerBroker: () => {},
  };
  return { api, registered };
}

const PRODUCTION = { production_client_secret: "prod-secret", production_refresh_token: "prod-refresh" };

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("the tastytrade plugin", () => {
  it("declares a secret client secret and refresh token for production and for the sandbox", () => {
    const { api, registered } = fakeApi();
    createTastytradePlugin({ fetch: fakeFetch({}), WebSocket: fakeWebSocketClass().WebSocket })(api);
    expect(registered.settings.map((s) => [s.key, s.type])).toEqual([
      ["production_client_secret", "secret"],
      ["production_refresh_token", "secret"],
      ["sandbox_client_secret", "secret"],
      ["sandbox_refresh_token", "secret"],
    ]);
    expect(Object.keys(registered.source)).toEqual(["quotes"]);
    expect(typeof registered.check).toBe("function");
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
