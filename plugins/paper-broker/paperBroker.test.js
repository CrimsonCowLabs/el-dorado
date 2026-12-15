import express from "express";
import { describe, expect, it } from "vitest";
import { createPaperBroker } from "./paperBroker.js";
import registerPaperBroker from "./server.js";

const NOW = new Date("2026-06-01T15:00:00.000Z");
const broker = () => createPaperBroker({ now: () => NOW });

/** @param {Partial<import("@crimsoncowlabs/el-dorado-plugin-api").BrokerOrderRequest>} overrides */
const order = (overrides = {}) => ({
  clientOrderId: "c-1",
  legs: [{ instrumentType: /** @type {const} */ ("EQUITY"), symbol: "AAPL", side: /** @type {const} */ ("BUY"), quantity: 10 }],
  type: /** @type {const} */ ("limit"),
  timeInForce: /** @type {const} */ ("day"),
  limitPrice: 200,
  ...overrides,
});

describe("the paper-broker server entry", () => {
  function fakeApi() {
    /** @type {unknown[]} */
    const brokers = [];
    /** @type {Array<() => Promise<unknown>>} */
    const checks = [];
    /** @type {any[]} */
    const routers = [];
    /** @type {unknown[]} */
    const reports = [];
    const api = /** @type {any} */ ({
      pluginId: "paper-broker",
      registerBroker: (/** @type {unknown} */ b) => brokers.push(b),
      registerConnectionCheck: (/** @type {() => Promise<unknown>} */ c) => checks.push(c),
      registerRouter: (/** @type {unknown} */ r) => routers.push(r),
      reportConnectionStatus: (/** @type {unknown} */ s) => reports.push(s),
    });
    return { api, brokers, checks, routers, reports };
  }

  it("registers one Broker, the paper broker, a connection check that always connects, and a router", async () => {
    const { api, brokers, checks, routers } = fakeApi();
    await registerPaperBroker(api);
    expect(brokers).toHaveLength(1);
    expect(brokers[0]).toMatchObject({ name: "Paper broker", limits: { maxLegs: 4 } });
    expect(checks).toHaveLength(1);
    expect(await checks[0]()).toMatchObject({ ok: true });
    expect(routers).toHaveLength(1);
  });

  it("passes whatever is POSTed to /connection on as its own connection report, so the flow can be tried (#33)", async () => {
    const { api, routers, reports } = fakeApi();
    await registerPaperBroker(api);
    const app = express();
    app.use(routers[0]);
    const server = app.listen(0);
    await new Promise((r) => server.once("listening", r));
    try {
      const post = (/** @type {unknown} */ body) =>
        fetch(`http://127.0.0.1:${/** @type {import("node:net").AddressInfo} */ (server.address()).port}/connection`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
      expect((await post({ ok: false, message: "Simulated lost connection." })).status).toBe(202);
      expect((await post({ ok: "maybe" })).status).toBe(202);
      expect(reports).toEqual([{ ok: false, message: "Simulated lost connection." }, { ok: "maybe" }]);
    } finally {
      server.close();
    }
  });

  it("gives each User their own simulated login, the first Admin's under the ids from before Users (#65)", async () => {
    const { api, brokers } = fakeApi();
    /** @type {number | undefined} */
    let acting = 1;
    api.actingUserId = () => acting;
    await registerPaperBroker(api);
    const paper = brokers[0];
    const ids = async () => (await paper.accounts()).map((/** @type {{ id: string }} */ a) => a.id);
    expect(await ids()).toEqual(["PAPER-MARGIN", "PAPER-IRA"]);
    acting = 2;
    expect(await ids()).toEqual(["U2-PAPER-MARGIN", "U2-PAPER-IRA"]);
    // One User's order isn't in another's account, and another's account can't be reached.
    await paper.placeOrder("U2-PAPER-MARGIN", {
      clientOrderId: "bea-1",
      type: "limit",
      timeInForce: "day",
      limitPrice: 100,
      legs: [{ symbol: "AAPL", instrumentType: "EQUITY", side: "BUY", quantity: 1 }],
    });
    await expect(paper.balances("PAPER-MARGIN")).rejects.toThrow(/no paper account/);
    acting = 1;
    await expect(paper.orders("U2-PAPER-MARGIN")).rejects.toThrow(/no paper account/);
    expect(await paper.orders("PAPER-MARGIN")).toEqual([]);
  });

  it("has one login on a core with no Users (before Plugin API 2.6.0)", async () => {
    const { api, brokers } = fakeApi();
    await registerPaperBroker(api);
    expect((await brokers[0].accounts()).map((/** @type {{ id: string }} */ a) => a.id)).toEqual(["PAPER-MARGIN", "PAPER-IRA"]);
  });
});

describe("the paper broker", () => {
  it("declares what it carries: up to 4 Legs of equities and options, every order type, day or GTC", () => {
    expect(broker().limits).toEqual({
      maxLegs: 4,
      instrumentTypes: ["EQUITY", "OPTION"],
      orderTypes: ["market", "limit", "stop", "stop_limit"],
      timeInForce: ["day", "gtc"],
      sessions: [["core"], ["early", "core", "late"], ["overnight", "early", "core", "late"]],
    });
  });

  it("has two seeded sandbox accounts behind one login, each with its Account Type (#54)", async () => {
    expect(await broker().accounts()).toEqual([
      { id: "PAPER-MARGIN", name: "Paper margin", environment: "sandbox", accountType: "taxable" },
      { id: "PAPER-IRA", name: "Paper IRA", environment: "sandbox", accountType: "traditional_ira" },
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

    it("warns, in its Order Preview, of an order that needs more buying power than the account has (#26)", async () => {
      const b = broker();
      // The margin account has $25,000 cash at 2x: $50,000 of buying power.
      const big = order({ legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "BUY", quantity: 1_000 }], limitPrice: 60 });
      expect(await b.previewOrder("PAPER-MARGIN", big)).toEqual({
        buyingPowerEffect: -60_000,
        fees: 0,
        warnings: ["this order needs $60000.00 of buying power, more than the account's $50000.00"],
      });
      const fits = order({ legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "BUY", quantity: 1_000 }], limitPrice: 50 });
      expect((await b.previewOrder("PAPER-MARGIN", fits)).warnings).toEqual([]);
      const stop = order({ legs: big.legs, type: "stop", stopPrice: 60, limitPrice: null });
      expect((await b.previewOrder("PAPER-MARGIN", stop)).warnings).toHaveLength(1);
      // Once the account is short of buying power, a sale, which frees some, still doesn't warn.
      await b.placeOrder("PAPER-MARGIN", big);
      const sell = order({ legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "SELL", quantity: 5 }] });
      expect((await b.previewOrder("PAPER-MARGIN", sell)).warnings).toEqual([]);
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
      /** @type {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerFill[]} */
      const margin = [];
      /** @type {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerFill[]} */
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

  // Order sessions (Plugin API 1.4.0, ADR-0013, eodgooch/OpenTerminal#219): a limit order fills at once only in one of
  // its sessions, from the market calendar's Market Session at the injected clock; otherwise it
  // rests open until an orders, positions or fills call made during one of them.
  describe("sessions", () => {
    // Tuesday, December 8, 2026, ET: Arca's overnight session runs from Monday 21:00.
    const AT = {
      overnight: new Date("2026-12-08T03:00:00.000Z"), // 22:00 ET Monday
      early: new Date("2026-12-08T10:00:00.000Z"), // 05:00 ET
      core: new Date("2026-12-08T15:00:00.000Z"), // 10:00 ET
      late: new Date("2026-12-08T22:00:00.000Z"), // 17:00 ET
      closed: new Date("2026-12-09T01:30:00.000Z"), // 20:30 ET
    };
    const EXT = /** @type {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerSession[]} */ (["early", "core", "late"]);
    const ALL = /** @type {import("@crimsoncowlabs/el-dorado-plugin-api").BrokerSession[]} */ (["overnight", "early", "core", "late"]);
    /** A broker whose clock the test moves. @param {Date} start */
    function clocked(start) {
      const clock = { now: start };
      return { clock, b: createPaperBroker({ now: () => clock.now }) };
    }

    it("declares all three session sets", () => {
      expect(broker().limits.sessions).toEqual([["core"], EXT, ALL]);
    });

    it.each(/** @type {const} */ (["overnight", "early", "core", "late"]))("fills an all-sessions limit order at once in %s", async (session) => {
      const { b } = clocked(AT[session]);
      const placed = await b.placeOrder("PAPER-MARGIN", order({ sessions: ALL }));
      expect(placed).toMatchObject({ status: "filled", sessions: ALL });
      expect(await b.fills("PAPER-MARGIN", { since: AT[session].toISOString() })).toMatchObject([{ price: 200, executedAt: AT[session].toISOString() }]);
    });

    it.each(
      /** @type {Array<[string, keyof typeof AT, import("@crimsoncowlabs/el-dorado-plugin-api").BrokerSession[] | undefined]>} */ ([
        ["core", "early", undefined],
        ["core", "late", undefined],
        ["core", "overnight", undefined],
        ["core", "closed", undefined],
        ["early+core+late", "overnight", EXT],
        ["early+core+late", "closed", EXT],
        ["all-sessions", "closed", ALL],
      ])
    )("rests a %s limit order placed in %s, open, with no fill", async (_name, session, sessions) => {
      const { b } = clocked(AT[session]);
      const placed = await b.placeOrder("PAPER-MARGIN", order(sessions ? { sessions } : {}));
      expect(placed.status).toBe("open");
      expect(await b.orders("PAPER-MARGIN")).toMatchObject([{ id: placed.id, status: "open" }]);
      expect(await b.fills("PAPER-MARGIN", { since: AT.overnight.toISOString() })).toEqual([]);
      expect((await b.balances("PAPER-MARGIN")).cash).toBe(25_000);
    });

    it.each(/** @type {const} */ (["orders", "positions", "fills"]))("fills a resting order on the first %s call made in one of its sessions", async (read) => {
      const { clock, b } = clocked(AT.overnight);
      const placed = await b.placeOrder("PAPER-MARGIN", order({ sessions: EXT }));
      clock.now = AT.closed;
      await b[read]("PAPER-MARGIN", {});
      expect((await b.balances("PAPER-MARGIN")).cash).toBe(25_000);
      clock.now = AT.early;
      await b[read]("PAPER-MARGIN", {});
      expect((await b.balances("PAPER-MARGIN")).cash).toBe(23_000);
      clock.now = AT.late;
      expect(await b.orders("PAPER-MARGIN")).toEqual([]);
      expect(await b.fills("PAPER-MARGIN", { since: AT.overnight.toISOString() })).toEqual([
        expect.objectContaining({ orderId: placed.id, price: 200, quantity: 10, executedAt: AT.early.toISOString() }),
      ]);
      expect((await b.positions("PAPER-MARGIN"))[0]).toMatchObject({ symbol: "AAPL", quantity: 110 });
    });

    it("streams a resting order's fill when it fills", async () => {
      const { clock, b } = clocked(AT.late);
      /** @type {unknown[]} */
      const streamed = [];
      b.subscribeFills?.("PAPER-MARGIN", (f) => streamed.push(f));
      await b.placeOrder("PAPER-MARGIN", order());
      expect(streamed).toEqual([]);
      clock.now = AT.core;
      await b.orders("PAPER-MARGIN");
      expect(streamed).toMatchObject([{ symbol: "AAPL", executedAt: AT.core.toISOString() }]);
    });

    it("can cancel a resting order, which then never fills", async () => {
      const { clock, b } = clocked(AT.closed);
      const placed = await b.placeOrder("PAPER-MARGIN", order());
      await b.cancelOrder("PAPER-MARGIN", placed.id);
      clock.now = AT.core;
      expect(await b.orders("PAPER-MARGIN")).toEqual([]);
      expect((await b.balances("PAPER-MARGIN")).cash).toBe(25_000);
    });

    it("fills a resting order whose session has begun before a cancel or replace can reach it", async () => {
      const { clock, b } = clocked(AT.closed);
      const first = await b.placeOrder("PAPER-MARGIN", order());
      const second = await b.placeOrder("PAPER-MARGIN", order({ clientOrderId: "c-2" }));
      clock.now = AT.core;
      await expect(b.cancelOrder("PAPER-MARGIN", first.id)).rejects.toThrow("isn't working (it is filled)");
      await expect(b.replaceOrder("PAPER-MARGIN", second.id, order({ clientOrderId: "c-3" }))).rejects.toThrow("isn't working (it is filled)");
      expect((await b.balances("PAPER-MARGIN")).cash).toBe(21_000);
    });

    it("refuses in its Order Preview, and rejects if sent, an order outside core for a symbol it trades only in core", async () => {
      const { b } = clocked(AT.overnight);
      const vti = order({ sessions: ALL, legs: [{ instrumentType: "EQUITY", symbol: "VTI", side: "BUY", quantity: 1 }] });
      await expect(b.previewOrder("PAPER-IRA", vti)).rejects.toThrow("the paper broker trades VTI only in core, not overnight+early+core+late");
      expect(await b.placeOrder("PAPER-IRA", vti)).toMatchObject({ status: "rejected", rejectReason: expect.stringContaining("VTI only in core") });
      // With no sessions, VTI is previewed as before.
      expect((await clocked(AT.core).b.previewOrder("PAPER-IRA", order({ legs: vti.legs }))).warnings).toEqual([]);
    });

    it("previews an eligible order outside core like any other", async () => {
      const preview = await clocked(AT.overnight).b.previewOrder("PAPER-MARGIN", order({ sessions: ALL }));
      expect(preview).toEqual({ buyingPowerEffect: -2_000, fees: 0, warnings: [] });
    });

    it("refuses a set it didn't declare, or anything but a single-leg equity limit order outside core", async () => {
      const b = broker();
      await expect(b.previewOrder("PAPER-MARGIN", order({ sessions: ["core", "late"] }))).rejects.toThrow("doesn't take orders in core+late");
      await expect(b.previewOrder("PAPER-MARGIN", order({ sessions: [] }))).rejects.toThrow("doesn't take orders in no session");
      await expect(b.previewOrder("PAPER-MARGIN", order({ sessions: ["core", "core"] }))).rejects.toThrow("doesn't take orders in core+core");
      await expect(b.previewOrder("PAPER-MARGIN", order({ sessions: EXT, type: "market", limitPrice: null }))).rejects.toThrow("single-leg equity limit");
    });
  });
});
