import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MarketDataSource } from "@crimsoncowlabs/el-dorado-plugin-api";
import { setMarketDataSourceOrder, setPluginEnabled, memorySettingsStore, setSettingsStore } from "../config.js";
import { createMarketDataSourceRegistry, optionChainFromSources } from "./marketDataSources.js";

// The order of Market Data Sources set on the Plugins page (ADR-0011, eodgooch/OpenTerminal#195): a stored Setting
// per data kind, read by the registry on every call, with the `plugins` config order (the order
// sources were registered in) as the default.

const quotes: MarketDataSource["quotes"] = async () => [];
const priceBars: MarketDataSource["priceBars"] = async () => [];
/** Every source has option chains (Plugin API 2.12.0, #189); these serve none. */
const optionChains: MarketDataSource["optionChains"] = async () => null;

let values: Map<string, string>;

beforeEach(() => {
  values = new Map();
  setSettingsStore(memorySettingsStore(values));
});

afterEach(() => setSettingsStore(null));

/** A registry with sources a, b and c registered in that (plugins config) order. */
function registry(sources: Record<string, MarketDataSource> = { a: { quotes, optionChains }, b: { quotes, priceBars, optionChains }, c: { quotes, priceBars, optionChains } }) {
  const r = createMarketDataSourceRegistry();
  for (const [pluginId, source] of Object.entries(sources)) {
    r.register({ pluginId, enabled: () => values.get(`plugin.${pluginId}.enabled`) !== "false", source });
  }
  return r;
}

const names = (sources: Array<{ name: string }>) => sources.map((s) => s.name);

describe("the order of Market Data Sources", () => {
  it("is the plugins config order when no order is stored", () => {
    const r = registry();
    expect(names(r.quoteSources())).toEqual(["plugin:a", "plugin:b", "plugin:c"]);
    expect(r.sources("quotes")).toEqual({
      order: "default",
      sources: [
        { pluginId: "a", enabled: true },
        { pluginId: "b", enabled: true },
        { pluginId: "c", enabled: true },
      ],
    });
  });

  it("follows a saved order on the next request, kind by kind", () => {
    const r = registry();
    setMarketDataSourceOrder("quotes", ["c", "a", "b"]);
    expect(names(r.quoteSources())).toEqual(["plugin:c", "plugin:a", "plugin:b"]);
    expect(names(r.priceBarSources())).toEqual(["plugin:b", "plugin:c"]);
    expect(r.sources("quotes").order).toBe("stored");
    expect(r.sources("priceBars").order).toBe("default");
  });

  it("keeps a switched-off source's place, and leaves it out of routing", () => {
    const r = registry();
    setMarketDataSourceOrder("quotes", ["c", "b", "a"]);
    setPluginEnabled("b", false);
    expect(names(r.quoteSources())).toEqual(["plugin:c", "plugin:a"]);
    expect(r.sources("quotes").sources).toEqual([
      { pluginId: "c", enabled: true },
      { pluginId: "b", enabled: false },
      { pluginId: "a", enabled: true },
    ]);
  });

  it("skips a Plugin that has since been removed, and puts a source it doesn't name after the named ones", () => {
    const r = registry({ a: { quotes, optionChains }, c: { quotes, optionChains }, d: { quotes, optionChains } });
    setMarketDataSourceOrder("quotes", ["c", "b", "a"]);
    expect(names(r.quoteSources())).toEqual(["plugin:c", "plugin:a", "plugin:d"]);
  });

  it("goes back to the plugins config order when the stored order is cleared", () => {
    const r = registry();
    setMarketDataSourceOrder("quotes", ["c", "b", "a"]);
    setMarketDataSourceOrder("quotes", null);
    expect(names(r.quoteSources())).toEqual(["plugin:a", "plugin:b", "plugin:c"]);
    expect(r.sources("quotes").order).toBe("default");
  });

  it("ignores a stored value that isn't a list of ids", () => {
    const r = registry();
    values.set("marketData.quotes.order", "not json");
    expect(names(r.quoteSources())).toEqual(["plugin:a", "plugin:b", "plugin:c"]);
    values.set("marketData.quotes.order", JSON.stringify({ c: 1 }));
    expect(names(r.quoteSources())).toEqual(["plugin:a", "plugin:b", "plugin:c"]);
  });
});

describe("an option chain cached under one order", () => {
  const chain = (strike: number) => async () => ({
    symbol: "X",
    expiration: "2030-01-18",
    expirationDates: ["2030-01-18"],
    underlyingPrice: 100,
    calls: [{ strike }],
    puts: [],
  });

  it("isn't served once the order changes, and the new first source is asked", async () => {
    const a = { name: "plugin:a", optionChains: vi.fn(chain(100)) };
    const b = { name: "plugin:b", optionChains: vi.fn(chain(105)) };
    const request = { symbol: "ORDERTEST1", expiry: "2030-01-18" };
    expect((await optionChainFromSources([a, b], request))?.calls[0].strike).toBe(100);
    expect((await optionChainFromSources([b, a], request))?.calls[0].strike).toBe(105);
    expect(b.optionChains).toHaveBeenCalledTimes(1);
  });

  it("is reused while the order stays the same, so a failing first source doesn't hold it up", async () => {
    const a = { name: "plugin:a", optionChains: vi.fn(async () => Promise.reject(new Error("down"))) };
    const b = { name: "plugin:b", optionChains: vi.fn(chain(105)) };
    const request = { symbol: "ORDERTEST2", expiry: "2030-01-18" };
    await optionChainFromSources([a, b], request);
    expect((await optionChainFromSources([a, b], request))?.calls[0].strike).toBe(105);
    expect(a.optionChains).toHaveBeenCalledTimes(1);
    expect(b.optionChains).toHaveBeenCalledTimes(1);
  });
});
