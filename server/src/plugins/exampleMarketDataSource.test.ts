import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { setPluginEnabled, memorySettingsStore, setSettingsStore } from "../config.js";
import { cacheDeletePrefix } from "../cache.js";
import { createAiToolRegistry } from "../llm/toolRegistry.js";
import * as nasdaqModule from "../providers/nasdaq.js";
import { allStats } from "../providers/registry.js";
import { getOptionChain, getQuotes } from "../routes/market.js";
import { priceHistory } from "../priceHistory.js";
import { loadServerPlugins } from "./loader.js";
import { marketDataSourceRegistry } from "./marketDataSources.js";
import { createBrokerRegistry } from "./brokers.js";
// The example plugin's made-up symbol, the only one its demo quote source serves.
import { DEMO_SYMBOL } from "../../../plugins/example/demoQuotes.js";
import { tempDataDir } from "./dataDir.testSupport.js";

// Plugin API 1.2.0 (ADR-0011, eodgooch/OpenTerminal#193), end to end with the real example plugin: loaded through
// the real loader into the server's Market Data Source registry, its demo source is the first
// choice for quotes, the built-in sources take over for what it doesn't serve, and while the
// plugin is switched off it is never asked.

// routes/market.ts reuses positions.ts's held-spread lookup, which queries the db; the
// quote path never calls it, so it's stubbed rather than opening a database here.
vi.mock("../positions.js", () => ({ heldCreditSpreadPairs: () => new Set<string>() }));

const values = new Map<string, string>();
const exampleStats = () => allStats().find((s) => s.name === "plugin:example") ?? { ok: 0, failed: 0 };

beforeAll(async () => {
  const { loaded } = await loadServerPlugins({
    plugins: [{ name: "@crimsoncowlabs/el-dorado-plugin-example", enabled: true }],
    readPackageJson: () => ({ eldorado: { id: "example", pluginApi: 2 }, exports: { "./server": "./server.js" } }),
    importServerEntry: (name) => import(`${name}/server`),
    toolRegistry: createAiToolRegistry(),
    marketDataSources: marketDataSourceRegistry,
    brokers: createBrokerRegistry(),
    dataDir: tempDataDir(),
    log: (line) => {
      throw new Error(line);
    },
  });
  expect(loaded.map((p) => p.id)).toEqual(["example"]);
});

let nasdaq: MockInstance<typeof nasdaqModule.quote>;
beforeEach(() => {
  setSettingsStore(memorySettingsStore(values));
  cacheDeletePrefix("quote:");
  // No real network: Nasdaq answers every symbol, and every other upstream fails.
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 503 }));
  nasdaq = vi
    .spyOn(nasdaqModule, "quote")
    .mockImplementation(async (symbol: string) => ({ symbol, price: 42, pe: 1, source: "nasdaq" }) as never);
});
afterEach(() => {
  setSettingsStore(null);
  values.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the example plugin's demo quote source", () => {
  it("is the first choice: its symbol is served by the plugin, and no built-in source is asked", async () => {
    const before = exampleStats().ok;
    const [q] = await getQuotes([DEMO_SYMBOL]);
    expect(q).toMatchObject({ symbol: DEMO_SYMBOL, source: "plugin:example", previousClose: 100, currency: "USD" });
    expect(nasdaq).not.toHaveBeenCalled();
    expect(exampleStats().ok).toBe(before + 1);
  });

  it("falls back to the built-in sources for every symbol it doesn't serve", async () => {
    const quotes = await getQuotes([DEMO_SYMBOL, "AAPL"]);
    expect(quotes.map((q) => [q.symbol, q.source])).toEqual([
      [DEMO_SYMBOL, "plugin:example"],
      ["AAPL", "nasdaq"],
    ]);
    expect(nasdaq.mock.calls.map((c) => c[0])).toEqual(["AAPL"]);
  });

  it("is never asked while the plugin is switched off, and is again once it's back on, with no restart", async () => {
    setPluginEnabled("example", false);
    const before = exampleStats();
    const [q] = await getQuotes([DEMO_SYMBOL]);
    expect(q).toMatchObject({ symbol: DEMO_SYMBOL, source: "nasdaq" });
    expect(exampleStats()).toMatchObject({ ok: before.ok, failed: before.failed });

    cacheDeletePrefix("quote:");
    setPluginEnabled("example", true);
    expect((await getQuotes([DEMO_SYMBOL]))[0].source).toBe("plugin:example");
  });

  it("stops serving its cached quotes, fresh or last-known, once the plugin is switched off", async () => {
    expect((await getQuotes([DEMO_SYMBOL]))[0].source).toBe("plugin:example");
    setPluginEnabled("example", false);
    // Every built-in source fails for the made-up symbol, as it would for real.
    nasdaq.mockRejectedValue(new Error("no such symbol"));
    expect(await getQuotes([DEMO_SYMBOL])).toEqual([]);
    cacheDeletePrefix("quote:");
    expect(await getQuotes([DEMO_SYMBOL])).toEqual([]);
  });
});

// eodgooch/OpenTerminal#194: the same demo source serves Price Bars and option chains (with greeks) for its symbol.
describe("the example plugin's demo Price Bars and option chains", () => {
  const candle = (time: number) => ({ time, open: 1, high: 1, low: 1, close: 1, volume: 1 });

  it("serves a chart of its symbol, and the built-in sources chart every other symbol", async () => {
    const nasdaqHistory = vi.spyOn(nasdaqModule, "history").mockResolvedValue([candle(1), candle(2)]);
    const before = exampleStats().ok;

    const demo = await priceHistory.getHistory(DEMO_SYMBOL, "6M");
    expect(demo.length).toBeGreaterThan(100);
    expect(exampleStats().ok).toBe(before + 1);
    expect(nasdaqHistory).not.toHaveBeenCalled();

    const real = await priceHistory.getHistory("EXREALBARS", "6M");
    expect(real.slice(0, 2)).toEqual([candle(1), candle(2)]);
    expect(nasdaqHistory).toHaveBeenCalledWith("EXREALBARS", "6M");
  });

  it("serves its symbol's option chain with greeks, and the built-in sources every other symbol's", async () => {
    const expiry = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10);
    const chainSet = vi.spyOn(nasdaqModule, "optionChainSet").mockImplementation(async (symbol: string) => ({
      symbol,
      underlyingPrice: 50,
      expirationDates: [expiry],
      defaultDate: expiry,
      chains: { [expiry]: { calls: [], puts: [] } },
    }));

    const demo = await getOptionChain(DEMO_SYMBOL);
    expect(demo).toMatchObject({ source: "plugin:example", delayed: false });
    expect(demo.calls.map((c) => c.strike)).toEqual([90, 95, 100, 105, 110]);
    expect(demo.calls[2]).toMatchObject({
      gamma: expect.any(Number),
      theta: expect.any(Number),
      vega: expect.any(Number),
      impliedVolatility: 0.3,
    });
    expect(chainSet).not.toHaveBeenCalled();

    expect(await getOptionChain("EXREALCHAIN")).toMatchObject({ symbol: "EXREALCHAIN", underlyingPrice: 50, source: "nasdaq", delayed: true });
    expect(chainSet).toHaveBeenCalledWith("EXREALCHAIN");
  });

  it("is never asked for bars or chains while the plugin is switched off", async () => {
    setPluginEnabled("example", false);
    vi.spyOn(nasdaqModule, "history").mockRejectedValue(new Error("no such symbol"));
    vi.spyOn(nasdaqModule, "optionChainSet").mockRejectedValue(new Error("no such symbol"));
    const before = exampleStats();
    await expect(priceHistory.getHistory(DEMO_SYMBOL, "1Y")).rejects.toThrow();
    await expect(getOptionChain(DEMO_SYMBOL, "2099-01-01")).rejects.toThrow();
    expect(exampleStats()).toMatchObject({ ok: before.ok, failed: before.failed });
  });
});
