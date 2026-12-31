import { describe, expect, it } from "vitest";
import {
  unofferedType,
  addLeg,
  buildMultiLegOrder,
  buildOrder,
  acknowledgementOf,
  awaitsAcknowledgement,
  canPlace,
  EMPTY_LEG,
  EMPTY_MULTI_LEG_TICKET,
  EMPTY_TICKET,
  environmentLabel,
  maxLegsOf,
  multiLegOffered,
  offeredChoices,
  orderablePortfolios,
  refusedWarnings,
  removeLeg,
  sessionsLabel,
  sessionsOffered,
  sessionsWarning,
  tradingSwitchOff,
  viewOnlyNotice,
  withDeclaredSessions,
  withRefusedWarnings,
  type BrokerLimits,
  type MultiLegForm,
  type TicketOrder,
} from "./orderTicket";
import { ApiError } from "./api";
import { PAPER_BROKER_LIMITS } from "@crimsoncowlabs/el-dorado-plugin-paper-broker/paperBroker";

// The order ticket's form logic (eodgooch/OpenTerminal#199).

const form = (over: Partial<typeof EMPTY_TICKET> = {}) => ({ ...EMPTY_TICKET, symbol: "aapl", quantity: "10", limitPrice: "150", ...over });

describe("buildOrder", () => {
  it("makes a single-leg equity order from the fields", () => {
    expect(buildOrder(form())).toEqual({
      order: { legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "BUY", quantity: 10 }], type: "limit", timeInForce: "day", limitPrice: 150, stopPrice: null },
    });
  });

  it("makes a single-leg option order, with a stop and a limit for a stop-limit", () => {
    const built = buildOrder(form({ instrumentType: "OPTION", strike: "200", expiration: "2027-01-15", optionType: "PUT", type: "stop_limit", stopPrice: "2.5", side: "SELL", timeInForce: "gtc" }));
    expect(built).toEqual({
      order: {
        legs: [{ instrumentType: "OPTION", symbol: "AAPL", side: "SELL", quantity: 10, optionType: "PUT", strike: 200, expiration: "2027-01-15" }],
        type: "stop_limit",
        timeInForce: "gtc",
        limitPrice: 150,
        stopPrice: 2.5,
      },
    });
  });

  it("leaves out the prices a market order doesn't use", () => {
    expect(buildOrder(form({ type: "market" }))).toMatchObject({ order: { limitPrice: null, stopPrice: null } });
  });

  it("says what's missing", () => {
    expect(buildOrder(form({ symbol: " " }))).toEqual({ error: "Enter a symbol." });
    expect(buildOrder(form({ quantity: "0" }))).toEqual({ error: "Enter a quantity more than 0." });
    expect(buildOrder(form({ limitPrice: "" }))).toEqual({ error: "Enter a limit price." });
    expect(buildOrder(form({ type: "stop" }))).toEqual({ error: "Enter a stop price." });
    expect(buildOrder(form({ instrumentType: "OPTION", quantity: "1.5" }))).toEqual({ error: "Options trade in whole contracts." });
  });
});

describe("canPlace", () => {
  const order = (buildOrder(form()) as { order: TicketOrder }).order;
  const response = { clientOrderId: "c1", environment: "sandbox" as const, preview: { buyingPowerEffect: -1500, fees: 0, warnings: [] }, expiresAt: "2026-12-01T15:02:00.000Z" };
  const before = new Date("2026-12-01T15:01:00.000Z");

  it("is true only for the order last previewed, for the same portfolio, while its preview is fresh", () => {
    const previewed = { order, portfolioId: 1, response };
    expect(canPlace(order, previewed, 1, before)).toBe(true);
    expect(canPlace(order, null, 1, before)).toBe(false);
    expect(canPlace(order, previewed, 2, before)).toBe(false);
    expect(canPlace(order, previewed, 1, new Date("2026-12-01T15:02:00.000Z"))).toBe(false);
    const changed = (buildOrder(form({ quantity: "11" })) as { order: TicketOrder }).order;
    expect(canPlace(changed, previewed, 1, before)).toBe(false);
  });

  it("lets an order whose send failed be sent again after its preview went stale", () => {
    expect(canPlace(order, { order, portfolioId: 1, response, sent: true }, 1, new Date("2026-12-01T16:00:00.000Z"))).toBe(true);
  });

  it("is false for a preview with warnings until they are acknowledged (#26)", () => {
    const warned = { ...response, preview: { ...response.preview, warnings: ["not enough buying power"] } };
    expect(canPlace(order, { order, portfolioId: 1, response: warned }, 1, before)).toBe(false);
    expect(canPlace(order, { order, portfolioId: 1, response: warned, acknowledged: true }, 1, before)).toBe(true);
  });
});

describe("acknowledgementOf (#26)", () => {
  const response = { clientOrderId: "c1", environment: "sandbox" as const, preview: { buyingPowerEffect: null, fees: null, warnings: ["w1", "w2"] }, expiresAt: "" };
  const previewed = { order: {}, portfolioId: 1, response };

  it("sends the preview's warnings once the person has ticked that they read them, and nothing otherwise", () => {
    expect(acknowledgementOf({ ...previewed, acknowledged: true })).toEqual({ acknowledgedWarnings: ["w1", "w2"] });
    expect(acknowledgementOf(previewed)).toEqual({});
    expect(acknowledgementOf(null)).toEqual({});
    expect(acknowledgementOf({ ...previewed, response: { ...response, preview: { ...response.preview, warnings: [] } }, acknowledged: true })).toEqual({});
  });

  it("waits for the box only while there are warnings and it isn't ticked", () => {
    expect(awaitsAcknowledgement(previewed)).toBe(true);
    expect(awaitsAcknowledgement({ ...previewed, acknowledged: true })).toBe(false);
    expect(awaitsAcknowledgement({ ...previewed, response: { ...response, preview: { ...response.preview, warnings: [] } } })).toBe(false);
    expect(awaitsAcknowledgement(null)).toBe(false);
  });

  it("reads the warnings out of a preview_warnings refusal only", () => {
    expect(refusedWarnings(new ApiError("x", 409, { reason: "preview_warnings", warnings: ["w3"] }))).toEqual(["w3"]);
    expect(refusedWarnings(new ApiError("x", 409, { reason: "stale_preview" }))).toBeNull();
    expect(refusedWarnings(new Error("x"))).toBeNull();
  });

  it("takes the warnings a refusal names as the new ones, unticked", () => {
    const refreshed = withRefusedWarnings({ ...previewed, acknowledged: true }, ["w3"]);
    expect(refreshed).toMatchObject({ acknowledged: false, response: { preview: { warnings: ["w3"] } } });
  });
});

describe("the ticket's other rules", () => {
  it("targets only Linked Portfolios", () => {
    const link = { brokerId: "paper-broker", accountId: "A", accountName: "A", environment: "sandbox" as const, linkedAt: "x", fillsFrom: null, fillsThrough: null, brokerAvailable: true };
    const main = { id: 1, name: "Main", accountType: "taxable" as const, link: null, cashBalance: 0, cashUpdatedAt: null };
    const paper = { id: 2, name: "Paper", accountType: "taxable" as const, link, cashBalance: null, cashUpdatedAt: null };
    expect(orderablePortfolios([main, paper], []).map((p) => p.id)).toEqual([2]);
  });

  it("leaves out a Linked Portfolio whose Broker takes no orders, and says why there is none (#125)", () => {
    const portfolio = (id: number, brokerId: string | null) => ({
      id, name: `P${id}`, accountType: "taxable" as const, cashBalance: null, cashUpdatedAt: null,
      link: brokerId === null ? null : { brokerId, accountId: "A", accountName: "A", environment: "production" as const, linkedAt: "x", fillsFrom: null, fillsThrough: null, brokerAvailable: true },
    });
    const limits = (orderTypes: BrokerLimits["orderTypes"]): BrokerLimits => ({ maxLegs: 1, instrumentTypes: ["EQUITY"], orderTypes, timeInForce: ["day"] });
    const brokers = [{ id: "views", limits: limits([]) }, { id: "trades", limits: limits(["limit"]) }];
    expect(orderablePortfolios([portfolio(1, null), portfolio(2, "views"), portfolio(3, "trades")], brokers).map((p) => p.id)).toEqual([3]);
    expect(viewOnlyNotice([portfolio(1, null), portfolio(2, "views")], brokers)).toMatch(/view only/);
    expect(viewOnlyNotice([portfolio(1, null)], brokers)).toBeNull();
    expect(viewOnlyNotice([portfolio(2, "views"), portfolio(3, "trades")], brokers)).toBeNull();
  });

  it("names the Order Environment plainly", () => {
    expect(environmentLabel("sandbox")).toMatch(/SANDBOX/);
    expect(environmentLabel("production")).toMatch(/real money/);
  });

  it("reads the Trading Switch from the Settings", () => {
    const setting = (value: string) => [{ name: "TRADING_ENABLED", tier: "advanced" as const, source: "stored" as const, editable: true, secret: false as const, value }];
    expect(tradingSwitchOff(setting("false"))).toBe(true);
    expect(tradingSwitchOff(setting("true"))).toBe(false);
    expect(tradingSwitchOff(undefined)).toBe(false);
  });

  it("offers only what the Broker declared it can carry", () => {
    expect(offeredChoices({ maxLegs: 1, instrumentTypes: ["EQUITY"], orderTypes: ["market", "limit"], timeInForce: ["day"] })).toEqual({
      instrumentTypes: ["EQUITY"],
      orderTypes: ["market", "limit"],
      timeInForce: ["day"],
      sessions: [["core"]],
    });
  });
});

// Multi-leg orders (eodgooch/OpenTerminal#201): 2 to the Broker's maxLegs option Legs at one net debit or credit.
describe("the multi-leg ticket", () => {
  const leg = (side: "BUY" | "SELL", strike: string, optionType: "CALL" | "PUT" = "PUT") => ({ side, optionType, strike, expiration: "2027-01-15", quantity: "1" });
  const spread = (over: Partial<MultiLegForm> = {}): MultiLegForm => ({
    ...EMPTY_MULTI_LEG_TICKET,
    symbol: "qqq",
    legs: [leg("SELL", "400"), leg("BUY", "390")],
    limitPrice: "1.5",
    priceEffect: "credit",
    ...over,
  });
  const condorLegs = () => [leg("SELL", "400"), leg("BUY", "390"), leg("SELL", "450", "CALL"), leg("BUY", "460", "CALL")];
  const optionLeg = (side: "BUY" | "SELL", strike: number) => ({
    instrumentType: "OPTION",
    symbol: "QQQ",
    side,
    quantity: 1,
    optionType: "PUT",
    strike,
    expiration: "2027-01-15",
  });

  it("starts with two Legs", () => {
    expect(EMPTY_MULTI_LEG_TICKET.legs).toHaveLength(2);
  });

  it("makes one limit order of all the Legs at a net debit or credit", () => {
    expect(buildMultiLegOrder(spread(), 4)).toEqual({
      order: { legs: [optionLeg("SELL", 400), optionLeg("BUY", 390)], type: "limit", timeInForce: "day", limitPrice: 1.5, stopPrice: null, priceEffect: "credit" },
    });
    const condor = spread({ legs: condorLegs(), priceEffect: "debit", timeInForce: "gtc" });
    expect(buildMultiLegOrder(condor, 4)).toMatchObject({ order: { legs: { length: 4 }, priceEffect: "debit", timeInForce: "gtc" } });
  });

  it("adds Legs up to the Broker's maximum, and removes them down to two", () => {
    const three = addLeg(spread(), 3);
    expect(three.legs).toEqual([leg("SELL", "400"), leg("BUY", "390"), EMPTY_LEG]);
    expect(addLeg(three, 3)).toBe(three);
    expect(removeLeg(three, 0).legs).toEqual([leg("BUY", "390"), EMPTY_LEG]);
    const two = spread();
    expect(removeLeg(two, 1)).toBe(two);
  });

  it("refuses more Legs than the Broker takes", () => {
    expect(buildMultiLegOrder(spread({ legs: condorLegs() }), 2)).toEqual({ error: "This Broker takes at most 2 Legs in one order." });
  });

  it("says what's missing, naming the Leg", () => {
    expect(buildMultiLegOrder(spread({ symbol: " " }), 4)).toEqual({ error: "Enter a symbol." });
    expect(buildMultiLegOrder(spread({ legs: [leg("SELL", "400"), { ...leg("BUY", "390"), quantity: "1.5" }] }), 4)).toEqual({ error: "Leg 2: options trade in whole contracts." });
    expect(buildMultiLegOrder(spread({ legs: [leg("SELL", "400"), { ...leg("BUY", "390"), quantity: "" }] }), 4)).toEqual({ error: "Leg 2: enter a quantity more than 0." });
    expect(buildMultiLegOrder(spread({ legs: [leg("SELL", ""), leg("BUY", "390")] }), 4)).toEqual({ error: "Leg 1: enter the option's strike." });
    expect(buildMultiLegOrder(spread({ legs: [leg("SELL", "400"), { ...leg("BUY", "390"), expiration: "" }] }), 4)).toEqual({
      error: "Leg 2: enter the option's expiration (YYYY-MM-DD).",
    });
    expect(buildMultiLegOrder(spread({ legs: [leg("SELL", "400"), leg("BUY", "400")] }), 4)).toEqual({ error: "Legs 1 and 2 trade the same option." });
    expect(buildMultiLegOrder(spread({ limitPrice: "" }), 4)).toEqual({ error: "Enter the net limit price." });
  });

  it("is offered only when the Broker takes more than one option Leg at a limit price", () => {
    const limits = (over: Partial<BrokerLimits>): BrokerLimits => ({ maxLegs: 4, instrumentTypes: ["EQUITY", "OPTION"], orderTypes: ["market", "limit"], timeInForce: ["day"], ...over });
    expect(multiLegOffered(limits({}))).toBe(true);
    expect(multiLegOffered(undefined)).toBe(true);
    expect(multiLegOffered(limits({ maxLegs: 1 }))).toBe(false);
    expect(multiLegOffered(limits({ instrumentTypes: ["EQUITY"] }))).toBe(false);
    expect(multiLegOffered(limits({ orderTypes: ["market"] }))).toBe(false);
    expect(maxLegsOf(limits({ maxLegs: 3 }))).toBe(3);
    expect(maxLegsOf(undefined)).toBe(4);
  });
});

// Order sessions (eodgooch/OpenTerminal#220, ADR-0013), against the paper broker's own declared limits.
describe("order sessions", () => {
  const coreOnly: BrokerLimits = { maxLegs: 4, instrumentTypes: ["EQUITY", "OPTION"], orderTypes: ["market", "limit"], timeInForce: ["day"] };
  const paper = offeredChoices(PAPER_BROKER_LIMITS);
  const EXT = ["early", "core", "late"] as const;
  const ALL = ["overnight", "early", "core", "late"] as const;

  it("offers no session choice for a core-only Broker", () => {
    expect(sessionsOffered(offeredChoices(coreOnly), form())).toBe(false);
    expect(sessionsOffered(offeredChoices(undefined), form())).toBe(false);
  });

  it("offers the paper broker's declared sets, only for a single-leg equity limit order", () => {
    expect(paper.sessions).toEqual([["core"], EXT, ALL]);
    expect(sessionsOffered(paper, form())).toBe(true);
    expect(sessionsOffered(paper, form({ type: "market" }))).toBe(false);
    expect(sessionsOffered(paper, form({ type: "stop_limit" }))).toBe(false);
    expect(sessionsOffered(paper, form({ instrumentType: "OPTION" }))).toBe(false);
  });

  it("names each set", () => {
    expect(paper.sessions.map(sessionsLabel)).toEqual(["Core only", "Early + core + late", "Overnight + early + core + late"]);
  });

  it("puts a set beyond core on the order, and leaves core as no sessions at all", () => {
    expect(buildOrder(form({ sessions: [...EXT] }))).toEqual({
      order: {
        legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "BUY", quantity: 10 }],
        type: "limit",
        timeInForce: "day",
        limitPrice: 150,
        stopPrice: null,
        sessions: ["early", "core", "late"],
      },
    });
    expect(buildOrder(form({ sessions: ["core"] }))).not.toHaveProperty("order.sessions");
  });

  it("drops the sessions once the order is no longer an equity limit order", () => {
    expect(buildOrder(form({ sessions: [...EXT], type: "market" }))).not.toHaveProperty("order.sessions");
    expect(buildOrder(form({ sessions: [...EXT], instrumentType: "OPTION", strike: "200", expiration: "2027-01-15" }))).not.toHaveProperty("order.sessions");
  });

  it("goes back to core when the Broker didn't declare the chosen set", () => {
    const ext = form({ sessions: [...EXT] });
    expect(withDeclaredSessions(ext, paper)).toBe(ext);
    expect(withDeclaredSessions(ext, offeredChoices(coreOnly)).sessions).toEqual(["core"]);
  });

  it("matches a set the Broker declared in another order", () => {
    const ext = form({ sessions: [...EXT] });
    expect(withDeclaredSessions(ext, offeredChoices({ ...coreOnly, sessions: [["core"], ["late", "core", "early"]] }))).toBe(ext);
  });

  it("warns whenever the sessions go beyond core, and more for overnight", () => {
    expect(sessionsWarning(["core"])).toBeNull();
    expect(sessionsWarning([...EXT])).toBe("Outside core hours liquidity is thin, spreads are wider, and prices can move sharply on news.");
    expect(sessionsWarning([...ALL])).toBe(
      "Outside core hours liquidity is thin, spreads are wider, and prices can move sharply on news. " +
        "Overnight, an order may be routed to an alternative trading system (ATS) with no price protection, and a fill before midnight ET is dated the next trading day."
    );
  });
});

describe("unofferedType (#215)", () => {
  const choices = offeredChoices({ maxLegs: 1, instrumentTypes: ["EQUITY"], orderTypes: ["market", "limit"], timeInForce: ["day"] });
  it("is nothing for a type the Broker declared", () => {
    expect(unofferedType({ instrumentType: "EQUITY", type: "limit" }, choices)).toBeNull();
  });
  it("names an order type the Broker didn't declare", () => {
    expect(unofferedType({ instrumentType: "EQUITY", type: "stop" }, choices)).toEqual({ error: "This Broker takes no stop orders: pick another order type." });
  });
  it("names an instrument type the Broker didn't declare", () => {
    expect(unofferedType({ instrumentType: "OPTION", type: "limit" }, choices)).toEqual({ error: "This Broker takes no option orders." });
  });
  it("is nothing when the Broker declared nothing we know", () => {
    expect(unofferedType({ instrumentType: "EQUITY", type: "stop_limit" }, offeredChoices(undefined))).toBeNull();
  });
});
