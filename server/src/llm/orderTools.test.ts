import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Broker } from "@crimsoncowlabs/el-dorado-plugin-api";
import { createPaperBroker } from "@crimsoncowlabs/el-dorado-plugin-paper-broker/paperBroker";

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
  it("is offered to the model with the Linked Portfolio as a required argument", () => {
    expect(tools.PROPOSE_ORDER_TOOL.name).toBe("propose_order");
    expect(tools.PROPOSE_ORDER_TOOL.parameters.required).toEqual(expect.arrayContaining(["portfolio", "legs", "type", "timeInForce"]));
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

  it("refuses without a portfolio, and returns refusals rather than throwing", async () => {
    expect(await tools.runProposeOrderTool({ ...spread }, { userId: 1 })).toMatchObject({ ok: false });
    expect(await tools.runProposeOrderTool({ portfolio: "IRA", legs: "nope" }, { userId: 1 })).toMatchObject({ ok: false });
  });
});
