import { describe, expect, it } from "vitest";
import { buildOrder, canPlace, EMPTY_TICKET, environmentLabel, offeredChoices, orderablePortfolios, tradingSwitchOff, type TicketOrder } from "./orderTicket";

// The order ticket's form logic (#199).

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
});

describe("the ticket's other rules", () => {
  it("targets only Linked Portfolios", () => {
    const link = { brokerId: "paper-broker", accountId: "A", accountName: "A", environment: "sandbox" as const, linkedAt: "x", fillsFrom: null, fillsThrough: null, brokerAvailable: true };
    expect(orderablePortfolios([{ id: 1, name: "Main", link: null }, { id: 2, name: "Paper", link }]).map((p) => p.id)).toEqual([2]);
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
    });
  });
});
