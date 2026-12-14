import { describe, expect, it } from "vitest";
import { buildMultiLegOrder, buildOrder } from "./orderTicket";
import { editFormFor, pendingOrderOrigin, type PendingOrderOrder } from "./pendingOrders";

// The Pending Orders widget's logic (eodgooch/OpenTerminal#202): a proposed order is edited in the order ticket's own
// fields, so it must come back out of them as the same order.

const equity: PendingOrderOrder = {
  legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "SELL", quantity: 5, optionType: null, strike: null, expiration: null, positionEffect: null }],
  type: "stop_limit",
  timeInForce: "gtc",
  limitPrice: 99,
  stopPrice: 100,
  priceEffect: null,
};

const option: PendingOrderOrder = {
  legs: [{ instrumentType: "OPTION", symbol: "SPY", side: "BUY", quantity: 2, optionType: "CALL", strike: 600, expiration: "2027-01-15", positionEffect: null }],
  type: "limit",
  timeInForce: "day",
  limitPrice: 3.5,
  stopPrice: null,
  priceEffect: null,
};

const spread: PendingOrderOrder = {
  legs: [
    { instrumentType: "OPTION", symbol: "SPY", side: "SELL", quantity: 1, optionType: "PUT", strike: 500, expiration: "2027-01-15", positionEffect: null },
    { instrumentType: "OPTION", symbol: "SPY", side: "BUY", quantity: 1, optionType: "PUT", strike: 495, expiration: "2027-01-15", positionEffect: null },
  ],
  type: "limit",
  timeInForce: "day",
  limitPrice: 1.2,
  stopPrice: null,
  priceEffect: "credit",
};

describe("editFormFor", () => {
  it("fills the single-leg ticket with an equity order, which builds back into it", () => {
    const edit = editFormFor(equity);
    expect(edit?.mode).toBe("single");
    if (edit?.mode !== "single") throw new Error("unreachable");
    expect(buildOrder(edit.form)).toEqual({
      order: { legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "SELL", quantity: 5 }], type: "stop_limit", timeInForce: "gtc", limitPrice: 99, stopPrice: 100 },
    });
  });

  it("fills the single-leg ticket with an option order", () => {
    const edit = editFormFor(option);
    if (edit?.mode !== "single") throw new Error("expected the single-leg ticket");
    expect(buildOrder(edit.form)).toMatchObject({ order: { legs: [{ optionType: "CALL", strike: 600, expiration: "2027-01-15", quantity: 2 }], limitPrice: 3.5 } });
  });

  it("fills the multi-leg ticket with a spread, which builds back into it", () => {
    const edit = editFormFor(spread);
    if (edit?.mode !== "multi") throw new Error("expected the multi-leg ticket");
    expect(buildMultiLegOrder(edit.form, 4)).toEqual({
      order: {
        legs: [
          { instrumentType: "OPTION", symbol: "SPY", side: "SELL", quantity: 1, optionType: "PUT", strike: 500, expiration: "2027-01-15" },
          { instrumentType: "OPTION", symbol: "SPY", side: "BUY", quantity: 1, optionType: "PUT", strike: 495, expiration: "2027-01-15" },
        ],
        type: "limit",
        timeInForce: "day",
        limitPrice: 1.2,
        stopPrice: null,
        priceEffect: "credit",
      },
    });
  });

  // Order sessions (eodgooch/OpenTerminal#220, ADR-0013): the ticket shows a proposed order's sessions and edits them.
  it("fills the ticket with an extended-hours order's sessions, which build back into it, or are edited", () => {
    const ext: PendingOrderOrder = { ...equity, type: "limit", stopPrice: null, sessions: ["overnight", "early", "core", "late"] };
    const edit = editFormFor(ext);
    if (edit?.mode !== "single") throw new Error("expected the single-leg ticket");
    expect(edit.form.sessions).toEqual(["overnight", "early", "core", "late"]);
    expect(buildOrder(edit.form)).toMatchObject({ order: { sessions: ["overnight", "early", "core", "late"] } });
    expect(buildOrder({ ...edit.form, sessions: ["early", "core", "late"] })).toMatchObject({ order: { sessions: ["early", "core", "late"] } });
    expect(buildOrder({ ...edit.form, sessions: ["core"] })).not.toHaveProperty("order.sessions");
  });

  it("fills a core order's sessions as core", () => {
    const edit = editFormFor(equity);
    if (edit?.mode !== "single") throw new Error("expected the single-leg ticket");
    expect(edit.form.sessions).toEqual(["core"]);
  });

  it("has no form for an order the ticket can't show, which is then confirmed as proposed", () => {
    expect(editFormFor({ ...spread, legs: [spread.legs[0], { ...spread.legs[1], symbol: "QQQ" }] })).toBeNull();
    expect(editFormFor({ ...equity, legs: [{ ...equity.legs[0], positionEffect: "close" }] })).toBeNull();
  });
});

describe("pendingOrderOrigin", () => {
  it("says the AI assistant proposed it, with its reason", () => {
    expect(pendingOrderOrigin({ id: 7, rationale: "take profits" })).toBe("Proposed by the AI assistant (Pending Order #7): take profits");
    expect(pendingOrderOrigin({ id: 7, rationale: null })).toBe("Proposed by the AI assistant (Pending Order #7)");
  });
});
