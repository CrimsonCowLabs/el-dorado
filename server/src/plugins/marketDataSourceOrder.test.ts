import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MarketDataSource } from "@openterminal/plugin-api";
import { setMarketDataSourceOrder, setPluginEnabled, setSettingsStore } from "../config.js";
import { createMarketDataSourceRegistry } from "./marketDataSources.js";

// The order of Market Data Sources set in Settings › Plugins (ADR-0011, #195): a stored Setting
// per data kind, read by the registry on every call, with the `plugins` config order (the order
// sources were registered in) as the default.

const quotes: MarketDataSource["quotes"] = async () => [];
const priceBars: MarketDataSource["priceBars"] = async () => [];

let values: Map<string, string>;

beforeEach(() => {
  values = new Map();
  setSettingsStore({ get: (n) => values.get(n), set: (n, v) => void values.set(n, v), delete: (n) => void values.delete(n) });
});

afterEach(() => setSettingsStore(null));

/** A registry with sources a, b and c registered in that (plugins config) order. */
function registry(sources: Record<string, MarketDataSource> = { a: { quotes }, b: { quotes, priceBars }, c: { quotes, priceBars } }) {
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
    const r = registry({ a: { quotes }, c: { quotes }, d: { quotes } });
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
