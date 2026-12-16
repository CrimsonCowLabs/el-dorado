import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import MarketDataSourceOrder from "./MarketDataSourceOrder";
import type { MarketDataKindView, MarketDataOrderDraft } from "../../lib/marketDataSourceOrder";

// The order of Market Data Sources in its panel (ADR-0011, eodgooch/OpenTerminal#195, #86), server-rendered to
// static markup like the other component tests here.

const source = (id: string, enabled = true) => ({ id, name: `@acme/plugin-${id}`, enabled });

const kinds: MarketDataKindView[] = [
  { kind: "quotes", order: "default", sources: [source("a"), source("b", false)] },
  { kind: "optionChains", order: "stored", sources: [source("b", false)] },
];

const render = (list: MarketDataKindView[], draft: MarketDataOrderDraft = {}) =>
  renderToStaticMarkup(<MarketDataSourceOrder kinds={list} draft={draft} onMove={() => {}} onReset={() => {}} />);

/** The data-source ids listed under one kind, in order. */
const listed = (html: string, kind: string) => {
  const section = html.split(`data-market-data-kind="${kind}"`)[1].split("data-market-data-kind=")[0];
  return [...section.matchAll(/data-source="([^"]+)"/g)].map((m) => m[1]);
};

describe("MarketDataSourceOrder", () => {
  it("lists each kind's sources first choice first, with where the order comes from", () => {
    const html = render(kinds);
    expect(html).toContain("Quotes");
    expect(html).toContain("Option chains");
    expect(listed(html, "quotes")).toEqual(["a", "b"]);
    expect(html).toContain("plugins config order");
    expect(html).toContain("saved");
    expect(html).toMatch(/@acme\/plugin-b<span class="settings-field-note"> \(off\)/);
  });

  it("moves sources with steel buttons, and has no amber one of its own (its panel's Save is)", () => {
    const html = render(kinds);
    expect(html).toMatch(/<button type="button" class="so-btn settings-btn-small" aria-label="Move @acme\/plugin-a down for Quotes"/);
    expect(html).not.toContain("so-btn-primary");
    expect(html).not.toContain("term-btn");
  });

  it("shows the draft's order", () => {
    expect(listed(render(kinds, { quotes: ["b", "a"] }), "quotes")).toEqual(["b", "a"]);
  });

  it("can't move the first source up or the last one down", () => {
    const html = render(kinds);
    expect(html).toMatch(/aria-label="Move @acme\/plugin-a up for Quotes" disabled/);
    expect(html).not.toMatch(/aria-label="Move @acme\/plugin-a down for Quotes" disabled/);
    expect(html).toMatch(/aria-label="Move @acme\/plugin-b down for Quotes" disabled/);
  });

  it("offers to go back to the plugins config order only for a saved order", () => {
    const html = render(kinds);
    expect(html.split('data-market-data-kind="optionChains"')[1]).toContain("Use config order");
    expect(html.split('data-market-data-kind="optionChains"')[0]).not.toContain("Use config order");
    const reset = render(kinds, { optionChains: null });
    expect(reset).not.toContain("Use config order");
    expect(reset).toContain("plugins config order on save");
  });

  it("shows nothing when no Plugin serves market data", () => {
    expect(render([])).toBe("");
  });
});
