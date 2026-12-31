import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Broker } from "@crimsoncowlabs/el-dorado-plugin-api";
import { createPaperBroker } from "@crimsoncowlabs/el-dorado-plugin-paper-broker/paperBroker";
import type { LoadedPlugin } from "../plugins/loader.js";

// The AI assistant's propose_order tool (eodgooch/OpenTerminal#202): it creates a Pending Order for a Linked
// Portfolio it names, and can never send an order to a Broker itself. Same tmp-DB pattern as
// transactionTools.test.ts, with the paper broker in the server's one Broker registry.

let tmpDir: string;
let db: (typeof import("../db.js"))["db"];
let tools: typeof import("./orderTools.js");
let portfolioId: number;
const brokerCalls: string[] = [];

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-order-tools-test-"));
  process.env.DATA_DIR = tmpDir;
  ({ db } = await import("../db.js"));
  const { brokerRegistry } = await import("../plugins/brokers.js");
  const { linkAccount } = await import("../linkedPortfolios.js");
  tools = await import("./orderTools.js");
  const paper = createPaperBroker();
  // Records every order call the Broker gets.
  const watched: Broker = new Proxy(paper, {
    get: (target, key) => {
      const value = (target as unknown as Record<PropertyKey, unknown>)[key];
      if (typeof key === "string" && /order/i.test(key) && typeof value === "function") {
        return (...args: unknown[]) => {
          brokerCalls.push(key);
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      }
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  brokerRegistry.register({ pluginId: "paper-broker", enabled: () => true, broker: watched });
  const linked = await linkAccount(brokerRegistry, { userId: 1, brokerId: "paper-broker", accountId: "PAPER-IRA", name: "IRA" });
  if (!linked.ok) throw new Error(linked.error);
  portfolioId = linked.portfolio.id;
});

afterAll(() => {
  db.close();
  rmSync(tmpDir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
});

const spread = {
  legs: [
    { instrumentType: "OPTION", symbol: "SPY", side: "SELL", quantity: 1, optionType: "PUT", strike: 500, expiration: "2027-01-15" },
    { instrumentType: "OPTION", symbol: "SPY", side: "BUY", quantity: 1, optionType: "PUT", strike: 495, expiration: "2027-01-15" },
  ],
  type: "limit",
  timeInForce: "day",
  limitPrice: 1.2,
  priceEffect: "credit",
};

describe("propose_order", () => {
  it("is offered to the model with the Linked Portfolio or the Broker the User named", () => {
    expect(tools.PROPOSE_ORDER_TOOL.name).toBe("propose_order");
    expect(tools.PROPOSE_ORDER_TOOL.parameters.required).toEqual(["legs", "type", "timeInForce"]);
    expect(Object.keys(tools.PROPOSE_ORDER_TOOL.parameters.properties)).toEqual(expect.arrayContaining(["portfolio", "broker"]));
  });

  it("creates a Pending Order for the Linked Portfolio it names, and reaches no Broker", async () => {
    const result = await tools.runProposeOrderTool({ portfolio: "IRA", ...spread, rationale: "collect premium" }, { userId: 1 });
    expect(result).toMatchObject({ ok: true, pendingOrderId: expect.any(Number), environment: "sandbox", status: "pending" });
    expect(brokerCalls).toEqual([]);
    const row = db.prepare("SELECT portfolio_id, status FROM pending_orders").get();
    expect(row).toEqual({ portfolio_id: portfolioId, status: "pending" });
  });

  it("offers the Market Sessions an order may work in, and keeps them on the Pending Order (ADR-0013, eodgooch/OpenTerminal#219)", async () => {
    const sessions = tools.PROPOSE_ORDER_TOOL.parameters.properties.sessions;
    expect(sessions).toMatchObject({ type: "array", items: { type: "string", enum: ["overnight", "early", "core", "late"] } });
    const order = {
      legs: [{ instrumentType: "EQUITY", symbol: "SPY", side: "BUY", quantity: 1 }],
      type: "limit",
      timeInForce: "day",
      limitPrice: 600,
      sessions: ["late", "core", "early"],
    };
    const result = await tools.runProposeOrderTool({ portfolio: "IRA", ...order }, { userId: 1 });
    if (!result.ok) throw new Error(result.error);
    const row = db.prepare("SELECT request FROM pending_orders WHERE id = ?").get(result.pendingOrderId) as { request: string };
    expect(JSON.parse(row.request).sessions).toEqual(["early", "core", "late"]);
    expect(brokerCalls).toEqual([]);
    const market = await tools.runProposeOrderTool({ portfolio: "IRA", ...order, type: "market", limitPrice: undefined }, { userId: 1 });
    expect(market).toMatchObject({ ok: false, error: expect.stringContaining("single-leg EQUITY limit") });
  });

  it("takes the Linked Portfolio by id", async () => {
    expect(await tools.runProposeOrderTool({ portfolio: String(portfolioId), ...spread }, { userId: 1 })).toMatchObject({ ok: true });
  });

  it("refuses the manual Portfolio instead of falling back to the first one", async () => {
    const manual = db.prepare("SELECT id FROM portfolios WHERE name = 'Main'").get() as { id: number };
    const result = await tools.runProposeOrderTool({ portfolio: manual.id, ...spread }, { userId: 1 });
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/manual Portfolio/) });
  });

  it("refuses without a portfolio or broker, and returns refusals rather than throwing", async () => {
    expect(await tools.runProposeOrderTool({ ...spread }, { userId: 1 })).toMatchObject({ ok: false });
    expect(await tools.runProposeOrderTool({ portfolio: "IRA", legs: "nope" }, { userId: 1 })).toMatchObject({ ok: false });
  });
});

// #226: asked for a trade "on tastytrade" while looking at a manual Portfolio, the assistant names
// the Broker and the order goes to the User's own Linked Portfolio there that holds what it needs,
// or it is told to ask which, or it gets App Help's LINK ACCOUNT steps. The paper broker stands in.
describe("propose_order by the Broker the User named (#226)", () => {
  const coveredCall = {
    legs: [{ instrumentType: "OPTION", symbol: "AAPL", side: "SELL", quantity: 1, optionType: "CALL", strike: 240, expiration: "2027-01-08", positionEffect: "open" }],
    type: "limit",
    timeInForce: "day",
    limitPrice: 1.5,
  };
  const buy = { legs: [{ instrumentType: "EQUITY", symbol: "SPY", side: "BUY", quantity: 1 }], type: "limit", timeInForce: "day", limitPrice: 600 };
  let marginId: number;
  let catalogue: typeof import("../settingsCatalogue.js");
  const setPositions = (id: number, positions: unknown[]) =>
    db.prepare("UPDATE portfolio_links SET positions = ? WHERE portfolio_id = ?").run(JSON.stringify(positions), id);
  const aapl = (quantity: number) => ({ symbol: "AAPL", instrumentType: "EQUITY", optionType: null, strike: null, expiration: null, quantity, avgCost: 185, realizedPnl: 0, multiplier: 1 });
  const vti = { symbol: "VTI", instrumentType: "EQUITY", optionType: null, strike: null, expiration: null, quantity: 40, avgCost: 250, realizedPnl: 0, multiplier: 1 };

  beforeAll(async () => {
    const { brokerRegistry } = await import("../plugins/brokers.js");
    const { linkAccount } = await import("../linkedPortfolios.js");
    const { definePluginSetting } = await import("../plugins/settings.js");
    catalogue = await import("../settingsCatalogue.js");
    const linked = await linkAccount(brokerRegistry, { userId: 1, brokerId: "paper-broker", accountId: "PAPER-MARGIN", name: "Margin" });
    if (!linked.ok) throw new Error(linked.error);
    marginId = linked.portfolio.id;
    // A second Broker the User has no Linked Portfolio at, as App Help sees both.
    brokerRegistry.register({ pluginId: "acme", enabled: () => true, broker: { ...createPaperBroker(), name: "Acme" } });
    const plugin = (id: string): LoadedPlugin => ({
      name: `@crimsoncowlabs/el-dorado-plugin-${id}`,
      id,
      description: "",
      enabledByDefault: true,
      trades: true,
      settings: [definePluginSetting({ key: "api_key", label: "API key", type: "secret", perUser: true })],
    });
    catalogue.setInstalledPlugins([plugin("paper-broker"), plugin("acme")]);
    // Another User's Linked Portfolio at the paper broker, holding the shares: never a choice.
    const now = new Date().toISOString();
    // App Help reads each User's role.
    db.prepare("INSERT INTO users (id, username, password_hash, role, created_at, password_changed_at) VALUES (1, 'ann', 'x', 'admin', ?, ?)").run(now, now);
    db.prepare("INSERT INTO users (id, username, password_hash, role, created_at, password_changed_at) VALUES (2, 'bea', 'x', 'user', ?, ?)").run(now, now);
    const theirs = db.prepare("INSERT INTO portfolios (name, user_id) VALUES ('Bea margin', 2)").run().lastInsertRowid;
    db.prepare("INSERT INTO portfolio_links (portfolio_id, broker_id, account_id, account_name, positions, user_id) VALUES (?, 'paper-broker', 'BEA-1', 'Bea', ?, 2)").run(
      theirs,
      JSON.stringify([aapl(500)])
    );
  });

  afterAll(() => catalogue.setInstalledPlugins([]));

  it("proposes a covered call to the one Linked Portfolio at that Broker holding the shares, whichever Portfolio the User is looking at", async () => {
    setPositions(portfolioId, [vti]);
    setPositions(marginId, [aapl(100)]);
    brokerCalls.length = 0;
    const result = await tools.runProposeOrderTool({ portfolio: "Main", broker: "paper-broker", ...coveredCall }, { userId: 1 });
    expect(result).toMatchObject({ ok: true, portfolio: "Margin", status: "pending", note: expect.stringContaining('Proposed to "Margin"') });
    if (!result.ok) throw new Error(result.error);
    const row = db.prepare("SELECT portfolio_id, status FROM pending_orders WHERE id = ?").get(result.pendingOrderId);
    expect(row).toEqual({ portfolio_id: marginId, status: "pending" });
    expect(brokerCalls).toEqual([]);
  });

  it("takes the Broker by its name too", async () => {
    expect(await tools.runProposeOrderTool({ broker: "paper broker", ...coveredCall }, { userId: 1 })).toMatchObject({ ok: true, portfolio: "Margin" });
  });

  it("asks which when more than one of the User's Linked Portfolios there holds the shares", async () => {
    setPositions(portfolioId, [vti, aapl(200)]);
    const result = await tools.runProposeOrderTool({ broker: "paper-broker", ...coveredCall }, { userId: 1 });
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining("Ask the User which one"), choices: [expect.stringContaining('"IRA"'), expect.stringContaining('"Margin"')] });
    setPositions(portfolioId, [vti]);
  });

  it("says what is missing when none of them holds the shares, and proposes it nowhere", async () => {
    setPositions(marginId, [aapl(50)]);
    const before = db.prepare("SELECT COUNT(*) AS n FROM pending_orders").get();
    const result = await tools.runProposeOrderTool({ broker: "paper-broker", ...coveredCall }, { userId: 1 });
    expect(result).toMatchObject({ ok: false, error: expect.stringContaining("100 shares of AAPL") });
    expect(db.prepare("SELECT COUNT(*) AS n FROM pending_orders").get()).toEqual(before);
    setPositions(marginId, [aapl(100)]);
  });

  it("asks which for an order that needs nothing held, when the User has more than one Linked Portfolio there", async () => {
    const result = await tools.runProposeOrderTool({ broker: "paper-broker", ...buy }, { userId: 1 });
    expect(result).toMatchObject({ ok: false, choices: [expect.stringContaining('"IRA"'), expect.stringContaining('"Margin"')] });
  });

  it("gives App Help's LINK ACCOUNT steps and link when the User has no Linked Portfolio at that Broker", async () => {
    const result = await tools.runProposeOrderTool({ portfolio: "Main", broker: "Acme", ...coveredCall }, { userId: 1 });
    expect(result).toMatchObject({
      ok: false,
      error: expect.stringContaining("no Linked Portfolio at Acme"),
      linkAccount: { id: "link-account", link: expect.any(String), steps: expect.arrayContaining([expect.stringContaining("**LINK ACCOUNT**")]) },
    });
    if (result.ok) throw new Error("proposed");
    expect(result.error).toMatch(/don't give steps for placing the trade by hand/);
  });

  it("refuses a Linked Portfolio at another Broker, a Broker that isn't installed, and a Portfolio that isn't there", async () => {
    expect(await tools.runProposeOrderTool({ portfolio: "Margin", broker: "acme", ...coveredCall }, { userId: 1 })).toMatchObject({ ok: false, error: expect.stringContaining("another Broker") });
    expect(await tools.runProposeOrderTool({ broker: "nowhere", ...coveredCall }, { userId: 1 })).toMatchObject({ ok: false, error: expect.stringContaining("paper-broker") });
    expect(await tools.runProposeOrderTool({ portfolio: "Mian", broker: "paper-broker", ...coveredCall }, { userId: 1 })).toMatchObject({ ok: false, error: expect.stringContaining("no Portfolio") });
  });
});

describe("missingHoldings", () => {
  const pos = (p: Record<string, unknown>) => ({ optionType: null, strike: null, expiration: null, avgCost: 1, realizedPnl: 0, multiplier: 1, ...p }) as never;
  const call = { instrumentType: "OPTION", symbol: "AAPL", optionType: "CALL", strike: 240, expiration: "2027-01-08" };

  it("needs 100 shares per call sold to open beyond the calls bought", () => {
    expect(tools.missingHoldings([], [{ ...call, side: "SELL", quantity: 2 }])).toEqual(["200 shares of AAPL"]);
    expect(tools.missingHoldings([pos({ symbol: "AAPL", instrumentType: "EQUITY", quantity: 200 })], [{ ...call, side: "SELL", quantity: 2 }])).toEqual([]);
    // Shares already covering a call sold don't cover another.
    const shortCall = pos({ ...call, strike: 230, quantity: -1, multiplier: 100 });
    expect(tools.missingHoldings([pos({ symbol: "AAPL", instrumentType: "EQUITY", quantity: 100 }), shortCall], [{ ...call, side: "SELL", quantity: 1 }])).toEqual(["100 shares of AAPL"]);
    // A call spread covers itself.
    expect(tools.missingHoldings([], [{ ...call, side: "SELL", quantity: 1 }, { ...call, strike: 250, side: "BUY", quantity: 1 }])).toEqual([]);
  });

  it("needs the shares a sell sells, but nothing for a buy or a put sold to open", () => {
    expect(tools.missingHoldings([], [{ instrumentType: "EQUITY", symbol: "MSFT", side: "SELL", quantity: 5 }])).toEqual(["5 shares of MSFT"]);
    expect(tools.missingHoldings([], [{ instrumentType: "EQUITY", symbol: "MSFT", side: "BUY", quantity: 5 }])).toEqual([]);
    expect(tools.missingHoldings([], [{ ...call, optionType: "PUT", side: "SELL", quantity: 1 }])).toEqual([]);
  });

  it("closing an option needs the contract held, not shares", () => {
    const held = pos({ ...call, quantity: 1, multiplier: 100 });
    expect(tools.missingHoldings([held], [{ ...call, side: "SELL", quantity: 1 }])).toEqual([]);
    expect(tools.missingHoldings([], [{ ...call, side: "BUY", quantity: 1, positionEffect: "close" }])).toEqual(["1 short AAPL 2027-01-08 240 CALL to close"]);
  });
});
