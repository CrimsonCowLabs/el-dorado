import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BASE_URLS, USER_AGENT, createTastytradeApi } from "./tastytradeApi.js";
import { fakeFetch, json, tokenResponse } from "./testing/fakeTastytrade.js";

const CREDENTIALS = { clientSecret: "test-secret", refreshToken: "test-refresh" };

function api(fetch, { now = () => 0, credentials = () => CREDENTIALS, environment = "production" } = {}) {
  return createTastytradeApi({ environment, credentials, fetch, now });
}

describe("the tastytrade REST client", () => {
  it("sends a product/version User-Agent naming this plugin's version", () => {
    const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));
    expect(USER_AGENT).toBe(`openterminal-tastytrade/${pkg.version}`);
  });

  it("exchanges the refresh token for an access token, then calls the API with it and the User-Agent", async () => {
    const fetch = fakeFetch({
      "POST /oauth/token": () => tokenResponse("access-1"),
      "GET /customers/me/accounts": () => json(200, { data: { items: [] } }),
    });
    expect(await api(fetch).get("/customers/me/accounts")).toEqual({ items: [] });

    const [token, call] = fetch.calls;
    expect(token.url).toBe(`${BASE_URLS.production}/oauth/token`);
    expect(token.headers["user-agent"]).toBe(USER_AGENT);
    expect(token.headers["content-type"]).toBe("application/json");
    expect(token.body).toEqual({ grant_type: "refresh_token", refresh_token: "test-refresh", client_secret: "test-secret" });
    expect(call.headers.authorization).toBe("Bearer access-1");
    expect(call.headers["user-agent"]).toBe(USER_AGENT);
  });

  it("uses the sandbox host for the sandbox environment", async () => {
    const fetch = fakeFetch({ "POST /oauth/token": () => tokenResponse("a"), "GET /customers/me": () => json(200, { data: {} }) });
    await api(fetch, { environment: "sandbox" }).get("/customers/me");
    expect(fetch.calls.map((c) => c.url)).toEqual([`${BASE_URLS.sandbox}/oauth/token`, `${BASE_URLS.sandbox}/customers/me`]);
  });

  it("keeps the 15-minute access token until shortly before it expires, then refreshes it", async () => {
    let time = 0;
    let n = 0;
    const fetch = fakeFetch({
      "POST /oauth/token": () => tokenResponse(`access-${++n}`, 900),
      "GET /customers/me": () => json(200, { data: {} }),
    });
    const client = api(fetch, { now: () => time });
    await client.get("/customers/me");
    time = 10 * 60_000;
    await client.get("/customers/me");
    time = 14.5 * 60_000;
    await client.get("/customers/me");
    const bearers = fetch.calls.filter((c) => c.url.endsWith("/customers/me")).map((c) => c.headers.authorization);
    expect(bearers).toEqual(["Bearer access-1", "Bearer access-1", "Bearer access-2"]);
  });

  it("shares one token refresh between calls made at the same time", async () => {
    const fetch = fakeFetch({ "POST /oauth/token": () => tokenResponse("a"), "GET /customers/me": () => json(200, { data: {} }) });
    const client = api(fetch);
    await Promise.all([client.get("/customers/me"), client.get("/customers/me")]);
    expect(fetch.calls.filter((c) => c.url.endsWith("/oauth/token"))).toHaveLength(1);
  });

  it("gets a new access token when the credentials change in Settings", async () => {
    let creds = CREDENTIALS;
    let n = 0;
    const fetch = fakeFetch({ "POST /oauth/token": () => tokenResponse(`access-${++n}`), "GET /customers/me": () => json(200, { data: {} }) });
    const client = api(fetch, { credentials: () => creds });
    await client.get("/customers/me");
    creds = { clientSecret: "new-secret", refreshToken: "new-refresh" };
    await client.get("/customers/me");
    expect(fetch.calls.at(-1).headers.authorization).toBe("Bearer access-2");
  });

  it("refreshes once and retries when the API answers 401 to a token it still thought was good", async () => {
    let n = 0;
    let first = true;
    const fetch = fakeFetch({
      "POST /oauth/token": () => tokenResponse(`access-${++n}`),
      "GET /customers/me": () => {
        if (first) {
          first = false;
          return json(401, { error: { code: "unauthorized", message: "expired" } });
        }
        return json(200, { data: { id: "me" } });
      },
    });
    expect(await api(fetch).get("/customers/me")).toEqual({ id: "me" });
  });

  describe("fails with a readable reason", () => {
    async function failure(fetch, opts) {
      try {
        await api(fetch, opts).get("/customers/me");
      } catch (err) {
        return err;
      }
      throw new Error("expected a failure");
    }

    it("when no credentials are set, without calling tastytrade", async () => {
      const fetch = fakeFetch({});
      const err = await failure(fetch, { credentials: () => ({ clientSecret: "", refreshToken: undefined }) });
      expect(err.reason).toBe("missing-credentials");
      expect(err.message).toMatch(/client secret and refresh token/i);
      expect(fetch.calls).toHaveLength(0);
    });

    it("when tastytrade rejects the client secret or refresh token", async () => {
      const err = await failure(
        fakeFetch({ "POST /oauth/token": () => json(401, { error_code: "invalid_grant", error_description: "Grant revoked" }) })
      );
      expect(err.reason).toBe("bad-credentials");
      expect(err.message).toMatch(/rejected the client secret or refresh token/i);
      expect(err.message).not.toContain("test-secret");
    });

    it("when two-factor authentication isn't enabled on the login", async () => {
      const err = await failure(
        fakeFetch({
          "POST /oauth/token": () =>
            json(403, { error: { code: "two_factor_required", message: "Two-factor authentication must be enabled" } }),
        })
      );
      expect(err.reason).toBe("two-factor");
      expect(err.message).toMatch(/two-factor/i);
    });

    it("when the login has no customer record", async () => {
      const err = await failure(
        fakeFetch({
          "POST /oauth/token": () => tokenResponse("a"),
          "GET /customers/me": () =>
            json(404, { error: { code: "quote_streamer.customer_not_found_error", message: "Customer not found" } }),
        })
      );
      expect(err.reason).toBe("no-customer");
      expect(err.message).toMatch(/no customer record/i);
    });

    it("when tastytrade turns away the User-Agent with its bare nginx 401", async () => {
      const err = await failure(
        fakeFetch({ "POST /oauth/token": () => ({ status: 401, text: "<html><title>401 Authorization Required</title></html>" }) })
      );
      expect(err.reason).toBe("user-agent");
    });

    it("when rate limited", async () => {
      const err = await failure(fakeFetch({ "POST /oauth/token": () => json(429, {}) }));
      expect(err.reason).toBe("rate-limited");
    });

    it("when tastytrade can't be reached", async () => {
      const err = await failure(async () => {
        throw new TypeError("fetch failed");
      });
      expect(err.reason).toBe("unreachable");
      expect(err.message).toMatch(/couldn't reach tastytrade/i);
    });
  });
});

describe("sending (orders, #207)", () => {
  it("sends a JSON body with the method, token, User-Agent and any extra header, and resolves to `data`", async () => {
    const fetch = fakeFetch({
      "POST /oauth/token": () => tokenResponse("access-1"),
      "POST /accounts/5WT0001/orders": () => json(201, { data: { order: { id: "7" } } }),
    });
    const data = await api(fetch).send("POST", "/accounts/5WT0001/orders", { body: { "order-type": "Limit" }, headers: { "Accept-Version": "20261012" } });
    expect(data).toEqual({ order: { id: "7" } });
    const call = fetch.calls[1];
    expect(call.method).toBe("POST");
    expect(call.body).toEqual({ "order-type": "Limit" });
    expect(call.headers).toMatchObject({
      authorization: "Bearer access-1",
      "user-agent": USER_AGENT,
      "content-type": "application/json",
      "accept-version": "20261012",
    });
  });

  it("sends extra headers on a GET too", async () => {
    const fetch = fakeFetch({ "POST /oauth/token": () => tokenResponse("a"), "GET /accounts/x/orders/live": () => json(200, { data: { items: [] }, pagination: null }) });
    await api(fetch).getPage("/accounts/x/orders/live", { headers: { "Accept-Version": "20261012" } });
    expect(fetch.calls[1].headers["accept-version"]).toBe("20261012");
  });

  it("fails with tastytrade's own reasons when it refuses an order", async () => {
    const fetch = fakeFetch({
      "POST /oauth/token": () => tokenResponse("a"),
      "POST /accounts/x/orders": () =>
        json(422, {
          error: {
            code: "preflight_check_failure",
            message: "One or more preflight checks failed",
            errors: [{ code: "cant_buy_for_credit", message: "You cannot buy for a credit." }],
          },
        }),
    });
    const err = await api(fetch).send("POST", "/accounts/x/orders", { body: {} }).catch((e) => e);
    expect(err.reason).toBe("failed");
    expect(err.status).toBe(422);
    expect(err.message).toBe("tastytrade refused it: One or more preflight checks failed: You cannot buy for a credit.");
  });
});
