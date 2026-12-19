import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONTRACT_TTL_MS, FRESH_MS, createRobinhoodBroker } from "./broker.js";
import { createRobinhoodClient } from "./client.js";
import { MCP_URL, authorizeUrl, discover, exchangeCode, pkce, register } from "./oauth.js";
import { account, advancedOrder, answersFrom, book, contract, leg, link, option, optionExecution, optionOrder, portfolio, stock, stockExecution, stockOrder, stockQuote } from "./testing/fakeAccounts.js";
import { createFakeRobinhood } from "./testing/fakeRobinhood.js";

// The Robinhood Broker (#125) against the fake MCP server, whose answers are checked against the
// schemas the spike recorded.

const REDIRECT = "http://localhost:3000/callback";
const [ANN, BEA] = [1, 2];
const MARGIN = "5RH98765432";
const AGENTIC = "5RH12340987";

beforeEach(() => vi.useFakeTimers({ now: Date.parse("2026-12-21T15:00:00Z"), toFake: ["Date"] }));
afterEach(() => vi.useRealTimers());

/** The Broker over a fake Robinhood holding `held`, with Ann signed in and acting. */
async function setup(held) {
  const fake = createFakeRobinhood({ now: () => new Date(), answers: answersFrom(held) });
  const saved = new Map();
  const store = { read: (who) => saved.get(who), save: (who, value) => void (value === "" ? saved.delete(who) : saved.set(who, value)) };
  const hooks = { onFetch: async (_tool) => {} };
  const fetch = async (input, init) => {
    if (String(input) === MCP_URL) await hooks.onFetch(JSON.parse(init.body).params?.name);
    return fake.fetch(input, init);
  };
  const client = createRobinhoodClient({ fetch, oauthServer: () => discover(fetch), store });
  const signIn = async (userId) => {
    const server = await discover(fake.fetch);
    const clientId = await register(fake.fetch, server, REDIRECT);
    const { verifier, challenge } = pkce();
    const back = await fake.allow(authorizeUrl(server, { clientId, redirectUri: REDIRECT, state: "s", challenge }));
    client.signIn(userId, clientId, await exchangeCode(fake.fetch, server, { clientId, code: back.searchParams.get("code"), verifier, redirectUri: REDIRECT }));
  };
  await signIn(ANN);
  const log = vi.fn();
  const acting = { userId: ANN };
  const { broker, forget } = createRobinhoodBroker({ client, actingUserId: () => acting.userId, log });
  const calls = (name) => fake.log.toolCalls.filter((c) => c.name === name);
  return { fake, broker, forget, log, acting, signIn, hooks, calls };
}
const later = (ms) => vi.setSystemTime(Date.now() + ms);

describe("the Robinhood Broker's accounts", () => {
  it("lists every account with its number as a stable id, a name showing only its last 4 digits, and its Account Type when known, all real money", async () => {
    const { broker } = await setup(
      book({
        accounts: [
          account({ account_number: MARGIN, is_default: true }),
          account({ account_number: AGENTIC, type: "limited_margin", agentic_allowed: true }),
          account({ account_number: "5RH00001111", brokerage_account_type: "ira_roth", nickname: "Nest egg" }),
          account({ account_number: "5RH00002222", brokerage_account_type: "ira_traditional", deactivated: true }),
          account({ account_number: "5RH00003333", brokerage_account_type: "ira_roth_inherited" }),
          account({ account_number: "5RH00004444", brokerage_account_type: "trust_revocable" }),
          account({ account_number: "5RH00005555", brokerage_account_type: "something_new", nickname: "Was 5RH00005555" }),
          account({ account_number: "5RH00007777", rhs_account_number: "123456789", nickname: "Old 123456789" }),
          account({ account_number: "5RH00006666", permanently_deactivated: true }),
        ],
      })
    );
    expect(await broker.accounts()).toEqual([
      { id: MARGIN, name: "Individual (••••5432)", environment: "production", accountType: "taxable" },
      { id: AGENTIC, name: "Individual (••••0987) · MCP account", environment: "production", accountType: "taxable" },
      { id: "5RH00001111", name: "Nest egg · Roth IRA (••••1111)", environment: "production", accountType: "roth_ira" },
      { id: "5RH00002222", name: "Traditional IRA (••••2222) · deactivated", environment: "production", accountType: "traditional_ira" },
      { id: "5RH00003333", name: "Inherited Roth IRA (••••3333)", environment: "production" },
      { id: "5RH00004444", name: "Revocable trust (••••4444)", environment: "production" },
      { id: "5RH00005555", name: "Was ••••5555 · Something new (••••5555)", environment: "production" },
      { id: "5RH00007777", name: "Old ••••6789 · Individual (••••7777)", environment: "production", accountType: "taxable" },
    ]);
  });

  it("answers none when Robinhood's list is null, and reads each User's with their own sign-in", async () => {
    const { broker, acting, signIn, fake } = await setup(book({ accounts: null }));
    expect(await broker.accounts()).toEqual([]);
    acting.userId = BEA;
    await expect(broker.accounts()).rejects.toThrow(/Signed out of Robinhood/);
    await signIn(BEA);
    await broker.accounts();
    expect(fake.log.callers).toEqual([1, 2]);
  });
});

describe("the Robinhood Broker's balances", () => {
  it("gives cash, buying power and Robinhood's whole account value", async () => {
    const { broker } = await setup(
      book({
        portfolios: {
          [MARGIN]: portfolio({ cash: "-120.55", total_value: "10500.25", crypto_value: "400", buying_power: { buying_power: "2000.10", unleveraged_buying_power: "1000.05", display_currency: "USD" } }),
          [AGENTIC]: portfolio({ cash: "5", buying_power: null }),
        },
      })
    );
    expect(await broker.balances(MARGIN)).toEqual({ cash: -120.55, buyingPower: 2000.1, netLiquidation: 10500.25, currency: "USD" });
    expect(await broker.balances(AGENTIC)).toMatchObject({ cash: 5, buyingPower: null });
  });

  it("fails on balances it can't read, and masks the account number in Robinhood's own error", async () => {
    const held = book({ portfolios: { [MARGIN]: portfolio({ cash: "" }) } });
    const { broker } = await setup(held);
    await expect(broker.balances(MARGIN)).rejects.toThrow(/balances El Dorado can't read/);
    held.failing = () => `no access to ${MARGIN}`;
    await expect(broker.balances(MARGIN)).rejects.toThrow("Robinhood answered: no access to ••••5432");
  });
});

describe("the Robinhood Broker's positions", () => {
  it("reads every page of stocks and options, signed, with each contract's terms and marks", async () => {
    const { broker, calls } = await setup(
      book({
        stocks: {
          [MARGIN]: [
            stock("AAPL", "17.500000", { average_buy_price: "187.2300" }),
            stock("TSLA", "-3", { type: "short", average_buy_price: "250" }),
            stock("BRK.B", "2", { average_buy_price: null }),
            stock("PEND", "0.0000", { type: "empty" }),
            stock("NEW", "1", { average_buy_price: undefined }),
          ],
        },
        options: {
          [MARGIN]: [
            option("opt-long", { quantity: "2.0000", average_price: "250.0000" }),
            option("opt-short", { type: "short", average_price: "-85.0000" }),
            option("opt-adjusted", { chain_symbol: "XYZ", average_price: "300.0000", trade_value_multiplier: "150.0000" }),
            option("opt-closed", { quantity: "0.0000" }),
          ],
        },
        contracts: [contract("opt-long"), contract("opt-short", { type: "put", strike_price: "550.5000" }), contract("opt-adjusted", { chain_symbol: "XYZ", strike_price: "33.3300" })],
        stockQuotes: [
          stockQuote("AAPL", "200.10"),
          stockQuote("BRK.B", "450", { last_non_reg_trade_price: "451.5", venue_last_non_reg_trade_time: "2026-12-21T23:00:00Z" }),
          stockQuote("NEW", "9", { has_traded: false }),
        ],
        optionMarks: { "opt-long": "3.10", "opt-short": "0" },
      })
    );
    const equity = { instrumentType: "EQUITY", optionType: null, strike: null, expiration: null, multiplier: 1 };
    const spy = { symbol: "SPY", instrumentType: "OPTION", expiration: "2027-01-15", multiplier: 100 };
    expect(await broker.positions(MARGIN)).toEqual([
      { ...equity, symbol: "AAPL", quantity: 17.5, averagePrice: 187.23, markPrice: 200.1 },
      { ...equity, symbol: "TSLA", quantity: -3, averagePrice: 250, markPrice: null },
      { ...equity, symbol: "BRK-B", quantity: 2, averagePrice: null, markPrice: 451.5 },
      { ...equity, symbol: "NEW", quantity: 1, averagePrice: null, markPrice: null },
      { ...spy, optionType: "CALL", strike: 600, quantity: 2, averagePrice: 2.5, markPrice: 3.1 },
      { ...spy, optionType: "PUT", strike: 550.5, quantity: -1, averagePrice: 0.85, markPrice: 0 },
      { ...spy, symbol: "XYZ", optionType: "CALL", strike: 33.33, quantity: 1, averagePrice: 2, multiplier: 150, markPrice: null },
    ]);
    expect(calls("get_equity_positions").map((c) => c.arguments.cursor)).toEqual([undefined, "cursor-2", "cursor-4"]);
    // One lookup for the three contracts, in two pages.
    expect(calls("get_option_instruments").map((c) => c.arguments.cursor)).toEqual([undefined, "cursor-2"]);
  });

  it("asks nothing about contracts or prices for an empty account", async () => {
    const { broker, fake } = await setup(book());
    expect(await broker.positions(MARGIN)).toEqual([]);
    expect(fake.log.toolCalls.map((c) => c.name).sort()).toEqual(["get_equity_positions", "get_option_positions"]);
  });

  it.each(["get_equity_positions", "get_option_positions", "get_option_instruments"])("fails whole when a later page of %s fails", async (tool) => {
    const ids = ["a", "b", "c"];
    const { broker } = await setup(
      book({
        stocks: { [MARGIN]: ids.map((s) => stock(s, "1")) },
        options: { [MARGIN]: ids.map((id) => option(id)) },
        contracts: ids.map((id) => contract(id)),
        failing: (name, args) => (name === tool && args.cursor ? "try later" : undefined),
      })
    );
    await expect(broker.positions(MARGIN)).rejects.toThrow("Robinhood answered: try later");
  });

  it.each([
    ["a stock with no quantity it can read", { stocks: { [MARGIN]: [stock("AAPL", "lots")] } }, /a stock position El Dorado can't read/],
    ["a null position", { stocks: { [MARGIN]: [null] } }, /a stock position El Dorado can't read/],
    ["an option neither long nor short", { options: { [MARGIN]: [option("a", { type: "other" })] } }, /an option position El Dorado can't read/],
    ["a cursor that repeats", { pageSize: 0, stocks: { [MARGIN]: [stock("AAPL", "1")] } }, /pages El Dorado can't read/],
  ])("fails on %s", async (_what, over, message) => {
    const { broker } = await setup(book(over));
    await expect(broker.positions(MARGIN)).rejects.toThrow(message);
  });

  it("finds a contract that has just expired", async () => {
    const expired = { expiration_date: "2026-12-18" };
    const { broker } = await setup(book({ options: { [MARGIN]: [option("gone", expired)] }, contracts: [contract("gone", { ...expired, state: "expired" })] }));
    expect(await broker.positions(MARGIN)).toMatchObject([{ strike: 600, expiration: "2026-12-18" }]);
  });

  it.each([
    ["doesn't describe", []],
    ["gives no strike for", [contract("odd", { strike_price: "" })]],
    ["says expires on another day", [contract("odd", { expiration_date: "2027-01-22" })]],
  ])("never guesses a contract Robinhood %s: the sync fails, and is logged once", async (_what, contracts) => {
    const { broker, log } = await setup(book({ stocks: { [MARGIN]: [stock("AAPL", "1")] }, options: { [MARGIN]: [option("odd")] }, contracts }));
    await expect(broker.positions(MARGIN)).rejects.toThrow(/didn't say which SPY contract option odd is/);
    await expect(broker.positions(MARGIN)).rejects.toThrow();
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).not.toContain(MARGIN);
  });

  it("keeps its positions when their marks fail", async () => {
    const { broker } = await setup(book({ stocks: { [MARGIN]: [stock("AAPL", "1")] }, failing: (name) => (name === "get_equity_quotes" ? "no quotes" : undefined) }));
    expect(await broker.positions(MARGIN)).toMatchObject([{ symbol: "AAPL", markPrice: null }]);
  });

  it("keeps a contract's terms for an hour, and an answer for a few seconds, each User's their own", async () => {
    const held = book({ options: { [MARGIN]: [option("a")] }, contracts: [contract("a")], optionMarks: { a: "1" } });
    const { broker, calls, acting, signIn, forget } = await setup(held);
    const reads = () => calls("get_option_positions").length;
    await Promise.all([broker.positions(MARGIN), broker.positions(MARGIN)]);
    await broker.positions(MARGIN);
    expect(reads()).toBe(1);

    later(FRESH_MS);
    held.optionMarks.a = "2";
    expect(await broker.positions(MARGIN)).toMatchObject([{ markPrice: 2 }]);
    expect([reads(), calls("get_option_instruments").length]).toEqual([2, 1]);

    await signIn(BEA);
    acting.userId = BEA;
    await broker.positions(MARGIN);
    expect(reads()).toBe(3);
    forget(BEA);
    await broker.positions(MARGIN);
    expect(reads()).toBe(4);

    later(CONTRACT_TTL_MS);
    await broker.positions(MARGIN);
    expect(calls("get_option_instruments")).toHaveLength(2);
  });

  it("asks again after a failure", async () => {
    const held = book({ failing: () => "try later" });
    const { broker } = await setup(held);
    await expect(broker.positions(MARGIN)).rejects.toThrow();
    held.failing = () => undefined;
    expect(await broker.positions(MARGIN)).toEqual([]);
  });

  it("doesn't wait long for marks", async () => {
    const { broker, hooks } = await setup(book({ stocks: { [MARGIN]: [stock("AAPL", "1")] } }));
    hooks.onFetch = (tool) => (tool === "get_equity_quotes" ? new Promise(() => {}) : Promise.resolve());
    expect(await broker.positions(MARGIN)).toMatchObject([{ symbol: "AAPL", markPrice: null }]);
  });

  it("doesn't wait for marks at all once the positions took most of the core's 5 seconds", async () => {
    const { broker, hooks } = await setup(book({ stocks: { [MARGIN]: [stock("AAPL", "1")] } }));
    hooks.onFetch = async (tool) => {
      if (tool === "get_equity_positions") later(4_000);
      if (tool === "get_equity_quotes") await new Promise(() => {});
    };
    const began = performance.now();
    await broker.positions(MARGIN);
    expect(performance.now() - began).toBeLessThan(1_000);
  });
});

describe("the Robinhood Broker's fills", () => {
  const SINCE = "2026-12-20T00:00:00.000Z";
  const stockFill = { symbol: "AAPL", instrumentType: "EQUITY", optionType: null, strike: null, expiration: null };
  const spy = { symbol: "SPY", instrumentType: "OPTION", expiration: "2027-01-15", fees: null };
  const AT = "2026-12-21T14:30:00Z";

  it("gives each execution of a stock order with its own time, price, quantity and fees, not the order's", async () => {
    const { broker } = await setup(
      book({
        stockOrders: {
          [MARGIN]: [
            stockOrder("buy", { fees: "0.05", executions: [stockExecution("e2", "0.250000", "101.5000", "2026-12-21T14:30:00.123456Z", "0.03"), stockExecution("e1", "2", "101", "2026-12-21T14:29:00Z", "0.02")] }),
            stockOrder("sell", { symbol: "BRK.B", side: "sell", executions: [stockExecution("e3", "1", "450", "2026-12-21T14:31:00Z")] }),
            stockOrder("short", { symbol: "TSLA", side: "sell_short", executions: [stockExecution("e4", "3", "250", "2026-12-21T14:32:00Z")] }),
            stockOrder("dollars", { quantity: null, dollar_based_amount: { amount: "10.00", currency_code: "USD" }, executions: [stockExecution("e5", "0.051234", "195.18", "2026-12-21T14:33:00Z")] }),
          ],
        },
      })
    );
    expect(await broker.fills(MARGIN, { since: SINCE })).toEqual([
      { ...stockFill, id: "e1", orderId: "buy", side: "BUY", quantity: 2, price: 101, executedAt: "2026-12-21T14:29:00.000Z", fees: 0.02 },
      { ...stockFill, id: "e2", orderId: "buy", side: "BUY", quantity: 0.25, price: 101.5, executedAt: "2026-12-21T14:30:00.123Z", fees: 0.03 },
      { ...stockFill, symbol: "BRK-B", id: "e3", orderId: "sell", side: "SELL", quantity: 1, price: 450, executedAt: "2026-12-21T14:31:00.000Z", fees: 0 },
      { ...stockFill, symbol: "TSLA", id: "e4", orderId: "short", side: "SELL", quantity: 3, price: 250, executedAt: "2026-12-21T14:32:00.000Z", fees: 0 },
      { ...stockFill, id: "e5", orderId: "dollars", side: "BUY", quantity: 0.051234, price: 195.18, executedAt: "2026-12-21T14:33:00.000Z", fees: 0 },
    ]);
  });

  it("gives every leg's executions of an option order, priced per share, without looking its contracts up", async () => {
    const { broker, fake } = await setup(
      book({
        optionOrders: {
          [MARGIN]: [
            optionOrder("spread", [
              leg("short", { side: "sell", option_type: "put", strike_price: "590.0000", ratio_quantity: 2, executions: [optionExecution("s1", "2.00000", "3.10000000", AT)] }),
              leg("long", { option_id: undefined, option_type: "put", strike_price: "580.5000", executions: [optionExecution("l1", "1.00000", "1.90000000", AT)] }),
            ]),
            optionOrder("close", [leg("only", { side: "sell", position_effect: "close", executions: [optionExecution("c1", "1", "0.0100", "2026-12-21T14:31:00Z")] })]),
            // An adjusted contract: 150 shares, still priced per share.
            optionOrder("adjusted", [leg("adj", { executions: [optionExecution("a1", "1", "2.00", "2026-12-21T14:32:00Z")] })], { chain_symbol: "XYZ", trade_value_multiplier: "150.0000", premium: "300", processed_premium: "300" }),
          ],
        },
      })
    );
    expect(await broker.fills(MARGIN, { since: SINCE })).toEqual([
      { ...spy, id: "s1", orderId: "spread", optionType: "PUT", strike: 590, side: "SELL", quantity: 2, price: 3.1, executedAt: "2026-12-21T14:30:00.000Z" },
      { ...spy, id: "l1", orderId: "spread", optionType: "PUT", strike: 580.5, side: "BUY", quantity: 1, price: 1.9, executedAt: "2026-12-21T14:30:00.000Z" },
      { ...spy, id: "c1", orderId: "close", optionType: "CALL", strike: 600, side: "SELL", quantity: 1, price: 0.01, executedAt: "2026-12-21T14:31:00.000Z" },
      { ...spy, symbol: "XYZ", id: "a1", orderId: "adjusted", optionType: "CALL", strike: 600, side: "BUY", quantity: 1, price: 2, executedAt: "2026-12-21T14:32:00.000Z" },
    ]);
    expect(new Set(fake.log.toolCalls.map((c) => c.name))).toEqual(new Set(["get_equity_orders", "get_option_orders", "get_advanced_orders"]));
  });

  it("keeps the fills from since up to, not at, until, however long before its order was made", async () => {
    const { broker } = await setup(
      book({
        stockOrders: {
          [MARGIN]: [
            stockOrder("gtc", {
              created_at: "2026-10-01T14:00:00Z",
              executions: [
                stockExecution("before", "1", "100", "2026-12-19T23:59:59.999Z"),
                stockExecution("first", "1", "100", "2026-12-20T00:00:00Z"),
                stockExecution("last", "1", "100", "2026-12-21T13:59:59.999Z"),
                stockExecution("after", "1", "100", "2026-12-21T14:00:00Z"),
              ],
            }),
          ],
        },
      })
    );
    const ids = async (request) => (await broker.fills(MARGIN, request)).map((f) => f.id);
    expect(await ids({ since: SINCE, until: "2026-12-21T14:00:00.000Z" })).toEqual(["first", "last"]);
    expect(await ids({})).toEqual(["before", "first", "last", "after"]);
    await expect(broker.fills(MARGIN, { since: "lately" })).rejects.toThrow(/isn't a date-time/);
  });

  it("gives what did fill of an order partly filled, cancelled or still working, and nothing of one that never did", async () => {
    const { broker } = await setup(
      book({
        stockOrders: {
          [MARGIN]: [
            stockOrder("working", { state: "partially_filled", quantity: "10", executions: [stockExecution("w", "1", "100", AT)] }),
            stockOrder("rest-cancelled", { state: "partially_filled_rest_cancelled", quantity: "10", executions: [stockExecution("r", "1", "100", AT)] }),
            stockOrder("new", { state: "new", cumulative_quantity: "0", last_transaction_at: null }),
            stockOrder("rejected", { state: "rejected", cumulative_quantity: "0", executions: [] }),
          ],
        },
        optionOrders: {
          [MARGIN]: [
            optionOrder("cancelled", [leg("x", { executions: [optionExecution("o", "1", "2", AT)] })], { state: "cancelled", quantity: "5", canceled_quantity: "4" }),
            optionOrder("unfilled", [leg("y")], { state: "cancelled", processed_quantity: "0" }),
            optionOrder("no-legs", null, { state: "failed", processed_quantity: "0" }),
          ],
        },
      })
    );
    expect((await broker.fills(MARGIN, { since: SINCE })).map((f) => f.id).sort()).toEqual(["o", "r", "w"]);
  });

  it("gives a fill the same id every time, so the core imports it once, and finds new ones at once", async () => {
    const order = stockOrder("o", { state: "partially_filled", executions: [stockExecution("e1", "1", "100", AT)] });
    const { broker } = await setup(book({ stockOrders: { [MARGIN]: [order] } }));
    const first = await broker.fills(MARGIN, { since: SINCE });
    order.executions.push(stockExecution("e2", "1", "100", "2026-12-21T14:59:00Z"));
    const again = await broker.fills(MARGIN, { since: SINCE });
    expect(again.map((f) => f.id)).toEqual(["e1", "e2"]);
    expect(again[0]).toEqual(first[0]);
  });

  it("follows every page of both lists, with the same filters", async () => {
    const ids = ["1", "2", "3", "4", "5"];
    const { broker, calls } = await setup(
      book({
        stockOrders: { [MARGIN]: ids.map((id) => stockOrder(`s${id}`, { executions: [stockExecution(`s${id}`, "1", "100", AT)] })) },
        optionOrders: { [MARGIN]: ids.map((id) => optionOrder(`o${id}`, [leg(id, { executions: [optionExecution(`o${id}`, "1", "2", AT)] })])) },
      })
    );
    expect(await broker.fills(MARGIN, { since: SINCE })).toHaveLength(10);
    for (const tool of ["get_equity_orders", "get_option_orders"]) {
      expect(calls(tool).map((c) => c.arguments)).toEqual([undefined, "cursor-2", "cursor-4"].map((cursor) => ({ account_number: MARGIN, updated_at_gte: SINCE, ...(cursor ? { cursor } : {}) })));
    }
  });

  it.each(["get_equity_orders", "get_option_orders"])("fails whole when a later page of %s fails, with the account number masked", async (tool) => {
    const ids = ["1", "2", "3"];
    const { broker } = await setup(
      book({
        stockOrders: { [MARGIN]: ids.map((id) => stockOrder(id, { executions: [stockExecution(`s${id}`, "1", "100", AT)] })) },
        optionOrders: { [MARGIN]: ids.map((id) => optionOrder(id, [leg(id, { executions: [optionExecution(`o${id}`, "1", "2", AT)] })])) },
        failing: (name, args) => (name === tool && args.cursor ? `try ${MARGIN} later` : undefined),
      })
    );
    await expect(broker.fills(MARGIN, { since: SINCE })).rejects.toThrow("Robinhood answered: try ••••5432 later");
  });

  const stockWith = (over, execution) => ({ stockOrders: { [MARGIN]: [stockOrder("o", { executions: [{ ...stockExecution("e", "1", "100", AT), ...execution }], ...over })] } });
  const optionWith = (over) => ({ optionOrders: { [MARGIN]: [optionOrder("o", [leg("l", { executions: [optionExecution("e", "1", "2", AT)], ...over })])] } });
  it.each([
    ["no time it can read", stockWith({}, { timestamp: "recently" }), /a fill El Dorado can't read/],
    ["no price it can read", stockWith({}, { price: "" }), /a fill El Dorado can't read/],
    ["a side it doesn't know", stockWith({ side: "sideways" }), /a fill El Dorado can't read/],
    ["no strike it can read", optionWith({ strike_price: "" }), /a fill El Dorado can't read/],
    ["neither call nor put", optionWith({ option_type: "other" }), /a fill El Dorado can't read/],
    ["shares filled but no executions listed", stockWith({ executions: null }), /didn't list/],
    ["contracts filled but a leg's executions missing", optionWith({ executions: null }), /didn't list/],
    ["contracts filled but no legs", { optionOrders: { [MARGIN]: [optionOrder("o", null)] } }, /didn't list/],
    ["a null order", { stockOrders: { [MARGIN]: [null] } }, /an order El Dorado can't read/],
  ])("fails rather than leave a fill out: %s", async (_what, over, message) => {
    const { broker, log } = await setup(book(over));
    await expect(broker.fills(MARGIN, { since: SINCE })).rejects.toThrow(message);
    expect(log).toHaveBeenCalledTimes(1);
  });

  it("isn't stopped by an order without its executions that can't have filled in the range", async () => {
    const { broker } = await setup(
      book({
        stockOrders: {
          [MARGIN]: [
            stockOrder("later"),
            stockOrder("earlier", { created_at: "2026-11-01T14:00:00Z", last_transaction_at: "2026-11-01T14:30:00Z", executions: [stockExecution("e", "1", "100", "2026-11-01T14:30:00Z")] }),
          ],
        },
      })
    );
    expect(await broker.fills(MARGIN, { since: "2026-10-01T00:00:00Z", until: SINCE })).toMatchObject([{ id: "e" }]);
    await expect(broker.fills(MARGIN, { since: SINCE })).rejects.toThrow(/didn't list/);
  });

  it("leaves another account's fills out, and gives none for an account with no orders", async () => {
    const { broker } = await setup(book({ stockOrders: { [MARGIN]: [stockOrder("o", { executions: [stockExecution("e", "1", "100", AT)] })] } }));
    expect(await broker.fills(AGENTIC, { since: SINCE })).toEqual([]);
  });

  describe("of advanced orders", () => {
    const profit = (over) => stockOrder("profit", { side: "sell", executions: [stockExecution("p", "1", "110", AT, "0.02")], ...over });
    const stop = stockOrder("stop", { side: "sell", type: "market", trigger: "stop", state: "cancelled", cumulative_quantity: "0" });
    const profitFill = { ...stockFill, id: "p", orderId: "profit", side: "SELL", quantity: 1, price: 110, executedAt: "2026-12-21T14:30:00.000Z", fees: 0.02 };
    const oco = (over) => advancedOrder("oco", [link("profit", profit()), link("stop", stop)], over);

    it.each([
      ["doesn't list its stock orders", []],
      ["lists them too", [profit(), stop]],
    ])("gives an OCO order's fills once when get_equity_orders %s", async (_what, listed) => {
      const { broker } = await setup(book({ stockOrders: { [MARGIN]: listed }, advancedOrders: { [MARGIN]: [oco()] } }));
      expect(await broker.fills(MARGIN, { since: SINCE })).toEqual([profitFill]);
    });

    it("gives a fill only one of the two lists had yet", async () => {
      const both = [stockExecution("p", "1", "110", AT, "0.02"), stockExecution("p2", "1", "110", "2026-12-21T14:31:00Z")];
      const { broker } = await setup(book({ stockOrders: { [MARGIN]: [profit()] }, advancedOrders: { [MARGIN]: [advancedOrder("oco", [link("profit", profit({ executions: both })), link("stop", stop)])] } }));
      expect((await broker.fills(MARGIN, { since: SINCE })).map((f) => f.id)).toEqual(["p", "p2"]);
    });

    it("finds one made long before the range that filled in it, on any page, and keeps to the range", async () => {
      const old = { created_at: "2024-01-02T15:00:00Z" };
      const others = ["1", "2", "3"].map((id) => advancedOrder(id, [link(`o${id}`, stockOrder(`o${id}`, { executions: [stockExecution(`e${id}`, "1", "100", "2026-12-01T15:00:00Z")] })), link("stop", stop)]));
      const { broker, calls } = await setup(book({ advancedOrders: { [MARGIN]: [...others, oco(old)] } }));
      expect(await broker.fills(MARGIN, { since: SINCE })).toEqual([profitFill]);
      expect(calls("get_advanced_orders").map((c) => c.arguments)).toEqual([{ account_number: MARGIN }, { account_number: MARGIN, cursor: "cursor-2" }]);
    });

    it("asks get_equity_orders for a stock order that came without its details", async () => {
      const { broker, calls } = await setup(book({ unlistedStockOrders: { [MARGIN]: [profit()] }, advancedOrders: { [MARGIN]: [advancedOrder("oco", [link("profit"), link("stop", stop)])] } }));
      expect(await broker.fills(MARGIN, { since: SINCE })).toEqual([profitFill]);
      expect(calls("get_equity_orders").map((c) => c.arguments)).toContainEqual({ account_number: MARGIN, order_id: "profit" });
    });

    it("doesn't ask again for one get_equity_orders already listed", async () => {
      const { broker, calls } = await setup(book({ stockOrders: { [MARGIN]: [profit(), stop] }, advancedOrders: { [MARGIN]: [advancedOrder("oco", [link("profit"), link("stop", null)])] } }));
      expect(await broker.fills(MARGIN, { since: SINCE })).toEqual([profitFill]);
      expect(calls("get_equity_orders")).toHaveLength(1);
    });

    it("isn't stopped by a leg that isn't stock, nor by an order that never reached the market, but logs each such leg once", async () => {
      const { broker, log } = await setup(
        book({
          advancedOrders: {
            [MARGIN]: [
              advancedOrder("fx", [link("profit", profit()), link(null)], { contingency_type: "fx_at_trade" }),
              advancedOrder("oto", [link("stop", stop), link(null)], { contingency_type: "oto" }),
              advancedOrder("rejected", null, { state: "rejected" }),
            ],
          },
        })
      );
      expect(await broker.fills(MARGIN, { since: SINCE })).toEqual([profitFill]);
      await broker.fills(MARGIN, { since: SINCE });
      expect(log.mock.calls.flat()).toEqual([expect.stringContaining("fx (fx_at_trade) has a leg that isn't stock"), expect.stringContaining("oto (oto) has a leg that isn't stock")]);
    });

    it.each([
      ["a stock order Robinhood can't find", [advancedOrder("oco", [link("profit"), link("stop", stop)])], /an order El Dorado can't read/],
      ["an OCO leg with no order id", [advancedOrder("oco", [link("stop", stop), link(null)])], /an order El Dorado can't read/],
      ["no legs on one that may have filled", [advancedOrder("oco", null, { state: "cancelled" })], /an order El Dorado can't read/],
      ["an OCO order with only one leg", [advancedOrder("oco", [link("stop", stop)])], /an order El Dorado can't read/],
      ["a null advanced order", [null], /an order El Dorado can't read/],
      ["a leg's fill with no price", [advancedOrder("oco", [link("profit", profit({ executions: [stockExecution("p", "1", "", AT)] })), link("stop", stop)])], /a fill El Dorado can't read/],
      ["a leg that filled but lists no fills", [advancedOrder("oco", [link("profit", profit({ executions: null })), link("stop", stop)])], /didn't list/],
    ])("fails rather than leave a fill out: %s", async (_what, orders, message) => {
      const { broker, log } = await setup(book({ advancedOrders: { [MARGIN]: orders } }));
      await expect(broker.fills(MARGIN, { since: SINCE })).rejects.toThrow(message);
      expect(log).toHaveBeenCalledTimes(1);
    });

    it.each([
      ["the list", (name) => name === "get_advanced_orders"],
      ["one order's details", (_name, args) => args.order_id !== undefined],
    ])("fails when Robinhood fails to give %s", async (_what, fails) => {
      const { broker } = await setup(book({ advancedOrders: { [MARGIN]: [advancedOrder("oco", [link("profit"), link("stop", stop)])] }, failing: (name, args) => (fails(name, args) ? `try ${MARGIN} later` : undefined) }));
      await expect(broker.fills(MARGIN, { since: SINCE })).rejects.toThrow("Robinhood answered: try ••••5432 later");
    });
  });
});

describe("what the Robinhood Broker doesn't do yet", () => {
  it("declares no order types, and refuses orders plainly without calling Robinhood", async () => {
    const { broker, fake } = await setup(book());
    expect(broker.limits.orderTypes).toEqual([]);
    await expect(broker.previewOrder(AGENTIC, {})).rejects.toThrow(/can't trade at Robinhood yet/);
    await expect(broker.placeOrder(AGENTIC, {})).rejects.toThrow(/can't trade at Robinhood yet/);
    await expect(broker.replaceOrder(AGENTIC, "1", {})).rejects.toThrow(/can't trade at Robinhood yet/);
    await expect(broker.cancelOrder(AGENTIC, "1")).rejects.toThrow(/can't cancel/);
    await expect(broker.orders(AGENTIC)).rejects.toThrow(/can't list/);
    expect(fake.log.toolCalls).toEqual([]);
  });
});
