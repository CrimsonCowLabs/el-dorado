import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ACCOUNT_NUMBER, ALLOWLIST, MCP_ACCOUNT_NUMBER, BALANCES, createFakeRobinhood, OPTION_ID, OPTION_OCC, POSITION } from "../testing/fakeRobinhood.js";
import { main } from "./cli.js";
import { PACE_MS } from "./pacing.js";

/** Whether this machine has an IPv6 loopback to listen on. */
const hasIpv6Loopback = await new Promise((resolve) => {
  const server = createServer();
  server.once("error", () => resolve(false));
  server.listen(0, "::1", () => server.close(() => resolve(true)));
});

/** @type {string[]} */
const tempDirs = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A checkout with an empty data folder, and a clock that sleeping moves on. */
function setup({ allowlist = ALLOWLIST, fake: fakeOptions = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), "robinhood-probe-"));
  tempDirs.push(root);
  const dataDir = join(root, "data", "probe", "robinhood");
  if (allowlist) {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(join(dataDir, "allowlist.json"), JSON.stringify({ tools: allowlist }));
  }
  let clock = Date.parse("2026-12-15T15:00:00Z");
  const now = () => new Date(clock);
  /** @type {number[]} */
  const sleeps = [];
  const sleep = async (/** @type {number} */ ms) => {
    sleeps.push(ms);
    clock += ms;
  };
  const fake = createFakeRobinhood({ now, ...fakeOptions });
  /** @type {string[]} */
  const out = [];
  /** @type {string[]} */
  const err = [];
  /** @type {string[]} */
  const opened = [];
  const deps = {
    root,
    fetch: fake.fetch,
    now,
    sleep,
    openBrowser: async (/** @type {string} */ url) => {
      opened.push(url);
      await fake.browser(url);
    },
    stdout: (/** @type {string} */ line) => out.push(line),
    stderr: (/** @type {string} */ line) => err.push(line),
    signInWaitMs: 5000,
  };
  const run = (/** @type {string[]} */ args) => main(args, deps);
  const records = (/** @type {string} */ mode) => {
    const dir = join(dataDir, mode);
    return existsSync(dir) ? readdirSync(dir).sort().map((n) => JSON.parse(readFileSync(join(dir, n), "utf8"))) : [];
  };
  return { root, dataDir, fake, run, out, err, opened, sleeps, records, deps, tokenFile: join(dataDir, "oauth.json") };
}

describe("signing in", () => {
  it("registers a public client named El Dorado, signs in with PKCE S256 through the browser and keeps the refresh token with mode 0600", async () => {
    const t = setup();
    expect(await t.run(["sign-in", "--port", "0"])).toBe(0);

    expect(t.fake.log.registrations).toHaveLength(1);
    const registration = t.fake.log.registrations[0];
    expect(registration.client_name).toBe("El Dorado");
    expect(registration.token_endpoint_auth_method).toBe("none");
    expect(registration.grant_types).toEqual(["authorization_code", "refresh_token"]);
    expect(registration.redirect_uris[0]).toMatch(/^http:\/\/localhost:\d+\/callback$/);

    expect(t.opened).toHaveLength(1);
    const authorizeUrl = new URL(t.opened[0]);
    expect(authorizeUrl.origin + authorizeUrl.pathname).toBe("https://agent.robinhood.com/oauth/authorize");
    expect(authorizeUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorizeUrl.searchParams.get("state")).toBeTruthy();
    expect(t.fake.log.grants).toEqual(["authorization_code"]);

    const stored = JSON.parse(readFileSync(t.tokenFile, "utf8"));
    expect(stored.tokens.refresh_token).toMatch(/^fake-refresh-/);
    expect(stored.clientInformation.client_id).toBe("client-1");
    expect(statSync(t.tokenFile).mode & 0o777).toBe(0o600);
    expect(t.out.join("\n")).not.toContain(stored.tokens.refresh_token);
  });

  it.skipIf(!hasIpv6Loopback)("takes the callback when the browser reaches localhost over IPv6 (::1)", async () => {
    const t = setup();
    t.deps.openBrowser = async (url) => {
      const location = (await t.fake.fetch(url, { redirect: "manual" })).headers.get("location") ?? "";
      await globalThis.fetch(location.replace("//localhost:", "//[::1]:"));
    };
    expect(await t.run(["sign-in", "--port", "0"])).toBe(0);
    expect(t.fake.log.grants).toEqual(["authorization_code"]);
  });

  it("refreshes the stored token on a later run without opening the browser, keeping the rotated one", async () => {
    const t = setup();
    await t.run(["sign-in", "--port", "0"]);
    const first = JSON.parse(readFileSync(t.tokenFile, "utf8")).tokens.refresh_token;

    expect(await t.run(["check", "--port", "0"])).toBe(0);
    expect(t.opened).toHaveLength(1);
    expect(t.fake.log.registrations).toHaveLength(1);
    expect(t.fake.log.grants).toEqual(["authorization_code", "refresh_token"]);
    const stored = JSON.parse(readFileSync(t.tokenFile, "utf8"));
    expect(stored.tokens.refresh_token).not.toBe(first);
    expect(stored.refreshedAt).toBeTruthy();
    expect(t.records("check")[0].auth).toBe("refreshed");
  });

  it("signs in through the browser again on sign-in, though a refresh token is stored", async () => {
    const t = setup();
    await t.run(["sign-in", "--port", "0"]);
    expect(await t.run(["sign-in", "--port", "0"])).toBe(0);
    expect(t.opened).toHaveLength(2);
    expect(t.fake.log.grants).toEqual(["authorization_code", "authorization_code"]);
  });

  it("signs in through the browser again when the refresh token was revoked", async () => {
    const t = setup();
    await t.run(["sign-in", "--port", "0"]);
    t.fake.revokeRefreshTokens();
    expect(await t.run(["check", "--port", "0"])).toBe(0);
    expect(t.opened).toHaveLength(2);
    expect(t.records("check")[0].auth).toBe("signed-in");
  });

  it("refreshes mid-run when the server stops taking the access token", async () => {
    const t = setup();
    await t.run(["sign-in", "--port", "0"]);
    const realFetch = t.fake.fetch;
    let posts = 0;
    t.deps.fetch = async (input, init) => {
      if (String(input).endsWith("/mcp/trading") && init?.method === "POST" && ++posts === 4) t.fake.expireAccessTokens();
      return realFetch(input, init);
    };
    expect(await t.run(["check", "--port", "0"])).toBe(0);
    expect(t.fake.log.grants.filter((g) => g === "refresh_token").length).toBeGreaterThanOrEqual(2);
    expect(t.records("check")[0].calls.filter((c) => c.error)).toEqual([]);
  });
});

describe("a check run", () => {
  it("with no allowlist yet, records tools/list, calls nothing and writes a suggested allowlist without order tools", async () => {
    const t = setup({ allowlist: null });
    expect(await t.run(["check", "--port", "0"])).toBe(0);
    expect(t.fake.log.toolCalls).toEqual([]);
    const [record] = t.records("check");
    expect(record.tools.map((tool) => tool.name)).toContain("get_quotes");
    expect(record.allowlist).toBeNull();
    const suggested = JSON.parse(readFileSync(join(t.dataDir, "allowlist.suggested.json"), "utf8"));
    expect(suggested.tools).toEqual(expect.arrayContaining(["get_quotes", "get_historicals", "get_accounts"]));
    for (const name of ["place_order", "cancel_order", "review_ticket", "get_watchlist"]) expect(suggested.tools).not.toContain(name);
    expect(t.out.join("\n")).toMatch(/No allowlist yet/);
  });

  it("records the full tools/list and each read-only call, and analyses them", async () => {
    const t = setup();
    expect(await t.run(["check", "--port", "0"])).toBe(0);
    const [record] = t.records("check");

    expect(record.tools).toHaveLength(13);
    expect(record.tools.find((tool) => tool.name === "get_historicals").inputSchema.properties.interval.enum).toEqual(["5minute", "hour", "day"]);
    expect(record.tools.find((tool) => tool.name === "get_quotes").annotations).toEqual({ readOnlyHint: true, destructiveHint: false });
    expect(record.server.version.name).toBe("robinhood-fake");
    expect(record.ranAt.et).toBe("2026-12-15 10:00");

    expect(record.mapping).toEqual({
      quotes: "get_quotes",
      historicals: "get_historicals",
      optionChain: "get_option_chain",
      optionInstruments: "get_option_instruments",
      optionQuote: "get_option_market_data",
      accounts: "get_accounts",
      balances: "get_portfolio",
      positions: "get_positions",
    });

    // Quotes for SPY and AAPL, their timestamps against the local clock.
    expect(t.fake.log.toolCalls[0]).toEqual({ name: "get_quotes", arguments: { symbols: ["SPY", "AAPL"] } });
    const quoteTimes = record.analysis.quotes[0].timestamps;
    expect(quoteTimes).toHaveLength(2);
    expect(quoteTimes[0].behindLocalClockSeconds).toBeGreaterThanOrEqual(2);

    // Every interval offered at the default bounds, then every bounds at 5minute, and the sessions the bars cover.
    const history = t.fake.log.toolCalls.filter((c) => c.name === "get_historicals").map((c) => c.arguments);
    expect(history).toEqual([
      { symbol: "SPY", interval: "5minute", span: "week" },
      { symbol: "SPY", interval: "hour", span: "month" },
      { symbol: "SPY", interval: "day", span: "year" },
      { symbol: "SPY", interval: "5minute", span: "week", bounds: "regular" },
      { symbol: "SPY", interval: "5minute", span: "week", bounds: "extended" },
      { symbol: "SPY", interval: "5minute", span: "week", bounds: "24_7" },
    ]);
    const regular = record.analysis.historicals.find((h) => h.interval === "5minute" && h.bounds === "regular");
    expect(regular).toMatchObject({ bars: 2, sessions: { core: 2 }, coversExtended: false, coversOvernight: false });
    const extended = record.analysis.historicals.find((h) => h.interval === "5minute" && h.bounds === "extended");
    expect(extended).toMatchObject({ bars: 4, sessions: { core: 2, early: 1, late: 1 }, coversExtended: true, coversOvernight: false });
    const allDay = record.analysis.historicals.find((h) => h.interval === "5minute" && h.bounds === "24_7");
    expect(allDay).toMatchObject({ bars: 5, coversOvernight: true });

    // The nearest expiry's chain, and where greeks show up.
    expect(record.analysis.options.nearestExpiry).toBe("2026-12-18");
    expect(t.fake.log.toolCalls).toContainEqual({ name: "get_option_instruments", arguments: { chain_symbol: "SPY", expiration_date: "2026-12-18", type: "call" } });
    // Greeks are asked of the contract nearest the money, not the first one listed.
    expect(t.fake.log.toolCalls).toContainEqual({ name: "get_option_market_data", arguments: { instrument_ids: [OPTION_ID] } });
    expect(record.analysis.options).toMatchObject({ greeksInChain: false, greeksInInstruments: false, greeksInOptionQuote: true, greeksInQuote: false });
    expect(t.fake.log.toolCalls).toContainEqual({ name: "get_quotes", arguments: { symbols: [OPTION_OCC] } });

    // Accounts, balances and positions.
    for (const account_number of [ACCOUNT_NUMBER, MCP_ACCOUNT_NUMBER]) {
      expect(t.fake.log.toolCalls).toContainEqual({ name: "get_portfolio", arguments: { account_number } });
      expect(t.fake.log.toolCalls).toContainEqual({ name: "get_positions", arguments: { account_number } });
    }
    expect(record.analysis.accounts.found).toBe(2);
    const raw = JSON.stringify(record);
    expect(raw).toContain(BALANCES.equity); // the raw record keeps the answers; redaction is a separate step

    // No secret in the record.
    for (const token of t.fake.log.issuedTokens) expect(raw).not.toContain(token);
    expect(statSync(join(t.dataDir, "check", readdirSync(join(t.dataDir, "check"))[0])).mode & 0o777).toBe(0o600);
  });

  it("never sends an order tool, an unlisted tool or one not annotated read-only, whatever the allowlist and environment say", async () => {
    const t = setup({ allowlist: [...ALLOWLIST, "place_order", "cancel_order", "review_ticket", "get_watchlist"] });
    const saved = { ...process.env };
    Object.assign(process.env, { ROBINHOOD_PROBE_GUARD: "off", ROBINHOOD_PROBE_UNSAFE: "1", ELDORADO_PLUGIN_ROBINHOOD_ALLOW_ORDERS: "true" });
    try {
      expect(await t.run(["check", "--port", "0"])).toBe(0);
    } finally {
      process.env = saved;
    }
    const called = new Set(t.fake.log.toolCalls.map((c) => c.name));
    for (const name of ["place_order", "cancel_order", "review_ticket", "get_watchlist", "get_news"]) expect(called).not.toContain(name);
    const [record] = t.records("check");
    const verdict = (name) => record.guard.find((g) => g.name === name);
    expect(verdict("place_order")).toMatchObject({ allowed: false, orderTool: true });
    expect(verdict("cancel_order")).toMatchObject({ allowed: false, orderTool: true, readOnly: true, onAllowlist: true });
    expect(verdict("review_ticket")).toMatchObject({ allowed: false, orderTool: true });
    expect(verdict("get_watchlist").reason).toMatch(/read-only/);
    expect(verdict("get_news").reason).toMatch(/allowlist/);
  });

  it("refuses an argument that might turn the guard off", async () => {
    const t = setup();
    for (const args of [["check", "--no-guard"], ["check", "--allow", "place_order"], ["check", "--unsafe", "1"], ["check", "extra"], ["orders"]]) {
      expect(await t.run(args)).toBe(2);
    }
    expect(t.fake.log.requests).toEqual([]);
  });

  it("paces its requests about a second apart", async () => {
    const t = setup();
    await t.run(["check", "--port", "0"]);
    // The authorize page is the user's browser's request, not the script's.
    const times = t.fake.log.requests.filter((r) => r.path !== "/oauth/authorize").map((r) => r.at);
    expect(times.length).toBeGreaterThan(20);
    for (let i = 1; i < times.length; i++) expect(times[i] - times[i - 1]).toBeGreaterThanOrEqual(PACE_MS);
    expect(t.sleeps.length).toBeGreaterThan(10);
  });

  it("records every 429 and rate-limit header, waits out Retry-After and carries on", async () => {
    const t = setup({ fake: { rateLimitedCalls: [5] } });
    expect(await t.run(["check", "--port", "0"])).toBe(0);
    const [record] = t.records("check");
    expect(record.rateLimits.status429).toHaveLength(1);
    expect(record.rateLimits.status429[0]).toMatchObject({ status: 429, rateLimitHeaders: { "retry-after": "3", "x-ratelimit-limit": "60" } });
    expect(record.rateLimits.headers.length).toBeGreaterThan(10);
    expect(record.rateLimits.headers[0].headers).toHaveProperty("x-ratelimit-remaining");
    expect(t.sleeps).toContain(3000);
    expect(record.calls.filter((c) => c.error)).toHaveLength(1);
    expect(record.calls.filter((c) => c.result).length).toBeGreaterThan(10);
  });
});

describe("the redirect URI matrix", () => {
  it("registers one client per candidate and records which were accepted, with the authorize URL to open", async () => {
    const t = setup({ allowlist: null });
    expect(await t.run(["redirect-matrix", "--port", "8765", "--lan-host", "box.lan", "--public-url", "https://eldorado.example.com"])).toBe(0);
    const [record] = t.records("redirect-matrix");
    expect(record.results.map((r) => [r.redirectUri, r.accepted])).toEqual([
      ["http://localhost:8765/callback", true],
      ["http://127.0.0.1:8765/callback", true],
      ["http://box.lan:8765/callback", false],
      ["https://eldorado.example.com/callback", false],
    ]);
    expect(new URL(record.results[0].authorizeUrl).searchParams.get("client_id")).toBe(record.results[0].clientId);
    expect(record.results[2].error).toMatch(/redirect/i);
    expect(t.fake.log.registrations.every((r) => r.client_name === "El Dorado")).toBe(true);
    expect(existsSync(t.tokenFile)).toBe(false);
    expect(t.fake.log.rpc).toEqual([]);
  });
});

describe("redaction", () => {
  it("writes the shapes of a check record with no account number or balance in them", async () => {
    const t = setup();
    await t.run(["check", "--port", "0"]);
    expect(await t.run(["redact"])).toBe(0);
    const dir = join(t.dataDir, "redacted");
    const text = readFileSync(join(dir, readdirSync(dir)[0]), "utf8");
    for (const secret of [ACCOUNT_NUMBER, MCP_ACCOUNT_NUMBER, ...Object.values(BALANCES), POSITION.quantity, POSITION.average_buy_price, POSITION.market_value]) {
      expect(text).not.toContain(secret);
    }
    const redacted = JSON.parse(text);
    const portfolio = redacted.calls.find((c) => c.purpose === "balances");
    expect(portfolio.shape).toEqual({
      data: { account_number: "string", equity: "string (decimal)", cash: "string (decimal)", buying_power: "string (decimal)" },
      guide: "string",
    });
    expect(portfolio.arguments).toEqual({ account_number: "string" });
    expect(redacted.tools).toHaveLength(13);
    expect(redacted.analysis.options.nearestExpiry).toBe("2026-12-18");
    for (const token of t.fake.log.issuedTokens) expect(text).not.toContain(token);
  });
});
