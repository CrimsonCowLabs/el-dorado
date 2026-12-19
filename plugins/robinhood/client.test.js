import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_CALLS_AT_ONCE, createRobinhoodClient, packSignIn, unpackSignIn } from "./client.js";
import { RobinhoodError } from "./http.js";
import { MCP_URL, authorizeUrl, discover, exchangeCode, pkce, register } from "./oauth.js";
import { MCP_URL as GUARDED_MCP_URL } from "./probe/guard.js";
import { createFakeRobinhood } from "./testing/fakeRobinhood.js";

// Calling Robinhood's tools as a User or as the first Admin (#124), against the fake MCP server:
// whose token a call carries, and that a refresh token Robinhood replaces is never lost.

const NOW = Date.parse("2026-12-21T15:00:00Z");
const REDIRECT = "http://localhost:3000/callback";
const ADMIN = 1;
const BEA = 2;

beforeEach(() => vi.useFakeTimers({ now: NOW, toFake: ["Date"] }));
afterEach(() => vi.useRealTimers());

/** A client over a fake Robinhood, its sign-ins kept in a map as the core keeps them: "server" is the first Admin's. */
function setup(options = {}) {
  const fake = createFakeRobinhood({ now: () => new Date(), ...options });
  const saved = new Map();
  const rowOf = (who) => (who === "server" ? ADMIN : who);
  const store = {
    read: (who) => saved.get(rowOf(who)),
    save: vi.fn((who, value) => void (value === "" ? saved.delete(rowOf(who)) : saved.set(rowOf(who), value))),
  };
  const log = vi.fn();
  const onRefused = vi.fn();
  const hooks = { before: async (_url) => {} };
  const fetch = async (input, init) => {
    await hooks.before(String(input));
    return fake.fetch(input, init);
  };
  const make = () => createRobinhoodClient({ fetch, oauthServer: () => discover(fetch), store, onRefused, log });
  const client = make();
  /** Signs a User in, as the routes do. */
  const signIn = async (userId, into = client) => {
    const server = await discover(fake.fetch);
    const clientId = await register(fake.fetch, server, REDIRECT);
    const { verifier, challenge } = pkce();
    const back = await fake.allow(authorizeUrl(server, { clientId, redirectUri: REDIRECT, state: "s", challenge }));
    into.signIn(userId, clientId, await exchangeCode(fake.fetch, server, { clientId, code: back.searchParams.get("code"), verifier, redirectUri: REDIRECT }));
  };
  const refreshes = () => fake.log.grants.filter((g) => g === "refresh_token").length;
  return { fake, client, make, saved, store, log, onRefused, hooks, signIn, refreshes };
}

const later = (ms) => vi.setSystemTime(Date.now() + ms);
const reasonOf = (promise) => promise.then(() => "ok", (err) => (err instanceof RobinhoodError ? err.reason : err));

describe("the Robinhood client", () => {
  it("talks to the server the check script's guard names", () => {
    expect(MCP_URL).toBe(GUARDED_MCP_URL);
  });

  it("stops asking for as long as a 429 says, then goes on", async () => {
    const { client, fake, signIn } = setup({ rateLimitedCalls: [3] }); // after the handshake's two
    await signIn(BEA);
    const bea = client.asUser(BEA);
    expect(await reasonOf(bea.callTool("get_accounts"))).toBe("rate-limited");
    expect(await reasonOf(bea.callTool("get_accounts"))).toBe("rate-limited");
    expect(fake.log.rpc.filter((m) => m === "tools/call")).toHaveLength(1);
    later(3_000);
    expect(await reasonOf(bea.callTool("get_accounts"))).toBe("ok");
  });

  it("has only a few calls of one sign-in under way at once, and runs every one, failures included", async () => {
    let [under, most] = [0, 0];
    const { client, fake, signIn, hooks } = setup({ answers: (_name, args) => { if (args.fail) throw new Error("no"); } });
    await signIn(BEA);
    const bea = client.asUser(BEA);
    await bea.callTool("get_accounts");
    hooks.before = async () => {
      most = Math.max(most, ++under);
      await new Promise((resolve) => setTimeout(resolve, 5));
      under--;
    };
    const done = await Promise.allSettled(Array.from({ length: 11 }, (_, i) => bea.callTool("get_accounts", i < 5 ? { fail: true } : {})));
    expect(done.map((d) => d.status)).toEqual([...Array(5).fill("rejected"), ...Array(6).fill("fulfilled")]);
    expect(most).toBe(MAX_CALLS_AT_ONCE);
    expect(fake.log.toolCalls).toHaveLength(12);
  });

  it("calls a tool as each User with their own sign-in, and as the first Admin for the server", async () => {
    const { client, fake, signIn } = setup();
    await signIn(ADMIN);
    await signIn(BEA);
    const data = await client.asUser(BEA).callTool("get_accounts");
    expect(data.accounts).toHaveLength(2);
    await client.asUser(ADMIN).callTool("get_accounts");
    await client.asFirstAdmin().callTool("get_quotes", { symbols: ["SPY"] });
    await client.asUser(BEA).callTool("get_accounts");
    expect(fake.log.callers).toEqual([2, 1, 1, 2]);
    expect(fake.log.toolCalls[2]).toEqual({ name: "get_quotes", arguments: { symbols: ["SPY"] } });
    // One handshake for each sign-in, and no refresh: a new sign-in comes with an access token.
    expect(fake.log.rpc.filter((m) => m === "initialize")).toHaveLength(2);
    expect(fake.log.grants).toEqual(["authorization_code", "authorization_code"]);
  });

  it("refuses a User with no sign-in, asking nobody, and never borrows another's", async () => {
    const { client, fake, signIn } = setup();
    await signIn(ADMIN);
    const before = fake.log.requests.length;
    expect(client.asUser(BEA).signedIn()).toBe(false);
    expect(await reasonOf(client.asUser(BEA).callTool("get_accounts"))).toBe("signed-out");
    expect(fake.log.requests).toHaveLength(before);
  });

  it("refreshes an expired access token and saves the refresh token Robinhood gives in its place", async () => {
    const { client, saved, signIn, refreshes, make } = setup();
    await signIn(BEA);
    const first = saved.get(BEA);
    later(59 * 60_000 + 1);
    await client.asUser(BEA).callTool("get_accounts");
    expect(refreshes()).toBe(1);
    expect(saved.get(BEA)).not.toBe(first);
    // What was saved is enough for a server that has just started.
    await make().asUser(BEA).callTool("get_accounts");
    expect(refreshes()).toBe(2);
  });

  it("keeps the same refresh token when Robinhood gives no new one", async () => {
    const { client, saved, store, signIn } = setup({ rotates: false });
    await signIn(BEA);
    const first = saved.get(BEA);
    for (let i = 0; i < 2; i++) {
      later(3600_000);
      await client.asUser(BEA).callTool("get_accounts");
    }
    expect(saved.get(BEA)).toBe(first);
    expect(store.save).toHaveBeenCalledTimes(1);
  });

  it("refreshes once for calls made together, the first Admin's own and the server's included", async () => {
    const { client, fake, signIn, refreshes } = setup();
    await signIn(ADMIN);
    for (let round = 1; round <= 2; round++) {
      later(3600_000);
      await Promise.all([client.asUser(ADMIN), client.asFirstAdmin(), client.asUser(ADMIN)].map((c) => c.callTool("get_accounts")));
      expect(refreshes()).toBe(round);
    }
    expect(new Set(fake.log.callers)).toEqual(new Set([1]));
  });

  it("refreshes and calls again when Robinhood no longer takes the access token", async () => {
    const { client, fake, signIn, refreshes } = setup();
    await signIn(BEA);
    await client.asUser(BEA).callTool("get_accounts");
    fake.expireAccessTokens();
    await client.asUser(BEA).callTool("get_accounts");
    expect(refreshes()).toBe(1);
    // The 401 ran no tool, so each call ran once.
    expect(fake.log.toolCalls).toHaveLength(2);
  });

  it("says a refused sign-in is refused, and asks Robinhood no more until the User tries again", async () => {
    const { client, fake, signIn, refreshes, onRefused } = setup();
    await signIn(BEA);
    fake.revokeRefreshTokens();
    fake.expireAccessTokens();
    const bea = client.asUser(BEA);
    await expect(bea.callTool("get_accounts")).rejects.toThrow("Robinhood refused the sign-in (invalid_grant). Sign in again.");
    expect(onRefused).toHaveBeenCalledWith(BEA, expect.any(RobinhoodError));
    expect(await reasonOf(bea.callTool("get_accounts"))).toBe("refused");
    expect(refreshes()).toBe(1);
    bea.tryAgain();
    expect(await reasonOf(bea.callTool("get_accounts"))).toBe("refused");
    expect(refreshes()).toBe(2);
    await signIn(BEA);
    expect(await reasonOf(bea.callTool("get_accounts"))).toBe("ok");
  });

  it("doesn't hold an outage against the sign-in", async () => {
    const { client, signIn, hooks } = setup();
    await signIn(BEA);
    later(3600_000);
    hooks.before = async () => {
      throw new TypeError("fetch failed");
    };
    expect(await reasonOf(client.asUser(BEA).callTool("get_accounts"))).toBe("unreachable");
    hooks.before = async () => {};
    expect(await reasonOf(client.asUser(BEA).callTool("get_accounts"))).toBe("ok");
  });

  it("stops using a sign-in the moment its User signs out, even with a refresh under way", async () => {
    const { client, saved, signIn, hooks } = setup();
    await signIn(BEA);
    later(3600_000);
    hooks.before = async (url) => {
      if (url.endsWith("/oauth/token")) client.signOut(BEA);
    };
    await client.asUser(BEA).callTool("get_accounts").catch(() => {});
    // The new refresh token doesn't bring the sign-in back.
    expect(saved.has(BEA)).toBe(false);
    expect(await reasonOf(client.asUser(BEA).callTool("get_accounts"))).toBe("signed-out");
  });

  it("keeps a sign-in made while the old one was refreshing", async () => {
    const { client, saved, signIn, hooks } = setup();
    await signIn(BEA);
    later(3600_000);
    let replaced;
    hooks.before = async (url) => {
      if (!url.endsWith("/oauth/token")) return;
      hooks.before = async () => {};
      await signIn(BEA);
      replaced = saved.get(BEA);
    };
    await client.asUser(BEA).callTool("get_accounts");
    expect(saved.get(BEA)).toBe(replaced);
  });

  it("goes on with a new refresh token it couldn't save, logs so once without the token, and saves the next it can", async () => {
    const { client, fake, saved, store, log, signIn, refreshes, make } = setup();
    await signIn(BEA);
    const first = saved.get(BEA);
    const save = store.save.getMockImplementation();
    store.save.mockImplementation(() => {
      throw new Error("the Setting is set by environment");
    });
    for (let i = 1; i <= 2; i++) {
      later(3600_000);
      await client.asUser(BEA).callTool("get_accounts");
      expect(refreshes()).toBe(i);
    }
    expect(log).toHaveBeenCalledTimes(1);
    for (const token of fake.log.issuedTokens) expect(log.mock.calls[0][0]).not.toContain(token);
    expect(saved.get(BEA)).toBe(first);

    store.save.mockImplementation(save);
    later(3600_000);
    await client.asUser(BEA).callTool("get_accounts");
    expect(saved.get(BEA)).not.toBe(first);
    expect(await reasonOf(make().asUser(BEA).callTool("get_accounts"))).toBe("ok");
  });

  it("reads a tool's answer from an event stream, and starts a new session when Robinhood ends one", async () => {
    const { client, fake, signIn } = setup({ streams: true, keepsSessions: true });
    await signIn(BEA);
    expect((await client.asUser(BEA).callTool("get_accounts")).accounts).toHaveLength(2);
    fake.endMcpSessions();
    expect((await client.asUser(BEA).callTool("get_accounts")).accounts).toHaveLength(2);
    expect(fake.log.rpc.filter((m) => m === "initialize")).toHaveLength(2);
    expect(fake.log.toolCalls).toHaveLength(2);
  });

  it("passes on a tool's own error and a 429 with how long to wait", async () => {
    const { client, signIn } = setup({ rateLimitedCalls: [4] });
    await signIn(BEA);
    const bea = client.asUser(BEA);
    await expect(bea.callTool("get_quotes", { symbols: ["no such"] })).rejects.toMatchObject({ reason: "tool", message: "Robinhood answered: Unknown symbol." });
    await expect(bea.callTool("get_accounts")).rejects.toMatchObject({ reason: "rate-limited", retryAfterMs: 3000 });
  });
});

describe("a saved sign-in", () => {
  it("holds the client id and refresh token, whatever characters they have", () => {
    const signIn = { clientId: "client:1 a", refreshToken: "r/+:=é" };
    expect(unpackSignIn(packSignIn(signIn))).toEqual(signIn);
  });

  it("is none when it isn't one", () => {
    for (const value of [undefined, "", "pasted-token", "a:b:c", ":b", "a:", "%:%"]) expect(unpackSignIn(value)).toBeNull();
  });
});
