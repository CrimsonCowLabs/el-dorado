import { describe, expect, it } from "vitest";
import { brokerLines, goneOrders, NEUTRAL, orderLinePrice, orderLines, positionLine, type ChartPosition } from "./chartBrokerLines";
import { DOWN, UP } from "./chartTypes";
import type { OpenOrder } from "./openOrders";

// #214: a chart's lines for the User's working orders and open Position in its symbol, from every
// Linked Portfolio.

const PAPER = { id: 3, name: "Paper" };
const IRA = { id: 7, name: "IRA" };

function order(over: Partial<OpenOrder> & { side?: "BUY" | "SELL"; quantity?: number; symbol?: string } = {}): OpenOrder {
  const { side = "BUY", quantity = 10, symbol = "AAPL", ...rest } = over;
  return {
    id: "o1",
    clientOrderId: "c1",
    status: "open",
    legs: [{ instrumentType: "EQUITY", symbol, side, quantity }],
    type: "limit",
    timeInForce: "day",
    limitPrice: 120,
    stopPrice: null,
    submittedAt: "",
    placedBy: null,
    ...rest,
  };
}
const position = (over: Partial<ChartPosition> = {}): ChartPosition => ({ symbol: "AAPL", instrumentType: "EQUITY", quantity: 100, avgCost: 150, multiplier: 1, ...over });

describe("orderLinePrice", () => {
  it("draws a limit at its limit, a stop at its stop, a stop-limit at its stop, and a market order nowhere", () => {
    expect(orderLinePrice({ type: "limit", limitPrice: 120, stopPrice: null })).toBe(120);
    expect(orderLinePrice({ type: "stop", limitPrice: null, stopPrice: 110 })).toBe(110);
    expect(orderLinePrice({ type: "stop_limit", limitPrice: 109.5, stopPrice: 110 })).toBe(110);
    expect(orderLinePrice({ type: "market", limitPrice: null, stopPrice: null })).toBeNull();
    expect(orderLinePrice({ type: "limit", limitPrice: null, stopPrice: null })).toBeNull();
  });
});

describe("orderLines", () => {
  it("makes a line per working equity order in the symbol, keyed by its Portfolio and Broker order id, coloured by side", () => {
    const lines = orderLines("aapl", PAPER, [
      order(),
      order({ id: "o2", side: "SELL", quantity: 5, type: "stop_limit", stopPrice: 110, limitPrice: 109.5 }),
    ]);
    expect(lines).toEqual([
      { key: "order:3:o1", kind: "order", portfolioId: 3, orderId: "o1", side: "BUY", price: 120, color: UP, dashed: true, title: "BUY 10 LMT · Paper", pnl: null },
      { key: "order:3:o2", kind: "order", portfolioId: 3, orderId: "o2", side: "SELL", price: 110, color: DOWN, dashed: true, title: "SELL 5 STP LMT 109.50 · Paper", pnl: null },
    ]);
  });

  it("leaves out other symbols, market orders, options, multi-Leg orders and orders no longer working", () => {
    const option = order({ id: "opt" });
    option.legs = [{ instrumentType: "OPTION", symbol: "AAPL", optionType: "CALL", strike: 150, expiration: "2027-01-15", side: "BUY", quantity: 1 }];
    const twoLegs = order({ id: "two" });
    twoLegs.legs = [...twoLegs.legs, { instrumentType: "EQUITY", symbol: "AAPL", side: "SELL", quantity: 10 }];
    const lines = orderLines("AAPL", PAPER, [
      order({ id: "msft", symbol: "MSFT" }),
      order({ id: "mkt", type: "market", limitPrice: null }),
      option,
      twoLegs,
      order({ id: "filled", status: "filled" }),
      order({ id: "cancelled", status: "cancelled" }),
      order({ id: "part", status: "partially_filled" }),
    ]);
    expect(lines.map((l) => l.orderId)).toEqual(["part"]);
  });
});

describe("positionLine", () => {
  it("draws a long at its average price with its quantity and unrealized P&L at the chart's price", () => {
    expect(positionLine("AAPL", PAPER, [position()], 152.5)).toEqual({
      key: "position:3:AAPL",
      kind: "position",
      portfolioId: 3,
      orderId: null,
      side: "BUY",
      price: 150,
      color: UP,
      dashed: false,
      title: "LONG 100 · P&L +250.00 · Paper",
      pnl: 250,
    });
  });

  it("works out a short's P&L the other way, a loss with the minus sign", () => {
    const line = positionLine("AAPL", PAPER, [position({ quantity: -20, avgCost: 100 })], 105)!;
    expect(line.side).toBe("SELL");
    expect(line.pnl).toBe(-100);
    expect(line.color).toBe(DOWN);
    expect(line.title).toBe("SHORT 20 · P&L \u2212100.00 · Paper");
  });

  it("falls back to the Broker's mark, and reads no P&L without either", () => {
    expect(positionLine("AAPL", PAPER, [position({ markPrice: 140 })], null)!.pnl).toBe(-1000);
    const none = positionLine("AAPL", PAPER, [position()], null)!;
    expect(none.pnl).toBeNull();
    expect(none.color).toBe(NEUTRAL);
    expect(none.title).toBe("LONG 100 · P&L — · Paper");
  });

  it("draws no closed Position, option or other symbol", () => {
    expect(positionLine("AAPL", PAPER, [position({ quantity: 0 })], 150)).toBeNull();
    expect(positionLine("AAPL", PAPER, [position({ instrumentType: "OPTION" })], 150)).toBeNull();
    expect(positionLine("AAPL", PAPER, [position({ symbol: "MSFT" })], 150)).toBeNull();
  });
});

describe("brokerLines", () => {
  it("keeps each Linked Portfolio's lines apart, each labelled with its own name", () => {
    const lines = brokerLines(
      "AAPL",
      [
        { portfolio: PAPER, orders: [order()], positions: [position()] },
        { portfolio: IRA, orders: undefined, positions: [position({ quantity: 10, avgCost: 140 })] },
      ],
      150
    );
    expect(lines.map((l) => [l.key, l.title])).toEqual([
      ["position:3:AAPL", "LONG 100 · P&L +0.00 · Paper"],
      ["order:3:o1", "BUY 10 LMT · Paper"],
      ["position:7:AAPL", "LONG 10 · P&L +100.00 · IRA"],
    ]);
  });
});

describe("goneOrders", () => {
  it("names the orders that left the list since the last fetch", () => {
    expect(goneOrders([{ id: "a" }, { id: "b" }], [{ id: "b" }])).toEqual(["a"]);
    expect(goneOrders(undefined, [{ id: "b" }])).toEqual([]);
  });
});
