import { describe, expect, it } from "vitest";
import {
  buildMarketDataOrderUpdate,
  describeMarketDataKind,
  describeMarketDataOrder,
  moveMarketDataSource,
  resetMarketDataOrder,
  sourcesInForm,
  type MarketDataKindView,
} from "./marketDataSourceOrder";

// The Plugins page's order of Market Data Sources (ADR-0011, eodgooch/OpenTerminal#195), kept free of React.

const source = (id: string, enabled = true) => ({ id, name: `@acme/plugin-${id}`, enabled });

const quotes: MarketDataKindView = { kind: "quotes", order: "default", sources: [source("a"), source("b"), source("c", false)] };
const priceBars: MarketDataKindView = { kind: "priceBars", order: "stored", sources: [source("c", false), source("b")] };

const ids = (kind: MarketDataKindView, draft = {}) => sourcesInForm(kind, draft).map((s) => s.id);

describe("sourcesInForm", () => {
  it("is the saved order with no draft", () => {
    expect(ids(quotes)).toEqual(["a", "b", "c"]);
  });

  it("follows the draft's order", () => {
    expect(ids(quotes, { quotes: ["c", "a", "b"] })).toEqual(["c", "a", "b"]);
  });
});

describe("moveMarketDataSource", () => {
  it("moves a source up or down one place, kind by kind", () => {
    const down = moveMarketDataSource(quotes, {}, "a", 1);
    expect(down).toEqual({ quotes: ["b", "a", "c"] });
    const up = moveMarketDataSource(priceBars, down, "b", -1);
    expect(up).toEqual({ quotes: ["b", "a", "c"], priceBars: ["b", "c"] });
  });

  it("leaves the order alone past either end", () => {
    expect(moveMarketDataSource(quotes, {}, "a", -1)).toEqual({ quotes: ["a", "b", "c"] });
    expect(moveMarketDataSource(quotes, {}, "c", 1)).toEqual({ quotes: ["a", "b", "c"] });
  });
});

describe("buildMarketDataOrderUpdate", () => {
  it("sends only the kinds whose order the draft changes", () => {
    expect(buildMarketDataOrderUpdate([quotes, priceBars], {})).toEqual({});
    expect(buildMarketDataOrderUpdate([quotes, priceBars], { quotes: ["a", "b", "c"], priceBars: ["b", "c"] })).toEqual({
      priceBars: ["b", "c"],
    });
  });

  it("ignores a draft for a kind no longer listed", () => {
    expect(buildMarketDataOrderUpdate([priceBars], { quotes: ["b", "a"] })).toEqual({});
  });

  it("sends null to take a saved order back to the plugins config order, and nothing when none is saved", () => {
    const draft = resetMarketDataOrder(quotes, resetMarketDataOrder(priceBars, {}));
    expect(draft).toEqual({ quotes: null, priceBars: null });
    expect(buildMarketDataOrderUpdate([quotes, priceBars], draft)).toEqual({ priceBars: null });
  });
});

describe("describing the order", () => {
  it("names each kind and where its order comes from", () => {
    expect(describeMarketDataKind("quotes")).toBe("Quotes");
    expect(describeMarketDataKind("priceBars")).toBe("Price Bars");
    expect(describeMarketDataKind("optionChains")).toBe("Option chains");
    expect(describeMarketDataOrder(quotes)).toBe("plugins config order");
    expect(describeMarketDataOrder(priceBars)).toBe("saved");
    expect(describeMarketDataOrder(priceBars, { priceBars: null })).toBe("plugins config order on save");
    expect(describeMarketDataOrder(quotes, { quotes: ["b", "a", "c"] })).toBe("unsaved");
  });
});
