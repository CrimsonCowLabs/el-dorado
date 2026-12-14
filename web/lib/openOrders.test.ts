import { describe, expect, it } from "vitest";
import {
  buildReplacement,
  cancelConfirmation,
  declaredTimeInForce,
  describeOpenOrder,
  placedByLabel,
  replaceFormFor,
  type OpenOrder,
} from "./openOrders";
import { createPaperBroker } from "@crimsoncowlabs/el-dorado-plugin-paper-broker/paperBroker";

const stop: OpenOrder = {
  id: "PAPER-7",
  clientOrderId: "c-1",
  status: "open",
  legs: [{ instrumentType: "EQUITY", symbol: "AAPL", optionType: null, strike: null, expiration: null, side: "SELL", quantity: 10, positionEffect: null }],
  type: "stop",
  timeInForce: "gtc",
  limitPrice: null,
  stopPrice: 120,
  priceEffect: null,
  submittedAt: "2026-12-01T15:00:00.000Z",
  placedBy: { kind: "user" },
};

const spread: OpenOrder = {
  ...stop,
  id: "PAPER-8",
  type: "limit",
  timeInForce: "day",
  stopPrice: null,
  limitPrice: 1.25,
  priceEffect: "credit",
  legs: [
    { instrumentType: "OPTION", symbol: "SPY", optionType: "PUT", strike: 520, expiration: "2027-01-15", side: "SELL", quantity: 2 },
    { instrumentType: "OPTION", symbol: "SPY", optionType: "PUT", strike: 510, expiration: "2027-01-15", side: "BUY", quantity: 2 },
  ],
};

describe("describeOpenOrder", () => {
  it("reads like the order: legs, type, prices and time-in-force", () => {
    expect(describeOpenOrder(stop)).toBe("SELL 10 AAPL · Stop 120.00 · GTC");
    expect(describeOpenOrder(spread)).toBe("SELL 2 SPY 2027-01-15 520P / BUY 2 SPY 2027-01-15 510P · Limit 1.25 credit · Day");
  });
});

describe("placedByLabel", () => {
  it("names who placed an order, or that it was placed outside El Dorado", () => {
    expect(placedByLabel({ kind: "user" })).toBe("You");
    expect(placedByLabel({ kind: "pending_order", pendingOrderId: 4 })).toBe("Pending Order #4");
    expect(placedByLabel({ kind: "plugin", pluginId: "auto" })).toBe("Plugin auto");
    expect(placedByLabel(null)).toBe("Outside El Dorado");
  });
});

describe("buildReplacement", () => {
  it("keeps the order's Legs and type, changing only what the form changes", () => {
    const form = { ...replaceFormFor(stop, ["day", "gtc"]), stopPrice: "125", quantity: "8" };
    expect(buildReplacement(stop, form)).toEqual({
      order: {
        legs: [{ ...stop.legs[0], quantity: 8 }],
        type: "stop",
        timeInForce: "gtc",
        limitPrice: null,
        stopPrice: 125,
        priceEffect: null,
      },
    });
  });

  it("leaves a multi-leg order's quantities alone and changes its net price", () => {
    const result = buildReplacement(spread, { ...replaceFormFor(spread, ["day", "gtc"]), limitPrice: "1.4" });
    expect(result).toEqual({ order: { legs: spread.legs, type: "limit", timeInForce: "day", limitPrice: 1.4, stopPrice: null, priceEffect: "credit" } });
  });

  it("says what's wrong with the form", () => {
    expect(buildReplacement(stop, { ...replaceFormFor(stop, ["day", "gtc"]), stopPrice: "" })).toEqual({ error: "Enter a stop price." });
    expect(buildReplacement(stop, { ...replaceFormFor(stop, ["day", "gtc"]), quantity: "0" })).toEqual({ error: "Enter a quantity more than 0." });
    expect(buildReplacement(spread, { ...replaceFormFor(spread, ["day", "gtc"]), limitPrice: "x" })).toEqual({ error: "Enter a limit price." });
  });
});

// Order sessions (eodgooch/OpenTerminal#220, ADR-0013), on an order the paper broker is holding: placed at 21:00 ET, in
// `overnight`, to work in early, core and late, it rests until the early session.
describe("an order working beyond core", () => {
  async function restingOrder(): Promise<OpenOrder> {
    const broker = createPaperBroker({ now: () => new Date("2026-12-07T21:00:00-05:00") });
    await broker.placeOrder("PAPER-MARGIN", {
      clientOrderId: "c-ext",
      legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "BUY", quantity: 5 }],
      type: "limit",
      timeInForce: "gtc",
      limitPrice: 150,
      sessions: ["early", "core", "late"],
    });
    const [order] = await broker.orders("PAPER-MARGIN");
    return { ...order, placedBy: { kind: "user" } };
  }

  it("shows its sessions", async () => {
    expect(describeOpenOrder(await restingOrder())).toBe("BUY 5 AAPL · Limit 150.00 · GTC · Early + core + late");
  });

  it("keeps them on a REPLACE", async () => {
    const order = await restingOrder();
    expect(buildReplacement(order, { ...replaceFormFor(order, ["day", "gtc"]), limitPrice: "149" })).toEqual({
      order: { legs: order.legs, type: "limit", timeInForce: "gtc", limitPrice: 149, stopPrice: null, priceEffect: null, sessions: ["early", "core", "late"] },
    });
  });

  it("starts the replacement on a time-in-force the Broker declared", async () => {
    expect(replaceFormFor(await restingOrder(), ["day"]).timeInForce).toBe("day");
    expect(declaredTimeInForce("gtc", ["day"])).toBe("day");
    expect(declaredTimeInForce("gtc", ["day", "gtc"])).toBe("gtc");
  });
});

describe("cancelConfirmation", () => {
  it("names the order and its Order Environment", () => {
    expect(cancelConfirmation(stop, "production")).toBe("Cancel order PAPER-7 (SELL 10 AAPL · Stop 120.00 · GTC) in PRODUCTION · real money?");
  });
});
