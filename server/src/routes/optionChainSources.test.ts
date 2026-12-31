import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MarketDataOptionChain, MarketDataSource } from "@crimsoncowlabs/el-dorado-plugin-api";
import { cacheDeletePrefix } from "../cache.js";
import * as nasdaqModule from "../providers/nasdaq.js";
import * as yahooModule from "../providers/yahoo.js";
import { marketDataSourceRegistry } from "../plugins/marketDataSources.js";
import { getOptionChain } from "./market.js";

// #189 (ADR-0029): a symbol's option chain for an expiry is read through the Market Data Source
// order like any other market data: a switched-on Plugin's source first, then the free
// fallbacks, Nasdaq and Yahoo, in that order. The chain names the source that served it and
// whether it is delayed: the fallbacks' always are, a Plugin's unless it says `delayed: false`.

// routes/market.ts reuses positions.ts's held-spread lookup, which queries the db; the chain
// path never calls it, so it's stubbed rather than opening a database here.
vi.mock("../positions.js", () => ({ heldCreditSpreadPairs: () => new Set<string>() }));

const EXPIRY = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
const unix = (d: string) => Math.floor(new Date(`${d}T00:00:00Z`).getTime() / 1000);
const contract = (strike: number) => ({ strike, lastPrice: 1, bid: 0.9, ask: 1.1, volume: 1, openInterest: 1, inTheMoney: false, delta: null });

/** One Plugin source in the server's registry, switched on, answering what `answer` says. */
const plugin = (() => {
  let answer: MarketDataSource["optionChains"] = async () => null;
  let on = true;
  marketDataSourceRegistry.register({
    pluginId: "chains189",
    enabled: () => on,
    source: { optionChains: (request) => answer(request) },
  });
  return {
    answers: (next: MarketDataSource["optionChains"]) => void (answer = next),
    switch: (next: boolean) => void (on = next),
  };
})();

const pluginChain = (extra: Partial<MarketDataOptionChain> = {}): MarketDataOptionChain => ({
  symbol: "OC189",
  underlyingPrice: 100,
  expirationDates: [EXPIRY],
  expiration: EXPIRY,
  calls: [{ strike: 101 }],
  puts: [{ strike: 99 }],
  ...extra,
});

function nasdaqServes() {
  return vi.spyOn(nasdaqModule, "optionChainSet").mockImplementation(async (symbol: string) => ({
    symbol,
    underlyingPrice: 100,
    expirationDates: [EXPIRY],
    defaultDate: EXPIRY,
    chains: { [EXPIRY]: { calls: [contract(102)], puts: [contract(98)] } },
  }));
}

function yahooServes() {
  return vi.spyOn(yahooModule, "options").mockImplementation(async (symbol: string) => ({
    symbol,
    underlyingPrice: 100,
    expirationDates: [unix(EXPIRY)],
    selectedDate: unix(EXPIRY),
    calls: [contract(103)],
    puts: [contract(97)],
  }));
}

beforeEach(() => {
  // No real network: every upstream not mocked fails (FRED's rate too, so the default is used).
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 503 }));
  plugin.switch(true);
  plugin.answers(async () => null);
});
afterEach(() => {
  cacheDeletePrefix("sourced-option-chain:");
  cacheDeletePrefix("option-chain-sets:");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("an option chain read through the Market Data Source order (#189)", () => {
  it("comes from a switched-on Plugin's source first, labelled with it and delayed by default", async () => {
    plugin.answers(async () => pluginChain());
    const nasdaq = nasdaqServes();
    const chain = await getOptionChain("OC189", EXPIRY);
    expect(chain).toMatchObject({ source: "plugin:chains189", delayed: true, selectedDate: EXPIRY });
    expect(chain.calls.map((c) => c.strike)).toEqual([101]);
    expect(nasdaq).not.toHaveBeenCalled();
  });

  it("is real-time only when the Plugin's chain says `delayed: false`", async () => {
    plugin.answers(async () => pluginChain({ delayed: false }));
    expect(await getOptionChain("OC189RT", EXPIRY)).toMatchObject({ source: "plugin:chains189", delayed: false });
  });

  it("falls back to Nasdaq, labelled delayed, when the Plugin's source serves none", async () => {
    nasdaqServes();
    const chain = await getOptionChain("OC189NONE", EXPIRY);
    expect(chain).toMatchObject({ source: "nasdaq", delayed: true });
    expect(chain.calls.map((c) => c.strike)).toEqual([102]);
  });

  it("falls back to Nasdaq when the Plugin's source fails", async () => {
    plugin.answers(async () => {
      throw new Error("feed down");
    });
    nasdaqServes();
    expect(await getOptionChain("OC189FAIL", EXPIRY)).toMatchObject({ source: "nasdaq", delayed: true });
  });

  it("falls back to Yahoo, labelled delayed, when the Plugin's source and Nasdaq both fail", async () => {
    plugin.answers(async () => {
      throw new Error("feed down");
    });
    vi.spyOn(nasdaqModule, "optionChainSet").mockRejectedValue(new Error("nasdaq down"));
    yahooServes();
    const chain = await getOptionChain("OC189YAHOO", EXPIRY);
    expect(chain).toMatchObject({ source: "yahoo", delayed: true, selectedDate: EXPIRY });
    expect(chain.calls.map((c) => c.strike)).toEqual([103]);
  });

  it("never asks a switched-off Plugin's source", async () => {
    const asked = vi.fn(async () => pluginChain());
    plugin.answers(asked);
    plugin.switch(false);
    nasdaqServes();
    expect(await getOptionChain("OC189OFF", EXPIRY)).toMatchObject({ source: "nasdaq" });
    expect(asked).not.toHaveBeenCalled();
  });

  it("stays on the free fallbacks for bulk features", async () => {
    const asked = vi.fn(async () => pluginChain());
    plugin.answers(asked);
    nasdaqServes();
    expect(await getOptionChain("OC189BULK", EXPIRY, { bulk: true })).toMatchObject({ source: "nasdaq", delayed: true });
    expect(asked).not.toHaveBeenCalled();
  });
});
