import { describe, expect, it } from "vitest";
import {
  buildReplacement,
  cancelConfirmation,
  describeOpenOrder,
  placedByLabel,
  replaceFormFor,
  type OpenOrder,
} from "./openOrders";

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
  it("names who placed an order, or that it was placed outside OpenTerminal", () => {
    expect(placedByLabel({ kind: "user" })).toBe("You");
    expect(placedByLabel({ kind: "pending_order", pendingOrderId: 4 })).toBe("Pending Order #4");
    expect(placedByLabel({ kind: "plugin", pluginId: "auto" })).toBe("Plugin auto");
    expect(placedByLabel(null)).toBe("Outside OpenTerminal");
  });
});

describe("buildReplacement", () => {
  it("keeps the order's Legs and type, changing only what the form changes", () => {
    const form = { ...replaceFormFor(stop), stopPrice: "125", quantity: "8" };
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
    const result = buildReplacement(spread, { ...replaceFormFor(spread), limitPrice: "1.4" });
    expect(result).toEqual({ order: { legs: spread.legs, type: "limit", timeInForce: "day", limitPrice: 1.4, stopPrice: null, priceEffect: "credit" } });
  });

  it("says what's wrong with the form", () => {
    expect(buildReplacement(stop, { ...replaceFormFor(stop), stopPrice: "" })).toEqual({ error: "Enter a stop price." });
    expect(buildReplacement(stop, { ...replaceFormFor(stop), quantity: "0" })).toEqual({ error: "Enter a quantity more than 0." });
    expect(buildReplacement(spread, { ...replaceFormFor(spread), limitPrice: "x" })).toEqual({ error: "Enter a limit price." });
  });
});

describe("cancelConfirmation", () => {
  it("names the order and its Order Environment", () => {
    expect(cancelConfirmation(stop, "production")).toBe("Cancel order PAPER-7 (SELL 10 AAPL · Stop 120.00 · GTC) in PRODUCTION · real money?");
  });
});
