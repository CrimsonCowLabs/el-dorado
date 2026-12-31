import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NOT_SERVED_MS, WAIT_MS } from "./marketDataCalls.js";
import { LISTED_MS, MAX_AGE_MS, createOptionChainSource } from "./optionChains.js";
import { createPriceBarSource } from "./priceBars.js";
import { createQuoteSource } from "./quotes.js";
import { chain, contract, optionQuote, stockQuote } from "./testing/fakeAccounts.js";
import { marketData, settled } from "./testing/marketData.js";

// The option chain Market Data Source (#129) against the fake MCP server, which checks every call and
// answer against the recorded schemas.

const at = (time) => vi.setSystemTime(Date.parse(time));
const JAN = "2027-01-15";
const DEC = "2026-12-31";

// Monday 2026-12-21, 10:07:40 ET: the market is open.
beforeEach(() => vi.useFakeTimers({ now: Date.parse("2026-12-21T15:07:40Z"), toFake: ["Date", "setTimeout", "clearTimeout"] }));
afterEach(() => vi.useRealTimers());

/** Runs timers, the fake's answers among them. */
const later = async (ms) => {
  for (let passed = 0; passed < ms; passed += 100) {
    await vi.advanceTimersByTimeAsync(100);
    await new Promise((resolve) => setImmediate(resolve));
  }
};

const GREEKS = { implied_volatility: "0.1820", delta: "0.5012", gamma: "0.0301", theta: "-0.4100", vega: "0.1500", rho: "0.0400", open_interest: 1200, volume: 340 };
/** Calls and puts at whole strikes around 600, in no strike order, each quoted at its own price. */
function contractsOf(strikes, date = JAN, over = {}) {
  return Array.from({ length: strikes }, (_, i) => 600 + (i % 2 ? -1 : 1) * Math.ceil(i / 2)).flatMap((strike) =>
    ["call", "put"].map((type) => contract(`${over.chain_id ?? "chain-1"}-${date}-${type}-${strike}`, { strike_price: `${strike}.0000`, type, expiration_date: date, ...over }))
  );
}
const quotesOf = (contracts, over = GREEKS) => contracts.map((c) => optionQuote(c.id, "4.20", { bid_price: "4.10", ask_price: "4.30", ...over }));

async function setup({ contracts = contractsOf(3), chains = [chain([JAN])], optionQuotes = quotesOf(contracts), stocks = [stockQuote("SPY", "600.50")], ...held } = {}, options = {}) {
  const t = await marketData({ held: { pageSize: 100, contracts, chains, optionQuotes, stockQuotes: stocks, ...held }, ...options });
  const quotes = createQuoteSource({ calls: t.calls });
  const { optionChains } = createOptionChainSource({ calls: t.calls, quotes: quotes.quotes });
  const get = (request = {}) => settled(optionChains({ symbol: "SPY", ...request }));
  /** The chain a few seconds after it was first asked for, as the widget's next poll gets it. */
  const getSoon = async (request) => {
    await get(request).catch(() => {});
    await later(20_000);
    return get(request);
  };
  const counts = () => Object.fromEntries(["get_option_chains", "get_option_instruments", "get_option_quotes"].map((tool) => [tool.slice(11), t.askedFor(tool).length]));
  return { ...t, quotes, optionChains, get, getSoon, counts };
}
const strikes = (rows) => rows.map((r) => r.strike);

describe("a chain", () => {
  // Delayed, since whether Robinhood's quotes are real-time isn't confirmed (#135).
  it("has the expirations, and each contract's prices, volume, open interest and greeks by strike, delayed", async () => {
    const { getSoon } = await setup({ chains: [chain([JAN, DEC])] });
    const answer = await getSoon({ expiry: JAN });
    const row = { bid: 4.1, ask: 4.3, volume: 340, openInterest: 1200, delta: 0.5012, gamma: 0.0301, theta: -0.41, vega: 0.15, impliedVolatility: 0.182 };
    const rows = [599, 600, 601].map((strike) => ({ strike, ...row }));
    expect(answer).toEqual({ symbol: "SPY", underlyingPrice: 600.5, expirationDates: [DEC, JAN], expiration: JAN, calls: rows, puts: rows, delayed: true });
  });

  it("is read with the official MCP server's option chain and quote tools only", async () => {
    const { getSoon, fake } = await setup({ chains: [chain([JAN, DEC])] });
    await getSoon({ expiry: JAN });
    expect(new Set(fake.log.toolCalls.map((c) => c.name))).toEqual(new Set(["get_option_chains", "get_option_instruments", "get_option_quotes", "get_equity_quotes"]));
  });

  it("has each greek and the open interest where Robinhood gives them, and each greek it doesn't as null, never guessed", async () => {
    const contracts = contractsOf(1);
    const some = { delta: "0.4800", gamma: null, theta: "-0.2000", vega: null, implied_volatility: null, open_interest: 75, volume: 3 };
    const { getSoon } = await setup({ contracts, optionQuotes: quotesOf(contracts, some) });
    expect((await getSoon()).calls[0]).toEqual({ strike: 600, bid: 4.1, ask: 4.3, volume: 3, openInterest: 75, delta: 0.48, gamma: null, theta: -0.2, vega: null, impliedVolatility: null });
  });

  it("answers the first request when it is small and the stock's price is known", async () => {
    const { quotes, get, counts } = await setup();
    await settled(quotes.quotes(["SPY"]));
    expect((await get()).calls).toHaveLength(3);
    expect(counts()).toEqual({ chains: 1, instruments: 1, quotes: 1 });
  });

  it("shows what Robinhood has no value for as missing, not zero", async () => {
    const contracts = contractsOf(2);
    const { getSoon } = await setup({ contracts, optionQuotes: [optionQuote(contracts[0].id, "0", { open_interest: 0, volume: 0 }), ...quotesOf([contracts[2]])] });
    const { calls, puts } = await getSoon();
    // A closed book has no bid; no volume and no open interest are facts.
    expect(calls[1]).toEqual({ strike: 600, bid: null, ask: null, volume: 0, openInterest: 0, delta: null, gamma: null, theta: null, vega: null, impliedVolatility: null });
    expect(puts).toEqual([{ strike: 599 }, { strike: 600 }]);
  });

  it("keeps a bid of zero where there is an ask: nobody bids for it", async () => {
    const contracts = contractsOf(1);
    const { getSoon } = await setup({ contracts, optionQuotes: quotesOf(contracts, { bid_price: "0.000000", ask_price: "0.010000" }) });
    expect((await getSoon()).calls[0]).toMatchObject({ bid: 0, ask: 0.01 });
  });

  it("is asked for in Robinhood's spelling", async () => {
    const own = { symbol: "BRKB", underlying_instruments: [{ instrument: "", symbol: "BRK.B" }] };
    const { getSoon, askedFor } = await setup({ chains: [chain([JAN], own)], stocks: [stockQuote("BRK.B", "600")] });
    expect(await getSoon({ symbol: "BRK-B" })).toMatchObject({ symbol: "BRK-B", underlyingPrice: 600 });
    expect(askedFor("get_option_chains")).toEqual([{ underlying_symbol: "BRK.B" }]);
  });
});

describe("a big chain", () => {
  const contracts = contractsOf(225); // 450 contracts: five pages, five calls for quotes

  it("is never answered in part: the next source is asked until it has been read whole", async () => {
    const { get, counts } = await setup({ contracts });
    const started = Date.now();
    await expect(get()).rejects.toThrow("Robinhood didn't answer in time.");
    expect(Date.now() - started).toBeLessThan(WAIT_MS + 500);
    await later(20_000);
    const answer = await get();
    expect([answer.calls.length, answer.puts.length]).toEqual([225, 225]);
    expect(strikes(answer.calls)).toEqual(strikes(answer.calls).sort((a, b) => a - b));
    expect(counts()).toMatchObject({ chains: 1, instruments: 5 });
  });

  it("is then answered every minute, with the contracts kept and the quotes near the money read first", async () => {
    const { getSoon, get, held, askedFor, counts } = await setup({ contracts });
    await getSoon();
    await later(60_000);
    held.optionQuotes = quotesOf(contracts, { bid_price: "5.00" });
    const before = askedFor("get_option_quotes").length;
    const answer = await get();
    const row = (strike) => answer.calls.find((c) => c.strike === strike);
    expect(row(600).bid).toBe(5);
    expect(row(488).bid).toBe(4.1); // A minute old, and read next.
    await later(10_000);
    expect(askedFor("get_option_quotes").length - before).toBe(5);
    for (let minute = 0; minute < 5; minute++) {
      await later(75_000);
      expect((await get()).calls).toHaveLength(225);
    }
    expect(counts()).toMatchObject({ chains: 1, instruments: 5 });
  });

  it("isn't answered with quotes too old to show", async () => {
    const { getSoon, get } = await setup({ contracts });
    await getSoon();
    await later(MAX_AGE_MS + 20_000);
    await expect(get()).rejects.toThrow("in time");
  });

  it("is no longer read once nobody asks for it", async () => {
    const { getSoon, fake } = await setup({ contracts });
    await getSoon();
    await later(30_000);
    const made = fake.log.toolCalls.length;
    await later(10 * 60_000);
    expect(fake.log.toolCalls).toHaveLength(made);
  });

  it("is asked for in smaller calls where a big one is turned down or not answered in full", async () => {
    for (const cut of [false, true]) {
      const failing = (name, args) => (!cut && name === "get_option_quotes" && args.instrument_ids.length > 20 ? "Too many ids." : undefined);
      const { get, held, askedFor } = await setup({ contracts: contractsOf(60), failing });
      if (cut) {
        // Only 20 of whatever is asked for.
        const all = held.optionQuotes;
        Object.defineProperty(held, "optionQuotes", { get: () => all.filter((q) => (askedFor("get_option_quotes").at(-1)?.instrument_ids ?? []).slice(0, 20).includes(q.instrument_id)) });
      }
      await get().catch(() => {});
      await later(25_000);
      const { calls, puts } = await get();
      expect([...calls, ...puts].filter((c) => c.bid === 4.1)).toHaveLength(120);
    }
  });

  it("holds up neither the quotes nor a chart", async () => {
    const { optionChains, quotes, calls } = await setup({ contracts, trades: { SPY: () => 600 } });
    const { priceBars } = createPriceBarSource({ calls });
    const chainAnswer = optionChains({ symbol: "SPY" }).catch((err) => err);
    await later(1_500);
    const [bars, quote] = await settled(Promise.all([priceBars({ symbol: "SPY", interval: "1h", from: Date.parse("2026-11-21T00:00:00Z") / 1000, sessions: "all" }), quotes.quotes(["SPY"])]));
    expect(bars.length).toBeGreaterThan(100);
    expect(quote).toHaveLength(1);
    await settled(chainAnswer);
  });

  it("has newly listed strikes within the hour, with no gap in its answers", async () => {
    const few = contractsOf(3);
    const { getSoon, get, held } = await setup({ contracts: few });
    await getSoon();
    held.contracts = contractsOf(5);
    held.optionQuotes = quotesOf(held.contracts);
    for (let ms = 0; ms <= LISTED_MS; ms += 60_000) {
      await later(60_000);
      expect((await get()).calls.length).toBeGreaterThanOrEqual(3);
    }
    await later(60_000);
    expect((await get()).calls).toHaveLength(5);
  }, 30_000);
});

describe("expirations", () => {
  it("are the soonest first, without one that is over, today's after its close included", async () => {
    const dates = ["2026-12-18", JAN, "2026-12-21", DEC];
    const contracts = ["2026-12-21", DEC].flatMap((date) => contractsOf(1, date));
    const { getSoon, get } = await setup({ chains: [chain(dates)], contracts });
    expect(await getSoon()).toMatchObject({ expiration: "2026-12-21", expirationDates: ["2026-12-21", DEC, JAN] });
    at("2026-12-21T21:14:00Z"); // 16:14 ET: SPY's options trade to 16:15
    expect(await getSoon()).toMatchObject({ expirationDates: ["2026-12-21", DEC, JAN] });
    at("2026-12-22T03:00:00Z"); // 22:00 ET, already tomorrow in UTC
    expect(await getSoon()).toMatchObject({ expiration: DEC, expirationDates: [DEC, JAN] });
    expect(await get({ expiry: "2026-12-21" })).toBeNull();
  });

  it("end at 16:00 ET on their day for a class with a Curb session, which an expiring contract hasn't", async () => {
    const own = { symbol: "AAPL", underlying_instruments: [{ instrument: "", symbol: "AAPL" }] };
    at("2026-12-21T21:05:00Z");
    const { getSoon } = await setup({ chains: [chain(["2026-12-21", JAN], own)], stocks: [stockQuote("AAPL", "600")] });
    expect(await getSoon({ symbol: "AAPL" })).toMatchObject({ expirationDates: [JAN] });
  });

  it("never mix an adjusted chain's contracts in", async () => {
    const adjusted = [
      { id: "a", symbol: "SPY1" },
      { id: "b", trade_value_multiplier: "10.0000" },
      { id: "c", cash_component: "12.50" },
      { id: "d", underlying_instruments: [{ instrument: "", symbol: "SPY" }, { instrument: "", symbol: "NEW" }] },
    ];
    const contracts = [...adjusted.flatMap(({ id }) => contractsOf(5, JAN, { chain_id: id })), ...contractsOf(1)];
    contracts.push(contract("odd", { strike_price: "610.0000", trade_value_multiplier: "10.0000" }));
    const { getSoon, askedFor } = await setup({ chains: [...adjusted.map((over) => chain([DEC, JAN], over)), chain([JAN])], contracts });
    expect(await getSoon()).toMatchObject({ expirationDates: [JAN], calls: [{ strike: 600 }] });
    expect(new Set(askedFor("get_option_instruments").map((a) => a.chain_id))).toEqual(new Set(["chain-1"]));
  });
});

describe("what isn't answered, for the next source", () => {
  it("is a symbol that can't be a US stock, and an expiration that is over, without a call", async () => {
    const { optionChains, fake } = await setup();
    for (const symbol of ["^SPX", "BTC", "BTC-USD", "ES=F"]) expect(await optionChains({ symbol })).toBeNull();
    expect(await optionChains({ symbol: "SPY", expiry: "2026-12-18" })).toBeNull();
    expect(fake.log.toolCalls).toEqual([]);
  });

  it("is an index, a stock with no options, or no such expiration, asked about once a minute", async () => {
    const index = { symbol: "SPX", underlying_instruments: [] };
    const { get, askedFor } = await setup({ chains: [chain([JAN]), chain([JAN], { ...index, id: "spx" }), chain([JAN], { ...index, id: "spxw" })] });
    for (const symbol of ["SPX", "NONE"]) {
      expect(await get({ symbol })).toBeNull();
      expect(await get({ symbol })).toBeNull();
    }
    expect(await get({ expiry: DEC })).toBeNull();
    expect(askedFor("get_option_chains")).toHaveLength(3);
    expect(askedFor("get_option_instruments")).toEqual([]);
    await later(NOT_SERVED_MS);
    await get({ symbol: "NONE" });
    expect(askedFor("get_option_chains")).toHaveLength(4);
  });

  it("is a chain without its stock's price, or without any quote", async () => {
    const noPrice = await setup({ stocks: [] });
    await expect(noPrice.getSoon()).rejects.toThrow("no price for these options' stock");
    const noQuotes = await setup({ optionQuotes: [] });
    await expect(noQuotes.getSoon()).rejects.toThrow("no prices for these options");
    const closed = await setup({ optionQuotes: contractsOf(3).map((c) => optionQuote(c.id, "0")) });
    await expect(closed.getSoon()).rejects.toThrow("no prices for these options");
  });

  it("is a chain with a contract that can't be read, which doesn't stop another stock's", async () => {
    const other = { id: "bad", symbol: "BAD", underlying_instruments: [{ instrument: "", symbol: "BAD" }] };
    const contracts = [...contractsOf(3), contract("odd", { chain_id: "bad", strike_price: "" })];
    const { get, counts } = await setup({ chains: [chain([JAN]), chain([JAN], other)], contracts, stocks: [stockQuote("SPY", "600.50"), stockQuote("BAD", "5")] });
    await expect(get({ symbol: "BAD" })).rejects.toThrow("can't read");
    await get().catch(() => {});
    await later(5_000);
    expect((await get()).calls).toHaveLength(3);
    expect(counts().instruments).toBe(2);
  });

  it("is a chain with a page that fails, with Robinhood's reason, not asked again at once", async () => {
    const { get, counts } = await setup({ contracts: contractsOf(60), failing: (_name, args) => (args.cursor ? "Internal error." : undefined) });
    await expect(get()).rejects.toThrow("Internal error.");
    const made = counts();
    await expect(get()).rejects.toThrow("Internal error.");
    expect(counts()).toEqual(made);
  });

  it("is everything after a 429, the quotes included", async () => {
    const { get, quotes, fake } = await setup({}, { rateLimitedCalls: [4] });
    await expect(get()).rejects.toThrow();
    const made = fake.log.requests.length;
    await expect(get()).rejects.toThrow();
    await expect(settled(quotes.quotes(["MSFT"]))).rejects.toThrow();
    expect(fake.log.requests).toHaveLength(made);
  });

  it("is everything, with the reason, while the first Admin isn't signed in", async () => {
    const { optionChains } = await setup({}, { signedIn: false });
    await expect(optionChains({ symbol: "SPY" })).rejects.toThrow("No option chains from Robinhood: they come from the first Admin's sign-in. The first Admin isn't signed in to Robinhood.");
  });
});
