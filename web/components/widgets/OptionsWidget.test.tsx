import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import OptionsWidget from "./OptionsWidget";
import type { WidgetInstance } from "../../store/terminal";

// Issue #194: an option chain served by a plugin's Market Data Source can carry greeks, and
// the widget shows delta, gamma, theta, vega and IV when they are present. Server-rendered
// with renderToStaticMarkup, as CongressTradesWidget.test.tsx does (no DOM in this suite).

vi.mock("../../store/terminal", () => ({ useWidgetSymbol: () => "OTDEMO" }));
const useQueryMock = vi.fn();
vi.mock("@tanstack/react-query", () => ({ useQuery: (...args: unknown[]) => useQueryMock(...args) }));

const widget: WidgetInstance = { id: "w-options", type: "options", linked: true };

const row = (extra: Record<string, unknown> = {}) => ({
  strike: 100,
  lastPrice: 5,
  bid: 4.9,
  ask: 5.1,
  volume: 10,
  openInterest: 20,
  inTheMoney: false,
  delta: 0.5,
  ...extra,
});
const chain = (calls: unknown[], puts: unknown[]) => ({
  symbol: "OTDEMO",
  underlyingPrice: 100,
  expirationDates: ["2027-01-15"],
  selectedDate: "2027-01-15",
  calls,
  puts,
});
const render = (data: unknown) => {
  useQueryMock.mockReturnValue({ data, error: null, isLoading: false });
  return renderToStaticMarkup(<OptionsWidget widget={widget} />);
};
/** The text of each cell of the body's first row. */
const firstRowCells = (html: string) =>
  [...html.split("<tbody>")[1].split("</tr>")[0].matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((m) => m[1].replace(/<!-- -->/g, ""));

describe("OptionsWidget", () => {
  it("shows delta, gamma, theta, vega and IV for each side when the chain carries greeks", () => {
    const html = render(
      chain(
        [row({ delta: 0.55, gamma: 0.041, theta: -0.06, vega: 0.12, impliedVolatility: 0.31 })],
        [row({ delta: -0.45, gamma: 0.039, theta: -0.05, vega: 0.11, impliedVolatility: 0.29 })]
      )
    );
    for (const header of ["Δ", "Γ", "Θ", "Vega", "IV"]) {
      expect(html.match(new RegExp(`<th>${header}</th>`, "g"))).toHaveLength(2);
    }
    const cells = firstRowCells(html);
    expect(cells).toEqual(expect.arrayContaining(["0.55", "0.041", "-0.06", "0.12", "31%"]));
    expect(cells).toEqual(expect.arrayContaining(["-0.45", "0.039", "-0.05", "0.11", "29%"]));
  });

  it("shows a dash for a greek one contract lacks", () => {
    const html = render(chain([row({ gamma: 0.04, theta: null, vega: 0.1 })], [row({ delta: -0.5 })]));
    const cells = firstRowCells(html);
    expect(cells.filter((c) => c === "—").length).toBeGreaterThanOrEqual(5);
  });

  it("keeps the plain chain, OI with IV, when the chain carries no greeks", () => {
    const html = render(chain([row({ impliedVolatility: 0.25 })], [row()]));
    expect(html).not.toContain("<th>Γ</th>");
    expect(html).toContain("<th>OI · IV</th>");
    expect(firstRowCells(html)).toContain("20 · 25%");
  });
});
