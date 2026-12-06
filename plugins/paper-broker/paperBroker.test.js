import { describe, expect, it } from "vitest";
import { createPaperBroker } from "./paperBroker.js";
import registerPaperBroker from "./server.js";

const NOW = new Date("2026-06-01T15:00:00.000Z");
const broker = () => createPaperBroker({ now: () => NOW });

/** @param {Partial<import("@openterminal/plugin-api").BrokerOrderRequest>} overrides */
const order = (overrides = {}) => ({
  clientOrderId: "c-1",
  legs: [{ instrumentType: /** @type {const} */ ("EQUITY"), symbol: "AAPL", side: /** @type {const} */ ("BUY"), quantity: 10 }],
  type: /** @type {const} */ ("limit"),
  timeInForce: /** @type {const} */ ("day"),
  limitPrice: 200,
  ...overrides,
});

describe("the paper-broker server entry", () => {
  it("registers one Broker, the paper broker, and nothing else", async () => {
    /** @type {unknown[]} */
    const brokers = [];
    const api = /** @type {any} */ ({ pluginId: "paper-broker", registerBroker: (/** @type {unknown} */ b) => brokers.push(b) });
    await registerPaperBroker(api);
    expect(brokers).toHaveLength(1);
    expect(brokers[0]).toMatchObject({ name: "Paper broker", limits: { maxLegs: 4 } });
  });
});

describe("the paper broker", () => {
  it("declares what it carries: up to 4 Legs of equities and options, every order type, day or GTC", () => {
    expect(broker().limits).toEqual({
      maxLegs: 4,
      instrumentTypes: ["EQUITY", "OPTION"],
      orderTypes: ["market", "limit", "stop", "stop_limit"],
      timeInForce: ["day", "gtc"],
    });
  });

  it("has two seeded sandbox accounts behind one login", async () => {
    expect(await broker().accounts()).toEqual([
      { id: "PAPER-MARGIN", name: "Paper margin", environment: "sandbox" },
      { id: "PAPER-IRA", name: "Paper IRA", environment: "sandbox" },
    ]);
  });

  it("has seeded positions, an equity and both Legs of a put spread in the margin account", async () => {
    expect(await broker().positions("PAPER-MARGIN")).toEqual([
      { symbol: "AAPL", instrumentType: "EQUITY", optionType: null, strike: null, expiration: null, quantity: 100, averagePrice: 185.2, multiplier: 1 },
      { symbol: "MSFT", instrumentType: "EQUITY", optionType: null, strike: null, expiration: null, quantity: 20, averagePrice: 410, multiplier: 1 },
      { symbol: "SPY", instrumentType: "OPTION", optionType: "PUT", strike: 520, expiration: "2027-01-15", quantity: -2, averagePrice: 6.4, multiplier: 100 },
      { symbol: "SPY", instrumentType: "OPTION", optionType: "PUT", strike: 510, expiration: "2027-01-15", quantity: 2, averagePrice: 4.1, multiplier: 100 },
    ]);
    expect(await broker().positions("PAPER-IRA")).toEqual([
      { symbol: "VTI", instrumentType: "EQUITY", optionType: null, strike: null, expiration: null, quantity: 40, averagePrice: 250, multiplier: 1 },
    ]);
  });

  it("reports balances, valuing positions at their average price", async () => {
    // 100 * 185.2 + 20 * 410 - 2 * 6.4 * 100 + 2 * 4.1 * 100 = 26_260
    expect(await broker().balances("PAPER-MARGIN")).toEqual({ cash: 25_000, buyingPower: 50_000, netLiquidation: 51_260, currency: "USD" });
    expect(await broker().balances("PAPER-IRA")).toEqual({ cash: 10_000, buyingPower: 10_000, netLiquidation: 20_000, currency: "USD" });
  });

  it("reports the seeded opening fills, filtered by time", async () => {
    const b = broker();
    const fills = await b.fills("PAPER-MARGIN", {});
    expect(fills.map((f) => [f.symbol, f.side, f.quantity, f.price])).toEqual([
      ["AAPL", "BUY", 100, 185.2],
      ["MSFT", "BUY", 20, 410],
      ["SPY", "SELL", 2, 6.4],
      ["SPY", "BUY", 2, 4.1],
    ]);
    // The spread's two Legs were one order.
    expect(fills[2].orderId).toBe(fills[3].orderId);
    expect(await b.fills("PAPER-MARGIN", { since: "2026-03-01T00:00:00.000Z" })).toHaveLength(2);
    expect(await b.fills("PAPER-MARGIN", { until: "2026-03-01T00:00:00.000Z" })).toHaveLength(2);
  });

  it("refuses an account it doesn't have", async () => {
    await expect(broker().positions("NOPE")).rejects.toThrow(/no paper account "NOPE"/);
  });

  it("hands out copies, so a caller can't change its state", async () => {
    const b = broker();
    const [first] = await b.positions("PAPER-MARGIN");
    first.quantity = 0;
    expect((await b.positions("PAPER-MARGIN"))[0].quantity).toBe(100);
  });

  describe("orders", () => {
    it("previews a buy's buying-power effect and fees without placing it", async () => {
      const b = broker();
      expect(await b.previewOrder("PAPER-MARGIN", order())).toEqual({ buyingPowerEffect: -2000, fees: 0, warnings: [] });
      const optionOrder = order({
        legs: [{ instrumentType: "OPTION", symbol: "SPY", optionType: "CALL", strike: 600, expiration: "2027-01-15", side: "BUY", quantity: 3 }],
        limitPrice: 2,
      });
      expect(await b.previewOrder("PAPER-MARGIN", optionOrder)).toEqual({ buyingPowerEffect: -600, fees: 1.95, warnings: [] });
      expect(await b.orders("PAPER-MARGIN")).toEqual([]);
      expect((await b.balances("PAPER-MARGIN")).cash).toBe(25_000);
    });

    it("previews an order it can't carry with a warning", async () => {
      const preview = await broker().previewOrder("PAPER-MARGIN", order({ type: "limit", limitPrice: null }));
      expect(preview.warnings).toEqual(["a limit order needs a limit price"]);
    });

    it("fills a limit order at its limit price, moving cash and positions and recording the fill", async () => {
      const b = broker();
      const placed = await b.placeOrder("PAPER-MARGIN", order());
      expect(placed).toMatchObject({ clientOrderId: "c-1", status: "filled", submittedAt: NOW.toISOString() });
      expect((await b.balances("PAPER-MARGIN")).cash).toBe(23_000);
      expect((await b.positions("PAPER-MARGIN"))[0]).toMatchObject({ symbol: "AAPL", quantity: 110, averagePrice: (100 * 185.2 + 10 * 200) / 110 });
      const fills = await b.fills("PAPER-MARGIN", { since: NOW.toISOString() });
      expect(fills).toEqual([
        {
          id: expect.any(String),
          orderId: placed.id,
          symbol: "AAPL",
          instrumentType: "EQUITY",
          optionType: null,
          strike: null,
          expiration: null,
          side: "BUY",
          quantity: 10,
          price: 200,
          executedAt: NOW.toISOString(),
          fees: 0,
        },
      ]);
    });

    it("treats a repeated Client Order ID as the same order, never a second one", async () => {
      const b = broker();
      const first = await b.placeOrder("PAPER-MARGIN", order());
      const again = await b.placeOrder("PAPER-MARGIN", order());
      expect(again).toEqual(first);
      expect((await b.balances("PAPER-MARGIN")).cash).toBe(23_000);
    });

    it("fills a market order at the position's average price, and rejects one with no price to fill at", async () => {
      const b = broker();
      const sell = await b.placeOrder(
        "PAPER-MARGIN",
        order({ clientOrderId: "m-1", type: "market", limitPrice: null, legs: [{ instrumentType: "EQUITY", symbol: "MSFT", side: "SELL", quantity: 20 }] })
      );
      expect(sell.status).toBe("filled");
      expect((await b.positions("PAPER-MARGIN")).map((p) => p.symbol)).toEqual(["AAPL", "SPY", "SPY"]);
      expect((await b.balances("PAPER-MARGIN")).cash).toBe(25_000 + 8_200);

      const unknown = await b.placeOrder(
        "PAPER-MARGIN",
        order({ clientOrderId: "m-2", type: "market", limitPrice: null, legs: [{ instrumentType: "EQUITY", symbol: "ZZZZ", side: "BUY", quantity: 1 }] })
      );
      expect(unknown).toMatchObject({ status: "rejected", rejectReason: "the paper broker has no price for ZZZZ" });
    });

    it("rejects an order it can't carry, without filling it", async () => {
      const b = broker();
      const fiveLegs = order({ legs: Array.from({ length: 5 }, () => order().legs[0]) });
      expect(await b.placeOrder("PAPER-MARGIN", fiveLegs)).toMatchObject({ status: "rejected", rejectReason: "an order has 1 to 4 Legs" });
      expect((await b.balances("PAPER-MARGIN")).cash).toBe(25_000);
    });

    it("books a multi-leg order's net credit, with its fills sharing the order's id", async () => {
      const b = broker();
      const spread = order({
        clientOrderId: "s-1",
        legs: [
          { instrumentType: "OPTION", symbol: "QQQ", optionType: "PUT", strike: 400, expiration: "2027-01-15", side: "SELL", quantity: 1 },
          { instrumentType: "OPTION", symbol: "QQQ", optionType: "PUT", strike: 390, expiration: "2027-01-15", side: "BUY", quantity: 1 },
        ],
        limitPrice: 1.5,
        priceEffect: "credit",
      });
      const placed = await b.placeOrder("PAPER-MARGIN", spread);
      expect(placed.status).toBe("filled");
      // +150 credit, less 2 contracts' fees.
      expect((await b.balances("PAPER-MARGIN")).cash).toBe(25_000 + 150 - 1.3);
      const fills = await b.fills("PAPER-MARGIN", { since: NOW.toISOString() });
      expect(fills.map((f) => [f.strike, f.side, f.orderId])).toEqual([
        [400, "SELL", placed.id],
        [390, "BUY", placed.id],
      ]);
    });

    it("keeps a stop order working until it is replaced or cancelled", async () => {
      const b = broker();
      const stop = await b.placeOrder("PAPER-MARGIN", order({ clientOrderId: "st-1", type: "stop", limitPrice: null, stopPrice: 150, legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "SELL", quantity: 100 }] }));
      expect(stop.status).toBe("open");
      expect((await b.orders("PAPER-MARGIN")).map((o) => o.id)).toEqual([stop.id]);

      const replaced = await b.replaceOrder("PAPER-MARGIN", stop.id, order({ clientOrderId: "st-2", type: "stop", limitPrice: null, stopPrice: 160, legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "SELL", quantity: 50 }] }));
      expect(replaced).toMatchObject({ clientOrderId: "st-2", status: "open", stopPrice: 160 });
      expect((await b.orders("PAPER-MARGIN")).map((o) => o.id)).toEqual([replaced.id]);

      const cancelled = await b.cancelOrder("PAPER-MARGIN", replaced.id);
      expect(cancelled.status).toBe("cancelled");
      expect(await b.orders("PAPER-MARGIN")).toEqual([]);
      await expect(b.cancelOrder("PAPER-MARGIN", replaced.id)).rejects.toThrow(/isn't working/);
      await expect(b.cancelOrder("PAPER-MARGIN", "nope")).rejects.toThrow(/no order "nope"/);
    });

    it("treats a repeated replace with the same Client Order ID as the same replacement", async () => {
      const b = broker();
      const stopSell = (clientOrderId, stopPrice) =>
        order({ clientOrderId, type: "stop", limitPrice: null, stopPrice, legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "SELL", quantity: 100 }] });
      const stop = await b.placeOrder("PAPER-MARGIN", stopSell("st-1", 150));
      const first = await b.replaceOrder("PAPER-MARGIN", stop.id, stopSell("st-2", 160));
      const again = await b.replaceOrder("PAPER-MARGIN", stop.id, stopSell("st-2", 160));
      expect(again).toEqual(first);
      expect((await b.orders("PAPER-MARGIN")).map((o) => o.id)).toEqual([first.id]);
    });

    it("streams each new fill to the account's subscribers until they unsubscribe", async () => {
      const b = broker();
      /** @type {import("@openterminal/plugin-api").BrokerFill[]} */
      const margin = [];
      /** @type {import("@openterminal/plugin-api").BrokerFill[]} */
      const ira = [];
      const stop = b.subscribeFills?.("PAPER-MARGIN", (f) => margin.push(f));
      b.subscribeFills?.("PAPER-IRA", (f) => ira.push(f));
      const placed = await b.placeOrder("PAPER-MARGIN", order());
      expect(margin).toEqual(await b.fills("PAPER-MARGIN", { since: NOW.toISOString() }));
      expect(margin).toMatchObject([{ orderId: placed.id, symbol: "AAPL", side: "BUY", quantity: 10, price: 200 }]);
      expect(ira).toEqual([]);

      stop?.();
      await b.placeOrder("PAPER-MARGIN", order({ clientOrderId: "c-2" }));
      expect(margin).toHaveLength(1);
      expect(() => b.subscribeFills?.("NOPE", () => undefined)).toThrow(/no paper account "NOPE"/);
    });

    it("keeps each account's state apart", async () => {
      const b = broker();
      await b.placeOrder("PAPER-MARGIN", order());
      expect((await b.balances("PAPER-IRA")).cash).toBe(10_000);
    });
  });
});
