import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BASE_URLS, USER_AGENT, createTastytradeApi } from "./tastytradeApi.js";
import { FAKE_TIMERS, fakeFetch, json, tokenResponse } from "./testing/fakeTastytrade.js";

const CREDENTIALS = { clientSecret: "test-secret", refreshToken: "test-refresh" };

function api(fetch, { now = () => 0, credentials = () => CREDENTIALS, environment = "production", random } = {}) {
  return createTastytradeApi({ environment, credentials, fetch, monotonicNow: now, ...(random ? { random } : {}) });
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

describe("backing off (#21): a GET that meets a rate limit, a server error or a network error is sent again", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: FAKE_TIMERS }));
  afterEach(() => vi.useRealTimers());

  /** A route answering each of `answers` in turn (the last one from then on), noting when each call came. */
  function answering(...answers) {
    const at = [];
    const handler = () => {
      at.push(Date.now());
      const answer = answers[Math.min(at.length, answers.length) - 1];
      return typeof answer === "function" ? answer() : answer;
    };
    handler.at = at;
    /** The waits between one call and the next. */
    handler.waits = () => at.slice(1).map((t, i) => t - at[i]);
    return handler;
  }

  /** Settles `promise` with every timer run, and gives its value or its error. */
  async function settle(promise) {
    const caught = promise.then(
      (value) => ({ value }),
      (error) => ({ error })
    );
    await vi.runAllTimersAsync();
    return caught;
  }

  const RATE_LIMITED = json(429, {});
  const OK = json(200, { data: { id: "me" } });

  it("a GET answered 429, 429, then 200 succeeds after two waits of about 1s and 2s", async () => {
    const route = answering(RATE_LIMITED, RATE_LIMITED, OK);
    const fetch = fakeFetch({ "POST /oauth/token": () => tokenResponse("a"), "GET /customers/me": route });
    const { value } = await settle(api(fetch, { random: () => 0.5 }).get("/customers/me"));
    expect(value).toEqual({ id: "me" });
    expect(route.waits()).toEqual([1_000, 2_000]);
  });

  it("jitters each wait by the random source, and the waits still grow", async () => {
    const draws = [0, 0.999, 0.999, 0];
    const route = answering(RATE_LIMITED, RATE_LIMITED, RATE_LIMITED, RATE_LIMITED, OK);
    const fetch = fakeFetch({ "POST /oauth/token": () => tokenResponse("a"), "GET /customers/me": route });
    const { value } = await settle(api(fetch, { random: () => draws.shift() }).get("/customers/me"));
    expect(value).toEqual({ id: "me" });
    const waits = route.waits();
    expect(waits).toHaveLength(4);
    // About 1s, 2s, 4s and 8s, but not exactly.
    [1_000, 2_000, 4_000, 8_000].forEach((nominal, i) => {
      expect(waits[i]).not.toBe(nominal);
      expect(waits[i]).toBeGreaterThanOrEqual(nominal * 0.5);
      expect(waits[i]).toBeLessThanOrEqual(nominal * 1.5);
    });
    for (let i = 1; i < waits.length; i++) expect(waits[i]).toBeGreaterThan(waits[i - 1]);
  });

  it("stops after the fifth attempt and fails with the last status", async () => {
    const route = answering(RATE_LIMITED, RATE_LIMITED, RATE_LIMITED, RATE_LIMITED, json(503, { error: { code: "unavailable", message: "Down" } }));
    const fetch = fakeFetch({ "POST /oauth/token": () => tokenResponse("a"), "GET /customers/me": route });
    const { error } = await settle(api(fetch, { random: () => 0.5 }).get("/customers/me"));
    expect(error.status).toBe(503);
    expect(error.reason).toBe("failed");
    expect(route.at).toHaveLength(5);
    expect(route.waits()).toEqual([1_000, 2_000, 4_000, 8_000]);
  });

  it("a GET of one page backs off the same way", async () => {
    const route = answering(RATE_LIMITED, json(200, { data: { items: [] }, pagination: { "total-pages": 1 } }));
    const fetch = fakeFetch({ "POST /oauth/token": () => tokenResponse("a"), "GET /accounts/x/transactions": route });
    const { value } = await settle(api(fetch, { random: () => 0.5 }).getPage("/accounts/x/transactions"));
    expect(value).toEqual({ data: { items: [] }, pagination: { "total-pages": 1 } });
    expect(route.at).toHaveLength(2);
  });

  for (const status of [500, 502, 503, 504]) {
    it(`retries an HTTP ${status} the same way`, async () => {
      const route = answering(json(status, {}), json(status, {}), OK);
      const fetch = fakeFetch({ "POST /oauth/token": () => tokenResponse("a"), "GET /customers/me": route });
      const { value } = await settle(api(fetch, { random: () => 0.5 }).get("/customers/me"));
      expect(value).toEqual({ id: "me" });
      expect(route.waits()).toEqual([1_000, 2_000]);
    });
  }

  it("retries a network error the same way, and fails as unreachable after the fifth", async () => {
    const route = answering(() => {
      throw new TypeError("fetch failed");
    });
    const fetch = fakeFetch({ "POST /oauth/token": () => tokenResponse("a"), "GET /customers/me": route });
    const { error } = await settle(api(fetch, { random: () => 0.5 }).get("/customers/me"));
    expect(error.reason).toBe("unreachable");
    expect(route.waits()).toEqual([1_000, 2_000, 4_000, 8_000]);
  });

  it("retries a GET that times out", async () => {
    let calls = 0;
    const fetch = async (url, init) => {
      if (url.endsWith("/oauth/token")) return new Response(tokenResponse("a").text, { status: 200 });
      if (++calls > 1) return new Response(OK.text, { status: 200 });
      // Never answers: only the request's timeout ends it.
      return new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason)));
    };
    // AbortSignal.timeout runs on Node's own timers, which can't be faked: this one waits for real
    // (50ms, then the shortest backoff, 750ms).
    vi.useRealTimers();
    const client = createTastytradeApi({ environment: "production", credentials: () => CREDENTIALS, fetch, timeoutMs: 50, random: () => 0 });
    expect(await client.get("/customers/me")).toEqual({ id: "me" });
    expect(calls).toBe(2);
  });

  it("retries a GET whose answer times out while its body is still arriving", async () => {
    let calls = 0;
    const fetch = async (url) => {
      if (url.endsWith("/oauth/token")) return new Response(tokenResponse("a").text, { status: 200 });
      if (++calls > 1) return new Response(OK.text, { status: 200 });
      return { ok: true, status: 200, text: () => Promise.reject(new DOMException("The operation timed out.", "TimeoutError")) };
    };
    const client = createTastytradeApi({ environment: "production", credentials: () => CREDENTIALS, fetch, random: () => 0.5 });
    const { value } = await settle(client.get("/customers/me"));
    expect(value).toEqual({ id: "me" });
    expect(calls).toBe(2);
  });

  it("a GET asked not to back off is sent once", async () => {
    const route = answering(RATE_LIMITED, OK);
    const fetch = fakeFetch({ "POST /oauth/token": () => tokenResponse("a"), "GET /customers/me": route });
    const { error } = await settle(api(fetch).get("/customers/me", { backoff: false }));
    expect(error.reason).toBe("rate-limited");
    expect(route.at).toHaveLength(1);
  });

  for (const method of ["POST", "PUT", "DELETE"]) {
    for (const [what, answer] of [
      ["a 429", () => RATE_LIMITED],
      ["a 5xx", () => json(503, {})],
      [
        "a network error",
        () => {
          throw new TypeError("fetch failed");
        },
      ],
    ]) {
      it(`a ${method} that meets ${what} is sent exactly once`, async () => {
        const route = answering(answer, OK);
        const fetch = fakeFetch({ "POST /oauth/token": () => tokenResponse("a"), [`${method} /accounts/x/orders/7`]: route });
        const { error } = await settle(api(fetch).send(method, "/accounts/x/orders/7", { body: {} }));
        expect(error).toBeDefined();
        expect(route.at).toHaveLength(1);
      });
    }
  }

  for (const [what, answer] of [
    ["a 429", () => RATE_LIMITED],
    ["a 5xx", () => json(503, {})],
    ["a 400", () => json(400, {})],
    [
      "a network error",
      () => {
        throw new TypeError("fetch failed");
      },
    ],
  ]) {
    it(`/oauth/token is sent exactly once on ${what}`, async () => {
      const route = answering(answer, tokenResponse("a"));
      const fetch = fakeFetch({ "POST /oauth/token": route, "GET /customers/me": () => OK });
      const { error } = await settle(api(fetch).get("/customers/me"));
      expect(error).toBeDefined();
      expect(route.at).toHaveLength(1);
      expect(fetch.calls.map((c) => c.method)).toEqual(["POST"]);
    });
  }

  for (const status of [400, 403, 404, 422]) {
    it(`a GET answered ${status} isn't sent again`, async () => {
      const route = answering(json(status, { error: { code: "nope", message: "No" } }), OK);
      const fetch = fakeFetch({ "POST /oauth/token": () => tokenResponse("a"), "GET /customers/me": route });
      const { error } = await settle(api(fetch).get("/customers/me"));
      expect(error.status).toBe(status);
      expect(route.at).toHaveLength(1);
    });
  }

  it("a 401's one retry with a new token isn't one of the attempts, and isn't made twice", async () => {
    let n = 0;
    const UNAUTHORIZED = json(401, { error: { code: "unauthorized", message: "expired" } });
    const route = answering(RATE_LIMITED, UNAUTHORIZED, RATE_LIMITED, RATE_LIMITED, RATE_LIMITED, UNAUTHORIZED, OK);
    const fetch = fakeFetch({ "POST /oauth/token": () => tokenResponse(`access-${++n}`), "GET /customers/me": route });
    const { error } = await settle(api(fetch, { random: () => 0.5 }).get("/customers/me"));
    // Five rate-limited or refused attempts plus the 401's one retry; the second 401 ends it.
    expect(error.status).toBe(401);
    expect(route.at).toHaveLength(6);
    expect(fetch.calls.filter((c) => c.method === "POST")).toHaveLength(2);
  });

  it("a 401's retry still leaves the GET all five attempts", async () => {
    let n = 0;
    const UNAUTHORIZED = json(401, { error: { code: "unauthorized", message: "expired" } });
    const route = answering(UNAUTHORIZED, RATE_LIMITED, RATE_LIMITED, RATE_LIMITED, RATE_LIMITED, OK);
    const fetch = fakeFetch({ "POST /oauth/token": () => tokenResponse(`access-${++n}`), "GET /customers/me": route });
    const { value } = await settle(api(fetch, { random: () => 0.5 }).get("/customers/me"));
    expect(value).toEqual({ id: "me" });
    expect(route.at).toHaveLength(6);
    expect(route.waits()).toEqual([0, 1_000, 2_000, 4_000, 8_000]);
  });
});
