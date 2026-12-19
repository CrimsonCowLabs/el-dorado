import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRobinhoodClient } from "./client.js";
import { authorizeUrl, discover, exchangeCode, pkce, register } from "./oauth.js";
import { FAILURE_HOLD_MS, FRESH_MS, MAX_SYMBOLS, NOT_SERVED_MS, PACE_MS, RATE_LIMIT_HOLD_MS, WAIT_MS, createQuoteSource } from "./quotes.js";
import { answersFrom, book, stockQuote } from "./testing/fakeAccounts.js";
import { createFakeRobinhood } from "./testing/fakeRobinhood.js";

// The quote Market Data Source (#127) against the fake MCP server, whose answers are checked against
// the schemas the spike recorded.

const REDIRECT = "http://localhost:3000/callback";
const ADMIN = 1;

beforeEach(() => vi.useFakeTimers({ now: Date.parse("2026-12-21T15:00:00Z"), toFake: ["Date", "setTimeout", "clearTimeout"] }));
afterEach(() => vi.useRealTimers());

/** The source over a fake Robinhood with these quotes, the first Admin signed in unless told not to be. */
async function setup({ quotes = [], failing, signedIn = true, ...options } = {}) {
  const held = book({ stockQuotes: quotes, ...(failing ? { failing } : {}) });
  const fake = createFakeRobinhood({ now: () => new Date(), answers: answersFrom(held), ...options });
  const saved = new Map();
  const rowOf = (who) => (who === "server" ? ADMIN : who);
  const store = { read: (who) => saved.get(rowOf(who)), save: (who, value) => void (value === "" ? saved.delete(rowOf(who)) : saved.set(rowOf(who), value)) };
  const hooks = { onCall: async () => {} };
  const fetch = async (input, init) => {
    if (init?.body && String(init.body).includes('"tools/call"')) await hooks.onCall();
    return fake.fetch(input, init);
  };
  const client = createRobinhoodClient({ fetch, oauthServer: () => discover(fetch), store });
  const signIn = async () => {
    const server = await discover(fake.fetch);
    const clientId = await register(fake.fetch, server, REDIRECT);
    const { verifier, challenge } = pkce();
    const back = await fake.allow(authorizeUrl(server, { clientId, redirectUri: REDIRECT, state: "s", challenge }));
    client.signIn(ADMIN, clientId, await exchangeCode(fake.fetch, server, { clientId, code: back.searchParams.get("code"), verifier, redirectUri: REDIRECT }));
  };
  if (signedIn) await signIn();
  const source = createQuoteSource({ robinhood: client.asFirstAdmin() });
  /** Each call's symbols. */
  const asked = () => fake.log.toolCalls.filter((c) => c.name === "get_equity_quotes").map((c) => c.arguments.symbols);
  return { fake, held, client, source, hooks, signIn, asked };
}

/** Runs timers until a promise settles, and answers it. */
async function settled(promise) {
  let done = false;
  const outcome = promise.then((value) => ({ value }), (error) => ({ error })).finally(() => (done = true));
  for (let i = 0; i < 2000 && !done; i++) {
    await vi.advanceTimersByTimeAsync(10);
    await new Promise((resolve) => setImmediate(resolve));
  }
  const { value, error } = await outcome;
  if (error) throw error;
  return value;
}
const later = (ms) => vi.advanceTimersByTimeAsync(ms);
const symbolsOf = (quotes) => quotes.map((q) => q.symbol);

describe("a Robinhood quote", () => {
  it("has the last trade in regular hours, the book, and the day's change from the adjusted close", async () => {
    const { source } = await setup({
      quotes: [stockQuote("AAPL", "201.5", { bid_price: "201.4", ask_price: "201.6", adjusted_previous_close: "200", previous_close: "400" })],
    });
    expect(await settled(source.quotes(["AAPL"]))).toEqual([
      { symbol: "AAPL", price: 201.5, bid: 201.4, ask: 201.6, previousClose: 200, change: 1.5, changePercent: 0.75, currency: "USD", time: Date.parse("2026-12-21T14:59:58Z") },
    ]);
  });

  it("outside regular hours has the newer trade, its own time and the change to it, with no zero bid or ask", async () => {
    const { source } = await setup({
      quotes: [
        stockQuote("SPY", "600", { last_non_reg_trade_price: "606", venue_last_non_reg_trade_time: "2026-12-22T00:30:00Z", adjusted_previous_close: "595", bid_price: "0", ask_price: "0.00" }),
        // This morning's early-session trade is older than the last regular one.
        stockQuote("QQQ", "500", { last_non_reg_trade_price: "490", venue_last_non_reg_trade_time: "2026-12-21T14:00:00Z", adjusted_previous_close: "500" }),
      ],
    });
    const [spy, qqq] = await settled(source.quotes(["SPY", "QQQ"]));
    expect(spy).toMatchObject({ price: 606, change: 11, previousClose: 595, bid: null, ask: null, time: Date.parse("2026-12-22T00:30:00Z") });
    expect(qqq).toMatchObject({ price: 500, change: 0, time: Date.parse("2026-12-21T14:59:58Z") });
  });

  it("has no change without a previous close", async () => {
    const { source } = await setup({ quotes: [stockQuote("NEWB", "30", { adjusted_previous_close: "0", previous_close: "", previous_close_date: null })] });
    expect(await settled(source.quotes(["NEWB"]))).toEqual([expect.objectContaining({ price: 30, previousClose: null, change: null, changePercent: null })]);
  });

  it("is asked for in Robinhood's spelling and given in the app's", async () => {
    const { source, asked } = await setup({ quotes: [stockQuote("BRK.B", "500")] });
    expect(symbolsOf(await settled(source.quotes(["BRK-B", "BRK.B"])))).toEqual(["BRK-B", "BRK.B"]);
    expect(asked()).toEqual([["BRK.B"]]);
  });
});

describe("what Robinhood has no quote for", () => {
  it("is left out, for the next source: unknown, never traded, unpriced or not trading", async () => {
    const { source } = await setup({
      quotes: [
        stockQuote("AAPL", "200"),
        stockQuote("NEVER", "5", { has_traded: false }),
        stockQuote("ZERO", "0"),
        stockQuote("BLANK", ""),
        stockQuote("GONE", "3", { state: "inactive" }),
      ],
    });
    expect(symbolsOf(await settled(source.quotes(["NOPE", "NEVER", "ZERO", "BLANK", "GONE", "AAPL"])))).toEqual(["AAPL"]);
  });

  it("is never asked about when it can't be a US stock: an index, a coin, a currency or a future", async () => {
    const { source, asked } = await setup({ quotes: [stockQuote("BTC", "40")] });
    expect(await settled(source.quotes(["^GSPC", "BTC", "ETH", "BTC-USD", "EURUSD", "EURUSD=X", "ES=F", "spy"]))).toEqual([]);
    expect(asked()).toEqual([]);
  });

  it("isn't asked about again for a minute when Robinhood doesn't know it", async () => {
    const { source, asked } = await setup();
    expect(await settled(source.quotes(["VIX"]))).toEqual([]);
    await later(NOT_SERVED_MS - 1000);
    expect(await settled(source.quotes(["VIX"]))).toEqual([]);
    expect(asked()).toHaveLength(1);
    await later(1000);
    await settled(source.quotes(["VIX"]));
    expect(asked()).toHaveLength(2);
  });

  it("doesn't cost the others their quotes when the tool turns the whole call down", async () => {
    const symbols = ["AAPL", "BAD", "MSFT", "SPY"];
    const { source, asked } = await setup({
      quotes: symbols.map((s) => stockQuote(s, "10")),
      failing: (_name, args) => (args.symbols?.includes("BAD") ? "Invalid symbol." : undefined),
    });
    expect(symbolsOf(await settled(source.quotes(symbols)))).toEqual(["AAPL", "MSFT", "SPY"]);
    expect(asked()[0]).toEqual(symbols);
    await later(FRESH_MS);
    // From then on it is asked about apart from the others, which are back in one call.
    const before = asked().length;
    expect(await settled(source.quotes(symbols))).toHaveLength(3);
    expect(asked().slice(before)).toEqual([["AAPL", "MSFT", "SPY"], ["BAD"]]);
    await later(NOT_SERVED_MS);
    await expect(settled(source.quotes(["BAD"]))).rejects.toThrow("Robinhood answered: Invalid symbol.");
  });
});

describe("the quote source's pace", () => {
  it("asks for many symbols a call, one call at a time and a second apart", async () => {
    const symbols = Array.from({ length: 150 }, (_, i) => `${String.fromCharCode(65 + Math.floor(i / 26))}${String.fromCharCode(65 + (i % 26))}Q`);
    const { source, asked, fake } = await setup({ quotes: symbols.map((s) => stockQuote(s, "10")) });
    const at = [];
    const call = fake.log.toolCalls.push.bind(fake.log.toolCalls);
    fake.log.toolCalls.push = (...calls) => (at.push(Date.now()), call(...calls));
    // Two screens at once, and a symbol both want.
    const [a, b] = await settled(Promise.all([source.quotes(symbols), source.quotes([symbols[0]])]));
    expect([a.length, b.length]).toEqual([150, 1]);
    expect(asked().map((s) => s.length)).toEqual([MAX_SYMBOLS, 50]);
    expect(at[1] - at[0]).toBeGreaterThanOrEqual(PACE_MS - 50);
  });

  it("counts a second from the last answer, however long that call waited", async () => {
    const { source, hooks, asked } = await setup({ quotes: [stockQuote("SPY", "600"), stockQuote("QQQ", "500")] });
    let answer;
    hooks.onCall = () => new Promise((resolve) => (answer = resolve));
    const first = source.quotes(["SPY"]);
    await later(0);
    await vi.waitFor(() => expect(answer).toBeDefined());
    const second = source.quotes(["QQQ"]);
    await later(2_000);
    hooks.onCall = async () => {};
    answer();
    const answeredAt = Date.now();
    await settled(first);
    expect(asked()).toEqual([["SPY"]]);
    await settled(second);
    expect(Date.now() - answeredAt).toBeGreaterThanOrEqual(PACE_MS);
  });

  it("gives a quote again for a few seconds, and asks nothing unless asked", async () => {
    const { source, asked, held } = await setup({ quotes: [stockQuote("SPY", "600")] });
    await settled(source.quotes(["SPY"]));
    held.stockQuotes = [stockQuote("SPY", "601")];
    await later(FRESH_MS - 500);
    expect((await settled(source.quotes(["SPY"])))[0].price).toBe(600);
    expect(asked()).toHaveLength(1);
    await later(60_000);
    expect(asked()).toHaveLength(1);
    expect((await settled(source.quotes(["SPY"])))[0].price).toBe(601);
  });

  it("backs off after a 429, until well past Robinhood's own pause and longer the next time, failing at once meanwhile", async () => {
    const { source, client, fake } = await setup({ quotes: [stockQuote("SPY", "600")], rateLimitedCalls: [3, 4] }); // after the handshake's two
    const tries = () => fake.log.rpc.filter((m) => m === "tools/call").length;
    await expect(settled(source.quotes(["SPY"]))).rejects.toThrow("Robinhood is asking El Dorado to slow down.");
    await later(RATE_LIMIT_HOLD_MS); // Retry-After's 3 seconds are on top.
    await expect(source.quotes(["SPY"])).rejects.toThrow(/slow down/);
    expect(tries()).toBe(1);
    await later(3_000);
    await expect(settled(source.quotes(["SPY"]))).rejects.toThrow(/slow down/);
    expect(tries()).toBe(2);
    // The Broker has the sign-in back long before market data does.
    await later(4_000);
    await client.asUser(ADMIN).callTool("get_accounts");
    await later(RATE_LIMIT_HOLD_MS);
    await expect(source.quotes(["SPY"])).rejects.toThrow(/slow down/);
    expect(tries()).toBe(3);
    await later(RATE_LIMIT_HOLD_MS);
    expect(await settled(source.quotes(["SPY"]))).toHaveLength(1);
  });

  it("leaves Robinhood alone for a while after an outage, then goes on", async () => {
    const { source, hooks } = await setup({ quotes: [stockQuote("SPY", "600")] });
    let calls = 0;
    hooks.onCall = async () => {
      calls++;
      throw new TypeError("fetch failed");
    };
    await expect(settled(source.quotes(["SPY"]))).rejects.toThrow("Robinhood can't be reached.");
    await expect(source.quotes(["SPY"])).rejects.toThrow("Robinhood can't be reached.");
    expect(calls).toBe(1);
    hooks.onCall = async () => {};
    await later(FAILURE_HOLD_MS);
    expect(await settled(source.quotes(["SPY"]))).toHaveLength(1);
  });

  it("answers what it has before the core gives up on it, and says so when that is nothing", async () => {
    const { source, hooks, asked } = await setup({ quotes: [stockQuote("SPY", "600"), stockQuote("QQQ", "500")] });
    await settled(source.quotes(["SPY"]));
    let answer;
    hooks.onCall = () => new Promise((resolve) => (answer = resolve));
    const started = Date.now();
    expect(symbolsOf(await settled(source.quotes(["SPY", "QQQ"])))).toEqual(["SPY"]);
    expect(Date.now() - started).toBeLessThan(WAIT_MS + 500);
    await expect(settled(source.quotes(["QQQ", "DIA"]))).rejects.toThrow("Robinhood didn't answer in time.");
    // What nobody waits for any more isn't asked for.
    hooks.onCall = async () => {};
    answer();
    await later(2 * PACE_MS);
    expect(asked()).toEqual([["SPY"], ["QQQ"]]);
  });
});

describe("when the tool or the sign-in's calls are in trouble", () => {
  it("takes three calls in a row turned down for an outage, and leaves Robinhood alone", async () => {
    const symbols = Array.from({ length: 16 }, (_, i) => `Q${String.fromCharCode(65 + i)}`);
    let down = true;
    const { source, asked } = await setup({ quotes: symbols.map((s) => stockQuote(s, "10")), failing: () => (down ? "Internal error." : undefined) });
    await expect(settled(source.quotes(symbols))).rejects.toThrow("Internal error.");
    expect(asked()).toHaveLength(3);
    await expect(source.quotes(symbols)).rejects.toThrow("Internal error.");
    expect(asked()).toHaveLength(3);
    down = false;
    await later(FAILURE_HOLD_MS);
    expect(await settled(source.quotes(symbols))).toHaveLength(16);
  });

  it("still gives the fresh quotes it has while it can't ask for others", async () => {
    const { source, hooks } = await setup({ quotes: [stockQuote("SPY", "600"), stockQuote("QQQ", "500")] });
    await settled(source.quotes(["SPY"]));
    hooks.onCall = async () => {
      throw new TypeError("fetch failed");
    };
    await expect(settled(source.quotes(["QQQ"]))).rejects.toThrow(/can't be reached/);
    expect(symbolsOf(await source.quotes(["SPY", "QQQ"]))).toEqual(["SPY"]);
  });

  it("isn't sent after a sign-out made while it waited behind the Broker's calls", async () => {
    const { source, client, hooks, asked } = await setup({ quotes: [stockQuote("SPY", "600"), stockQuote("QQQ", "500")] });
    const broker = client.asUser(ADMIN);
    await broker.callTool("get_accounts");
    const held = [];
    hooks.onCall = () => new Promise((resolve) => held.push(resolve));
    const busy = Array.from({ length: 4 }, () => broker.callTool("get_accounts"));
    const first = source.quotes(["SPY"]).catch((err) => err);
    await later(2_000);
    expect(asked()).toEqual([]);
    client.signOut(ADMIN);
    hooks.onCall = async () => {};
    held.forEach((resolve) => resolve());
    expect((await settled(first)).message).toMatch(/isn't signed in/);
    await settled(Promise.all(busy));
    expect(asked()).toEqual([]);
  });

  it("fails the request, not the server, when the sign-in can't be read", async () => {
    const { client } = await setup();
    const robinhood = client.asFirstAdmin();
    let reads = 0;
    const source = createQuoteSource({
      robinhood: {
        ...robinhood,
        session: () => {
          if (++reads > 1) throw new Error("the Settings can't be read");
          return robinhood.session();
        },
      },
    });
    await expect(settled(source.quotes(["SPY"]))).rejects.toThrow("the Settings can't be read");
  });
});

describe("whose sign-in the quotes come from", () => {
  it("says there is none, asking nobody", async () => {
    const { source, fake } = await setup({ signedIn: false });
    await expect(source.quotes(["SPY"])).rejects.toThrow("No quotes from Robinhood: they come from the first Admin's sign-in. The first Admin isn't signed in to Robinhood.");
    expect(fake.log.requests).toEqual([]);
    expect(await source.quotes(["^GSPC"])).toEqual([]);
  });

  it("says Robinhood refused it, and starts again at once with a new one", async () => {
    const { source, fake, signIn } = await setup({ quotes: [stockQuote("SPY", "600")] });
    fake.expireAccessTokens();
    fake.revokeRefreshTokens();
    await expect(settled(source.quotes(["SPY"]))).rejects.toThrow(/Robinhood refused the first Admin's sign-in\..*Sign in again/);
    await signIn();
    expect(await settled(source.quotes(["SPY"]))).toHaveLength(1);
  });

  it("stops with it, dropping the calls still to come and the quotes it had", async () => {
    const { source, client, asked, signIn, fake } = await setup({ quotes: [stockQuote("SPY", "600"), stockQuote("QQQ", "500")] });
    await settled(source.quotes(["SPY"]));
    const next = source.quotes(["QQQ"]); // due in a second
    client.signOut(ADMIN);
    await expect(settled(next)).rejects.toThrow(/isn't signed in/);
    await expect(source.quotes(["SPY"])).rejects.toThrow(/isn't signed in/);
    expect(asked()).toEqual([["SPY"]]);
    await signIn();
    await settled(source.quotes(["SPY"]));
    expect(fake.log.callers).toEqual([1, 2]);
  });

  it("keeps its pace and its quotes when Robinhood only replaces the refresh token", async () => {
    const { source, asked } = await setup({ quotes: [stockQuote("SPY", "600"), stockQuote("QQQ", "500")] });
    await settled(source.quotes(["SPY"]));
    await later(3600_000);
    await settled(source.quotes(["SPY"]));
    await settled(source.quotes(["SPY", "QQQ"]));
    expect(asked()).toEqual([["SPY"], ["SPY"], ["QQQ"]]);
  });
});
