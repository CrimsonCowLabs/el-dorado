import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import CongressTradesWidget from "./CongressTradesWidget";
import type { WidgetInstance } from "../../store/terminal";

// Issue eodgooch/OpenTerminal#133 (verification pass for eodgooch/OpenTerminal#131/eodgooch/OpenTerminal#132): eodgooch/OpenTerminal#131 added an unconditional, above-the-fold
// Bargo attribution credit to this widget's first rendered element (ADR-0007's "visible,
// above-the-fold credit linking back to Bargo wherever you display the data" requirement).
// This file proves that credit renders regardless of *which* tier actually sourced a given
// row's data -- the Senate daily-sync primary path (eodgooch/OpenTerminal#131's fetchSenateTradesForDailySync) or
// the House fallback path (eodgooch/OpenTerminal#132's houseTradesWithBargoFallback, which only serves data when
// the House Clerk scan has failed) -- plus regardless of loading/error/empty state, since the
// credit element sits outside all of those conditionals in the component's JSX.
//
// Rendered via react-dom/server's renderToStaticMarkup rather than a DOM-based renderer:
// web/vitest.config.ts deliberately scopes this workspace's suite to lib/**/*.test.ts with
// a node environment (no jsdom/testing-library installed) because most widgets drive
// lightweight-charts' imperative DOM API, which genuinely isn't practical to unit test that
// way. This widget has no such imperative rendering -- it's a plain function component -- so
// a static server-render of its output is enough to assert the credit's text/href are present,
// without pulling in a DOM environment this workspace otherwise doesn't need.
//
// What this does NOT exercise: clicking the HOUSE/SENATE/mode filter buttons to change the
// component's internal `chamber`/`mode` state post-mount -- that needs real DOM events
// (fireEvent/userEvent), which needs jsdom + @testing-library/react, neither of which is a
// dependency here. That gap is intentionally not a regression risk for this ticket: eodgooch/OpenTerminal#131's PR
// (see its description) already had a reviewer flag "the Bargo credit renders even when the
// widget is filtered to House-only" and the author confirmed that's deliberate, per the
// issue's "rendered unconditionally whenever the widget renders" acceptance criterion -- not
// a bug to guard against. What *is* a regression risk, and what these tests do cover, is the
// credit's placement in the JSX tree relative to `isLoading`/`error`/`data` branches and its
// text's claim about which chamber(s) it covers, both of which a plain render can observe.

vi.mock("../../store/terminal", () => ({
  useWidgetSymbol: () => "AAPL",
}));

const useQueryMock = vi.fn();
vi.mock("@tanstack/react-query", () => ({
  useQuery: (...args: unknown[]) => useQueryMock(...args),
}));

const widget: WidgetInstance = { id: "w-congress", type: "congress-trades", linked: true };

const senateRow = {
  id: 1,
  chamber: "senate" as const,
  memberName: "Jane Senator",
  ownerType: "self" as const,
  ticker: "AAPL",
  assetDescription: "Apple Inc.",
  transactionType: "buy" as const,
  transactionDate: "2026-11-01",
  disclosureDate: "2026-11-10",
  amountRangeLow: 1001,
  amountRangeHigh: 15000,
  amountRangeLabel: "$1,001 - $15,000",
  sourceUrl: "https://www.bargo.ai/free-apis/congress/v1/trades",
  parseable: true,
};

const houseRow = {
  ...senateRow,
  id: 2,
  chamber: "house" as const,
  memberName: "John Representative",
};

function renderWidget(queryResult: { data?: unknown[]; isLoading?: boolean; error?: unknown }) {
  useQueryMock.mockReturnValue({ data: [], isLoading: false, error: null, ...queryResult });
  return renderToStaticMarkup(<CongressTradesWidget widget={widget} />);
}

const BARGO_HREF = "https://www.bargo.ai/free-apis/congress";
function expectCredit(html: string) {
  expect(html).toContain(BARGO_HREF);
  expect(html).toContain("Bargo");
}

describe("CongressTradesWidget Bargo attribution credit", () => {
  it("renders the credit when the data came from the Senate daily-sync primary path (Bargo-sourced Senate rows)", () => {
    expectCredit(renderWidget({ data: [senateRow] }));
  });

  it("renders the credit when the data came from the House fallback path (simulating a House Clerk scan failure served by Bargo)", () => {
    expectCredit(renderWidget({ data: [houseRow] }));
  });

  it("renders the credit while loading, before any data has arrived", () => {
    expectCredit(renderWidget({ data: [], isLoading: true }));
  });

  it("renders the credit when the query errored", () => {
    expectCredit(renderWidget({ data: [], error: new Error("boom") }));
  });

  it("renders the credit when there are zero matching rows", () => {
    expectCredit(renderWidget({ data: [] }));
  });

  it("renders the credit regardless of the widget instance's own symbol/linked props", () => {
    useQueryMock.mockReturnValue({ data: [houseRow], isLoading: false, error: null });
    const unlinkedWidget: WidgetInstance = { id: "w-congress-2", type: "congress-trades", linked: false, symbol: "MSFT" };
    expectCredit(renderToStaticMarkup(<CongressTradesWidget widget={unlinkedWidget} />));
  });

  it("renders the credit as the first element in the widget, above-the-fold per ADR-0007", () => {
    const html = renderWidget({ data: [houseRow] });
    // The credit's own <div> must start the markup -- nothing (no loading/error guard, no
    // filter bar) precedes it, regardless of which chamber's data populated the table.
    expect(html.indexOf(BARGO_HREF)).toBeLessThan(html.indexOf("GLOBAL"));
    expect(html.startsWith('<div><div class="dim')).toBe(true);
  });

  it("no longer scopes the credit's own wording to Senate-only data (stale once House-fallback could also be Bargo-sourced)", () => {
    const html = renderWidget({ data: [houseRow] });
    expect(html).not.toContain("Senate trade data provided in part by");
  });
});
