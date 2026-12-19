import { AsyncLocalStorage } from "node:async_hooks";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRobinhoodPlugin, SETUP_STEPS } from "./server.js";
import { SIGN_IN_TTL_MS } from "./signIn.js";
import { answersFrom, book, stockQuote } from "./testing/fakeAccounts.js";
import { ACCOUNT_NUMBER, MCP_ACCOUNT_NUMBER, createFakeRobinhood } from "./testing/fakeRobinhood.js";

// The Plugin as the core runs it (#124): its routes over HTTP for the User who asks, its Setting,
// its setup steps and its connection check, against the fake MCP server.

const ORIGIN = "http://localhost:3000";
const [ADMIN, BEA] = [1, 2];

/** @type {import("node:http").Server[]} */
const servers = [];
beforeEach(() => vi.useFakeTimers({ now: Date.parse("2026-12-21T15:00:00Z"), toFake: ["Date"] }));
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
  vi.useRealTimers();
});

/** The Plugin in a stand-in for the core: per-user Settings in a map, a router that acts for the
 * User an `x-user` header names, and each User's reports kept. */
async function setup(options = {}) {
  const fake = createFakeRobinhood({ now: () => new Date(), ...options });
  const acting = new AsyncLocalStorage();
  const saved = new Map();
  const reports = [];
  const removed = [];
  const registered = {};
  const log = vi.fn();
  let down = false;
  const hooks = { onToken: async () => {} };
  const owner = (o) => (o?.server ? ADMIN : (o?.userId ?? acting.getStore()));
  const api = {
    pluginId: "robinhood",
    routePrefix: "/api/plugins/robinhood",
    registerSetting: (setting) => (registered.setting = setting),
    getSetting: (_key, o) => saved.get(owner(o)),
    setSetting: (_key, value, o) => void (value === "" ? saved.delete(owner(o)) : saved.set(owner(o), value)),
    actingUserId: () => acting.getStore(),
    registerSetupSteps: (steps) => (registered.steps = steps),
    registerConnectionCheck: (check) => (registered.check = check),
    registerRouter: (router) => (registered.router = router),
    registerBroker: (broker) => (registered.broker = broker),
    registerMarketDataSource: (source) => (registered.source = source),
    reportConnectionStatus: (status, o) => reports.push([owner(o), status]),
    onUserRemoved: (listener) => removed.push(listener),
  };
  const fetch = async (input, init) => {
    if (String(input).endsWith("/oauth/token")) await hooks.onToken();
    if (down) throw new TypeError("fetch failed");
    return fake.fetch(input, init);
  };
  createRobinhoodPlugin({ fetch, log })(api);
  const app = express();
  app.use((req, _res, next) => acting.run(Number(req.headers["x-user"]), next), registered.router);
  const server = app.listen(0, "127.0.0.1");
  servers.push(server);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (userId, path, body = {}, headers = { "content-type": "application/json" }) => {
    const res = await globalThis.fetch(base + path, { method: "POST", headers: { "x-user": String(userId), ...headers }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  const callback = async (userId, search) => {
    const res = await globalThis.fetch(`${base}/callback${search}`, { headers: { "x-user": String(userId) } });
    return { status: res.status, html: await res.text() };
  };
  /** Starts a sign-in and allows it at Robinhood: the address the browser comes back to. */
  const allowed = async (userId) => fake.allow((await post(userId, "/sign-in", { origin: ORIGIN })).body.url);
  const signIn = async (userId) => callback(userId, (await allowed(userId)).search);
  return {
    hooks, fake, api, saved, reports, registered, log, post, callback, allowed, signIn,
    removeUser: (userId) => (saved.delete(userId), removed.forEach((listener) => listener(userId))),
    goDown: () => (down = true),
    asUser: (userId, run) => acting.run(userId, run),
    check: (userId) => acting.run(userId, () => registered.check()),
  };
}

describe("the Robinhood plugin", () => {
  it("keeps each User's sign-in in one secret Setting only it saves", async () => {
    const { registered } = await setup();
    expect(registered.setting).toMatchObject({ key: "sign_in", type: "secret", perUser: true, managed: true });
  });

  it("tells the User, before they sign in, whose agreement and risk it is, which account can trade and that Robinhood may ask for approval", () => {
    const signInStep = SETUP_STEPS.findIndex((s) => s.action?.label === "Sign in with Robinhood");
    const before = SETUP_STEPS.slice(0, signInStep).map((s) => s.text).join("\n");
    expect(before).toMatch(/your own Robinhood Customer Agreement/);
    expect(before).toMatch(/you bear the risk of every trade El Dorado places/);
    expect(before).toMatch(/can only trade from that account/);
    expect(before).toMatch(/Robinhood may ask you to approve an order in its app before it is placed/);
    expect(before).toMatch(/ssh -L 3000:localhost:3000/);
    expect(SETUP_STEPS[signInStep].settings).toEqual(["sign_in"]);
  });

  it("says on a core too old to save a sign-in that it needs a newer one", async () => {
    const { api } = await setup();
    expect(() => createRobinhoodPlugin({ fetch: vi.fn() })({ ...api, setSetting: undefined })).toThrow(/needs Plugin API 2.8.0/);
  });
});

describe("signing in", () => {
  it("registers for this localhost address, opens Robinhood's page, and finishes with the lamp's answer ready", async () => {
    const t = await setup();
    const { status, body } = await t.post(BEA, "/sign-in", { origin: ORIGIN });
    expect(status).toBe(200);
    const { searchParams } = new URL(body.url);
    expect(searchParams.get("redirect_uri")).toBe("http://localhost:3000/callback");
    expect(searchParams.get("code_challenge_method")).toBe("S256");
    expect(searchParams.get("state")).toMatch(/^robinhood\.[\w-]{43}$/);
    expect(t.saved.size).toBe(0);

    const back = await t.fake.allow(body.url);
    expect(back.href).toMatch(/^http:\/\/localhost:3000\/callback\?/);
    const done = await t.callback(BEA, back.search);
    expect(done.status).toBe(200);
    expect(done.html).toContain('content="0;url=/settings/brokers/robinhood"');
    expect([...t.saved.keys()]).toEqual([BEA]);
    expect(t.reports).toEqual([[BEA, { ok: true, message: "Connected: 2 accounts, one of them the MCP account El Dorado can trade from. Whether Robinhood's quotes are real-time or delayed isn't confirmed." }]]);
  });

  it("starts only from localhost with its port, and says how to get there", async () => {
    const t = await setup();
    for (const origin of ["http://127.0.0.1:3000", "https://localhost:3000", "http://localhost", "http://box.local:3000", "http://localhost:3000/x", "http://localhost:3000@evil.example", undefined, 3]) {
      const { status, body } = await t.post(BEA, "/sign-in", { origin });
      expect(status, String(origin)).toBe(400);
      expect(body.error).toMatch(/only comes back to localhost/);
    }
    expect(t.fake.log.requests).toEqual([]);
  });

  it("takes only JSON, which a page on another origin can't send unasked", async () => {
    const t = await setup();
    await t.signIn(BEA);
    for (const path of ["/sign-in", "/sign-out"]) expect((await t.post(BEA, path, { origin: ORIGIN }, { "content-type": "text/plain" })).status).toBe(415);
    expect(t.saved.has(BEA)).toBe(true);
  });

  it("lets only the User who started a sign-in finish it, once", async () => {
    const t = await setup();
    const stolen = await t.allowed(BEA);
    const refused = await t.callback(ADMIN, stolen.search);
    expect(refused.status).toBe(400);
    expect(refused.html).toContain("isn&#39;t one you have under way");
    // Shown to anyone else, it is spent.
    expect((await t.callback(BEA, stolen.search)).status).toBe(400);
    expect(t.saved.size).toBe(0);

    const own = await t.allowed(BEA);
    expect((await t.callback(BEA, own.search)).status).toBe(200);
    expect((await t.callback(BEA, own.search)).status).toBe(400);
    expect(t.fake.log.grants).toEqual(["authorization_code"]);
  });

  it("gives up a sign-in after ten minutes, and the one before when another is started", async () => {
    const t = await setup();
    const slow = await t.allowed(BEA);
    vi.setSystemTime(Date.now() + SIGN_IN_TTL_MS);
    expect((await t.callback(BEA, slow.search)).status).toBe(400);
    const first = await t.allowed(BEA);
    const second = await t.allowed(BEA);
    expect((await t.callback(BEA, first.search)).status).toBe(400);
    expect((await t.callback(BEA, second.search)).status).toBe(200);
  });

  it("says why Robinhood turned the User down, and never runs what the address says", async () => {
    const t = await setup();
    const stateOf = async () => new URL((await t.post(BEA, "/sign-in", { origin: ORIGIN })).body.url).searchParams.get("state");
    expect((await t.callback(BEA, `?error=access_denied&state=${await stateOf()}`)).html).toContain("didn&#39;t let you sign in (access_denied)");
    const odd = await t.callback(BEA, `?error=${encodeURIComponent("<script>alert(1)</script>")}&state=${await stateOf()}`);
    expect(odd.status).toBe(400);
    expect(odd.html).not.toContain("<script>");
    expect((await t.callback(BEA, `?state=${await stateOf()}`)).status).toBe(400);
    expect((await t.callback(BEA, "?code=x")).status).toBe(400);
    expect(t.saved.size).toBe(0);
  });

  it("never answers, reports or logs a token", async () => {
    const t = await setup();
    const started = await t.post(BEA, "/sign-in", { origin: ORIGIN });
    const done = await t.callback(BEA, (await t.fake.allow(started.body.url)).search);
    vi.setSystemTime(Date.now() + 3600_000);
    t.fake.revokeRefreshTokens();
    const said = JSON.stringify([started, done, t.reports, await t.check(BEA), t.log.mock.calls]);
    expect(t.fake.log.issuedTokens).toHaveLength(2);
    for (const token of t.fake.log.issuedTokens) expect(said).not.toContain(token);
  });

  it("signs out one User alone", async () => {
    const t = await setup();
    await t.signIn(ADMIN);
    await t.signIn(BEA);
    expect(await t.post(BEA, "/sign-out")).toEqual({ status: 200, body: {} });
    expect(t.reports.at(-1)).toEqual([BEA, { ok: false, message: "Signed out of Robinhood." }]);
    expect(await t.check(BEA)).toMatchObject({ ok: false, message: expect.stringMatching(/^Signed out of Robinhood/) });
    expect(await t.check(ADMIN)).toMatchObject({ ok: true });
  });

  it("saves nothing for a User who signs out or is deleted while the sign-in finishes", async () => {
    const t = await setup();
    for (const leave of [() => t.post(BEA, "/sign-out"), async () => t.removeUser(BEA)]) {
      const back = await t.allowed(BEA);
      t.hooks.onToken = leave;
      expect((await t.callback(BEA, back.search)).html).toContain("before this sign-in finished");
      expect(t.saved.size).toBe(0);
    }
  });

  it("forgets a deleted User's started sign-in", async () => {
    const t = await setup();
    const back = await t.allowed(BEA);
    t.removeUser(BEA);
    expect((await t.callback(BEA, back.search)).status).toBe(400);
    expect(t.saved.size).toBe(0);
  });
});

describe("the Market Data Source (#127, #128, #129)", () => {
  const answers = (name, args) => answersFrom(book({ stockQuotes: [stockQuote("SPY", "600")], trades: { SPY: () => 600 } }))(name, args);

  it("serves quotes, every session's Price Bars and option chains with the first Admin's sign-in and nobody else's", async () => {
    const t = await setup({ answers });
    expect(t.registered.source).toEqual({ quotes: expect.any(Function), priceBars: expect.any(Function), priceBarSessions: "all", optionChains: expect.any(Function) });
    const bars = { symbol: "SPY", interval: "5m", from: Date.parse("2026-12-21T14:30:00Z") / 1000, sessions: "all" };
    await t.signIn(BEA);
    await expect(t.registered.source.quotes(["SPY"])).rejects.toThrow(/first Admin isn't signed in/);
    await expect(t.registered.source.priceBars(bars)).rejects.toThrow(/first Admin isn't signed in/);
    await expect(t.registered.source.optionChains({ symbol: "SPY" })).rejects.toThrow(/first Admin isn't signed in/);
    expect(t.fake.log.toolCalls.filter((c) => /quotes|historicals|option/.test(c.name))).toEqual([]);
    await t.signIn(ADMIN);
    expect(await t.registered.source.quotes(["SPY"])).toEqual([expect.objectContaining({ symbol: "SPY", price: 600 })]);
    vi.setSystemTime(Date.now() + 1000); // the pace
    expect(await t.registered.source.priceBars(bars)).toHaveLength(6);
    vi.setSystemTime(Date.now() + 1000);
    expect(await t.registered.source.optionChains({ symbol: "SPY" })).toBeNull();
    expect(t.fake.log.toolCalls.at(-1).name).toBe("get_option_chains");
    expect(t.fake.log.callers.slice(-3)).toEqual([2, 2, 2]);
  });

  it("turns the first Admin's row red once when Robinhood refuses their sign-in, whoever asked for the quote", async () => {
    const t = await setup({ answers });
    await t.signIn(ADMIN);
    t.reports.length = 0;
    t.fake.expireAccessTokens();
    t.fake.revokeRefreshTokens();
    const refused = [ADMIN, { ok: false, message: "Robinhood refused the sign-in (invalid_grant). Sign in again." }];
    await expect(t.asUser(BEA, () => t.registered.source.quotes(["SPY"]))).rejects.toThrow(/refused the first Admin's sign-in/);
    expect(t.reports).toEqual([refused]);
    vi.setSystemTime(Date.now() + 60_000);
    await expect(t.registered.source.quotes(["SPY"])).rejects.toThrow(/refused the first Admin's sign-in/);
    expect(t.reports).toEqual([refused]);
  });
});

describe("the connection check", () => {
  it("makes one read-only call with the asking User's sign-in, and names no account", async () => {
    const t = await setup();
    await t.signIn(ADMIN);
    await t.signIn(BEA);
    t.fake.log.toolCalls.length = t.fake.log.callers.length = 0;
    const answer = await t.check(BEA);
    expect(answer.ok).toBe(true);
    for (const number of [ACCOUNT_NUMBER, MCP_ACCOUNT_NUMBER]) expect(answer.message).not.toContain(number);
    expect(t.fake.log.toolCalls).toEqual([{ name: "get_accounts", arguments: {} }]);
    expect(t.fake.log.callers).toEqual([2]);
  });

  it("says which it is: signed out, refused or unreachable", async () => {
    const t = await setup();
    expect(await t.check(BEA)).toEqual({ ok: false, message: "Signed out of Robinhood. Click Sign in with Robinhood." });
    expect(t.fake.log.requests).toEqual([]);

    await t.signIn(BEA);
    t.fake.expireAccessTokens();
    t.fake.revokeRefreshTokens();
    expect(await t.check(BEA)).toEqual({ ok: false, message: "Robinhood refused the sign-in (invalid_grant). Sign in again." });

    t.goDown();
    expect(await t.check(BEA)).toEqual({ ok: false, message: "Robinhood can't be reached." });
  });
});
