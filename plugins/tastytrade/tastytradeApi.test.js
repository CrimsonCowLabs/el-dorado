import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { BASE_URLS, USER_AGENT, createTastytradeApi } from "./tastytradeApi.js";
import { fakeFetch, json, tokenResponse } from "./testing/fakeTastytrade.js";

const CREDENTIALS = { clientSecret: "test-secret", refreshToken: "test-refresh" };

function api(fetch, { now = () => 0, credentials = () => CREDENTIALS, environment = "production" } = {}) {
  return createTastytradeApi({ environment, credentials, fetch, monotonicNow: now });
}

describe("the tastytrade REST client", () => {
  it("sends a product/version User-Agent naming this plugin's version", () => {
    const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));
    expect(USER_AGENT).toBe(`el-dorado-tastytrade/${pkg.version}`);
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

  it("keeps an access token until it is 10 minutes old on the monotonic clock, whatever expires_in says", async () => {
    let time = 5_000;
    let n = 0;
    const fetch = fakeFetch({
      "POST /oauth/token": () => tokenResponse(`access-${++n}`, 3600),
      "GET /customers/me": () => json(200, { data: {} }),
    });
    const client = api(fetch, { now: () => time });
    await client.get("/customers/me");
    time += 9 * 60_000;
    await client.get("/customers/me");
    expect(await client.accessToken()).toBe("access-1");
    time += 60_000;
    await client.get("/customers/me");
    const bearers = fetch.calls.filter((c) => c.url.endsWith("/customers/me")).map((c) => c.headers.authorization);
    expect(bearers).toEqual(["Bearer access-1", "Bearer access-1", "Bearer access-2"]);
    expect(fetch.calls.filter((c) => c.url.endsWith("/oauth/token"))).toHaveLength(2);
  });

  it("measures token age on performance.now by default, not the wall clock", async () => {
    let n = 0;
    const fetch = fakeFetch({ "POST /oauth/token": () => tokenResponse(`access-${++n}`), "GET /customers/me": () => json(200, { data: {} }) });
    const client = createTastytradeApi({ environment: "production", credentials: () => CREDENTIALS, fetch });
    const perf = vi.spyOn(performance, "now").mockReturnValue(1_000);
    const wall = vi.spyOn(Date, "now").mockReturnValue(0);
    try {
      expect(await client.accessToken()).toBe("access-1");
      // The wall clock jumps an hour: the token is still young.
      wall.mockReturnValue(3_600_000);
      expect(await client.accessToken()).toBe("access-1");
      perf.mockReturnValue(1_000 + 10 * 60_000);
      expect(await client.accessToken()).toBe("access-2");
    } finally {
      perf.mockRestore();
      wall.mockRestore();
    }
  });

  it("never stores a refresh token from the token answer: each refresh sends the one from Settings", async () => {
    let time = 0;
    const fetch = fakeFetch({
      "POST /oauth/token": () =>
        json(200, { access_token: "a", refresh_token: "rotated-refresh", token_type: "Bearer", expires_in: 900 }),
    });
    const client = api(fetch, { now: () => time });
    await client.accessToken();
    time = 10 * 60_000;
    await client.accessToken();
    expect(fetch.calls.map((c) => c.body.refresh_token)).toEqual(["test-refresh", "test-refresh"]);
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

  describe("after a 401 to a token it still thought was good", () => {
    const UNAUTHORIZED = json(401, { error: { code: "unauthorized", message: "expired" } });

    it("a GET gets one new token and is sent once more", async () => {
      let n = 0;
      let first = true;
      const fetch = fakeFetch({
        "POST /oauth/token": () => tokenResponse(`access-${++n}`),
        "GET /customers/me": () => {
          if (first) {
            first = false;
            return UNAUTHORIZED;
          }
          return json(200, { data: { id: "me" } });
        },
      });
      expect(await api(fetch).get("/customers/me")).toEqual({ id: "me" });
      expect(fetch.calls.map((c) => `${c.method} ${c.headers.authorization ?? ""}`.trim())).toEqual([
        "POST",
        "GET Bearer access-1",
        "POST",
        "GET Bearer access-2",
      ]);
    });

    it("a GET answered 401 again stops there and fails with the reason", async () => {
      let n = 0;
      const fetch = fakeFetch({ "POST /oauth/token": () => tokenResponse(`access-${++n}`), "GET /customers/me": () => UNAUTHORIZED });
      const err = await api(fetch).getPage("/customers/me").catch((e) => e);
      expect(err.reason).toBe("bad-credentials");
      expect(err.status).toBe(401);
      expect(fetch.calls.map((c) => c.method)).toEqual(["POST", "GET", "POST", "GET"]);
    });

    it("a GET answered tastytrade's bare HTML 401 isn't sent again", async () => {
      const fetch = fakeFetch({
        "POST /oauth/token": () => tokenResponse("a"),
        "GET /customers/me": () => ({ status: 401, text: "<html><title>401 Authorization Required</title></html>" }),
      });
      const err = await api(fetch).get("/customers/me").catch((e) => e);
      expect(err.reason).toBe("user-agent");
      expect(fetch.calls.map((c) => c.method)).toEqual(["POST", "GET"]);
    });

    for (const method of ["POST", "PUT", "DELETE"]) {
      it(`a ${method} is never sent again, nor a new token asked for, and fails with the reason`, async () => {
        let n = 0;
        let time = 0;
        const fetch = fakeFetch({
          "POST /oauth/token": () => tokenResponse(`access-${++n}`),
          [`${method} /accounts/x/orders/7`]: () => UNAUTHORIZED,
          "GET /customers/me": () => json(200, { data: {} }),
        });
        const client = api(fetch, { now: () => time });
        const err = await client.send(method, "/accounts/x/orders/7", { body: {} }).catch((e) => e);
        expect(err.reason).toBe("bad-credentials");
        expect(err.status).toBe(401);
        expect(fetch.calls.map((c) => c.method)).toEqual(["POST", method]);
        // The refused token is dropped: the next call gets a new one.
        await client.get("/customers/me");
        expect(fetch.calls.at(-1).headers.authorization).toBe("Bearer access-2");
      });
    }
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

describe("the token lock (#20): a failed token call is never sent again by itself", () => {
  const tokenCalls = (fetch) => fetch.calls.filter((c) => c.url.endsWith("/oauth/token")).length;
  const FAILURES = {
    "an HTTP 4xx": () => json(401, { error_code: "invalid_grant", error_description: "Grant revoked" }),
    "an HTTP 5xx": () => json(503, { error: { code: "unavailable", message: "Down" } }),
    "a network error": () => {
      throw new TypeError("fetch failed");
    },
  };

  for (const [what, answer] of Object.entries(FAILURES)) {
    it(`after ${what}, every later call fails with the same reason and asks for no token`, async () => {
      let time = 0;
      const fetch = fakeFetch({ "POST /oauth/token": answer, "GET /customers/me": () => json(200, { data: {} }) });
      const client = api(fetch, { now: () => time });
      const first = await client.get("/customers/me").catch((e) => e);
      expect(first.reason).toBeDefined();
      time += 60 * 60_000;
      const later = await Promise.all([
        client.get("/customers/me").catch((e) => e),
        client.getPage("/customers/me").catch((e) => e),
        client.send("POST", "/accounts/x/orders", { body: {} }).catch((e) => e),
        client.accessToken().catch((e) => e),
      ]);
      for (const err of later) {
        expect(err.reason).toBe(first.reason);
        expect(err.message.startsWith(first.message)).toBe(true);
        expect(err.message).toMatch(/until the credentials change or Check is pressed/);
      }
      expect(tokenCalls(fetch)).toBe(1);
      expect(fetch.calls).toHaveLength(1);
    });
  }

  it("calls made while the failing token call is under way share its one request", async () => {
    const fetch = fakeFetch({ "POST /oauth/token": FAILURES["an HTTP 4xx"] });
    const client = api(fetch);
    const errs = await Promise.all([client.get("/a").catch((e) => e), client.get("/b").catch((e) => e), client.accessToken().catch((e) => e)]);
    expect(errs.map((e) => e.reason)).toEqual(["bad-credentials", "bad-credentials", "bad-credentials"]);
    expect(tokenCalls(fetch)).toBe(1);
  });

  it("locks when the new token after a GET's 401 is refused too", async () => {
    let n = 0;
    const fetch = fakeFetch({
      "POST /oauth/token": () => (++n === 1 ? tokenResponse("a") : json(401, { error: "invalid_grant" })),
      "GET /customers/me": () => json(401, { error: { code: "unauthorized", message: "expired" } }),
    });
    const client = api(fetch);
    expect((await client.get("/customers/me").catch((e) => e)).reason).toBe("bad-credentials");
    expect((await client.get("/customers/me").catch((e) => e)).reason).toBe("bad-credentials");
    expect(tokenCalls(fetch)).toBe(2);
  });

  it("clears when the client secret or refresh token changes in Settings", async () => {
    let creds = CREDENTIALS;
    const fetch = fakeFetch({
      "POST /oauth/token": (call) => (call.body.refresh_token === "new-refresh" ? tokenResponse("a") : json(401, { error: "invalid_grant" })),
      "GET /customers/me": () => json(200, { data: { id: "me" } }),
    });
    const client = api(fetch, { credentials: () => creds });
    await client.get("/customers/me").catch(() => {});
    await client.get("/customers/me").catch(() => {});
    expect(tokenCalls(fetch)).toBe(1);
    creds = { ...CREDENTIALS, refreshToken: "new-refresh" };
    expect(await client.get("/customers/me")).toEqual({ id: "me" });
    expect(tokenCalls(fetch)).toBe(2);
  });

  it("clears for one try when the connection check asks, and locks again if that fails", async () => {
    let ok = false;
    const fetch = fakeFetch({
      "POST /oauth/token": () => (ok ? tokenResponse("a") : json(401, { error: "invalid_grant" })),
      "GET /customers/me": () => json(200, { data: { id: "me" } }),
    });
    const client = api(fetch);
    await client.get("/customers/me").catch(() => {});
    client.clearTokenLock();
    await client.get("/customers/me").catch(() => {});
    await client.get("/customers/me").catch(() => {});
    expect(tokenCalls(fetch)).toBe(2);
    ok = true;
    client.clearTokenLock();
    expect(await client.get("/customers/me")).toEqual({ id: "me" });
    expect(tokenCalls(fetch)).toBe(3);
  });

  it("puts no secret or token in any message", async () => {
    const SECRETS = ["test-secret", "test-refresh", "access-leak"];
    const errors = [];
    for (const answer of [...Object.values(FAILURES), () => json(429, {}), () => json(200, { nope: true })]) {
      const client = api(fakeFetch({ "POST /oauth/token": answer }));
      errors.push(await client.get("/customers/me").catch((e) => e), await client.get("/customers/me").catch((e) => e));
    }
    const refused = fakeFetch({
      "POST /oauth/token": () => tokenResponse("access-leak"),
      "GET /customers/me": () => json(401, { error: { code: "unauthorized", message: "expired" } }),
      "POST /accounts/x/orders": () => json(401, { error: { code: "unauthorized", message: "expired" } }),
    });
    errors.push(await api(refused).get("/customers/me").catch((e) => e), await api(refused).send("POST", "/accounts/x/orders").catch((e) => e));
    for (const err of errors) {
      expect(err).toBeInstanceOf(Error);
      for (const secret of SECRETS) expect(`${err.message} ${err.stack}`).not.toContain(secret);
    }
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
