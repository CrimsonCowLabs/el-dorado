import { describe, expect, it } from "vitest";
import { checkConnection } from "./connectionCheck.js";
import { createTastytradeApi } from "./tastytradeApi.js";
import { fakeFetch, json, quoteTokenResponse, tokenResponse } from "./testing/fakeTastytrade.js";

const SET = { clientSecret: "s", refreshToken: "r" };
const UNSET = {};

const ACCOUNTS = json(200, {
  data: {
    items: [
      { account: { "account-number": "5WT00001", nickname: "Individual" }, "authority-level": "owner" },
      { account: { "account-number": "5WT00002", nickname: "Roth IRA" }, "authority-level": "owner" },
    ],
  },
});

function healthyRoutes(quoteToken = quoteTokenResponse()) {
  return {
    "POST /oauth/token": () => tokenResponse("a"),
    "GET /customers/me": () => json(200, { data: { id: "me" } }),
    "GET /customers/me/accounts": () => ACCOUNTS,
    "GET /api-quote-tokens": () => quoteToken,
  };
}

function apis({ production = SET, sandbox = UNSET, productionFetch, sandboxFetch }) {
  return {
    production: createTastytradeApi({ environment: "production", credentials: () => production, fetch: productionFetch ?? fakeFetch({}) }),
    sandbox: createTastytradeApi({ environment: "sandbox", credentials: () => sandbox, fetch: sandboxFetch ?? fakeFetch({}) }),
  };
}

describe("the tastytrade connection check", () => {
  it("fails, saying what to set, when neither environment has credentials", async () => {
    const result = await checkConnection(apis({ production: UNSET }));
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/client secret and refresh token/i);
  });

  it("reports production's accounts and a real-time quote feed", async () => {
    const result = await checkConnection(apis({ productionFetch: fakeFetch(healthyRoutes()) }));
    expect(result).toEqual({
      ok: true,
      message: 'Production: connected, 2 accounts; quotes stream in real time (DXLink level "api"). Sandbox: not set up.',
    });
  });

  it("says so when tastytrade hands out a delayed quote feed", async () => {
    const delayed = quoteTokenResponse("t", { url: "wss://dxlink.test/delayed", level: "demo" });
    const result = await checkConnection(apis({ productionFetch: fakeFetch(healthyRoutes(delayed)) }));
    expect(result.ok).toBe(true);
    expect(result.message).toContain('quotes are delayed (DXLink level "demo")');
  });

  it("checks the sandbox's accounts but never asks it for quotes", async () => {
    const sandboxFetch = fakeFetch(healthyRoutes());
    const result = await checkConnection(apis({ production: UNSET, sandbox: SET, sandboxFetch }));
    expect(result).toEqual({
      ok: true,
      message: "Production: not set up, so no quotes. Sandbox: connected, 2 accounts.",
    });
    expect(sandboxFetch.calls.some((c) => c.url.endsWith("/api-quote-tokens"))).toBe(false);
  });

  it("fails with each environment's readable reason", async () => {
    const result = await checkConnection(
      apis({
        sandbox: SET,
        productionFetch: fakeFetch({ "POST /oauth/token": () => json(401, { error: "invalid_grant" }) }),
        sandboxFetch: fakeFetch(healthyRoutes()),
      })
    );
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/^Production: tastytrade rejected the client secret or refresh token/);
    expect(result.message).toContain("Sandbox: connected, 2 accounts.");
  });

  it("tries the token once more each time it runs, after a failed token call locked the client", async () => {
    let ok = false;
    const productionFetch = fakeFetch({ ...healthyRoutes(), "POST /oauth/token": () => (ok ? tokenResponse("a") : json(401, { error: "invalid_grant" })) });
    const both = apis({ productionFetch });
    const tokenCalls = () => productionFetch.calls.filter((c) => c.url.endsWith("/oauth/token")).length;

    expect((await checkConnection(both)).ok).toBe(false);
    expect(tokenCalls()).toBe(1);
    // Locked: other callers send nothing.
    await expect(both.production.get("/customers/me")).rejects.toThrow(/rejected the client secret/);
    expect(tokenCalls()).toBe(1);

    expect((await checkConnection(both)).ok).toBe(false);
    expect(tokenCalls()).toBe(2);
    await both.production.get("/customers/me").catch(() => {});
    expect(tokenCalls()).toBe(2);

    ok = true;
    expect((await checkConnection(both)).ok).toBe(true);
    expect(tokenCalls()).toBe(3);
  });

  it("reports a server error or rate limit at once rather than backing off past the core's 15 seconds", async () => {
    const productionFetch = fakeFetch({
      ...healthyRoutes(),
      "GET /customers/me": () => json(503, {}),
      "GET /customers/me/accounts": () => json(429, {}),
      "GET /api-quote-tokens": () => json(503, {}),
    });
    const result = await checkConnection(apis({ productionFetch }));
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/^Production: tastytrade is rate limiting/);
    expect(productionFetch.calls.filter((c) => c.method === "GET")).toHaveLength(3);
  });

  it("names a missing customer record from the quote-token call, over a bare failure of another call", async () => {
    const routes = {
      ...healthyRoutes(),
      "GET /customers/me": () => json(404, { error: { code: "not_found", message: "Not found" } }),
      "GET /api-quote-tokens": () => json(404, { error: { code: "quote_streamer.customer_not_found_error", message: "nope" } }),
    };
    const result = await checkConnection(apis({ productionFetch: fakeFetch(routes) }));
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/no customer record/i);
  });
});
