import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import OptionsWidget from "./OptionsWidget";
import type { WidgetInstance } from "../../store/terminal";

// Issue eodgooch/OpenTerminal#194: an option chain served by a plugin's Market Data Source can carry greeks, and
// the widget shows delta, gamma, theta, vega and IV when they are present. Server-rendered
// with renderToStaticMarkup, as CongressTradesWidget.test.tsx does (no DOM in this suite).

let symbol = "OTDEMO";
vi.mock("../../store/terminal", () => ({ useWidgetSymbol: () => symbol }));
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
  symbol,
  underlyingPrice: 100,
  expirationDates: ["2027-01-15"],
  selectedDate: "2027-01-15",
  calls,
  puts,
  source: "nasdaq",
  delayed: true,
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

// #189: a chain is read through the Market Data Source order, and the widget names the source it
// came from and whether it is delayed.
describe("OptionsWidget source", () => {
  /** The text of the widget's source label, tags stripped. */
  const sourceText = (html: string) =>
    html.split('data-testid="option-chain-source">')[1].split("</span></span>")[0].replace(/<[^>]+>|<!-- -->/g, "");

  it("names a free fallback and says it is delayed", () => {
    expect(sourceText(render({ ...chain([row()], [row()]), source: "nasdaq", delayed: true }))).toBe("from Nasdaq DELAYED");
    expect(sourceText(render({ ...chain([row()], [row()]), source: "yahoo", delayed: true }))).toBe("from Yahoo DELAYED");
  });

  it("names a Plugin's source by its id, and says when it is real-time", () => {
    expect(sourceText(render({ ...chain([row()], [row()]), source: "plugin:tastytrade", delayed: false }))).toBe(
      "from tastytrade REAL-TIME"
    );
    expect(sourceText(render({ ...chain([row()], [row()]), source: "plugin:robinhood", delayed: true }))).toBe(
      "from robinhood DELAYED"
    );
  });
});

// Per-class options sessions (eodgooch/OpenTerminal#211): the chain shows its underlying's options phase and close.
describe("OptionsWidget options session", () => {
  afterEach(() => {
    vi.useRealTimers();
    symbol = "OTDEMO";
  });

  it("shows SPY's options still open after 16:00, until 16:15", () => {
    vi.useFakeTimers({ now: new Date("2026-12-07T16:05:00-05:00") });
    symbol = "SPY";
    expect(render(chain([row()], [row()]))).toMatch(/data-testid="options-session"[^>]*>● SPY OPTIONS OPEN · RTH UNTIL 16:15/);
  });

  it("shows a class on no list closed after 16:00", () => {
    vi.useFakeTimers({ now: new Date("2026-12-07T16:05:00-05:00") });
    expect(render(chain([row()], [row()]))).toMatch(/data-testid="options-session"[^>]*>● OTDEMO OPTIONS CLOSED/);
  });
});
