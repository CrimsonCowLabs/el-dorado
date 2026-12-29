import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FAILURE_HOLD_MS, NOT_SERVED_MS, RATE_LIMIT_HOLD_MS, WAIT_MS } from "./marketDataCalls.js";
import { createPriceBarSource } from "./priceBars.js";
import { createQuoteSource } from "./quotes.js";
import { stockQuote } from "./testing/fakeAccounts.js";
import { later, marketData, settled } from "./testing/marketData.js";

// The Price Bar Market Data Source (#128) against the fake MCP server, which answers completed bars
// only, made from the trades a test names, and checks every call against the recorded schemas.

const DAY = 86_400;
const sec = (iso) => Date.parse(iso) / 1000;
const iso = (time) => new Date(time * 1000).toISOString().slice(0, 16) + "Z";
const at = (time) => vi.setSystemTime(Date.parse(time));

// Monday 2026-12-21, 10:07:40 ET: the market is open.
beforeEach(() => vi.useFakeTimers({ now: Date.parse("2026-12-21T15:07:40Z"), toFake: ["Date", "setTimeout", "clearTimeout"] }));
afterEach(() => vi.useRealTimers());

/** A price that rises a cent a minute, so each bar's prices say which minutes it holds. */
const T0 = sec("2026-01-01T00:00:00Z");
const priceAt = (time) => 100 + Math.floor((time - T0) / 60) / 100;
/** The bar of those prices over some minutes. */
const barOf = (from, minutes) => {
  const open = priceAt(sec(from));
  const close = priceAt(sec(from) + (minutes - 1) * 60);
  return { time: sec(from), open: expect.closeTo(open), low: expect.closeTo(open), high: expect.closeTo(close), close: expect.closeTo(close), volume: minutes * 20 };
};

async function setup({ trades = { SPY: priceAt }, quotes = [], failing, ...options } = {}) {
  const t = await marketData({ held: { trades, stockQuotes: quotes, ...(failing ? { failing } : {}) }, ...options });
  const source = createPriceBarSource({ calls: t.calls });
  const asked = () => t.askedFor("get_equity_historicals");
  const bars = (interval, from, rest = {}) => settled(source.priceBars({ symbol: "SPY", interval, from: sec(from), ...rest }));
  return { ...t, source, asked, bars };
}
const times = (bars) => bars.map((b) => iso(b.time));

describe("1m bars (#159)", () => {
  it("are refreshed in one call of short bars, the minute still forming included", async () => {
    const { bars, asked } = await setup();
    const answer = await bars("1m", "2026-12-21T15:05:00Z", { sessions: "all" });
    expect(answer.slice(0, 2)).toEqual([barOf("2026-12-21T15:05:00Z", 1), barOf("2026-12-21T15:06:00Z", 1)]);
    // 15:07:00 to 15:07:30, the last short bar that is complete.
    expect(answer[2]).toMatchObject({ time: sec("2026-12-21T15:07:00Z"), volume: 10 });
    expect(asked()).toEqual([{ symbols: ["SPY"], interval: "15second", bounds: "24_5", start_time: "2026-12-21T15:05:00Z", adjustment_type: "split" }]);
  });

  it("over days come in calls of Robinhood's minute bars, three days at most, with none missing", async () => {
    const { bars, asked } = await setup();
    const answer = await bars("1m", "2026-12-17T14:30:00Z", { to: sec("2026-12-19T00:00:00Z") });
    expect(asked().map((a) => [a.interval, a.bounds])).toEqual([["minute", "regular"]]);
    // Two regular-hours sessions, a bar a minute.
    expect(answer).toHaveLength(2 * 390);
    expect(answer.slice(0, 2)).toEqual([barOf("2026-12-17T14:30:00Z", 1), barOf("2026-12-17T14:31:00Z", 1)]);
  });
});

describe("5m bars", () => {
  it("are refreshed in one call, the bar still forming included", async () => {
    const { bars, asked } = await setup();
    const answer = await bars("5m", "2026-12-21T14:55:00Z", { sessions: "all" });
    expect(answer.slice(0, 2)).toEqual([barOf("2026-12-21T14:55:00Z", 5), barOf("2026-12-21T15:00:00Z", 5)]);
    // 15:05:00 to 15:07:30, the last short bar that is complete.
    expect(answer[2]).toMatchObject({ time: sec("2026-12-21T15:05:00Z"), close: expect.closeTo(priceAt(sec("2026-12-21T15:07:00Z"))), volume: 50 });
    expect(asked()).toEqual([{ symbols: ["SPY"], interval: "15second", bounds: "24_5", start_time: "2026-12-21T14:55:00Z", adjustment_type: "split" }]);
  });

  it("over weeks come in calls under Robinhood's 5,000 bars, with none missing or twice", async () => {
    const { bars, asked } = await setup();
    const answer = await bars("5m", "2026-11-15T15:05:00Z", { sessions: "all" });
    expect(asked().map((a) => [a.interval, a.start_time, a.end_time])).toEqual([
      ["5minute", "2026-11-15T15:05:00Z", "2026-12-06T15:05:00Z"],
      ["5minute", "2026-12-06T15:05:00Z", "2026-12-21T15:05:00Z"],
      ["15second", "2026-12-21T15:05:00Z", undefined],
    ]);
    const gaps = answer.slice(1).map((b, i) => b.time - answer[i].time);
    // Only the weekends, Friday 20:00 to Sunday 20:00 ET.
    expect(gaps.filter((gap) => gap !== 300)).toEqual(Array(5).fill(2 * DAY + 300));
    expect(iso(answer.at(-1).time)).toBe("2026-12-21T15:05Z");
  });

  it("cover every session when asked for all, and regular hours otherwise", async () => {
    const { bars, asked } = await setup();
    const range = { to: sec("2026-12-18T05:00:00Z") };
    const all = times(await bars("5m", "2026-12-17T05:00:00Z", { ...range, sessions: "all" }));
    expect(all).toHaveLength(288);
    // Early, late, the calendar's pause and overnight.
    expect(all).toEqual(expect.arrayContaining(["2026-12-17T09:00Z", "2026-12-18T00:55Z", "2026-12-18T01:30Z", "2026-12-18T02:00Z"]));
    const core = times(await bars("5m", "2026-12-17T05:00:00Z", range));
    expect([core.length, core[0], core.at(-1)]).toEqual([78, "2026-12-17T14:30Z", "2026-12-17T20:55Z"]);
    expect(asked().map((a) => a.bounds)).toEqual(["24_5", "regular"]);
  });

  it("keep to the range, without a bar asked for in part", async () => {
    const { bars } = await setup();
    expect(times(await bars("5m", "2026-12-17T15:02:00Z", { to: sec("2026-12-17T15:15:00Z") }))).toEqual(["2026-12-17T15:05Z", "2026-12-17T15:10Z"]);
    expect(times(await bars("5m", "2026-12-21T14:57:00Z"))).toEqual(["2026-12-21T15:00Z", "2026-12-21T15:05Z"]);
  });

  it("ask for no forming bar while the market is closed", async () => {
    at("2026-12-19T17:02:00Z"); // Saturday
    const { bars, asked } = await setup();
    expect(times(await bars("5m", "2026-12-19T00:30:00Z", { sessions: "all" }))).toEqual(["00:30", "00:35", "00:40", "00:45", "00:50", "00:55"].map((t) => `2026-12-19T${t}Z`));
    expect(asked().map((a) => a.interval)).toEqual(["5minute"]);
  });

  it("leave out the ones Robinhood made up, and a range of only those is no answer", async () => {
    const quiet = (time) => (time >= sec("2026-12-17T16:00:00Z") && time < sec("2026-12-17T17:00:00Z") ? null : priceAt(time));
    const { bars } = await setup({ trades: { SPY: quiet } });
    expect(times(await bars("5m", "2026-12-17T15:55:00Z", { to: sec("2026-12-17T17:05:00Z") }))).toEqual(["2026-12-17T15:55Z", "2026-12-17T17:00Z"]);
    expect(await bars("5m", "2026-12-17T16:00:00Z", { to: sec("2026-12-17T17:00:00Z") })).toEqual([]);
  });
});

describe("1h bars", () => {
  it("count from the open in regular hours and are the clock's outside them, winter and summer", async () => {
    const { bars, asked } = await setup();
    for (const [day, utcOpen] of [["2026-12-17", 14], ["2026-07-15", 13]]) {
      const hour = (h, minutes) => `${day}T${String(utcOpen + h).padStart(2, "0")}:${minutes}:00Z`;
      const answer = await bars("1h", hour(-1, "00"), { to: sec(hour(9, "00")), sessions: "all" });
      expect(answer).toEqual([
        barOf(hour(-1, "00"), 60),
        barOf(hour(0, "00"), 30),
        ...[0, 1, 2, 3, 4, 5].map((h) => barOf(hour(h, "30"), 60)),
        barOf(hour(6, "30"), 30),
        barOf(hour(7, "00"), 60),
        barOf(hour(8, "00"), 60),
      ]);
    }
    expect(new Set(asked().map((a) => a.interval))).toEqual(new Set(["30minute"]));
  });

  it("end at 13:00 ET on an early close, not mixed with the late session", async () => {
    at("2026-12-28T15:00:00Z");
    const { bars } = await setup();
    const answer = await bars("1h", "2026-12-24T16:30:00Z", { to: sec("2026-12-24T19:00:00Z"), sessions: "all" });
    expect(answer).toEqual([barOf("2026-12-24T16:30:00Z", 60), barOf("2026-12-24T17:30:00Z", 30), barOf("2026-12-24T18:00:00Z", 60)]);
  });

  it("have the hour still forming, over a month and in a refresh alike", async () => {
    at("2026-12-21T16:10:00Z");
    const { bars, asked } = await setup();
    const month = await bars("1h", "2026-09-18T00:00:00Z", { sessions: "all" });
    expect(asked().map((a) => a.interval)).toEqual(["30minute", "minute"]);
    const formed = Math.floor((Date.now() / 1000 - sec("2026-12-21T15:30:00Z")) / 60);
    expect(month.at(-1)).toEqual(barOf("2026-12-21T15:30:00Z", formed));
    expect((await bars("1h", "2026-12-21T09:30:00Z", { sessions: "all" })).slice(1)).toEqual(month.slice(-6));
    expect(asked().slice(2).map((a) => a.interval)).toEqual(["minute"]);
  });
});

describe("1d bars", () => {
  it("are dated the UTC midnight of their trading day, in regular hours, with today's so far", async () => {
    const { bars, asked } = await setup();
    const answer = await bars("1d", "2026-12-17T00:00:00Z");
    expect(times(answer)).toEqual(["2026-12-17T00:00Z", "2026-12-18T00:00Z", "2026-12-21T00:00Z"]);
    expect(answer[0]).toMatchObject({ open: expect.closeTo(priceAt(sec("2026-12-17T14:30:00Z"))), volume: 390 * 20 });
    expect(answer[2]).toEqual({ ...barOf("2026-12-21T14:30:00Z", 37), time: sec("2026-12-21T00:00:00Z") });
    expect(asked()).toEqual([
      expect.objectContaining({ interval: "day", bounds: "regular", start_time: "2026-12-17T00:00:00Z", end_time: "2026-12-21T00:00:00Z", adjustment_type: "split" }),
      expect.objectContaining({ interval: "minute", bounds: "regular", start_time: "2026-12-21T00:00:00Z" }),
    ]);
  });

  it("leave today to the other sources after the close, until Robinhood's own is complete", async () => {
    const { bars, asked } = await setup();
    at("2026-12-21T21:30:00Z");
    expect(times(await bars("1d", "2026-12-18T00:00:00Z"))).toEqual(["2026-12-18T00:00Z"]);
    at("2026-12-22T00:00:30Z"); // 19:00 ET, the same trading day
    expect(times(await bars("1d", "2026-12-18T00:00:00Z"))).toEqual(["2026-12-18T00:00Z", "2026-12-21T00:00Z"]);
    expect(asked().map((a) => a.interval)).toEqual(["day", "day"]);
  });

  it("still come when today's can't be had", async () => {
    const { bars } = await setup({ failing: (_name, args) => (args.interval === "minute" ? "Internal error." : undefined) });
    expect(times(await bars("1d", "2026-12-17T00:00:00Z"))).toEqual(["2026-12-17T00:00Z", "2026-12-18T00:00Z"]);
  });

  it("go to the next source for a full history, which Robinhood doesn't have", async () => {
    const { source, asked } = await setup();
    await expect(source.priceBars({ symbol: "SPY", interval: "1d", from: 0 })).rejects.toThrow("Robinhood's daily Price Bars don't reach back that far.");
    expect(asked()).toEqual([]);
  });
});

describe("what isn't answered, for the next source", () => {
  it("is never asked about when it can't be a US stock, or is an interval not served", async () => {
    const { source, asked } = await setup();
    for (const symbol of ["^GSPC", "BTC", "ETH", "BTC-USD", "EURUSD=X", "ES=F"]) expect(await source.priceBars({ symbol, interval: "5m", from: sec("2026-12-21T14:00:00Z") })).toEqual([]);
    expect(await source.priceBars({ symbol: "SPY", interval: "3mo", from: sec("2026-12-21T14:00:00Z") })).toEqual([]);
    expect(asked()).toEqual([]);
  });

  it("is asked in Robinhood's spelling, and a symbol it doesn't know only once a minute", async () => {
    const { bars, asked } = await setup({ trades: { "BRK.B": priceAt } });
    expect(await bars("5m", "2026-12-21T15:00:00Z", { symbol: "BRK-B" })).toHaveLength(2);
    expect(await bars("5m", "2026-12-21T15:00:00Z", { symbol: "NOPE" })).toEqual([]);
    expect(await bars("5m", "2026-12-21T15:00:00Z", { symbol: "NOPE" })).toEqual([]);
    expect(asked().map((a) => a.symbols)).toEqual([["BRK.B"], ["NOPE"]]);
    await later(NOT_SERVED_MS);
    await bars("5m", "2026-12-21T15:00:00Z", { symbol: "NOPE" });
    expect(asked()).toHaveLength(3);
  });

  it("is a range with a part missing, however much of it came", async () => {
    const { bars } = await setup({ failing: (_name, args) => (args.start_time === "2026-12-06T15:05:00Z" ? "Internal error." : undefined) });
    await expect(bars("5m", "2026-11-15T15:05:00Z", { sessions: "all" })).rejects.toThrow("Internal error.");
  });

  it("is a range whose forming bar can't be had, rather than half an hour as a whole one", async () => {
    at("2026-12-21T15:20:00Z");
    const { bars } = await setup({ failing: (_name, args) => (args.interval === "minute" ? "Internal error." : undefined) });
    await expect(bars("1h", "2026-11-21T00:00:00Z", { sessions: "all" })).rejects.toThrow("Internal error.");
  });

  it("is a range that takes too many calls, at once", async () => {
    const { source, asked } = await setup();
    await expect(source.priceBars({ symbol: "SPY", interval: "5m", from: sec("2026-01-02T00:00:00Z") })).rejects.toThrow(/in time/);
    expect(asked()).toEqual([]);
  });

  it("is an answer Robinhood is too slow with, whose other calls are then not made", async () => {
    const { source, hooks, asked } = await setup();
    let answer;
    hooks.onCall = () => new Promise((resolve) => (answer = resolve));
    const started = Date.now();
    await expect(settled(source.priceBars({ symbol: "SPY", interval: "5m", from: sec("2026-11-15T15:05:00Z") }))).rejects.toThrow("Robinhood didn't answer in time.");
    expect(Date.now() - started).toBeLessThan(WAIT_MS + 500);
    hooks.onCall = async () => {};
    answer();
    await later(5_000);
    expect(asked()).toHaveLength(1);
  });

  it("is bars of another length than was asked for", async () => {
    const { calls } = await setup();
    const source = createPriceBarSource({
      calls: { ...calls, call: async (_signIn, _kind, _tool, argsOf, read) => read({ results: [{ symbol: "SPY", interval: "hour", bounds: argsOf().bounds, bars: [] }] }) },
    });
    await expect(source.priceBars({ symbol: "SPY", interval: "5m", from: sec("2026-12-21T15:00:00Z") })).rejects.toThrow(/can't read/);
  });

  it("is everything, with the reason, while the first Admin isn't signed in", async () => {
    const { source } = await setup({ signedIn: false });
    await expect(source.priceBars({ symbol: "SPY", interval: "5m", from: sec("2026-12-21T15:00:00Z") })).rejects.toThrow(
      "No Price Bars from Robinhood: they come from the first Admin's sign-in. The first Admin isn't signed in to Robinhood."
    );
  });
});

describe("one pace with the quotes", () => {
  const FROM = "2026-12-21T15:00:00Z";
  const symbols = ["AAA", "BBB", "CCC"];
  const trades = Object.fromEntries(symbols.map((s) => [s, priceAt]));

  it("lets each take its turn, a second apart", async () => {
    const { source, calls, fake } = await setup({ trades, quotes: [stockQuote("SPY", "600")] });
    const quotes = createQuoteSource({ calls });
    const at = [];
    const push = fake.log.toolCalls.push.bind(fake.log.toolCalls);
    fake.log.toolCalls.push = (...made) => (at.push(Date.now()), push(...made));
    const charts = symbols.map((symbol) => source.priceBars({ symbol, interval: "5m", from: sec(FROM) }));
    const [quote] = await settled(Promise.all([quotes.quotes(["SPY"]), ...charts]));
    expect(quote).toHaveLength(1);
    expect(fake.log.toolCalls.map((c) => c.arguments.symbols[0])).toEqual(["AAA", "SPY", "BBB", "CCC"]);
    for (let i = 1; i < at.length; i++) expect(at[i] - at[i - 1]).toBeGreaterThanOrEqual(950);
  });

  it("leaves the quotes alone, and the symbols still waiting blameless, when one chart's answer fails", async () => {
    const { source, calls, hooks, asked } = await setup({ trades, quotes: [stockQuote("SPY", "600")] });
    const chart = (symbol) => source.priceBars({ symbol, interval: "5m", from: sec(FROM) });
    hooks.onCall = async () => {
      throw new TypeError("fetch failed");
    };
    const failed = await settled(Promise.allSettled([chart("AAA"), chart("BBB")]));
    expect(failed.map((f) => f.reason?.message)).toEqual(Array(2).fill("Robinhood can't be reached."));
    hooks.onCall = async () => {};
    expect(await settled(createQuoteSource({ calls }).quotes(["SPY"]))).toHaveLength(1);
    await later(FAILURE_HOLD_MS);
    expect(await settled(chart("BBB"))).not.toEqual([]);
    expect(asked().map((a) => a.symbols[0])).toEqual(["BBB"]);
  });

  it("doesn't take a symbol that only waited for one the tool turned down", async () => {
    let down = true;
    const { source } = await setup({ trades, failing: () => (down ? "Internal error." : undefined) });
    const chart = (symbol) => source.priceBars({ symbol, interval: "5m", from: sec(FROM) });
    // The third error in a row fails CCC's neighbour, which was never asked about.
    await settled(Promise.allSettled(["AAA", "BBB", "CCC", "SPY"].map(chart)));
    down = false;
    await later(FAILURE_HOLD_MS);
    expect(await settled(chart("SPY").catch((err) => err.message))).toEqual([]);
  });

  it("stops both after a 429", async () => {
    const { source, calls, bars, asked } = await setup({ quotes: [stockQuote("SPY", "600")], rateLimitedCalls: [3] }); // after the handshake's two
    await expect(bars("5m", FROM)).rejects.toThrow(/slow down/);
    await expect(createQuoteSource({ calls }).quotes(["SPY"])).rejects.toThrow(/slow down/);
    await expect(source.priceBars({ symbol: "QQQ", interval: "5m", from: sec(FROM) })).rejects.toThrow(/slow down/);
    await later(RATE_LIMIT_HOLD_MS + 3_000);
    expect(await bars("5m", FROM)).not.toEqual([]);
    expect(asked()).toHaveLength(1);
  });

  it("leaves the quotes alone when only the Price Bars' tool is in trouble, and asks about a symbol it turned down once a minute", async () => {
    let down = true;
    const { source, calls, asked } = await setup({ trades, quotes: [stockQuote("SPY", "600")], failing: (name) => (down && name === "get_equity_historicals" ? "Internal error." : undefined) });
    const chart = (symbol) => source.priceBars({ symbol, interval: "5m", from: sec(FROM) });
    await expect(settled(chart("AAA"))).rejects.toThrow("Internal error.");
    await expect(chart("AAA")).rejects.toThrow("Internal error.");
    expect(asked()).toHaveLength(1);
    for (const symbol of ["BBB", "CCC"]) await expect(settled(chart(symbol))).rejects.toThrow("Internal error.");
    await expect(chart("DDD")).rejects.toThrow("Internal error.");
    expect(asked()).toHaveLength(3);
    expect(await settled(createQuoteSource({ calls }).quotes(["SPY"]))).toHaveLength(1);
    down = false;
    await later(FAILURE_HOLD_MS);
    expect(await settled(chart("DDD"))).toEqual([]);
    await later(NOT_SERVED_MS);
    expect(await settled(chart("AAA"))).not.toEqual([]);
  });
});
