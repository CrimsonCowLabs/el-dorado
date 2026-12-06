import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { setPluginEnabled, setSettingsStore } from "../config.js";
import { cacheDeletePrefix } from "../cache.js";
import { createAiToolRegistry } from "../llm/toolRegistry.js";
import * as nasdaqModule from "../providers/nasdaq.js";
import { allStats } from "../providers/registry.js";
import { getQuotes } from "../routes/market.js";
import { loadServerPlugins } from "./loader.js";
import { marketDataSourceRegistry } from "./marketDataSources.js";
// The example plugin's made-up symbol, the only one its demo quote source serves.
import { DEMO_SYMBOL } from "../../../plugins/example/demoQuotes.js";

// Plugin API 1.2.0 (ADR-0011, #193), end to end with the real example plugin: loaded through
// the real loader into the server's Market Data Source registry, its demo source is the first
// choice for quotes, the built-in sources take over for what it doesn't serve, and while the
// plugin is switched off it is never asked.

// routes/market.ts reuses routes/portfolio.ts's held-spread lookup, which queries the db; the
// quote path never calls it, so it's stubbed rather than opening a database here.
vi.mock("../routes/portfolio.js", () => ({ heldCreditSpreadPairs: () => new Set<string>() }));

const values = new Map<string, string>();
const exampleStats = () => allStats().find((s) => s.name === "plugin:example") ?? { ok: 0, failed: 0 };

beforeAll(async () => {
  const { loaded } = await loadServerPlugins({
    plugins: [{ name: "@openterminal/plugin-example", enabled: true }],
    readPackageJson: () => ({ openterminal: { id: "example", pluginApi: 1 }, exports: { "./server": "./server.js" } }),
    importServerEntry: (name) => import(`${name}/server`),
    toolRegistry: createAiToolRegistry(),
    marketDataSources: marketDataSourceRegistry,
    log: (line) => {
      throw new Error(line);
    },
  });
  expect(loaded.map((p) => p.id)).toEqual(["example"]);
});

let nasdaq: MockInstance<typeof nasdaqModule.quote>;
beforeEach(() => {
  setSettingsStore({ get: (n) => values.get(n), set: (n, v) => void values.set(n, v), delete: (n) => void values.delete(n) });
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
