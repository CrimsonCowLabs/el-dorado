import express from "express";
import type { AddressInfo, Server } from "node:net";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readInstalledPackageJson } from "@crimsoncowlabs/el-dorado-plugin-api/loader";
import { CRYPTO_TICKERS } from "../../../plugins/robinhood/marketDataCalls.js";
import { answersFrom, book, chain, contract, optionQuote, stockQuote } from "../../../plugins/robinhood/testing/fakeAccounts.js";
import { createFakeRobinhood } from "../../../plugins/robinhood/testing/fakeRobinhood.js";
import { cacheDeletePrefix } from "../cache.js";
import { memorySettingsStore, setSettingsStore } from "../config.js";
import { createAiToolRegistry } from "../llm/toolRegistry.js";
import { CRYPTO_SYMBOLS } from "../providers/binance.js";
import * as nasdaqModule from "../providers/nasdaq.js";
import { allStats } from "../providers/registry.js";
import { createBrokerRegistry } from "./brokers.js";
import { marketDataSourceRegistry } from "./marketDataSources.js";
import { tempDataDir } from "./dataDir.testSupport.js";

// Robinhood's quotes (#127), Price Bars (#128) and option chains (#129) through the core: the real loader, the first Admin's sign-in over the
// plugin's own routes, the Market data order, and /api/quotes as the widgets poll it. Robinhood is
// the plugin's fake MCP server. Its own tests (plugins/robinhood) cover the pacing, the bars and the chains.
vi.mock("../positions.js", () => ({ heldCreditSpreadPairs: () => new Set<string>() }));

const here = dirname(fileURLToPath(import.meta.url));
const realFetch = globalThis.fetch;
/** A month off, so the chain's expiration is never over. */
const EXPIRY = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
const held = book({
  stockQuotes: [stockQuote("AAPL", "200"), stockQuote("MSFT", "400")],
  trades: { AAPL: () => 200 },
  chains: [chain([EXPIRY], { symbol: "AAPL", underlying_instruments: [{ instrument: "", symbol: "AAPL" }] })],
  contracts: ["call", "put"].map((type) => contract(type, { type, chain_symbol: "AAPL", strike_price: "190.0000", expiration_date: EXPIRY })),
  optionQuotes: [
    optionQuote("call", "12.00", { delta: "0.7512", gamma: "0.0200", theta: "-0.0900", vega: "0.1800", implied_volatility: "0.2500", open_interest: 1200, volume: 34 }),
    optionQuote("put", "2.00"),
  ],
});
const fake = createFakeRobinhood({ now: () => new Date(), answers: answersFrom(held) });
const pluginNamed = (id: string) => `@crimsoncowlabs/el-dorado-plugin-${id}`;
let server: Server;

async function call(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const res = await realFetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
    method,
    headers: { "x-api-key": "test-api-key", "x-session-id": "ann", ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: res.headers.get("content-type")?.includes("json") ? JSON.parse(text) : text };
}
const ORDER = "/api/settings/plugins/market-data-sources";
const sourcesOf = async (symbols: string) =>
  Object.fromEntries(Object.entries<any>((await call("GET", `/api/quotes?keyed=1&symbols=${symbols}`)).body).map(([symbol, q]) => [symbol, q.source]));

beforeAll(async () => {
  process.env.API_KEY = "test-api-key";
  setSettingsStore(memorySettingsStore(new Map()));
  // No other network: a built-in source that isn't stubbed fails.
  vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) =>
    String(input).includes("robinhood.com") ? fake.fetch(input, init) : Promise.resolve(new Response(null, { status: 503 }))
  );
  vi.spyOn(nasdaqModule, "quote").mockImplementation(async (symbol: string) => ({ symbol, price: 42, pe: 1, source: "nasdaq" }) as never);
  // auth.ts reads API_KEY at import time.
  (await import("../auth.js")).setSessionUserLookup((id) => (id === "ann" ? { id: 1, role: "admin" } : null));
  const { loadServerPlugins } = await import("./loader.js");
  const { loaded, router } = await loadServerPlugins({
    plugins: [{ name: pluginNamed("example"), enabled: true }, { name: pluginNamed("robinhood"), enabled: true }],
    readPackageJson: (name) => readInstalledPackageJson(name, here),
    importServerEntry: (name) => import(`${name}/server`),
    toolRegistry: createAiToolRegistry(),
    marketDataSources: marketDataSourceRegistry,
    brokers: createBrokerRegistry(),
    dataDir: tempDataDir(),
    log: (line) => {
      throw new Error(line);
    },
  });
  const app = express();
  (await import("../routes/pluginSettings.js")).mountPluginSettingsRoutes(app, loaded);
  (await import("./mount.js")).mountPluginRoutes(app, router);
  app.use("/api", (await import("../routes/market.js")).marketRouter);
  server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
});
beforeEach(() => cacheDeletePrefix("quote:"));
afterAll(() => {
  server.close();
  setSettingsStore(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete process.env.API_KEY;
});

describe("Robinhood's quotes", () => {
  it("say in the feed status that the first Admin isn't signed in, while the built-in sources answer", async () => {
    expect(await sourcesOf("AAPL")).toEqual({ AAPL: "nasdaq" });
    expect(allStats().find((s) => s.name === "plugin:robinhood")).toMatchObject({ failed: 1, lastError: expect.stringMatching(/The first Admin isn't signed in to Robinhood/) });
  });

  it("reach the widgets wherever an Admin puts Robinhood in the Market data order, and leave the rest to the others", async () => {
    const back = await fake.allow((await call("POST", "/api/plugins/robinhood/sign-in", { origin: "http://localhost:3000" })).body.url);
    expect((await call("GET", `/api/plugins/robinhood/callback${back.search}`)).status).toBe(200);

    const { body } = await call("PUT", ORDER, { quotes: ["robinhood", "example"] });
    expect(body.kinds.find((k: { kind: string }) => k.kind === "quotes").sources.map((s: { id: string }) => s.id)).toEqual(["robinhood", "example"]);
    expect(body.kinds.find((k: { kind: string }) => k.kind === "optionChains").sources.map((s: { id: string }) => s.id)).toContain("robinhood");
    expect(await sourcesOf("AAPL,OTDEMO,NOPE")).toEqual({ AAPL: "plugin:robinhood", OTDEMO: "plugin:example", NOPE: "nasdaq" });

    await call("PUT", ORDER, { quotes: ["example", "robinhood"] });
    expect(await sourcesOf("MSFT,OTDEMO")).toEqual({ MSFT: "plugin:robinhood", OTDEMO: "plugin:example" });
  });

  it("come with Price Bars for the charts, which leave what Robinhood doesn't have to the others", async () => {
    await call("PUT", ORDER, { priceBars: ["robinhood", "example"] });
    const served = () => allStats().find((s) => s.name === "plugin:robinhood")!.ok;
    const before = served();
    const { status, body } = await call("GET", "/api/history/AAPL?range=5D");
    expect(status).toBe(200);
    expect(new Set(body.map((bar: { close: number }) => bar.close))).toEqual(new Set([200]));
    expect(served()).toBe(before + 1);
    expect((await call("GET", "/api/history/OTDEMO?range=5D")).body.length).toBeGreaterThan(0);
    expect(served()).toBe(before + 1);
  }, 15_000);

  it("come with option chains for their widget: Robinhood's greeks where it has them, missing ones as missing", async () => {
    await call("PUT", ORDER, { optionChains: ["robinhood", "example"] });
    const served = () => allStats().find((s) => s.name === "plugin:robinhood")!.ok;
    const before = served();
    const { status, body } = await call("GET", "/api/options/AAPL");
    expect(status).toBe(200);
    expect(served()).toBe(before + 1);
    expect(body).toMatchObject({ symbol: "AAPL", underlyingPrice: 200, expirationDates: [EXPIRY], selectedDate: EXPIRY });
    expect(body.calls).toEqual([
      { strike: 190, lastPrice: null, bid: 12, ask: 12, volume: 34, openInterest: 1200, inTheMoney: true, delta: 0.7512, gamma: 0.02, theta: -0.09, vega: 0.18, impliedVolatility: 0.25 },
    ]);
    // The core works out a delta that is missing from the price, as for the built-in sources.
    expect(body.puts).toEqual([
      { strike: 190, lastPrice: null, bid: 2, ask: 2, volume: 0, openInterest: 0, inTheMoney: false, delta: expect.any(Number), gamma: null, theta: null, vega: null, impliedVolatility: null },
    ]);
    expect(body.puts[0].delta).toBeLessThan(0);
    expect((await call("GET", "/api/options/OTDEMO")).body.calls.length).toBeGreaterThan(0);
  }, 15_000);

  it("stop, the cached ones included, once the plugin is switched off", async () => {
    expect(await sourcesOf("AAPL")).toEqual({ AAPL: "plugin:robinhood" });
    await call("PUT", "/api/settings/plugins", { robinhood: { enabled: false } });
    const before = fake.log.requests.length;
    expect(await sourcesOf("AAPL")).toEqual({ AAPL: "nasdaq" });
    expect(fake.log.requests).toHaveLength(before);
  });

  it("never take one of the app's coins for a stock", () => {
    expect(CRYPTO_TICKERS).toEqual(CRYPTO_SYMBOLS);
  });
});
