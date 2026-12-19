import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FRESH_MS } from "./broker.js";
import { SEND_BY_MS } from "./orders.js";
import { chain, contract, leg as rawLeg, option, optionExecution, optionOrder, optionQuote } from "./testing/fakeAccounts.js";
import { brokerSignedIn, MARGIN, MCP } from "./testing/ordering.js";

// Orders for one option contract at Robinhood (#131), against the fake MCP server only. What they
// share with stock orders (the account check, one send at a time) is tested in orders.test.js too.

// Monday 2026-12-21, 10:00 ET: the market is open.
beforeEach(() => vi.useFakeTimers({ now: Date.parse("2026-12-21T15:00:00Z"), toFake: ["Date"] }));
afterEach(() => vi.useRealTimers());

const JAN = "2027-01-15";
const CALL = "call-600";
/** SPY's January 600 strike, beside its neighbours, two contracts to a page. */
const contracts = () => [
  contract("put-600", { type: "put" }),
  contract("call-599", { strike_price: "599.0000" }),
  contract("call-feb", { expiration_date: "2027-02-19" }),
  contract(CALL),
];
const setup = (desk = {}, over = {}, fakeOptions = {}) =>
  brokerSignedIn(desk, { contracts: contracts(), chains: [chain([JAN, "2027-02-19"])], optionMarks: { [CALL]: "2.50" }, ...over }, fakeOptions);
const long = (quantity, over) => ({ options: { [MCP]: [option(CALL, { quantity, ...over })] } });
const short = (quantity, over) => long(quantity, { type: "short", ...over });

let ids = 0;
const buy = (over = {}, leg = {}) => ({
  clientOrderId: `o-${++ids}`,
  legs: [{ instrumentType: "OPTION", symbol: "SPY", optionType: "CALL", strike: 600, expiration: JAN, side: "BUY", quantity: 2, positionEffect: "open", ...leg }],
  type: "limit",
  timeInForce: "day",
  limitPrice: 2.5,
  ...over,
});
const sell = (over = {}, leg = {}) => buy(over, { side: "SELL", positionEffect: null, ...leg });
const argsOf = (over = {}, leg = {}) => ({
  account_number: MCP,
  legs: [{ option_id: CALL, side: "buy", position_effect: "open", ratio_quantity: 1, ...leg }],
  type: "limit",
  quantity: "2",
  price: "2.50",
  time_in_force: "gfd",
  market_hours: "regular_hours",
  ...over,
});
const lost = () => {
  throw new TypeError("socket hang up");
};

describe("an option order's shape", () => {
  it.each([
    ["two Legs", buy({ legs: [buy().legs[0], buy({}, { strike: 599 }).legs[0]] }), /not spreads/],
    ["a stock Leg beside it", buy({ legs: [buy().legs[0], { instrumentType: "EQUITY", symbol: "SPY", side: "BUY", quantity: 100 }] }), /not spreads/],
    ["part of a contract", buy({}, { quantity: 1.5 }), /whole contracts/],
    ["a sell to open", sell({}, { positionEffect: "open" }), /doesn't sell options to open/],
    ["a market order good til cancelled", buy({ type: "market", limitPrice: null, timeInForce: "gtc" }), /only for the day/],
    ["a stop order good til cancelled", sell({ type: "stop", limitPrice: null, stopPrice: 1, timeInForce: "gtc" }), /only for the day/],
    ["a stop order to buy", buy({ type: "stop", limitPrice: null, stopPrice: 1 }), /only to sell/],
    ["extended hours", buy({ sessions: ["early", "core", "late"] }), /regular hours only/],
    ["a buy for a credit", buy({ priceEffect: "credit" }), /is a debit/],
    ["an index's symbol", buy({}, { symbol: "^SPX" }), /isn't a US stock/],
  ])("refuses %s, asking Robinhood for nothing", async (_what, order, message) => {
    const { broker, fake } = await setup();
    await expect(broker.previewOrder(MCP, order)).rejects.toThrow(message);
    await expect(broker.placeOrder(MCP, order)).rejects.toThrow(message);
    expect(fake.log.toolCalls).toEqual([]);
  });
});

describe("previewing and placing one contract", () => {
  it.each([
    ["a limit order", buy(), argsOf()],
    ["a limit order good til cancelled", buy({ timeInForce: "gtc" }), argsOf({ time_in_force: "gtc" })],
    ["a market order", buy({ type: "market", limitPrice: null }), argsOf({ type: "market", price: undefined })],
    ["a stop-limit order", buy({ type: "stop_limit", stopPrice: 2.9, limitPrice: 3.05 }), argsOf({ type: "stop_limit", price: "3.05", stop_price: "2.90" })],
    ["a buy that doesn't say it opens", buy({}, { positionEffect: null }), argsOf()],
  ])("places %s exactly as previewed, with the Client Order ID as its ref_id", async (_what, order, args) => {
    const { broker, calls } = await setup();
    await broker.previewOrder(MCP, order);
    const placed = await broker.placeOrder(MCP, order);
    const sent = JSON.parse(JSON.stringify(args));
    expect(calls("review_option_order")).toEqual([sent]);
    expect(calls("place_option_order")).toEqual([{ ...sent, ref_id: order.clientOrderId }]);
    expect(calls("place_equity_order")).toEqual([]);
    expect(placed).toMatchObject({ id: "order-1", clientOrderId: order.clientOrderId, status: "open", type: order.type, limitPrice: order.limitPrice });
    expect(placed.legs).toEqual([{ instrumentType: "OPTION", symbol: "SPY", optionType: "CALL", strike: 600, expiration: JAN, side: "BUY", quantity: 2, positionEffect: "open" }]);
  });

  it("shows the contract, the whole cost, the alerts, the fees and the collateral", async () => {
    const fee = { fee_rate: "0", fee: "0" };
    const fees = { occ_fee: fee, or_fee: fee, contract_fee: fee, exchange_fee: fee, cat_fee: fee, pro_trader_fee: fee, gold_fee_savings: { fee_saving_rate: "0", fee_total_savings: "0" }, sales_taxes: null, is_gold: false, total_fee: "0.08" };
    const collateral = { account_number: MCP, cash: { amount: "12.00", direction: "debit", infinite: false }, equities: null };
    const { broker } = await setup({ checks: { alertType: "EXPIRES_SOON", details: { when: "Friday", account: MCP } }, review: { fees, collateral } });
    expect(await broker.previewOrder(MCP, buy())).toEqual({
      buyingPowerEffect: null,
      fees: 0.08,
      warnings: ["Robinhood's alert EXPIRES_SOON (when: Friday; account: ••••0987)"],
      // $2.50 a share is $250 a contract.
      notes: [`This buys to open 2 SPY ${JAN} 600 CALL.`, "It costs at most $500.00 before fees, if it fills whole: 2 × $2.50 × 100.", "Robinhood would hold $12.00 of collateral."],
    });
  });

  it.each([
    ["another contract", { legs: [{ option_id: "call-599", side: "buy", position_effect: "open" }] }],
    ["the other side", { legs: [{ option_id: CALL, side: "sell", position_effect: "open" }] }],
    ["a close", { legs: [{ option_id: CALL, side: "buy", position_effect: "close" }] }],
    ["another price", { price: "250" }],
    ["another quantity", { quantity: "20" }],
    ["another contract's quote", { option_quotes: [optionQuote("call-599", "1")] }],
  ])("refuses a review of %s", async (_what, review) => {
    const { broker } = await setup({ review });
    await expect(broker.previewOrder(MCP, buy())).rejects.toThrow(/previewed a different order/);
  });

  it("never sends an order that differs from its preview, in its terms or in the contract they name", async () => {
    const { broker, held, calls } = await setup();
    const order = buy();
    await broker.previewOrder(MCP, order);
    expect(await broker.placeOrder(MCP, { ...order, limitPrice: 2.6 })).toMatchObject({ status: "rejected" });
    held.contracts.find((c) => c.id === CALL).id = "another-id";
    expect(await broker.placeOrder(MCP, order)).toMatchObject({ status: "rejected", rejectReason: expect.stringMatching(/isn't the order that was previewed/) });
    expect(calls("place_option_order")).toEqual([]);
  });

  it("says loudly when Robinhood answers a place with another contract", async () => {
    const { broker, held, hooks } = await setup();
    const order = buy();
    await broker.previewOrder(MCP, order);
    hooks.before = async (tool) => tool === "place_option_order" && void (held.contracts.find((c) => c.id === CALL).strike_price = "610.0000");
    await expect(broker.placeOrder(MCP, order)).rejects.toThrow(/different order from the one sent.*isn't known yet/);
  });
});

describe("an answer to a place with other terms", () => {
  it.each([
    ["a time in force", (args) => void (args.time_in_force = "gtc")],
    ["longer hours", (args) => void (args.market_hours = "regular_curb_overnight_hours")],
  ])("isn't taken for the order sent: %s", async (_what, change) => {
    for (const approvals of [false, true]) {
      const { broker } = await setup({ approvals, onPlace: change });
      const order = buy();
      await broker.previewOrder(MCP, order);
      await expect(broker.placeOrder(MCP, order)).rejects.toThrow(/different order from the one sent/);
    }
  });
});

describe("the account", () => {
  it.each([
    ["no level", { option_level: "" }],
    ["level 0", { option_level: "option_level_0" }],
    ["a lower level of the User's own", { user_option_level: "option_level_0" }],
  ])("needs options level 2: refuses %s", async (_what, level) => {
    const { broker, held, calls } = await setup();
    const order = buy();
    await broker.previewOrder(MCP, order);
    Object.assign(held.accounts[1], level);
    await expect(broker.previewOrder(MCP, buy())).rejects.toThrow(/isn't approved to trade options/);
    expect(await broker.placeOrder(MCP, order)).toMatchObject({ status: "rejected" });
    expect(calls("place_option_order")).toEqual([]);
  });

  it("is the MCP account only", async () => {
    const { broker, calls } = await setup();
    await expect(broker.previewOrder(MARGIN, buy())).rejects.toThrow(/Only your Robinhood MCP account/);
    expect(calls("review_option_order")).toEqual([]);
  });
});

describe("the contract", () => {
  const refuses = async (over, message, order = buy()) => {
    const { broker, calls } = await setup({}, over);
    await expect(broker.previewOrder(MCP, order)).rejects.toThrow(message);
    expect(calls("review_option_order")).toEqual([]);
  };
  const withCall = (over) => ({ contracts: [...contracts().slice(0, 3), contract(CALL, over)] });

  it("is found on a later page, and never the nearest", async () => {
    const { broker, held, calls } = await setup();
    // A filter Robinhood ignored would list them all.
    held.contracts.forEach((c) => Object.assign(c, { expiration_date: c.id === "call-feb" ? "2027-02-19" : JAN }));
    held.pageSize = 1;
    held.contracts.unshift(contract(CALL));
    await broker.previewOrder(MCP, buy());
    expect(calls("get_option_instruments").length).toBeGreaterThan(1);
    expect(calls("review_option_order")[0].legs[0].option_id).toBe(CALL);
    await expect(broker.previewOrder(MCP, buy({}, { strike: 600.5 }))).rejects.toThrow(/no contract/);
  });

  it("must be the only one", () => refuses({ contracts: [...contracts(), contract("twin")] }, /more than one contract/));
  it("must be tradable", () => refuses(withCall({ tradability: "untradable" }), /doesn't let .* be traded/));
  it("must deliver 100 shares", () => refuses(withCall({ trade_value_multiplier: "150" }), /isn't a standard contract/));
  it("can't be an adjusted chain's", () => refuses({ chains: [chain([JAN], { cash_component: "12.50" })] }, /no standard options/));
  it("can't be an index's", () => refuses({ chains: [chain([JAN], { underlying_instruments: null })] }, /no standard options/));
  it("can't have expired", () => refuses({}, /has expired/, buy({}, { expiration: "2026-12-18" })));
  it("must be open to new positions, for an open", () => refuses({ chains: [chain([JAN], { can_open_position: false })] }, /new positions/));

  it("can be opened on its last day until Robinhood may sell it out, and closed until trading ends", async () => {
    const today = { expiration_date: "2026-12-21", sellout_datetime: "2026-12-21T20:30:00Z" };
    const leg = { expiration: "2026-12-21" };
    const { broker } = await setup({}, { ...withCall(today), chains: [chain(["2026-12-21"])], ...long("2", { expiration_date: "2026-12-21" }) });
    expect((await broker.previewOrder(MCP, buy({}, leg))).notes).toContain("Robinhood may close a position in this contract itself from 15:30 ET today.");
    vi.setSystemTime(Date.parse("2026-12-21T20:45:00Z"));
    await expect(broker.previewOrder(MCP, buy({}, leg))).rejects.toThrow(/about to expire/);
    await broker.previewOrder(MCP, sell({}, leg));
    vi.setSystemTime(Date.parse("2026-12-21T21:20:00Z"));
    await expect(broker.previewOrder(MCP, sell({}, leg))).rejects.toThrow(/has expired/);
  });
});

describe("the price", () => {
  it.each([
    [2.99, "2.99"],
    [3, "3.00"],
    [3.05, "3.05"],
    [0.1 + 0.2, "0.30"],
  ])("goes as it was written when it is on the contract's tick: %d", async (limitPrice, price) => {
    const { broker, calls } = await setup();
    await broker.previewOrder(MCP, buy({ limitPrice }));
    expect(calls("review_option_order")[0].price).toBe(price);
  });

  it.each([
    [buy({ limitPrice: 3.01 }), /limit price goes in steps of \$0.05 from \$3.00, so \$3.01/],
    [buy({ limitPrice: 2.505 }), /steps of \$0.01 below \$3.00/],
    [buy({ type: "stop_limit", limitPrice: 2, stopPrice: 4.02 }), /stop price goes in steps/],
  ])("is refused, not rounded, when it isn't", async (order, message) => {
    const { broker, calls } = await setup();
    await expect(broker.previewOrder(MCP, order)).rejects.toThrow(message);
    expect(calls("review_option_order")).toEqual([]);
  });
});

describe("closing", () => {
  it("sells what is held, to close, whether or not the order says so", async () => {
    const { broker, calls } = await setup({}, long("2"));
    for (const positionEffect of [null, "close"]) {
      const { notes } = await broker.previewOrder(MCP, sell({}, { positionEffect }));
      expect(notes).toEqual([`This sells to close 2 SPY ${JAN} 600 CALL.`, "It brings in at least $500.00 before fees, if it fills whole: 2 × $2.50 × 100."]);
    }
    expect(calls("review_option_order").map((a) => a.legs[0])).toEqual([0, 1].map(() => argsOf({}, { side: "sell", position_effect: "close" }).legs[0]));
  });

  const closing = (over) => optionOrder("closing", [rawLeg("l", { option_id: CALL, side: "sell", position_effect: "close" })], { state: "confirmed", quantity: "2", processed_quantity: "1", pending_quantity: "1", ...over });
  it.each([
    ["none", {}],
    ["too few", long("1")],
    ["another contract", { options: { [MCP]: [option("call-599", { quantity: "5" })] } }],
    ["some in an open closing order", { ...long("2"), optionOrders: { [MCP]: [closing()] } }],
    ["some in one that names the contract by its terms", { ...long("2"), optionOrders: { [MCP]: [closing({ legs: [rawLeg("l", { option_id: undefined, side: "sell", position_effect: "close" })] })] } }],
    ["some pending a sale", long("2", { pending_sell_quantity: "1" })],
    ["some being exercised", long("2", { pending_exercise_quantity: "1" })],
    ["a short position", short("2")],
  ])("never sells 2 holding %s, whatever became of them after the preview", async (_what, over) => {
    const { broker, held, calls } = await setup({}, long("2"));
    const order = sell();
    await broker.previewOrder(MCP, order);
    Object.assign(held, { options: {}, ...over });
    await expect(broker.previewOrder(MCP, sell())).rejects.toThrow(/fewer than 2/);
    expect(await broker.placeOrder(MCP, order)).toMatchObject({ status: "rejected" });
    expect(calls("place_option_order")).toEqual([]);
  });

  it.each([
    ["holds a short option", { options: { [MCP]: [option(CALL, { quantity: "2" }), option("call-599", { type: "short" })] } }],
    ["has an order to sell one", { ...long("2"), optionOrders: { [MCP]: [optionOrder("write", [rawLeg("w", { option_id: "call-599", side: "sell" })], { state: "confirmed" })] } }],
  ])("doesn't sell what may cover a short when the account %s in that underlying", async (_what, over) => {
    const { broker } = await setup({}, over);
    await expect(broker.previewOrder(MCP, sell())).rejects.toThrow(/leave them uncovered/);
  });

  it("counts closes that wait for approval, as well as open ones", async () => {
    const { broker, desk } = await setup({ approvals: true }, long("3"));
    await broker.placeOrder(MCP, sell());
    await expect(broker.previewOrder(MCP, sell())).rejects.toThrow(/fewer than 2/);
    await broker.previewOrder(MCP, sell({}, { quantity: 1 }));
    expect(desk.placedCount()).toBe(0);
  });

  it("doesn't sell what may cover a short that waits for approval", async () => {
    const { broker, desk, calls } = await setup({ approvals: true }, long("2"));
    await broker.placeOrder(MCP, buy());
    const waiting = desk.approval("approval-1");
    const reviews = calls("review_option_order").length;
    waiting.proposed_order.option.legs.push({ side: "sell", position_effect: "open", ratio_quantity: 1, option_type: "call", expiration_date: JAN, strike_price: { amount: "610" } });
    await expect(broker.previewOrder(MCP, sell())).rejects.toThrow(/leave them uncovered/);
    waiting.proposed_order.option = null;
    await expect(broker.previewOrder(MCP, sell())).rejects.toThrow(/an order waiting for approval El Dorado can't read/);
    expect(calls("review_option_order")).toHaveLength(reviews);
  });

  it("doesn't sell when Robinhood's review says it leaves unlimited risk", async () => {
    const collateral = { account_number: MCP, cash: { amount: null, direction: "debit", infinite: true }, equities: null };
    const { broker } = await setup({ review: { collateral } }, long("2"));
    await expect(broker.previewOrder(MCP, sell())).rejects.toThrow(/unlimited risk/);
  });

  it("buys back a short position, and no more than it", async () => {
    const { broker, calls } = await setup({}, short("2"));
    await broker.previewOrder(MCP, buy({}, { positionEffect: null }));
    expect(calls("review_option_order")[0].legs[0]).toMatchObject({ side: "buy", position_effect: "close" });
    await expect(broker.previewOrder(MCP, buy({}, { positionEffect: null, quantity: 3 }))).rejects.toThrow(/fewer than 3/);
  });

  it("never turns a close into an open when the position goes between the preview and the send", async () => {
    const { broker, restarted, held, calls } = await setup({}, short("2"));
    const order = buy({}, { positionEffect: null });
    await broker.previewOrder(MCP, order);
    held.options = {};
    await expect(restarted().placeOrder(MCP, order)).rejects.toThrow(/restarted since this order's preview/);
    expect(await broker.placeOrder(MCP, order)).toMatchObject({ status: "rejected", rejectReason: expect.stringMatching(/fewer than 2/) });
    expect(calls("place_option_order")).toEqual([]);
  });

  it("sells with a stop only below the asking price", async () => {
    const { broker, held, calls } = await setup({}, long("2"));
    const stop = (stopPrice) => sell({ type: "stop", limitPrice: null, stopPrice });
    expect((await broker.previewOrder(MCP, stop(2.4))).warnings).toEqual([expect.stringMatching(/option's price or the stock's/)]);
    expect(calls("review_option_order")[0]).toEqual({ ...argsOf({ type: "stop_market", stop_price: "2.40" }, { side: "sell", position_effect: "close" }), price: undefined });
    await expect(broker.previewOrder(MCP, stop(2.5))).rejects.toThrow(/below the option's asking price, now \$2.50/);
    held.optionMarks[CALL] = "0";
    await expect(broker.previewOrder(MCP, stop(2.4))).rejects.toThrow(/no asking price/);
  });
});

describe("a place whose answer is lost", () => {
  it("is unknown, and goes again exactly as it went, finding the one order even though its position has gone", async () => {
    const { broker, hooks, held, calls, desk } = await setup({}, long("2"));
    const order = sell();
    await broker.previewOrder(MCP, order);
    hooks.after = async (tool) => tool === "place_option_order" && lost();
    await expect(broker.placeOrder(MCP, order)).rejects.toThrow(/isn't known yet/);
    hooks.after = async () => {};
    held.options = {};
    expect(await broker.placeOrder(MCP, order)).toMatchObject({ id: "order-1", status: "open" });
    const [first, second] = calls("place_option_order");
    expect(second).toEqual(first);
    expect(desk.placedCount()).toBe(1);
  });

  it("goes again under the same ref_id after a restart when the order names its effect", async () => {
    const { broker, restarted, hooks, desk, sentRefIds } = await setup();
    const order = buy();
    await broker.previewOrder(MCP, order);
    hooks.after = async (tool) => tool === "place_option_order" && lost();
    await expect(broker.placeOrder(MCP, order)).rejects.toThrow();
    hooks.after = async () => {};
    expect(await restarted().placeOrder(MCP, order)).toMatchObject({ id: "order-1" });
    expect(sentRefIds).toEqual([order.clientOrderId, order.clientOrderId]);
    expect(desk.placedCount()).toBe(1);
  });

  it.each([
    ["a 401", {}, (fake) => fake.expireAccessTokens()],
    ["a lost MCP session", { keepsSessions: true }, (fake) => fake.endMcpSessions()],
  ])("goes again with the same ref_id after %s, and places one order", async (_what, options, breakIt) => {
    const { broker, hooks, fake, desk, sentRefIds } = await setup({}, {}, options);
    const order = buy();
    let once = true;
    hooks.before = async (tool) => {
      if (tool !== "place_option_order" || !once) return;
      once = false;
      breakIt(fake);
    };
    expect(await broker.placeOrder(MCP, order)).toMatchObject({ status: "open" });
    expect(sentRefIds).toEqual([order.clientOrderId, order.clientOrderId]);
    expect(desk.placedCount()).toBe(1);
  });

  it("isn't sent again by the Plugin after a 429, nor twice at once", async () => {
    const { broker, hooks, sentRefIds } = await setup();
    const order = buy();
    hooks.answer = (tool) => (tool === "place_option_order" ? new Response("", { status: 429 }) : undefined);
    const both = await Promise.allSettled([broker.placeOrder(MCP, order), broker.placeOrder(MCP, order)]);
    expect(both.map((r) => r.status)).toEqual(["rejected", "rejected"]);
    expect(sentRefIds).toEqual([order.clientOrderId]);
  });

  it("isn't sent once the checks before it have taken too long", async () => {
    const { broker, hooks, calls } = await setup();
    const order = buy();
    await broker.previewOrder(MCP, order);
    hooks.after = async (tool) => tool === "get_option_instruments" && void vi.setSystemTime(Date.now() + SEND_BY_MS + 1);
    await expect(broker.placeOrder(MCP, order)).rejects.toThrow(/wasn't sent this time/);
    expect(calls("place_option_order")).toEqual([]);
  });
});

describe("an option order that needs approval", () => {
  it("waits, is listed with its contract, and becomes the order it was approved as", async () => {
    const { broker, desk, held, calls } = await setup({ approvals: true });
    const order = buy();
    expect((await broker.previewOrder(MCP, order)).notes[0]).toMatch(/approve this order in the Robinhood app/);
    const waiting = { id: "approval-1", status: "awaiting_approval", approval: { where: "the Robinhood app" } };
    expect(await broker.placeOrder(MCP, order)).toMatchObject({ ...waiting, clientOrderId: order.clientOrderId });
    expect(await broker.orders(MCP)).toMatchObject([{ ...waiting, limitPrice: 2.5, legs: [{ symbol: "SPY", optionType: "CALL", strike: 600, expiration: JAN, side: "BUY", quantity: 2, positionEffect: "open" }] }]);
    expect(calls("get_trade_approvals").map((a) => a.asset_class).sort()).toEqual(["ASSET_CLASS_EQUITY", "ASSET_CLASS_OPTION"]);
    expect(desk.placedCount()).toBe(0);
    const raw = desk.settle(held, "approval-1", "APPROVED");
    // The last list is given again for a few seconds.
    vi.setSystemTime(Date.now() + FRESH_MS);
    expect(await broker.orders(MCP)).toMatchObject([{ id: "order-1", approvalId: "approval-1", status: "open" }]);
    raw.legs[0].executions = [optionExecution("fill", "2", "2.50", "2026-12-21T15:00:00Z")];
    expect(await broker.fills(MCP, {})).toMatchObject([{ id: "fill", orderId: "order-1", approvalId: "approval-1", price: 2.5 }]);
    expect(await broker.placeOrder(MCP, order)).toMatchObject({ id: "order-1", status: "open" });
    expect(desk.placedCount()).toBe(1);
  });

  it("is the placed order at once when Robinhood approves it itself", async () => {
    const { broker, desk } = await setup({ approvals: "auto" });
    const order = buy();
    expect(await broker.placeOrder(MCP, order)).toMatchObject({ id: "order-1", clientOrderId: order.clientOrderId, approvalId: "approval-1", status: "open" });
    expect(await broker.placeOrder(MCP, order)).toMatchObject({ id: "order-1" });
    expect(desk.placedCount()).toBe(1);
  });

  it("is declined by a cancel, and cancelled with the option tool when it was approved first", async () => {
    const { broker, desk, held, hooks, calls } = await setup({ approvals: true });
    await broker.placeOrder(MCP, buy());
    expect(await broker.cancelOrder(MCP, "approval-1")).toMatchObject({ id: "approval-1", status: "cancelled" });
    await broker.placeOrder(MCP, buy());
    hooks.before = async (tool) => tool === "decline_trade_approval" && void desk.settle(held, "approval-2", "APPROVED");
    expect(await broker.cancelOrder(MCP, "approval-2")).toMatchObject({ id: "order-1", approvalId: "approval-2", status: "cancelled" });
    expect(calls("cancel_option_order")).toEqual([{ account_number: MCP, order_id: "order-1" }]);
    expect(calls("cancel_equity_order")).toEqual([]);
  });
});

describe("working option orders", () => {
  const spread = () =>
    optionOrder("spread", [rawLeg("a", { ratio_quantity: 1 }), rawLeg("b", { side: "sell", strike_price: "610.0000", ratio_quantity: 2 })], { state: "confirmed", quantity: "3", processed_quantity: "0", price: "1.20", direction: "credit", time_in_force: "gtc" });

  it("are listed whoever placed them, spreads whole, without one that can't be read breaking the list", async () => {
    const { broker, log } = await setup({}, { optionOrders: { [MARGIN]: [spread(), optionOrder("night", [rawLeg("c")], { state: "queued", market_hours: "regular_curb_overnight_hours" }), optionOrder("odd", null, { state: "confirmed" }), optionOrder("done", [rawLeg("d")])] } });
    const orders = Object.fromEntries((await broker.orders(MARGIN)).map((o) => [o.id, o]));
    expect(Object.keys(orders).sort()).toEqual(["night", "spread"]);
    expect(orders.spread).toMatchObject({ status: "open", type: "limit", limitPrice: 1.2, priceEffect: "credit", timeInForce: "gtc", legs: [{ strike: 600, side: "BUY", quantity: 3 }, { strike: 610, side: "SELL", quantity: 6 }] });
    expect(orders.night.sessions).toContain("overnight");
    expect(log).toHaveBeenCalledWith(expect.stringContaining("odd"));
  });

  it("are cancelled with cancel_option_order, a spread whole, and answered as they then stand", async () => {
    const { broker, held, hooks, calls } = await setup({}, { optionOrders: { [MCP]: [spread()] } });
    expect(await broker.cancelOrder(MCP, "spread")).toMatchObject({ id: "spread", status: "cancelled" });
    const placed = await broker.placeOrder(MCP, buy());
    hooks.before = async (tool) => tool === "cancel_option_order" && void (held.optionOrders[MCP].find((o) => o.id === placed.id).state = "filled");
    expect(await broker.cancelOrder(MCP, placed.id)).toMatchObject({ status: "filled" });
    expect(calls("cancel_option_order").map((a) => a.order_id)).toEqual(["spread", placed.id]);
    expect(calls("cancel_equity_order")).toEqual([]);
  });

  it("are cancelled though the stock orders can't be read, but only once found", async () => {
    const { broker, held, calls } = await setup({}, { optionOrders: { [MCP]: [spread()] } });
    held.failing = (name) => (name === "get_equity_orders" ? "try later" : undefined);
    await expect(broker.cancelOrder(MCP, "unknown")).rejects.toThrow(/try later/);
    expect(calls("cancel_option_order")).toEqual([]);
    expect(await broker.cancelOrder(MCP, "spread")).toMatchObject({ status: "cancelled" });
  });
});
