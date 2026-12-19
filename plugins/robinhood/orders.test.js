import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRobinhoodBroker, ROBINHOOD_LIMITS } from "./broker.js";
import { createRobinhoodClient } from "./client.js";
import { MCP_URL, authorizeUrl, discover, exchangeCode, pkce, register } from "./oauth.js";
import { SEND_BY_MS } from "./orders.js";
import { account, advancedOrder, answersFrom, book, link, portfolio, stock, stockExecution, stockOrder } from "./testing/fakeAccounts.js";
import { createOrderDesk } from "./testing/fakeOrders.js";
import { createFakeRobinhood } from "./testing/fakeRobinhood.js";

// Equity orders at Robinhood (#130), against the fake MCP server only, whose answers are checked
// against the schemas the spike recorded. The fetch here can reach nothing else.

const REDIRECT = "http://localhost:3000/callback";
const MARGIN = "5RH98765432";
const MCP = "5RH12340987";

beforeEach(() => vi.useFakeTimers({ now: Date.parse("2026-12-21T15:00:00Z"), toFake: ["Date"] }));
afterEach(() => vi.useRealTimers());

/** The Broker over a fake Robinhood, with one User signed in, an MCP account and one that can only be viewed. */
async function setup(desk = {}, over = {}, fakeOptions = {}) {
  const theDesk = createOrderDesk(desk);
  const held = book({
    accounts: [account({ account_number: MARGIN, is_default: true }), account({ account_number: MCP, type: "limited_margin", agentic_allowed: true })],
    stocks: { [MCP]: [stock("AAPL", "10", { shares_available_for_sells: "8.000000" })] },
    desk: theDesk,
    ...over,
  });
  const fake = createFakeRobinhood({ now: () => new Date(), answers: answersFrom(held), ...fakeOptions });
  let saved;
  const hooks = { before: async (_tool) => {}, answer: (_tool) => undefined, after: async (_tool) => {} };
  /** Every place that left, answered or not. */
  const sentRefIds = [];
  const fetch = async (input, init) => {
    const params = String(input) === MCP_URL ? JSON.parse(init.body).params : undefined;
    const tool = params?.name;
    if (tool === "place_equity_order") sentRefIds.push(params.arguments.ref_id);
    await hooks.before(tool);
    const answer = hooks.answer(tool) ?? (await fake.fetch(input, init));
    await hooks.after(tool);
    return answer;
  };
  const client = createRobinhoodClient({ fetch, oauthServer: () => discover(fetch), store: { read: () => saved, save: (_who, value) => void (saved = value) } });
  const server = await discover(fake.fetch);
  const clientId = await register(fake.fetch, server, REDIRECT);
  const { verifier, challenge } = pkce();
  const back = await fake.allow(authorizeUrl(server, { clientId, redirectUri: REDIRECT, state: "s", challenge }));
  client.signIn(1, clientId, await exchangeCode(fake.fetch, server, { clientId, code: back.searchParams.get("code"), verifier, redirectUri: REDIRECT }));
  const log = vi.fn();
  const create = () => createRobinhoodBroker({ client, actingUserId: () => 1, log, sleep: async () => {} }).broker;
  const calls = (name) => fake.log.toolCalls.filter((c) => c.name === name).map((c) => c.arguments);
  return { held, desk: theDesk, fake, hooks, log, broker: create(), restarted: create, calls, sentRefIds };
}

let ids = 0;
const buy = (over = {}, leg = {}) => ({
  clientOrderId: `c-${++ids}`,
  legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "BUY", quantity: 3, ...leg }],
  type: "limit",
  timeInForce: "day",
  limitPrice: 150.1,
  ...over,
});
const sell = (quantity, leg = {}) => buy({}, { side: "SELL", quantity, ...leg });
const lost = () => {
  throw new TypeError("socket hang up");
};
const later = (ms) => vi.setSystemTime(Date.now() + ms);

describe("what the Robinhood Broker takes", () => {
  it("is one-leg equity orders of the types and durations Robinhood has, in core or extended hours, with no replace", () => {
    expect(ROBINHOOD_LIMITS).toEqual({
      maxLegs: 1,
      instrumentTypes: ["EQUITY"],
      orderTypes: ["market", "limit", "stop", "stop_limit"],
      timeInForce: ["day", "gtc"],
      sessions: [["core"], ["early", "core", "late"]],
      replace: false,
    });
  });

  it.each([
    ["an option", buy({}, { instrumentType: "OPTION", optionType: "CALL", strike: 100, expiration: "2027-01-15" }), /not options/],
    ["two Legs", buy({ legs: [buy().legs[0], buy().legs[0]] }), /not options/],
    ["part of a share", buy({}, { quantity: 1.5 }), /whole shares/],
    ["a price finer than a cent", buy({ limitPrice: 150.123 }), /to the cent/],
    ["a missing limit price", buy({ limitPrice: null }), /limit price/],
    ["a missing stop price", buy({ type: "stop_limit" }), /stop price/],
    ["a coin", buy({}, { symbol: "BTC-USD" }), /isn't a US stock/],
    ["a short sale by name", sell(1, { positionEffect: "open" }), /sell short/],
    ["overnight", buy({ sessions: ["overnight", "early", "core", "late"] }), /Market Sessions/],
    ["late only", buy({ sessions: ["late"] }), /Market Sessions/],
    ["a market order outside regular hours", buy({ type: "market", sessions: ["early", "core", "late"] }), /only limit orders/],
  ])("refuses %s in the preview and the send, asking Robinhood for nothing", async (_what, order, message) => {
    const { broker, fake } = await setup();
    await expect(broker.previewOrder(MCP, order)).rejects.toThrow(message);
    await expect(broker.placeOrder(MCP, order)).rejects.toThrow(message);
    expect(fake.log.toolCalls).toEqual([]);
  });

  it("refuses to replace an order, plainly", async () => {
    const { broker, fake } = await setup();
    await expect(broker.replaceOrder(MCP, "order-1", buy())).rejects.toThrow(/can't replace/);
    expect(fake.log.toolCalls).toEqual([]);
  });
});

describe("previewing and placing", () => {
  it.each([
    ["a limit order", buy(), { type: "limit", limit_price: "150.10", time_in_force: "gfd", market_hours: "regular_hours" }],
    ["a market order", buy({ type: "market", limitPrice: null }), { type: "market", time_in_force: "gfd", market_hours: "regular_hours" }],
    ["a stop order", buy({ type: "stop", limitPrice: null, stopPrice: 160, timeInForce: "gtc" }), { type: "stop_market", stop_price: "160.00", time_in_force: "gtc", market_hours: "regular_hours" }],
    ["a stop-limit order", buy({ type: "stop_limit", stopPrice: 0.1 + 0.2, limitPrice: 0.3101 }), { type: "stop_limit", stop_price: "0.3000", limit_price: "0.3101", time_in_force: "gfd", market_hours: "regular_hours" }],
    ["an extended-hours order", buy({ sessions: ["early", "core", "late"] }), { type: "limit", limit_price: "150.10", time_in_force: "gfd", market_hours: "extended_hours" }],
  ])("places %s exactly as it was previewed, naming the account and the Client Order ID", async (_what, order, args) => {
    const { broker, calls } = await setup();
    const notes = order.sessions ? [expect.stringMatching(/before 7:00 the order waits/)] : [];
    expect(await broker.previewOrder(MCP, order)).toEqual({ buyingPowerEffect: null, fees: null, warnings: [], notes });
    const placed = await broker.placeOrder(MCP, order);
    const sent = { account_number: MCP, symbol: "AAPL", side: "buy", quantity: "3", ...args };
    expect(calls("review_equity_order")).toEqual([sent]);
    expect(calls("place_equity_order")).toEqual([{ ...sent, ref_id: order.clientOrderId }]);
    expect(placed).toMatchObject({ id: "order-1", clientOrderId: order.clientOrderId, status: "open", type: order.type, timeInForce: order.timeInForce });
    expect(placed.sessions).toEqual(order.sessions);
    expect(placed.legs).toMatchObject([{ instrumentType: "EQUITY", symbol: "AAPL", side: "BUY", quantity: 3 }]);
  });

  it("spells a class share Robinhood's way", async () => {
    const { broker, calls } = await setup();
    const order = buy({}, { symbol: "BRK-B" });
    await broker.previewOrder(MCP, order);
    expect((await broker.placeOrder(MCP, order)).legs[0].symbol).toBe("BRK-B");
    expect(calls("place_equity_order")[0].symbol).toBe("BRK.B");
  });

  it("refuses any account but the MCP one, masked, in the preview and never sends to it", async () => {
    const { broker, fake } = await setup();
    await expect(broker.previewOrder(MARGIN, buy())).rejects.toThrow("Only your Robinhood MCP account can trade through El Dorado. It can only view this account (••••5432).");
    await expect(broker.placeOrder(MARGIN, buy())).rejects.toThrow(/Only your Robinhood MCP account/);
    await expect(broker.cancelOrder(MARGIN, "o")).rejects.toThrow(/Only your Robinhood MCP account/);
    expect(new Set(fake.log.toolCalls.map((c) => c.name))).toEqual(new Set(["get_accounts"]));
  });

  it("checks the account afresh just before sending", async () => {
    const { broker, held, calls } = await setup();
    const order = buy();
    await broker.previewOrder(MCP, order);
    held.accounts[1].agentic_allowed = false;
    expect(await broker.placeOrder(MCP, order)).toMatchObject({ status: "rejected", rejectReason: expect.stringMatching(/Only your Robinhood MCP account/) });
    expect(calls("place_equity_order")).toEqual([]);
  });

  it("refuses an order other than the one previewed under its Client Order ID", async () => {
    const { broker, calls } = await setup();
    const order = buy();
    await broker.previewOrder(MCP, order);
    expect(await broker.placeOrder(MCP, { ...order, limitPrice: 151 })).toMatchObject({ status: "rejected" });
    expect(calls("place_equity_order")).toEqual([]);
  });

  it("refuses an order with a blank Client Order ID, for which Robinhood would make up its own", async () => {
    const { broker, calls } = await setup();
    await expect(broker.placeOrder(MCP, buy({ clientOrderId: "  " }))).rejects.toThrow(/Client Order ID/);
    expect(calls("place_equity_order")).toEqual([]);
  });

  it("shows every alert Robinhood gives, of a kind it has never seen too, with the account masked", async () => {
    const { broker, desk } = await setup({ checks: { alert_type: "SOMETHING_NEW", something_new_alert_details: { title: "Careful", why: [{ code: 7 }, "really"], for_account: MCP } } });
    expect((await broker.previewOrder(MCP, buy())).warnings).toEqual(["Robinhood's alert SOMETHING_NEW (title: Careful; code: 7; why: really; for account: ••••0987)"]);
    desk.options.checks = { odd: true };
    expect((await broker.previewOrder(MCP, buy())).warnings).toEqual(["Robinhood's alert without a name (true)"]);
  });

  it("drops the account's cached balances and positions once it has placed an order", async () => {
    const { broker, held, calls } = await setup({}, { portfolios: { [MCP]: portfolio({ cash: "100" }) } });
    expect((await broker.balances(MCP)).cash).toBe(100);
    await broker.placeOrder(MCP, buy());
    held.portfolios[MCP].cash = "40";
    expect((await broker.balances(MCP)).cash).toBe(40);
    expect(calls("get_portfolio")).toHaveLength(2);
  });
});

describe("selling", () => {
  it("sells up to what the account can sell now, and never more", async () => {
    const { broker, calls, held } = await setup();
    const order = sell(8);
    await broker.previewOrder(MCP, order);
    expect(await broker.placeOrder(MCP, order)).toMatchObject({ status: "open" });
    await expect(broker.previewOrder(MCP, sell(9))).rejects.toThrow("This account has 8 AAPL it can sell now, fewer than 9, and El Dorado doesn't sell short at Robinhood.");
    await expect(broker.previewOrder(MCP, sell(1, { symbol: "TSLA" }))).rejects.toThrow(/has 0 TSLA/);
    const gone = sell(8);
    await broker.previewOrder(MCP, gone);
    held.stocks[MCP] = [];
    expect(await broker.placeOrder(MCP, gone)).toMatchObject({ status: "rejected", rejectReason: expect.stringMatching(/has 0 AAPL/) });
    expect(calls("place_equity_order")).toHaveLength(1);
  });

  it("checks the shares again when El Dorado restarted since the preview", async () => {
    const { broker, restarted, calls, held } = await setup();
    const order = sell(8);
    await broker.previewOrder(MCP, order);
    held.stocks[MCP] = [];
    await expect(restarted().placeOrder(MCP, order)).rejects.toThrow(/has 0 AAPL/);
    expect(calls("place_equity_order")).toEqual([]);
  });

  it("buys to close only what the account is short", async () => {
    const { broker } = await setup();
    await expect(broker.previewOrder(MCP, buy({}, { positionEffect: "close" }))).rejects.toThrow(/nothing to buy back/);
  });
});

describe("a place whose answer is lost", () => {
  it("is unknown, not failed, and the next send under the same Client Order ID finds the one order", async () => {
    const { broker, hooks, calls, desk } = await setup();
    const order = sell(8);
    await broker.previewOrder(MCP, order);
    hooks.after = async (tool) => tool === "place_equity_order" && lost();
    await expect(broker.placeOrder(MCP, order)).rejects.toThrow(/Whether the order was placed isn't known yet/);
    hooks.after = async () => {};
    expect(await broker.placeOrder(MCP, order)).toMatchObject({ id: "order-1", status: "open" });
    expect(calls("place_equity_order").map((a) => a.ref_id)).toEqual([order.clientOrderId, order.clientOrderId]);
    expect(desk.placedCount()).toBe(1);
  });

  it("stays unknown when Robinhood then turns down a repeat, or an order it may have had before a restart", async () => {
    const { broker, restarted, hooks, held } = await setup();
    const order = buy();
    await broker.previewOrder(MCP, order);
    hooks.after = async (tool) => tool === "place_equity_order" && lost();
    await expect(broker.placeOrder(MCP, order)).rejects.toThrow();
    hooks.after = async () => {};
    held.failing = (name) => (name === "place_equity_order" ? "Not enough buying power." : undefined);
    await expect(broker.placeOrder(MCP, order)).rejects.toThrow(/isn't known yet/);
    await expect(restarted().placeOrder(MCP, order)).rejects.toThrow(/isn't known yet/);
  });

  it("is sent once while a send of it is still under way", async () => {
    const { broker, hooks, calls } = await setup();
    const order = buy();
    let go;
    const gate = new Promise((resolve) => (go = resolve));
    hooks.before = async (tool) => tool === "place_equity_order" && gate;
    const both = Promise.all([broker.placeOrder(MCP, order), broker.placeOrder(MCP, order)]);
    go();
    const [first, second] = await both;
    expect(second).toEqual(first);
    expect(calls("place_equity_order")).toHaveLength(1);
  });

  it.each([
    ["a 401", {}, (fake) => fake.expireAccessTokens()],
    ["a lost MCP session", { keepsSessions: true }, (fake) => fake.endMcpSessions()],
  ])("goes again with the same ref_id after %s, and places one order", async (_what, options, breakIt) => {
    const { broker, hooks, fake, desk, sentRefIds } = await setup({}, {}, options);
    const order = buy();
    let once = true;
    hooks.before = async (tool) => {
      if (tool !== "place_equity_order" || !once) return;
      once = false;
      breakIt(fake);
    };
    expect(await broker.placeOrder(MCP, order)).toMatchObject({ status: "open" });
    expect(sentRefIds).toEqual([order.clientOrderId, order.clientOrderId]);
    expect(desk.placedCount()).toBe(1);
  });

  it("isn't sent again by the Plugin after a 429", async () => {
    const { broker, hooks, sentRefIds } = await setup();
    const order = buy();
    hooks.answer = (tool) => (tool === "place_equity_order" ? new Response("", { status: 429 }) : undefined);
    await expect(broker.placeOrder(MCP, order)).rejects.toThrow(/isn't known yet/);
    expect(sentRefIds).toEqual([order.clientOrderId]);
  });

  it("isn't sent once the checks before it have taken too long", async () => {
    const { broker, hooks, calls } = await setup();
    const order = buy();
    await broker.previewOrder(MCP, order);
    hooks.after = async (tool) => tool === "get_accounts" && later(SEND_BY_MS + 1);
    await expect(broker.placeOrder(MCP, order)).rejects.toThrow(/wasn't sent this time/);
    expect(calls("place_equity_order")).toEqual([]);
  });

  it("is a rejection when Robinhood plainly turned down an order never sent before, and unknown when its words leave doubt", async () => {
    const { broker, held } = await setup();
    const order = buy();
    await broker.previewOrder(MCP, order);
    held.failing = (name) => (name === "place_equity_order" ? `Not enough buying power in ${MCP}.` : undefined);
    expect(await broker.placeOrder(MCP, order)).toMatchObject({ id: order.clientOrderId, status: "rejected", rejectReason: "Robinhood answered: Not enough buying power in ••••0987." });
    for (const words of ["upstream request timed out", "502 Bad Gateway", "EOF", "Something went wrong"]) {
      const doubtful = buy();
      held.failing = () => undefined;
      await broker.previewOrder(MCP, doubtful);
      held.failing = (name) => (name === "place_equity_order" ? words : undefined);
      await expect(broker.placeOrder(MCP, doubtful)).rejects.toThrow(/isn't known yet/);
    }
  });
});

describe("an order that needs approval", () => {
  it("says so in the preview, and is waiting once sent, never placed", async () => {
    const { broker, desk } = await setup({ approvals: true });
    const order = buy();
    const preview = await broker.previewOrder(MCP, order);
    expect(preview.warnings).toEqual([]);
    expect(preview.notes).toEqual(["You'll have to approve this order in the Robinhood app before it is placed, because approvals are on for this account."]);
    const waiting = { id: "approval-1", status: "awaiting_approval", approval: { where: "the Robinhood app", url: "https://applink.robinhood.com/approvals/approval-1", expiresAt: "2026-12-21T15:10:00.000Z" } };
    expect(await broker.placeOrder(MCP, order)).toMatchObject({ ...waiting, clientOrderId: order.clientOrderId });
    expect(await broker.placeOrder(MCP, order)).toMatchObject(waiting);
    expect(await broker.orders(MCP)).toMatchObject([{ ...waiting, legs: [{ symbol: "AAPL", side: "BUY", quantity: 3 }], type: "limit", limitPrice: 150.1 }]);
    expect(desk.placedCount()).toBe(0);
  });

  it("becomes the order it was approved as, naming the approval, in the open orders, the fills and a repeated send", async () => {
    const { broker, desk, held } = await setup({ approvals: true });
    const order = buy();
    await broker.placeOrder(MCP, order);
    const raw = desk.settle(held, "approval-1", "APPROVED");
    expect(await broker.orders(MCP)).toMatchObject([{ id: "order-1", approvalId: "approval-1", status: "open" }]);
    Object.assign(raw, { executions: [stockExecution("fill", "3", "150", "2026-12-21T15:00:00Z")], cumulative_quantity: "3" });
    expect(await broker.fills(MCP, {})).toMatchObject([{ id: "fill", orderId: "order-1", approvalId: "approval-1" }]);
    expect(await broker.placeOrder(MCP, order)).toMatchObject({ id: "order-1", status: "open" });
    expect(desk.placedCount()).toBe(1);
  });

  it.each([
    ["DECLINED", "cancelled"],
    ["EXPIRED", "expired"],
  ])("isn't placed or listed once %s", async (state, status) => {
    const { broker, desk, held } = await setup({ approvals: true });
    const order = buy();
    await broker.placeOrder(MCP, order);
    desk.settle(held, "approval-1", state);
    expect(await broker.orders(MCP)).toEqual([]);
    expect(await broker.placeOrder(MCP, order)).toMatchObject({ id: "approval-1", status });
    expect(await broker.cancelOrder(MCP, "approval-1")).toMatchObject({ id: "approval-1", status });
    expect(desk.placedCount()).toBe(0);
  });

  it("is withdrawn by a cancel, and one approved meanwhile is cancelled as the order it became", async () => {
    const { broker, desk, held, hooks, calls } = await setup({ approvals: true });
    await broker.placeOrder(MCP, buy());
    expect(await broker.cancelOrder(MCP, "approval-1")).toMatchObject({ id: "approval-1", status: "cancelled" });
    expect(calls("decline_trade_approval")).toEqual([{ account_number: MCP, approval_id: "approval-1" }]);
    await broker.placeOrder(MCP, buy());
    hooks.before = async (tool) => {
      if (tool !== "decline_trade_approval") return;
      desk.settle(held, "approval-2", "APPROVED");
    };
    expect(await broker.cancelOrder(MCP, "approval-2")).toMatchObject({ id: "order-1", approvalId: "approval-2", status: "cancelled" });
  });
});

describe("cancelling", () => {
  it("answers cancelled only once Robinhood says so, and pending until then", async () => {
    const { broker, desk } = await setup();
    const quick = await broker.placeOrder(MCP, buy());
    expect(await broker.cancelOrder(MCP, quick.id)).toMatchObject({ id: quick.id, status: "cancelled" });
    desk.options.cancelTakes = 99;
    const slow = await broker.placeOrder(MCP, buy());
    expect(await broker.cancelOrder(MCP, slow.id)).toMatchObject({ id: slow.id, status: "pending" });
    expect(await broker.orders(MCP)).toMatchObject([{ id: slow.id, status: "pending" }]);
  });

  it("answers filled when a fill comes first, whether Robinhood turned the cancel down or took it", async () => {
    const { broker, held, hooks } = await setup();
    const first = await broker.placeOrder(MCP, buy());
    const second = await broker.placeOrder(MCP, buy());
    const fill = (id) => (held.stockOrders[MCP].find((o) => o.id === id).state = "filled");
    hooks.before = async (tool) => tool === "cancel_equity_order" && fill(first.id);
    expect(await broker.cancelOrder(MCP, first.id)).toMatchObject({ status: "filled" });
    hooks.before = async () => {};
    hooks.after = async (tool) => tool === "cancel_equity_order" && fill(second.id);
    expect(await broker.cancelOrder(MCP, second.id)).toMatchObject({ status: "filled" });
  });

  it("fails on an order that isn't there, and leaves a linked order to the Robinhood app", async () => {
    const leg = stockOrder("leg", { state: "confirmed", side: "sell" });
    const { broker, calls } = await setup({}, { unlistedStockOrders: { [MCP]: [leg] }, advancedOrders: { [MCP]: [advancedOrder("oco", [link("leg", leg), link("other", stockOrder("other", { state: "confirmed" }))], { state: "confirmed" })] } });
    await expect(broker.cancelOrder(MCP, "nope")).rejects.toThrow(/no such order/);
    await expect(broker.cancelOrder(MCP, "leg")).rejects.toThrow(/linked to another/);
    expect(calls("cancel_equity_order")).toEqual([]);
  });
});

describe("the open orders", () => {
  it("are every working stock order, whoever placed it: OCO legs, short sales, all-day and in a state never seen", async () => {
    const profit = stockOrder("profit", { state: "confirmed", side: "sell", price: "200" });
    const stop = stockOrder("stop", { state: "inactive", side: "sell", type: "market", trigger: "stop", price: null, stop_price: "90" });
    const { broker, log, calls } = await setup({}, {
      stockOrders: {
        [MARGIN]: [
          stockOrder("short", { state: "locating", side: "sell_short", quantity: "2" }),
          stockOrder("night", { state: "queued", market_hours: "all_day_hours", time_in_force: "gtc" }),
          stockOrder("odd", { state: "brand_new_state", type: "limit", trigger: "stop", stop_price: "99" }),
          stockOrder("dollars", { state: "queued", quantity: null, dollar_based_amount: { amount: "100.00", currency_code: "USD" }, type: "market", price: null }),
          stockOrder("done", { state: "filled" }),
          profit,
        ],
      },
      advancedOrders: { [MARGIN]: [advancedOrder("oco", [link("profit", profit), link("stop", stop)], { state: "confirmed" }), advancedOrder("old", [link("a", stockOrder("a", {})), link("b", stockOrder("b", { state: "cancelled" }))])] },
    });
    const orders = Object.fromEntries((await broker.orders(MARGIN)).map((o) => [o.id, o]));
    expect(Object.keys(orders).sort()).toEqual(["night", "odd", "profit", "short", "stop"]);
    expect(orders.short).toMatchObject({ status: "pending", legs: [{ side: "SELL", quantity: 2, positionEffect: "open" }] });
    expect(orders.night).toMatchObject({ timeInForce: "gtc", sessions: ["overnight", "early", "core", "late"] });
    expect(orders.odd).toMatchObject({ type: "stop_limit", status: "pending", stopPrice: 99 });
    expect(orders.stop).toMatchObject({ type: "stop", status: "pending", limitPrice: null, stopPrice: 90 });
    expect(log).toHaveBeenCalledWith(expect.stringContaining("dollars"));
    // Only the MCP account's orders can wait for approval.
    expect(calls("get_trade_approvals")).toEqual([]);
  });

  it("fail whole when one of their lists can't be read, and never log an account number", async () => {
    const { broker, held, log } = await setup();
    held.failing = (name) => (name === "get_trade_approvals" ? `no ${MCP}` : undefined);
    await expect(broker.orders(MCP)).rejects.toThrow("no ••••0987");
    expect(JSON.stringify(log.mock.calls)).not.toContain(MCP);
  });
});
