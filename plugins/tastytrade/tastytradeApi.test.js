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

describe("classifying a refusal (#22): by HTTP status and error.code, never by message text", () => {
  const HTML_401 = { status: 401, text: "<html><title>401 Authorization Required</title></html>" };

  /** Fails `POST /oauth/token` with `answer`, and gives the error. */
  async function tokenFailure(answer) {
    const fetch = fakeFetch({ "POST /oauth/token": () => answer });
    const err = await api(fetch).get("/customers/me", { backoff: false }).catch((e) => e);
    expect(fetch.calls).toHaveLength(1);
    return err;
  }

  /** Answers `GET /customers/me` with `answer`, and gives the error and how many times the GET was sent. */
  async function getFailure(answer) {
    const fetch = fakeFetch({ "POST /oauth/token": () => tokenResponse("access-leak"), "GET /customers/me": () => answer });
    const err = await api(fetch).get("/customers/me", { backoff: false }).catch((e) => e);
    return { err, sent: fetch.calls.filter((c) => c.method === "GET").length };
  }

  describe("a /oauth/token failure shows only the HTTP status and tastytrade's code", () => {
    it("never its message", async () => {
      const err = await tokenFailure(json(403, { error: { code: "grant_forbidden", message: "Two-factor authentication must be enabled" } }));
      expect(err.reason).toBe("bad-credentials");
      expect(err.status).toBe(403);
      expect(err.code).toBe("grant_forbidden");
      expect(err.message).toContain("HTTP 403");
      expect(err.message).toContain("grant_forbidden");
      expect(err.message).not.toContain("Two-factor authentication must be enabled");
    });

    it("nor an OAuth2 error_description, which might echo a credential", async () => {
      const err = await tokenFailure(json(400, { error: "invalid_grant", error_description: "Refresh token test-refresh is revoked" }));
      expect(err.reason).toBe("bad-credentials");
      expect(err.message).toContain("HTTP 400");
      expect(err.message).toContain("invalid_grant");
      expect(err.message).not.toMatch(/revoked|test-refresh/);
    });

    it("a server error's too", async () => {
      const err = await tokenFailure(json(503, { error: { code: "unavailable", message: "Down for maintenance" } }));
      expect(err.reason).toBe("failed");
      expect(err.message).toContain("HTTP 503");
      expect(err.message).toContain("unavailable");
      expect(err.message).not.toContain("Down for maintenance");
    });

    it("invalid_credentials says the credentials may belong to the other environment", async () => {
      const err = await tokenFailure(json(401, { error: { code: "invalid_credentials", message: "Invalid credentials" } }));
      expect(err.reason).toBe("bad-credentials");
      expect(err.message).toContain("invalid_credentials");
      expect(err.message).toContain(
        "These credentials may belong to the other environment (sandbox and production use separate OAuth apps)."
      );
      expect(err.message).not.toContain("Invalid credentials");
    });

    it("nor a code that echoes a credential", async () => {
      const err = await tokenFailure(json(400, { error: "test-refresh" }));
      expect(err.reason).toBe("bad-credentials");
      expect(err.code).toBeUndefined();
      expect(`${err.message} ${err.stack}`).not.toContain("test-refresh");
    });

    it("a bare HTML 401 is the User-Agent turned away", async () => {
      const err = await tokenFailure(HTML_401);
      expect(err.reason).toBe("user-agent");
      expect(err.message).toContain("HTTP 401");
      expect(err.message).not.toContain("<html");
    });
  });

  describe("any other failure shows tastytrade's code and message, with a hint chosen by status", () => {
    it("a 401 with HTML and no code: the User-Agent was refused, not retried", async () => {
      const { err, sent } = await getFailure(HTML_401);
      expect(err.reason).toBe("user-agent");
      expect(err.message).toMatch(/User-Agent/);
      expect(sent).toBe(1);
    });

    it("a 401 with JSON: the access token wasn't accepted", async () => {
      const { err } = await getFailure(json(401, { error: { code: "token_invalid", message: "Token has expired" } }));
      expect(err.reason).toBe("bad-credentials");
      expect(err.message).toContain("token_invalid");
      expect(err.message).toContain("Token has expired");
    });

    it("invalid_credentials on any call says the credentials may belong to the other environment", async () => {
      const { err } = await getFailure(json(403, { error: { code: "invalid_credentials", message: "Invalid credentials" } }));
      expect(err.reason).toBe("bad-credentials");
      expect(err.message).toContain("Invalid credentials");
      expect(err.message).toContain("may belong to the other environment");
    });

    it("a 400: a bad parameter, not retried", async () => {
      const { err, sent } = await getFailure(json(400, { error: { code: "invalid_parameter", message: "start-date is required" } }));
      expect(err.reason).toBe("bad-request");
      expect(err.message).toMatch(/parameter/);
      expect(err.message).toContain("invalid_parameter");
      expect(err.message).toContain("start-date is required");
      expect(sent).toBe(1);
    });

    it("a 403: the grant's scope or the account's authority level, not retried", async () => {
      const { err, sent } = await getFailure(json(403, { error: { code: "insufficient_scope", message: "Access denied" } }));
      expect(err.reason).toBe("forbidden");
      expect(err.message).toMatch(/scope/);
      expect(err.message).toMatch(/authority level/);
      expect(err.message).toContain("insufficient_scope");
      expect(err.message).toContain("Access denied");
      expect(sent).toBe(1);
    });

    it("a 404: the wrong account number or the wrong environment, not retried", async () => {
      const { err, sent } = await getFailure(json(404, { error: { code: "record_not_found", message: "Account not found" } }));
      expect(err.reason).toBe("not-found");
      expect(err.message).toContain("Wrong account number, or the wrong environment.");
      expect(err.message).toContain("record_not_found");
      expect(err.message).toContain("Account not found");
      expect(sent).toBe(1);
    });

    it("a 422: tastytrade's message and each listed reason's, not retried", async () => {
      const { err, sent } = await getFailure(
        json(422, {
          error: {
            code: "preflight_check_failure",
            message: "One or more preflight checks failed",
            errors: [
              { code: "cant_buy_for_credit", message: "You cannot buy for a credit." },
              { code: "market_closed", message: "Market is closed" },
            ],
          },
        })
      );
      expect(err.reason).toBe("failed");
      expect(err.message).toBe(
        "tastytrade refused it (HTTP 422, preflight_check_failure): One or more preflight checks failed: You cannot buy for a credit: Market is closed."
      );
      expect(sent).toBe(1);
    });

    it("quote_streamer.customer_not_found_error: the login has no customer record", async () => {
      const { err } = await getFailure(json(404, { error: { code: "quote_streamer.customer_not_found_error", message: "Customer not found" } }));
      expect(err.reason).toBe("no-customer");
      expect(err.message).toMatch(/no customer record/i);
      expect(err.message).toContain("quote_streamer.customer_not_found_error");
      expect(err.message).toContain("Customer not found");
    });

    it("a 429 and a 5xx carry tastytrade's code and message too", async () => {
      const limited = await getFailure(json(429, { error: { code: "too_many_requests", message: "Slow down" } }));
      expect(limited.err.reason).toBe("rate-limited");
      expect(limited.err.message).toContain("too_many_requests");
      expect(limited.err.message).toContain("Slow down");
      const down = await getFailure(json(503, { error: { code: "unavailable", message: "Down for maintenance" } }));
      expect(down.err.reason).toBe("failed");
      expect(down.err.message).toContain("HTTP 503");
      expect(down.err.message).toContain("unavailable");
      expect(down.err.message).toContain("Down for maintenance");
    });

    it("reads the OAuth2 error and error_description shape too", async () => {
      const { err } = await getFailure(json(403, { error: "access_denied", error_description: "Scope missing" }));
      expect(err.reason).toBe("forbidden");
      expect(err.code).toBe("access_denied");
      expect(err.message).toContain("access_denied");
      expect(err.message).toContain("Scope missing");
    });

    it("leaves the code out, and keeps a message, when there's none", async () => {
      const { err } = await getFailure(json(404, {}));
      expect(err.reason).toBe("not-found");
      expect(err.message).toBe("tastytrade found nothing there (HTTP 404). Wrong account number, or the wrong environment.");
    });

    it("never echoes the access token or a credential tastytrade's message repeats", async () => {
      const { err } = await getFailure(json(400, { error: { code: "bad", message: "Bearer access-leak (test-secret, test-refresh) is odd" } }));
      expect(err.message).toContain("is odd");
      for (const secret of ["access-leak", "test-secret", "test-refresh"]) expect(`${err.message} ${err.stack}`).not.toContain(secret);
    });
  });

  describe("never from the message text", () => {
    for (const message of ["Please enable 2FA", "Two-factor authentication is required", "OTP missing"]) {
      it(`"${message}" with an unrelated code is classified by its status alone`, async () => {
        const onGet = await getFailure(json(403, { error: { code: "forbidden", message } }));
        expect(onGet.err.reason).toBe("forbidden");
        const onToken = await tokenFailure(json(401, { error: { code: "invalid_grant", message } }));
        expect(onToken.reason).toBe("bad-credentials");
      });
    }

    it('"Customer not found" with an unrelated code is no missing customer record', async () => {
      const { err } = await getFailure(json(404, { error: { code: "not_found", message: "Customer not found" } }));
      expect(err.reason).toBe("not-found");
      expect(err.message).not.toMatch(/no customer record/i);
    });

    it("a customer_not_found_error code only counts exactly", async () => {
      const { err } = await getFailure(json(404, { error: { code: "customer_not_found_error_v2", message: "x" } }));
      expect(err.reason).toBe("not-found");
    });

    it("a code in error_code doesn't count when error_description mentions two-factor", async () => {
      const err = await tokenFailure(json(401, { error_code: "invalid_grant", error_description: "two_factor_required" }));
      expect(err.reason).toBe("bad-credentials");
      expect(err.message).not.toContain("two_factor_required");
    });
  });
});

describe("the token lock (#20): a failed token call is never sent again by itself", () => {
  // A network failure's automatic check (#29) waits on a timer: never a real one here.
  beforeEach(() => vi.useFakeTimers({ toFake: FAKE_TIMERS }));
  afterEach(() => vi.useRealTimers());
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
        // A network failure is checked again by itself (#29); an HTTP failure waits for the person.
        expect(err.message).toMatch(what === "a network error" ? /will try again by itself/ : /until the credentials change or Check is pressed/);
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

describe("invalid_credentials (#30): the plugin stops at once and tells the user", () => {
  // Nothing here may wait on a real timer: a backoff or an automatic check would show as a call.
  beforeEach(() => vi.useFakeTimers({ toFake: FAKE_TIMERS }));
  afterEach(() => vi.useRealTimers());

  const INVALID = (status = 401) => json(status, { error: { code: "invalid_credentials", message: "Invalid credentials" } });
  const HINT = "These credentials may belong to the other environment (sandbox and production use separate OAuth apps).";
  const sent = (fetch) => fetch.calls.map((c) => `${c.method} ${new URL(c.url).pathname}`);

  /** Every kind of later call fails at once with `first`'s reason and hint, and nothing is ever sent again by itself. */
  async function expectLocked(client, fetch, first) {
    const before = fetch.calls.length;
    const later = await Promise.all([
      client.get("/customers/me").catch((e) => e),
      client.getPage("/accounts/x/transactions").catch((e) => e),
      client.send("POST", "/accounts/x/orders", { body: {} }).catch((e) => e),
      client.accessToken().catch((e) => e),
    ]);
    for (const err of later) {
      expect(err.reason).toBe(first.reason);
      expect(err.code).toBe("invalid_credentials");
      expect(err.message.startsWith(first.message)).toBe(true);
      expect(err.message).toContain(HINT);
      expect(err.message).toMatch(/until the credentials change or Check is pressed/);
      expect(err.message).not.toMatch(/by itself/);
    }
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
    expect(fetch.calls).toHaveLength(before);
  }

  it("a GET answered 401 invalid_credentials gets no retry and no new token, and locks the environment", async () => {
    const fetch = fakeFetch({ "POST /oauth/token": () => tokenResponse("a"), "GET /customers/me": () => INVALID() });
    const client = api(fetch);
    const first = await client.get("/customers/me").catch((e) => e);
    expect(first.reason).toBe("bad-credentials");
    expect(first.code).toBe("invalid_credentials");
    expect(first.message).toContain(HINT);
    expect(sent(fetch)).toEqual(["POST /oauth/token", "GET /customers/me"]);
    await expectLocked(client, fetch, first);
  });

  for (const status of [429, 503]) {
    it(`a GET answered ${status} invalid_credentials doesn't back off either`, async () => {
      const fetch = fakeFetch({ "POST /oauth/token": () => tokenResponse("a"), "GET /customers/me": () => INVALID(status) });
      const client = api(fetch);
      const first = await client.get("/customers/me").catch((e) => e);
      expect(sent(fetch)).toEqual(["POST /oauth/token", "GET /customers/me"]);
      await expectLocked(client, fetch, first);
    });
  }

  it("on /oauth/token it locks the same way", async () => {
    const fetch = fakeFetch({ "POST /oauth/token": () => INVALID() });
    const client = api(fetch);
    const first = await client.get("/customers/me").catch((e) => e);
    expect(first.code).toBe("invalid_credentials");
    expect(first.message).toContain(HINT);
    expect(sent(fetch)).toEqual(["POST /oauth/token"]);
    await expectLocked(client, fetch, first);
  });

  for (const method of ["POST", "PUT", "DELETE"]) {
    it(`on an order call (${method}) it locks the same way`, async () => {
      const fetch = fakeFetch({ "POST /oauth/token": () => tokenResponse("a"), [`${method} /accounts/x/orders/7`]: () => INVALID() });
      const client = api(fetch);
      const first = await client.send(method, "/accounts/x/orders/7", { body: {} }).catch((e) => e);
      expect(first.code).toBe("invalid_credentials");
      expect(sent(fetch)).toEqual(["POST /oauth/token", `${method} /accounts/x/orders/7`]);
      await expectLocked(client, fetch, first);
    });
  }

  it("a credentials change clears the lock", async () => {
    let creds = CREDENTIALS;
    const fetch = fakeFetch({
      "POST /oauth/token": () => tokenResponse("a"),
      "GET /customers/me": () => (creds === CREDENTIALS ? INVALID() : json(200, { data: { id: "me" } })),
    });
    const client = api(fetch, { credentials: () => creds });
    await client.get("/customers/me").catch(() => {});
    expect((await client.get("/customers/me").catch((e) => e)).code).toBe("invalid_credentials");
    creds = { ...CREDENTIALS, clientSecret: "other-secret" };
    expect(await client.get("/customers/me")).toEqual({ id: "me" });
    expect(sent(fetch)).toEqual(["POST /oauth/token", "GET /customers/me", "POST /oauth/token", "GET /customers/me"]);
  });

  it("Check clears the lock for one try, with a new token, and a refusal locks it again", async () => {
    let ok = false;
    let n = 0;
    const fetch = fakeFetch({
      "POST /oauth/token": () => tokenResponse(`access-${++n}`),
      "GET /customers/me": () => (ok ? json(200, { data: { id: "me" } }) : INVALID()),
    });
    const client = api(fetch);
    await client.get("/customers/me").catch(() => {});
    client.clearTokenLock();
    expect((await client.get("/customers/me").catch((e) => e)).code).toBe("invalid_credentials");
    expect((await client.get("/customers/me").catch((e) => e)).code).toBe("invalid_credentials");
    // The refused token was dropped: Check's try asked for a new one.
    expect(fetch.calls.filter((c) => c.method === "GET").map((c) => c.headers.authorization)).toEqual(["Bearer access-1", "Bearer access-2"]);
    ok = true;
    client.clearTokenLock();
    expect(await client.get("/customers/me")).toEqual({ id: "me" });
  });

  it("the other environment isn't affected", async () => {
    const fetch = fakeFetch({
      "POST /oauth/token": () => tokenResponse("a"),
      "GET /customers/me": (call) => (call.url.startsWith(BASE_URLS.production) ? INVALID() : json(200, { data: { id: "sandbox" } })),
    });
    const production = api(fetch);
    const sandbox = api(fetch, { environment: "sandbox" });
    await production.get("/customers/me").catch(() => {});
    expect((await production.get("/customers/me").catch((e) => e)).code).toBe("invalid_credentials");
    expect(await sandbox.get("/customers/me")).toEqual({ id: "sandbox" });
  });

  for (const [what, settle] of [
    ["succeeds, it doesn't lift the lock", (token) => token.resolve(tokenResponse("b"))],
    ["meets a network failure, it doesn't replace the lock with automatic checks", (token) => token.reject(new TypeError("fetch failed"))],
  ]) {
    it(`when a token call already under way as a call is refused ${what}`, async () => {
      let time = 0;
      const deferred = () => {
        const d = {};
        d.promise = new Promise((resolve, reject) => Object.assign(d, { resolve, reject }));
        return d;
      };
      const order = deferred();
      const token = deferred();
      let n = 0;
      const fetch = fakeFetch({
        "POST /oauth/token": () => (++n === 1 ? tokenResponse("a") : token.promise),
        "POST /accounts/x/orders": () => order.promise,
      });
      const client = api(fetch, { now: () => time });
      // An order is sent with the first token; while it waits, that token gets old and another is asked for.
      const sending = client.send("POST", "/accounts/x/orders").catch((e) => e);
      await vi.advanceTimersByTimeAsync(0);
      time += 11 * 60_000;
      const minting = client.accessToken().catch((e) => e);
      await vi.advanceTimersByTimeAsync(0);
      expect(n).toBe(2);
      order.resolve(INVALID());
      expect((await sending).code).toBe("invalid_credentials");
      settle(token);
      await minting;
      const later = await client.get("/customers/me").catch((e) => e);
      expect(later.code).toBe("invalid_credentials");
      expect(later.message).toMatch(/until the credentials change or Check is pressed/);
      await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
      expect(fetch.calls).toHaveLength(3);
      // Check's one try asks for a new token, not one minted while tastytrade was refusing.
      client.clearTokenLock();
      await client.accessToken().catch(() => {});
      expect(n).toBe(3);
    });
  }

  it("other JSON 401s still get one retry with a new token", async () => {
    let n = 0;
    const fetch = fakeFetch({
      "POST /oauth/token": () => tokenResponse(`access-${++n}`),
      "GET /customers/me": () => (n === 1 ? json(401, { error: { code: "unauthorized", message: "expired" } }) : json(200, { data: { id: "me" } })),
    });
    expect(await api(fetch).get("/customers/me")).toEqual({ id: "me" });
    expect(sent(fetch)).toEqual(["POST /oauth/token", "GET /customers/me", "POST /oauth/token", "GET /customers/me"]);
  });

  it("the person-facing text carries the hint and no secret, from the first failure and the lock alike", async () => {
    const SECRETS = ["test-secret", "test-refresh", "access-leak"];
    const echo = () => json(401, { error: { code: "invalid_credentials", message: "Invalid credentials test-secret test-refresh access-leak" } });
    const errors = [];
    for (const [routes, call] of [
      [{ "POST /oauth/token": echo }, (client) => client.get("/customers/me")],
      [{ "POST /oauth/token": () => tokenResponse("access-leak"), "GET /customers/me": echo }, (client) => client.get("/customers/me")],
      [{ "POST /oauth/token": () => tokenResponse("access-leak"), "POST /accounts/x/orders": echo }, (client) => client.send("POST", "/accounts/x/orders")],
    ]) {
      const client = api(fakeFetch(routes));
      errors.push(await call(client).catch((e) => e), await call(client).catch((e) => e));
    }
    for (const err of errors) {
      expect(err.code).toBe("invalid_credentials");
      expect(err.message).toContain(HINT);
      for (const secret of SECRETS) expect(`${err.message} ${err.stack}`).not.toContain(secret);
    }
  });
});

describe("re-checking by itself (#29): after a network failure, the token is asked for again with backoff", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: FAKE_TIMERS }));
  afterEach(() => vi.useRealTimers());

  const SECOND = 1_000;
  const MINUTE = 60_000;
  /** A client timed by the (faked) `performance.now`, as in production. */
  const client = (fetch, { random = () => 0.5, credentials = () => CREDENTIALS, environment = "production" } = {}) =>
    createTastytradeApi({ environment, credentials, fetch, random });
  /** The token calls' times, and the waits between them. */
  function tokenRoute(...answers) {
    const at = [];
    const handler = (call) => {
      at.push(Date.now());
      const answer = answers[Math.min(at.length, answers.length) - 1];
      return typeof answer === "function" ? answer(call) : answer;
    };
    handler.at = at;
    handler.waits = () => at.slice(1).map((t, i) => t - at[i]);
    return handler;
  }
  const NETWORK_FAILURES = {
    "a timeout": () => {
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    },
    "a connection refused": () => {
      throw new TypeError("fetch failed", { cause: Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:443"), { code: "ECONNREFUSED" }) });
    },
  };
  const HTTP_FAILURES = {
    "a 4xx": () => json(401, { error: "invalid_grant", error_description: "Grant revoked" }),
    "a 5xx": () => json(503, { error: { code: "unavailable", message: "Down" } }),
    "a 200 without a token": () => json(200, { token_type: "Bearer" }),
  };
  const OK = () => json(200, { data: { id: "me" } });

  for (const [what, answer] of Object.entries(NETWORK_FAILURES)) {
    it(`${what} schedules one check about 30s later, and the stored failure says so`, async () => {
      const route = tokenRoute(answer, () => tokenResponse("a"));
      const fetch = fakeFetch({ "POST /oauth/token": route });
      const api = client(fetch);
      expect((await api.accessToken().catch((e) => e)).reason).toBe("unreachable");
      await vi.advanceTimersByTimeAsync(10 * SECOND);
      const stored = await api.accessToken().catch((e) => e);
      expect(stored.reason).toBe("unreachable");
      expect(stored.message).toMatch(/will try again by itself in about 20 seconds/);
      for (const secret of ["test-secret", "test-refresh"]) expect(stored.message).not.toContain(secret);
      await vi.advanceTimersByTimeAsync(20 * SECOND - 1);
      expect(route.at).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(route.at).toHaveLength(2);
      expect(await api.accessToken()).toBe("a");
    });
  }

  for (const [what, answer] of Object.entries(HTTP_FAILURES)) {
    it(`${what} schedules nothing: the lock holds until the credentials change or Check is pressed`, async () => {
      const route = tokenRoute(answer);
      const api = client(fakeFetch({ "POST /oauth/token": route }));
      await api.accessToken().catch(() => {});
      await vi.advanceTimersByTimeAsync(24 * 60 * MINUTE);
      expect(route.at).toHaveLength(1);
      const stored = await api.accessToken().catch((e) => e);
      expect(stored.message).toMatch(/until the credentials change or Check is pressed/);
      expect(stored.message).not.toMatch(/by itself/);
    });
  }

  it("waits about 30s, 1m, 2m, 4m, 8m, then 15m at most between checks", async () => {
    const route = tokenRoute(NETWORK_FAILURES["a connection refused"]);
    const api = client(fakeFetch({ "POST /oauth/token": route }));
    await api.accessToken().catch(() => {});
    await vi.advanceTimersByTimeAsync(120 * MINUTE);
    expect(route.waits().slice(0, 8)).toEqual([30 * SECOND, MINUTE, 2 * MINUTE, 4 * MINUTE, 8 * MINUTE, 15 * MINUTE, 15 * MINUTE, 15 * MINUTE]);
  });

  it("jitters each wait by the random source, from 0.75 to 1.25 times its nominal length", async () => {
    const draws = [0, 1, 0.5, 0, 1, 0, 1];
    let i = 0;
    const route = tokenRoute(NETWORK_FAILURES["a timeout"]);
    const api = client(fakeFetch({ "POST /oauth/token": route }), { random: () => draws[i++ % draws.length] });
    await api.accessToken().catch(() => {});
    await vi.advanceTimersByTimeAsync(120 * MINUTE);
    expect(route.waits().slice(0, 7)).toEqual([
      22.5 * SECOND,
      1.25 * MINUTE,
      2 * MINUTE,
      3 * MINUTE,
      10 * MINUTE,
      11.25 * MINUTE,
      18.75 * MINUTE,
    ]);
  });

  it("between checks, no caller (REST, the account streamer, fill checks, DXLink's quote token) sends a token request", async () => {
    const route = tokenRoute(NETWORK_FAILURES["a timeout"]);
    const fetch = fakeFetch({ "POST /oauth/token": route, "GET /customers/me": OK, "GET /api-quote-tokens": OK });
    const api = client(fetch);
    await api.accessToken().catch(() => {});
    for (let s = 0; s < 29; s++) {
      await Promise.all([
        api.get("/customers/me", { backoff: false }).catch(() => {}),
        api.getPage("/accounts/x/transactions", { backoff: false }).catch(() => {}),
        api.get("/api-quote-tokens", { backoff: false }).catch(() => {}),
        api.send("POST", "/accounts/x/orders", { body: {} }).catch(() => {}),
        api.accessToken().catch(() => {}),
      ]);
      await vi.advanceTimersByTimeAsync(SECOND);
    }
    expect(fetch.calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(SECOND);
    expect(fetch.calls).toHaveLength(2);
  });

  it("while a check is under way, callers get the stored failure at once and start no other", async () => {
    /** @type {(answer: any) => void} */
    let answerCheck = () => {};
    const route = tokenRoute(NETWORK_FAILURES["a timeout"], () => new Promise((resolve) => (answerCheck = resolve)));
    const api = client(fakeFetch({ "POST /oauth/token": route }));
    await api.accessToken().catch(() => {});
    await vi.advanceTimersByTimeAsync(30 * SECOND);
    expect(route.at).toHaveLength(2);
    const during = await api.accessToken().catch((e) => e);
    expect(during.reason).toBe("unreachable");
    expect(during.message).toMatch(/trying again by itself now/);
    expect(route.at).toHaveLength(2);
    answerCheck(tokenResponse("a"));
    await vi.advanceTimersByTimeAsync(0);
    expect(await api.accessToken()).toBe("a");
    expect(route.at).toHaveLength(2);
  });

  it("a check that succeeds unlocks the environment and ends the schedule", async () => {
    const route = tokenRoute(NETWORK_FAILURES["a timeout"], NETWORK_FAILURES["a timeout"], () => tokenResponse("a"));
    const fetch = fakeFetch({ "POST /oauth/token": route, "GET /customers/me": OK });
    const api = client(fetch);
    await api.accessToken().catch(() => {});
    await vi.advanceTimersByTimeAsync(90 * SECOND);
    expect(route.waits()).toEqual([30 * SECOND, MINUTE]);
    expect(await api.get("/customers/me")).toEqual({ id: "me" });
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(route.at).toHaveLength(3);
  });

  it("a check that gets an HTTP failure ends the schedule and keeps the lock", async () => {
    const route = tokenRoute(NETWORK_FAILURES["a timeout"], HTTP_FAILURES["a 4xx"]);
    const api = client(fakeFetch({ "POST /oauth/token": route }));
    await api.accessToken().catch(() => {});
    await vi.advanceTimersByTimeAsync(24 * 60 * MINUTE);
    expect(route.at).toHaveLength(2);
    const stored = await api.accessToken().catch((e) => e);
    expect(stored.reason).toBe("bad-credentials");
    expect(stored.message).toMatch(/until the credentials change or Check is pressed/);
    expect(stored.message).not.toMatch(/by itself/);
  });

  it("a credentials change clears the schedule", async () => {
    let creds = CREDENTIALS;
    const route = tokenRoute(NETWORK_FAILURES["a timeout"], () => tokenResponse("a"));
    const api = client(fakeFetch({ "POST /oauth/token": route }), { credentials: () => creds });
    await api.accessToken().catch(() => {});
    creds = { ...CREDENTIALS, refreshToken: "new-refresh" };
    expect(await api.accessToken()).toBe("a");
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(route.at).toHaveLength(2);
  });

  it("a credentials change before the wait ends sends nothing with the old ones", async () => {
    let creds = CREDENTIALS;
    const route = tokenRoute(NETWORK_FAILURES["a timeout"]);
    const api = client(fakeFetch({ "POST /oauth/token": route }), { credentials: () => creds });
    await api.accessToken().catch(() => {});
    creds = { ...CREDENTIALS, refreshToken: "new-refresh" };
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(route.at).toHaveLength(1);
  });

  it("pressing Check clears the schedule", async () => {
    const route = tokenRoute(NETWORK_FAILURES["a timeout"], () => tokenResponse("a"));
    const api = client(fakeFetch({ "POST /oauth/token": route }));
    await api.accessToken().catch(() => {});
    api.clearTokenLock();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(route.at).toHaveLength(1);
  });

  it("pressing Check while a check is under way shares its one request", async () => {
    /** @type {(answer: any) => void} */
    let answerCheck = () => {};
    const route = tokenRoute(NETWORK_FAILURES["a timeout"], () => new Promise((resolve) => (answerCheck = resolve)));
    const api = client(fakeFetch({ "POST /oauth/token": route }));
    await api.accessToken().catch(() => {});
    await vi.advanceTimersByTimeAsync(30 * SECOND);
    api.clearTokenLock();
    const token = api.accessToken();
    answerCheck(tokenResponse("a"));
    expect(await token).toBe("a");
    expect(route.at).toHaveLength(2);
  });

  it("a lock on one environment doesn't affect the other", async () => {
    const route = tokenRoute((call) => (call.url.startsWith(BASE_URLS.production) ? NETWORK_FAILURES["a timeout"]() : tokenResponse("sandbox-token")));
    const fetch = fakeFetch({ "POST /oauth/token": route });
    const production = client(fetch);
    const sandbox = client(fetch, { environment: "sandbox" });
    await production.accessToken().catch(() => {});
    expect(await sandbox.accessToken()).toBe("sandbox-token");
    await vi.advanceTimersByTimeAsync(30 * SECOND);
    const urls = fetch.calls.map((c) => c.url);
    expect(urls).toEqual([`${BASE_URLS.production}/oauth/token`, `${BASE_URLS.sandbox}/oauth/token`, `${BASE_URLS.production}/oauth/token`]);
  });

  it("an error status whose body is cut off is an HTTP failure: no automatic check", async () => {
    const fetch = async () => ({ ok: false, status: 401, text: () => Promise.reject(new DOMException("The operation timed out.", "TimeoutError")) });
    const calls = vi.fn(fetch);
    const api = client(calls);
    expect((await api.accessToken().catch((e) => e)).reason).toBe("bad-credentials");
    await vi.advanceTimersByTimeAsync(24 * 60 * MINUTE);
    expect(calls).toHaveBeenCalledTimes(1);
  });

  it("a check that fails after the credentials changed doesn't replace the new ones' lock", async () => {
    let creds = CREDENTIALS;
    /** @type {(err: Error) => void} */
    let dropCheck = () => {};
    const route = tokenRoute(
      NETWORK_FAILURES["a timeout"],
      () => new Promise((_, reject) => (dropCheck = reject)),
      HTTP_FAILURES["a 4xx"],
      () => tokenResponse("a")
    );
    const api = client(fakeFetch({ "POST /oauth/token": route }), { credentials: () => creds });
    await api.accessToken().catch(() => {});
    await vi.advanceTimersByTimeAsync(30 * SECOND);
    expect(route.at).toHaveLength(2);
    creds = { ...CREDENTIALS, refreshToken: "new-refresh" };
    expect((await api.accessToken().catch((e) => e)).reason).toBe("bad-credentials");
    // The old check's connection drops only now, after the new credentials' failed login.
    dropCheck(new TypeError("fetch failed"));
    await vi.advanceTimersByTimeAsync(0);
    const stored = await api.accessToken().catch((e) => e);
    expect(stored.reason).toBe("bad-credentials");
    expect(stored.message).toMatch(/until the credentials change or Check is pressed/);
    await vi.advanceTimersByTimeAsync(24 * 60 * MINUTE);
    expect(route.at).toHaveLength(3);
  });

  it("credentials cleared before the wait ends drop the lock, so the same ones entered again get a fresh try", async () => {
    let creds = CREDENTIALS;
    const route = tokenRoute(NETWORK_FAILURES["a timeout"], () => tokenResponse("a"));
    const api = client(fakeFetch({ "POST /oauth/token": route }), { credentials: () => creds });
    await api.accessToken().catch(() => {});
    creds = {};
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(route.at).toHaveLength(1);
    creds = CREDENTIALS;
    expect(await api.accessToken()).toBe("a");
  });

  it("unrefs its timer, so it never keeps the process alive", async () => {
    vi.useRealTimers();
    const unref = vi.fn();
    const realSetTimeout = globalThis.setTimeout;
    const spy = vi.spyOn(globalThis, "setTimeout").mockImplementation((fn, ms) => Object.assign(realSetTimeout(() => {}, 0), { unref }));
    try {
      const api = client(fakeFetch({ "POST /oauth/token": NETWORK_FAILURES["a timeout"] }));
      await api.accessToken().catch(() => {});
      expect(spy).toHaveBeenCalledWith(expect.any(Function), 30 * SECOND);
      expect(unref).toHaveBeenCalled();
    } finally {
      spy.mockRestore();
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
    expect(err.message).toBe("tastytrade refused it (HTTP 422, preflight_check_failure): One or more preflight checks failed: You cannot buy for a credit.");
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
      if (what === "a network error") {
        // The GET's backoff sends no token call; only the automatic check does, 30s (×0.75–1.25)
        // after the failure (#29), once the GET has long given up.
        expect(route.at).toHaveLength(2);
        expect(route.waits()[0]).toBeGreaterThanOrEqual(22_500);
        expect(fetch.calls.map((c) => c.method)).toEqual(["POST", "POST"]);
        return;
      }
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
