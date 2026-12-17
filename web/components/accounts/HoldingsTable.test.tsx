// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { Holdings } from "../../lib/holdings";
import HoldingsTable from "./HoldingsTable";

// The Accounts page's Holdings (#104): every Position across the shown Portfolios, a stock held in
// several one row opening to each Portfolio's part, options and spreads a row each with their
// Portfolio, and one cash row opening to each Portfolio's cash. The server merges and prices them;
// this is how the table shows what it is given.

const holdings: Holdings = {
  total: 13500,
  rows: [
    {
      kind: "stock",
      key: "stock:VTI",
      symbol: "VTI",
      direction: "long",
      quantity: 40,
      avgCost: 230,
      value: 12000,
      cost: 9200,
      gain: 2800,
      gainPct: 2800 / 9200,
      share: 12000 / 13500,
      priced: "live",
      lines: [
        { portfolioId: 2, portfolioName: "Rollover IRA", quantity: 30, value: 9000, cost: 7200, gain: 1800, gainPct: 0.25, priced: "live" },
        { portfolioId: 1, portfolioName: "Brokerage", quantity: 10, value: 3000, cost: 2000, gain: 1000, gainPct: 0.5, priced: "live" },
      ],
    },
    {
      kind: "cash",
      key: "cash",
      value: 1500,
      share: 1500 / 13500,
      lines: [
        { portfolioId: 2, portfolioName: "Rollover IRA", linked: true, cash: 1000, asOf: "2026-12-14T15:00:00.000Z" },
        { portfolioId: 1, portfolioName: "Brokerage", linked: false, cash: 500, asOf: null },
      ],
    },
    {
      kind: "option",
      key: "option:1:SPY:PUT:90:2027-01-15",
      portfolioId: 1,
      portfolioName: "Brokerage",
      symbol: "SPY",
      optionType: "PUT",
      strike: 90,
      expiration: "2027-01-15",
      quantity: 2,
      avgCost: 3,
      value: 100,
      cost: 600,
      gain: -500,
      gainPct: -500 / 600,
      share: 100 / 13500,
      priced: "mark",
    },
    {
      kind: "credit_spread",
      key: "spread:1:s-1",
      portfolioId: 1,
      portfolioName: "Brokerage",
      symbol: "SPY",
      optionType: "PUT",
      expiration: "2027-01-15",
      shortStrike: 500,
      longStrike: 495,
      quantity: 1,
      value: -100,
      cost: -150,
      gain: 50,
      gainPct: 50 / 150,
      share: -100 / 13500,
      priced: "cost",
    },
  ],
};

const renderTable = (props: Partial<Parameters<typeof HoldingsTable>[0]> = {}) =>
  render(<HoldingsTable holdings={holdings} label="Balance" loading={false} error={null} when={(iso) => iso.slice(0, 10)} {...props} />);

/** The table's body rows, each as its cells' text. */
const bodyRows = () =>
  within(screen.getByRole("table", { name: /Holdings/ }))
    .getAllByTestId(/^holding-(row|line)$/)
    .map((tr) => tr.getAttribute("data-testid") + ": " + [...tr.querySelectorAll("th, td")].map((c) => c.textContent).join(" | "));

describe("HoldingsTable", () => {
  afterEach(cleanup);

  it("lists every holding by value, its total in the foot, captioned with what it shows", () => {
    renderTable();
    expect(screen.getByRole("table", { name: "Holdings · Balance" })).toBeTruthy();
    expect(bodyRows()).toEqual([
      "holding-row: VTI | 2 Portfolios | 40 | $230.00 | $12,000.00 | +$2,800.00 ▲ +30.43% | 88.9%",
      "holding-row: Cash | 2 Portfolios |  |  | $1,500.00 |  | 11.1%",
      "holding-row: SPY 2027-01-15 90 PUT | Brokerage | 2 | $3.00 | $100.00at Broker mark | −$500.00 ▼ −83.33% | 0.7%",
      "holding-row: SPY 2027-01-15 500/495 PUT spread | Brokerage | 1 |  | -$100.00at cost | +$50.00 ▲ +33.33% | −0.7%",
    ]);
    expect(screen.getByTestId("holdings-total").textContent).toBe("$13,500.00");
  });

  it("opens a merged stock to one line per Portfolio, and the cash row to each Portfolio's cash", () => {
    renderTable();
    const vti = screen.getByRole("button", { name: "VTI" });
    expect(vti.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(vti);
    expect(vti.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Cash" }));
    expect(bodyRows()).toEqual([
      "holding-row: VTI | 2 Portfolios | 40 | $230.00 | $12,000.00 | +$2,800.00 ▲ +30.43% | 88.9%",
      "holding-line: Rollover IRA |  | 30 | $240.00 | $9,000.00 | +$1,800.00 ▲ +25.00% | ",
      "holding-line: Brokerage |  | 10 | $200.00 | $3,000.00 | +$1,000.00 ▲ +50.00% | ",
      "holding-row: Cash | 2 Portfolios |  |  | $1,500.00 |  | 11.1%",
      "holding-line: Rollover IRA | Broker cash, synced 2026-12-14 |  |  | $1,000.00 |  | ",
      "holding-line: Brokerage | Cash Balance, never set |  |  | $500.00 |  | ",
      expect.stringMatching(/^holding-row: SPY 2027-01-15 90 PUT/),
      expect.stringMatching(/^holding-row: SPY 2027-01-15 500\/495 PUT spread/),
    ]);
    fireEvent.click(vti);
    expect(screen.getAllByTestId("holding-line")).toHaveLength(2);
  });

  it("shows a short apart from the long of the same symbol, labelled short, opening on its own", () => {
    const short: Holdings["rows"][number] = {
      kind: "stock",
      key: "stock:VTI:short",
      symbol: "VTI",
      direction: "short",
      quantity: -5,
      avgCost: 320,
      value: -1500,
      cost: -1600,
      gain: 100,
      gainPct: 100 / 1600,
      share: -1500 / 12000,
      priced: "live",
      lines: [{ portfolioId: 3, portfolioName: "Margin", quantity: -5, value: -1500, cost: -1600, gain: 100, gainPct: 100 / 1600, priced: "live" }],
    };
    renderTable({ holdings: { total: 12000, rows: [holdings.rows[0], short, holdings.rows[1]] } });
    const shortButton = screen.getByRole("button", { name: "VTI short" });
    expect(shortButton.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(shortButton);
    expect(shortButton.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("button", { name: "VTI" }).getAttribute("aria-expanded")).toBe("false");
    expect(bodyRows()).toEqual([
      "holding-row: VTI | 2 Portfolios | 40 | $230.00 | $12,000.00 | +$2,800.00 ▲ +30.43% | 88.9%",
      "holding-row: Cash | 2 Portfolios |  |  | $1,500.00 |  | 11.1%",
      "holding-row: VTI short | Margin | -5 | $320.00 | -$1,500.00 | +$100.00 ▲ +6.25% | −12.5%",
      "holding-line: Margin |  | -5 | $320.00 | -$1,500.00 | +$100.00 ▲ +6.25% | ",
    ]);
    // Closing the short and opening the long leaves the short closed: each has its own state.
    fireEvent.click(shortButton);
    fireEvent.click(screen.getByRole("button", { name: "VTI" }));
    expect(shortButton.getAttribute("aria-expanded")).toBe("false");
    expect(screen.getAllByTestId("holding-line").map((tr) => tr.textContent)).toEqual([
      expect.stringContaining("Rollover IRA"),
      expect.stringContaining("Brokerage"),
    ]);
  });

  it("names the one Portfolio of a stock only one holds", () => {
    const one = holdings.rows[0].kind === "stock" ? { ...holdings.rows[0], lines: [holdings.rows[0].lines[0]] } : holdings.rows[0];
    renderTable({ holdings: { total: 12000, rows: [one] } });
    expect(bodyRows()[0]).toMatch(/^holding-row: VTI \| Rollover IRA \|/);
  });

  it("sorts by a column's button, either way, marking the column sorted", () => {
    renderTable();
    const value = screen.getByRole("columnheader", { name: /Value/ });
    expect(value.getAttribute("aria-sort")).toBe("descending");
    fireEvent.click(within(value).getByRole("button"));
    expect(value.getAttribute("aria-sort")).toBe("ascending");
    expect(bodyRows()[0]).toMatch(/^holding-row: SPY 2027-01-15 500\/495/);
    const name = screen.getByRole("columnheader", { name: /Holding/ });
    fireEvent.click(within(name).getByRole("button"));
    expect(name.getAttribute("aria-sort")).toBe("ascending");
    expect(value.getAttribute("aria-sort")).toBeNull();
    expect(bodyRows().map((r) => r.split(" | ")[0])).toEqual([
      "holding-row: Cash",
      "holding-row: SPY 2027-01-15 500/495 PUT spread",
      "holding-row: SPY 2027-01-15 90 PUT",
      "holding-row: VTI",
    ]);
  });

  it("reads a dash while loading, says when there is nothing held, and shows an error in place", () => {
    renderTable({ holdings: undefined, loading: true });
    expect(screen.getByTestId("holdings-total").textContent).toBe("—");
    cleanup();
    renderTable({ holdings: { total: 0, rows: [] } });
    expect(screen.getByText("Nothing held here yet.")).toBeTruthy();
    cleanup();
    renderTable({ holdings: undefined, error: new Error("quotes are down") });
    expect(screen.getByRole("alert").textContent).toBe("quotes are down");
  });
});
