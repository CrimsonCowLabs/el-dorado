import { describe, expect, it } from "vitest";
import { chartOrderChoices, chartOrderLabel, chartTicketForm, chartTradable } from "./chartOrders";
import { buildOrder, EMPTY_TICKET } from "./orderTicket";

// #215: the orders a right-click on a price offers, and the order ticket they open.

describe("chartOrderChoices", () => {
  it("offers a buy limit and a sell stop below the last price", () => {
    expect(chartOrderChoices(95, 100)).toEqual([
      { side: "BUY", type: "limit", price: 95 },
      { side: "SELL", type: "stop", price: 95 },
    ]);
  });

  it("offers a buy stop and a sell limit above the last price", () => {
    expect(chartOrderChoices(105, 100)).toEqual([
      { side: "BUY", type: "stop", price: 105 },
      { side: "SELL", type: "limit", price: 105 },
    ]);
  });

  it("offers only limits at the last price, where a stop would trigger at once", () => {
    expect(chartOrderChoices(100, 100)).toEqual([
      { side: "BUY", type: "limit", price: 100 },
      { side: "SELL", type: "limit", price: 100 },
    ]);
  });

  it("offers nothing without a last price to tell a limit from a stop", () => {
    expect(chartOrderChoices(100, null)).toEqual([]);
  });

  it("offers nothing at a price of 0 or less", () => {
    expect(chartOrderChoices(0, 100)).toEqual([]);
    expect(chartOrderChoices(-1, 100)).toEqual([]);
  });
});

describe("chartOrderLabel", () => {
  it("names the side, the type, the symbol and the price", () => {
    expect(chartOrderLabel({ side: "BUY", type: "limit", price: 95 }, "AAPL")).toBe("Buy AAPL limit at 95.00");
    expect(chartOrderLabel({ side: "SELL", type: "stop", price: 0.1234 }, "AAPL")).toBe("Sell AAPL stop at 0.1234");
  });
});

describe("chartTicketForm", () => {
  it("fills in an equity limit at the price, with no quantity, so the User enters one", () => {
    const form = chartTicketForm("aapl", { side: "BUY", type: "limit", price: 95 });
    expect(form).toEqual({ ...EMPTY_TICKET, symbol: "AAPL", side: "BUY", type: "limit", limitPrice: "95" });
    expect(buildOrder(form)).toEqual({ error: "Enter a quantity more than 0." });
  });

  it("fills in a stop at its stop price", () => {
    const form = chartTicketForm("AAPL", { side: "SELL", type: "stop", price: 90.5 });
    expect(form).toMatchObject({ instrumentType: "EQUITY", side: "SELL", type: "stop", stopPrice: "90.5", limitPrice: "" });
    expect(buildOrder({ ...form, quantity: "10" })).toEqual({
      order: { legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "SELL", quantity: 10 }], type: "stop", timeInForce: "day", limitPrice: null, stopPrice: 90.5 },
    });
  });
});

describe("chartTradable", () => {
  it("is an equity's symbol, not an index's", () => {
    expect(chartTradable("AAPL")).toBe(true);
    expect(chartTradable("BRK.B")).toBe(true);
    expect(chartTradable("^VIX")).toBe(false);
  });
});
