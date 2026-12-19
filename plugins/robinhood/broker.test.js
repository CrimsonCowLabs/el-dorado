import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONTRACT_TTL_MS, FRESH_MS, createRobinhoodBroker } from "./broker.js";
import { createRobinhoodClient } from "./client.js";
import { MCP_URL, authorizeUrl, discover, exchangeCode, pkce, register } from "./oauth.js";
import { account, answersFrom, book, contract, option, portfolio, stock, stockQuote } from "./testing/fakeAccounts.js";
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

describe("what the Robinhood Broker doesn't do yet", () => {
  it("declares no order types, and refuses orders and fills plainly without calling Robinhood", async () => {
    const { broker, fake } = await setup(book());
    expect(broker.limits.orderTypes).toEqual([]);
    await expect(broker.previewOrder(AGENTIC, {})).rejects.toThrow(/can't trade at Robinhood yet/);
    await expect(broker.placeOrder(AGENTIC, {})).rejects.toThrow(/can't trade at Robinhood yet/);
    await expect(broker.replaceOrder(AGENTIC, "1", {})).rejects.toThrow(/can't trade at Robinhood yet/);
    await expect(broker.cancelOrder(AGENTIC, "1")).rejects.toThrow(/can't cancel/);
    await expect(broker.orders(AGENTIC)).rejects.toThrow(/can't list/);
    await expect(broker.fills(AGENTIC, {})).rejects.toThrow(/can't import Robinhood's fills yet/);
    expect(fake.log.toolCalls).toEqual([]);
  });
});
