import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import type { AddressInfo, Server } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readInstalledPackageJson } from "@crimsoncowlabs/el-dorado-plugin-api/loader";
import { account, answersFrom, book, contract, option, portfolio, stock, stockQuote } from "../../../plugins/robinhood/testing/fakeAccounts.js";
import { createFakeRobinhood } from "../../../plugins/robinhood/testing/fakeRobinhood.js";

// The Robinhood Broker (#125) through the core: the real loader, a sign-in over the plugin's own
// routes, and an account linked and read as the Portfolio widget, the Accounts page and the Daily
// Valuation job read it. Robinhood is the plugin's fake MCP server, and no other market data
// answers, so every price is Robinhood's mark or the closes given here. Its own tests
// (plugins/robinhood/broker.test.js) cover the mapping.
const here = dirname(fileURLToPath(import.meta.url));
const NAME = "@crimsoncowlabs/el-dorado-plugin-robinhood";
const MARGIN = "5RH98765432";
const AGENTIC = "5RH12340987";
const realFetch = globalThis.fetch;

const held = book({
  accounts: [account({ account_number: MARGIN, is_default: true, brokerage_account_type: "ira_roth" }), account({ account_number: AGENTIC, agentic_allowed: true })],
  portfolios: {
    [MARGIN]: portfolio({ cash: "1000", total_value: "5700", crypto_value: "500", buying_power: { buying_power: "1000", unleveraged_buying_power: "1000", display_currency: "USD" } }),
    [AGENTIC]: portfolio({ cash: "25" }),
  },
  stocks: { [MARGIN]: [stock("AAPL", "20")] },
  options: { [MARGIN]: [option("opt", { quantity: "1", average_price: "250" })] },
  contracts: [contract("opt")],
  stockQuotes: [stockQuote("AAPL", "200")],
  optionMarks: { opt: "2" },
});
const fake = createFakeRobinhood({ now: () => new Date(), answers: answersFrom(held) });

let tmpDir: string;
let server: Server;
let db: (typeof import("../db.js"))["db"];
let valuations: typeof import("../dailyValuationLive.js");
let portfolioId: number;

async function call(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const res = await realFetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: res.headers.get("content-type")?.includes("json") ? JSON.parse(text) : text };
}

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-robinhood-broker-test-"));
  process.env.DATA_DIR = tmpDir;
  vi.stubGlobal("fetch", fake.fetch);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  ({ db } = await import("../db.js"));
  const config = await import("../config.js");
  config.setSettingsStore(config.memorySettingsStore(new Map()));
  const { brokerRegistry } = await import("./brokers.js");
  const { loadServerPlugins } = await import("./loader.js");
  const { router } = await loadServerPlugins({
    plugins: [{ name: NAME, enabled: true }],
    readPackageJson: (name) => readInstalledPackageJson(name, here),
    importServerEntry: (name) => import(`${name}/server`),
    toolRegistry: (await import("../llm/toolRegistry.js")).createAiToolRegistry(),
    marketDataSources: (await import("./marketDataSources.js")).createMarketDataSourceRegistry(),
    brokers: brokerRegistry,
    log: (line) => {
      throw new Error(line);
    },
  });
  const app = express();
  app.use((await import("../auth.js")).actAs());
  app.use("/api/plugins", router!);
  app.use(express.json());
  app.use("/api/portfolios", (await import("../routes/portfolio.js")).portfolioRouter);
  app.use("/api/portfolios", (await import("../routes/orders.js")).ordersRouter);
  app.use("/api/brokers", (await import("../routes/brokers.js")).brokersRouter);
  valuations = await import("../dailyValuationLive.js");
  server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const { body } = await call("POST", "/api/plugins/robinhood/sign-in", { origin: "http://localhost:3000" });
  const back = await fake.allow(body.url);
  expect((await call("GET", `/api/plugins/robinhood/callback${back.search}`)).status).toBe(200);
});

afterAll(() => {
  server.close();
  db.close();
  rmSync(tmpDir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
  vi.unstubAllGlobals();
});

describe("a Robinhood account as a Linked Portfolio", () => {
  it("lists the accounts and links one, in production, with its Account Type", async () => {
    expect((await call("GET", "/api/brokers/robinhood/accounts")).body).toEqual([
      { id: MARGIN, name: "Roth IRA (••••5432)", environment: "production", accountType: "roth_ira", accountTypeSource: "broker", linkedPortfolioId: null },
      { id: AGENTIC, name: "Individual (••••0987) · MCP account", environment: "production", accountType: "taxable", accountTypeSource: "broker", linkedPortfolioId: null },
    ]);
    const linked = await call("POST", "/api/portfolios/linked", { brokerId: "robinhood", accountId: MARGIN });
    expect(linked).toMatchObject({ status: 201, body: { name: "Robinhood Roth IRA (••••5432)", accountType: "roth_ira", link: { environment: "production" } } });
    portfolioId = linked.body.id;
    // Its fills weren't read (#126), so no history is claimed, and all of it is imported once they are.
    expect(linked.body.link).toMatchObject({ fillsFrom: null, fillsThrough: null });
  });

  it("shows its positions and balances", async () => {
    expect((await call("GET", `/api/portfolios/${portfolioId}/positions`)).body).toMatchObject([
      { symbol: "AAPL", instrumentType: "EQUITY", quantity: 20, avgCost: 100, markPrice: 200 },
      { symbol: "SPY", instrumentType: "OPTION", optionType: "CALL", strike: 600, expiration: "2027-01-15", quantity: 1, avgCost: 2.5, multiplier: 100, markPrice: 2 },
    ]);
    expect((await call("GET", `/api/portfolios/${portfolioId}/balances`)).body).toMatchObject({ cash: 1000, buyingPower: 1000, netLiquidation: 5700, reachable: true });
  });

  it("counts on the Accounts page as its positions plus its cash, without its crypto", async () => {
    const { body } = await call("GET", "/api/portfolios/values");
    expect(body.portfolios.find((p: { id: number }) => p.id === portfolioId)).toMatchObject({ positionsValue: 4200, cash: 1000, value: 5200 });
  });

  it("is valued by the Daily Valuation job after a sync", async () => {
    const { runDailyValuation } = await import("../dailyValuationJob.js");
    const deps = {
      ...valuations.liveDailyValuationDeps({ watchlistSymbols: () => [] } as never),
      refreshDailyCloses: async () => new Map([["AAPL", 210]]),
      optionQuotes: async () => () => null,
    };
    expect((await runDailyValuation("2026-12-21", deps)).valued).toContain(portfolioId);
    expect(db.prepare("SELECT value, cash FROM daily_valuations WHERE portfolio_id = ? AND date = ?").get(portfolioId, "2026-12-21")).toEqual({ value: 5400, cash: 1000 });
  });

  it("takes no orders: the Order Preview is refused before it reaches Robinhood", async () => {
    vi.stubEnv("TRADING_ENABLED", "true");
    const order = { legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "BUY", quantity: 1 }], type: "limit", timeInForce: "day", limitPrice: 1 };
    const answer = await call("POST", `/api/portfolios/${portfolioId}/orders/preview`, { order });
    vi.unstubAllEnvs();
    expect(answer).toMatchObject({ status: 400, body: { reason: "outside_limits", error: expect.stringMatching(/takes no orders through El Dorado/) } });
  });

  it("keeps the last sync once the User signs out", async () => {
    await call("POST", "/api/plugins/robinhood/sign-out", {});
    expect((await call("GET", `/api/portfolios/${portfolioId}/balances`)).body).toMatchObject({ cash: 1000, reachable: false });
    expect((await call("GET", `/api/portfolios/${portfolioId}/positions`)).body).toHaveLength(2);
  });
});
