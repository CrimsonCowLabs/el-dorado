// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { apiGet, apiPatch, apiPost } from "../../lib/api";
import { UnsavedEditsContext } from "../settings/unsavedEdits";
import AccountsList from "./AccountsList";

// The Accounts page's chart, selector tiles and Portfolio table together (#56, #96, #97): the real
// list in happy-dom against a stubbed API, and its panels (#98). The table's own rows, and each
// Edit panel's, are PortfolioTable.test.tsx's.

vi.mock("../../lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/api")>()),
  apiGet: vi.fn(),
  apiPatch: vi.fn(),
  apiPost: vi.fn(),
}));

const link = {
  brokerId: "paper-broker",
  accountId: "PAPER-IRA",
  accountName: "Paper IRA",
  environment: "sandbox",
  linkedAt: "x",
  fillsFrom: null,
  fillsThrough: null,
  brokerAvailable: true,
};
let portfolios: unknown[];
let values: unknown;
let pendingActions: Record<number, unknown[]>;
// Valuation history (#56) as the server reads it: the balance went from $3,000 to $3,300, with a
// gap on Dec 3, and each series ends at today's live value with its change over the range (#110).
const point = (date: string, value: number, backfilled = false) => ({ date, value, backfilled });
const live = (value: number) => ({ date: "2026-12-17", value, backfilled: false, live: true });
const history = {
  range: "1Y",
  from: "2025-12-14",
  total: [point("2026-12-01", 3000), point("2026-12-02", 3100), point("2026-12-04", 3300), live(3960)],
  totalChange: { change: 960, percent: 32 },
  groups: [
    { id: "taxable", points: [point("2026-12-01", 2000), point("2026-12-04", 2500), live(2500)], change: { change: 500, percent: 25 } },
    { id: "retirement", points: [point("2026-12-01", 1000), point("2026-12-04", 800), live(1460)], change: { change: 460, percent: 46 } },
    { id: "other", points: [live(0)], change: null },
  ],
  portfolios: [
    { id: 1, points: [point("2026-12-01", 2000), point("2026-12-04", 2500), live(2500)], change: { change: 500, percent: 25 } },
    { id: 2, points: [point("2026-12-01", 1000), point("2026-12-04", 800), live(1710)], change: { change: 710, percent: 71 } },
    { id: 3, points: [live(-250)], change: null },
    { id: 4, points: [live(0)], change: null },
  ],
};
const manual = { link: null, cashBalance: 0, cashUpdatedAt: null };
const value = (id: number, positionsValue: number, cash: number, cashAsOf: string | null = null) => ({
  id,
  positionsValue,
  cash,
  cashAsOf,
  value: positionsValue + cash,
});

// GET /api/portfolios/values (#112), the server's one snapshot, as it groups and prices it: each
// Portfolio's value, the balance and each group's total with its Portfolios (in the server's
// order) and its Holdings (#104): any Positions as VTI, merged across Portfolios, and every one of
// the group's Portfolios' cash, so each Holdings total is its tile's value.
type Value = ReturnType<typeof value>;
type GroupIds = Record<"taxable" | "retirement" | "other", number[]>;
const GROUPS: GroupIds = { taxable: [1], retirement: [2, 3], other: [4] };
const LABELS = { taxable: "Taxable", retirement: "Retirement", other: "Other" };
const vtiLine = (portfolioId: number, portfolioName: string, value: number) => ({ portfolioId, portfolioName, quantity: value / 10, value, cost: value, gain: 0, gainPct: 0, priced: "live" });
const cashLine = (portfolioId: number, portfolioName: string, cash: number, linked = false) => ({ portfolioId, portfolioName, linked, cash, asOf: null });
function snapshot(portfolioValues: Value[], groups: GroupIds = GROUPS) {
  const named = (id: number) => portfolios.find((p) => (p as { id: number }).id === id) as { name: string; link: unknown };
  const holdingsOf = (ids: number[]) => {
    const shown = portfolioValues.filter((v) => ids.includes(v.id));
    if (shown.length === 0) return { total: 0, rows: [] };
    const lines = shown.filter((v) => v.positionsValue !== 0).map((v) => vtiLine(v.id, named(v.id).name, v.positionsValue)).sort((a, b) => b.value - a.value);
    const cash = shown.map((v) => cashLine(v.id, named(v.id).name, v.cash, named(v.id).link !== null)).sort((a, b) => b.cash - a.cash);
    const vti = lines.reduce((sum, l) => sum + l.value, 0);
    const cashTotal = cash.reduce((sum, l) => sum + l.cash, 0);
    const total = vti + cashTotal;
    const share = (v: number) => (total === 0 ? null : v / total);
    const stock = { kind: "stock", key: "stock:VTI", symbol: "VTI", direction: "long", quantity: vti / 10, avgCost: 10, value: vti, cost: vti, gain: 0, gainPct: 0, share: share(vti), priced: "live", lines };
    return { total, rows: [...(lines.length > 0 ? [stock] : []), { kind: "cash", key: "cash", value: cashTotal, share: share(cashTotal), lines: cash }] };
  };
  const all = holdingsOf(portfolioValues.map((v) => v.id));
  return {
    total: all.total,
    holdings: all,
    groups: (["taxable", "retirement", "other"] as const).map((id) => {
      const its = holdingsOf(groups[id]);
      return { id, label: LABELS[id], total: its.total, portfolioIds: groups[id], holdings: its };
    }),
    portfolios: portfolioValues,
  };
}

function renderList() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <AccountsList />
    </QueryClientProvider>
  );
}

/** A selector tile's value (#96). */
const tileValue = (id: string) => within(screen.getByTestId(`account-tile-${id}`)).getByTestId("account-tile-value").textContent;
const tile = (name: string) => screen.getByRole("radio", { name: new RegExp(`^${name}`) });

/** A Portfolio's row in the table (#97). */
const rowOf = (name: string) => screen.getByRole("button", { name }).closest("tr")!;

describe("AccountsList", () => {
  beforeEach(() => {
    portfolios = [
      { id: 1, name: "Main", accountType: "taxable", ...manual, cashBalance: 500, cashUpdatedAt: "2026-12-01T15:00:00.000Z" },
      { id: 2, name: "Paper IRA", accountType: "traditional_ira", link, cashBalance: null, cashUpdatedAt: null },
      { id: 3, name: "My Roth", accountType: "roth_ira", ...manual },
      { id: 4, name: "Kids", accountType: "529", ...manual },
    ];
    // Main holds $2,000 of Positions and $500 cash; the Linked IRA $710 and $1,000 its Broker reports;
    // the Roth is only a margin debit; Kids is empty.
    values = snapshot([value(1, 2000, 500, "2026-12-01T15:00:00.000Z"), value(2, 710, 1000, "2026-12-14T15:00:00.000Z"), value(3, 0, -250), value(4, 0, 0)]);
    pendingActions = {};
    vi.mocked(apiGet).mockImplementation(async (path: string) => {
      if (path === "/api/portfolios") return portfolios;
      if (path === "/api/portfolios/values") return values;
      if (path === "/api/brokers") return [{ id: "paper-broker", name: "Paper broker", enabled: true }];
      if (path.startsWith("/api/portfolios/valuations?range=")) return { ...history, range: path.split("=")[1] };
      const pending = /^\/api\/portfolios\/(\d+)\/pending-actions$/.exec(path);
      if (pending) return pendingActions[Number(pending[1])] ?? [];
      return undefined;
    });
    vi.mocked(apiPatch).mockImplementation(async () => ({}));
    vi.mocked(apiPost).mockImplementation(async () => ({}));
  });
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("shows the balance and each group's subtotal on the tiles and the table's group heads (#55, #97)", async () => {
    renderList();
    await waitFor(() => expect(tileValue("total")).toBe("$3,960.00"));
    expect(tileValue("taxable")).toBe("$2,500.00");
    expect(tileValue("retirement")).toBe("$1,460.00");
    expect(tileValue("other")).toBe("$0.00");
    expect(screen.getAllByTestId("account-group-head").map((h) => h.textContent)).toEqual(["Taxable$2,500.00", "Retirement$1,460.00", "Other$0.00"]);
    expect(within(rowOf("My Roth")).getByTestId("account-value").textContent).toBe("-$250.00");
  });

  it("charts a Portfolio when its row is chosen, by click or by Enter, sharing one selection with the tiles (#97)", async () => {
    renderList();
    const main = await screen.findByRole("button", { name: "Main" });
    // Anywhere on the row.
    fireEvent.click(within(rowOf("Main")).getByTestId("account-value"));
    await waitFor(() => expect(screen.getByTestId("valuation-chart-label").textContent).toBe("MAIN"));
    expect(main.getAttribute("aria-pressed")).toBe("true");
    expect(rowOf("Main").hasAttribute("data-selected")).toBe(true);
    expect(screen.getAllByRole("radio").filter((r) => r.getAttribute("aria-checked") === "true")).toEqual([]);

    // The keyboard: the row's name is a button, which Enter presses (a click, in the DOM).
    screen.getByRole("button", { name: "Paper IRA" }).focus();
    fireEvent.click(document.activeElement!);
    await waitFor(() => expect(screen.getByTestId("valuation-chart-label").textContent).toBe("PAPER IRA"));
    expect(main.getAttribute("aria-pressed")).toBe("false");

    // A tile takes the selection back from the table.
    fireEvent.click(tile("Retirement"));
    await waitFor(() => expect(screen.getByTestId("valuation-chart-label").textContent).toBe("RETIREMENT"));
    expect(screen.getAllByTestId("account-row").filter((r) => r.hasAttribute("data-selected"))).toEqual([]);
  });

  it("brings the chart into view when a row is chosen, only as far as it is off screen (#97)", async () => {
    const scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => {});
    onTestFinished(() => scrollIntoView.mockRestore());
    renderList();
    fireEvent.click(await screen.findByRole("button", { name: "Kids" }));
    // "nearest" scrolls nothing while the chart is wholly in view.
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView.mock.contexts[0]).toBe(screen.getByTestId("valuation-chart").parentElement);
    expect(scrollIntoView.mock.calls[0][0]).toMatchObject({ block: "nearest" });
    // A tile is under the chart already: choosing one doesn't scroll.
    fireEvent.click(tile("Taxable"));
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it("chooses what the chart shows from one radio group of tiles, the chosen tile's lamp lit (#96)", async () => {
    renderList();
    const group = await screen.findByRole("radiogroup", { name: "Chart" });
    expect(within(group).getAllByRole("radio").map((r) => r.textContent)).toEqual([
      expect.stringMatching(/^Balance/),
      expect.stringMatching(/^Taxable/),
      expect.stringMatching(/^Retirement/),
      expect.stringMatching(/^Other/),
    ]);
    expect(tile("Balance").getAttribute("aria-checked")).toBe("true");
    expect(tile("Balance").querySelector(".so-lamp")?.getAttribute("data-lamp")).toBe("lit");
    expect(tile("Taxable").querySelector(".so-lamp")?.getAttribute("data-lamp")).toBe("unlit");

    fireEvent.click(tile("Taxable"));
    await waitFor(() => expect(screen.getByTestId("valuation-chart-label").textContent).toBe("TAXABLE"));
    expect(screen.getByTestId("valuation-chart-change").textContent).toBe("+$500.00 ▲ (+25.00%)");
    expect(tile("Taxable").getAttribute("aria-checked")).toBe("true");
    expect(tile("Balance").getAttribute("aria-checked")).toBe("false");
    expect(tile("Taxable").querySelector(".so-lamp")?.getAttribute("data-lamp")).toBe("lit");
  });

  it("lists Holdings under the table, following the tiles, its total the chosen tile's value from the same snapshot (#104, #112)", async () => {
    renderList();
    await waitFor(() => expect(screen.getByTestId("holdings-total").textContent).toBe("$3,960.00"));
    expect(screen.getByTestId("holdings-total").textContent).toBe(tileValue("total"));
    expect(screen.getByRole("table", { name: "Holdings · Balance" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "VTI" }));
    expect(screen.getAllByTestId("holding-line").map((l) => l.querySelector("th")?.textContent)).toEqual(["Main", "Paper IRA"]);

    const asked = vi.mocked(apiGet).mock.calls.length;
    fireEvent.click(tile("Retirement"));
    await screen.findByRole("table", { name: "Holdings · Retirement" });
    // The group's Holdings came with its tile's value: choosing it asks the server for nothing.
    expect(vi.mocked(apiGet).mock.calls.slice(asked).map(([path]) => path)).not.toContain("/api/portfolios/values");
    await waitFor(() => expect(screen.getByTestId("holdings-total").textContent).toBe("$1,460.00"));
    expect(screen.getByTestId("holdings-total").textContent).toBe(tileValue("retirement"));
    // Only the IRA's share of VTI, and the cash row is the group's cash.
    expect(within(screen.getByTestId("holdings")).getAllByTestId("holding-row").map((r) => r.querySelector("td.accounts-col-num:nth-of-type(4)")?.textContent)).toEqual([
      "$750.00",
      "$710.00",
    ]);

    // Charting a Portfolio leaves no tile chosen: Balance's Holdings again.
    fireEvent.click(screen.getByRole("button", { name: "Kids" }));
    await screen.findByRole("table", { name: "Holdings · Balance" });
  });

  it("moves the choice among the tiles with the arrow keys, one tab stop for the group (#96)", async () => {
    renderList();
    await screen.findByRole("radiogroup", { name: "Chart" });
    const tabStops = () => screen.getAllByRole("radio").filter((r) => r.tabIndex === 0);
    expect(tabStops()).toEqual([tile("Balance")]);

    tile("Balance").focus();
    fireEvent.keyDown(tile("Balance"), { key: "ArrowRight" });
    expect(tile("Taxable").getAttribute("aria-checked")).toBe("true");
    expect(document.activeElement).toBe(tile("Taxable"));
    await waitFor(() => expect(screen.getByTestId("valuation-chart-label").textContent).toBe("TAXABLE"));

    fireEvent.keyDown(tile("Taxable"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(tile("Retirement"));
    fireEvent.keyDown(tile("Retirement"), { key: "End" });
    expect(document.activeElement).toBe(tile("Other"));
    // It wraps round, both ways.
    fireEvent.keyDown(tile("Other"), { key: "ArrowRight" });
    expect(document.activeElement).toBe(tile("Balance"));
    fireEvent.keyDown(tile("Balance"), { key: "ArrowUp" });
    expect(document.activeElement).toBe(tile("Other"));
    expect(tile("Other").getAttribute("aria-checked")).toBe("true");
    expect(tabStops()).toEqual([tile("Other")]);
    fireEvent.keyDown(tile("Other"), { key: "Home" });
    expect(tile("Balance").getAttribute("aria-checked")).toBe("true");
  });

  it("checks no tile while a Portfolio is charted, and keeps the group's tab stop on Balance (#96)", async () => {
    renderList();
    fireEvent.click(await screen.findByRole("button", { name: "Main" }));
    await waitFor(() => expect(screen.getByTestId("valuation-chart-label").textContent).toBe("MAIN"));
    expect(screen.getAllByRole("radio").filter((r) => r.getAttribute("aria-checked") === "true")).toEqual([]);
    expect(screen.getAllByRole("radio").filter((r) => r.tabIndex === 0)).toEqual([tile("Balance")]);
  });

  it("shows Balance's tile as — until the server's groups load, then dims an empty group's tile rather than hiding it (#96, #112)", async () => {
    portfolios = [{ id: 1, name: "Main", accountType: "taxable", ...manual }];
    let loadValues: (v: unknown) => void = () => {};
    vi.mocked(apiGet).mockImplementation(async (path: string) => {
      if (path === "/api/portfolios") return portfolios;
      if (path === "/api/portfolios/values") return new Promise((resolve) => (loadValues = resolve));
      if (path.startsWith("/api/portfolios/valuations?range=")) return history;
      return [];
    });
    renderList();
    await screen.findByRole("radiogroup", { name: "Chart" });
    // The groups are the server's: until they come, Balance alone, and the Portfolios under no group.
    expect(screen.getAllByRole("radio")).toEqual([tile("Balance")]);
    expect(tileValue("total")).toBe("—");
    expect(screen.queryAllByTestId("account-group-head")).toEqual([]);
    expect(within(rowOf("Main")).getByTestId("account-value").textContent).toBe("—");
    loadValues(snapshot([value(1, 100, 0)], { taxable: [1], retirement: [], other: [] }));
    await waitFor(() => expect(tileValue("total")).toBe("$100.00"));
    expect(["taxable", "retirement", "other"].map(tileValue)).toEqual(["$100.00", "$0.00", "$0.00"]);
    expect(tile("Retirement").hasAttribute("data-empty")).toBe(true);
    expect(tile("Other").hasAttribute("data-empty")).toBe(true);
    expect(tile("Taxable").hasAttribute("data-empty")).toBe(false);
    expect(tile("Balance").hasAttribute("data-empty")).toBe(false);
  });

  it("shows the totals and groups the server gives, adding up nothing of its own (#112)", async () => {
    // A snapshot whose group totals aren't its Portfolios' values summed: the page shows the server's.
    const given = snapshot(
      [value(1, 2000, 500), value(2, 710, 1000), value(3, 0, -250), value(4, 0, 0)],
      // The server's grouping, whatever the Portfolios' Account Types say: Kids under Taxable.
      { taxable: [4, 1], retirement: [2, 3], other: [] }
    );
    values = { ...given, total: 1234, groups: given.groups.map((g) => (g.id === "taxable" ? { ...g, total: 99 } : g)) };
    renderList();
    await waitFor(() => expect(tileValue("total")).toBe("$1,234.00"));
    expect(tileValue("taxable")).toBe("$99.00");
    expect(screen.getAllByTestId("account-group-head").map((h) => h.textContent)).toEqual(["Taxable$99.00", "Retirement$1,460.00"]);
    expect(within(screen.getByTestId("account-group-taxable")).getAllByTestId("account-row").map((r) => r.querySelector("button")?.textContent)).toEqual(["Kids", "Main"]);
  });

  it("says a loss by sign and down arrow, never by colour (#96)", async () => {
    // Worth $2,700 now, down from $3,000 at the range's start.
    values = snapshot([value(1, 2000, 500), value(2, 0, 200), value(3, 0, 0), value(4, 0, 0)]);
    vi.mocked(apiGet).mockImplementation(async (path: string) => {
      if (path === "/api/portfolios") return portfolios;
      if (path === "/api/portfolios/values") return values;
      if (path.startsWith("/api/portfolios/valuations?range="))
        return { ...history, total: [point("2026-12-01", 3000), live(2700)], totalChange: { change: -300, percent: -10 } };
      return [];
    });
    renderList();
    const change = await screen.findByTestId("valuation-chart-change");
    await waitFor(() => expect(change.textContent).toBe("−$300.00 ▼ (−10.00%)"));
    expect(change.className).not.toMatch(/\b(up|down)\b/);
    for (const path of screen.getByTestId("accounts-list").querySelectorAll("path")) {
      expect(path.getAttribute("stroke")).not.toMatch(/--(up|down)\b/);
    }
  });

  it("shows a valuation history that couldn't load in place, as a board error (#96)", async () => {
    vi.mocked(apiGet).mockImplementation(async (path: string) => {
      if (path === "/api/portfolios") return portfolios;
      if (path === "/api/portfolios/values") return values;
      if (path.startsWith("/api/portfolios/valuations?range=")) throw new Error("History unavailable");
      return [];
    });
    renderList();
    const error = await screen.findByText("History unavailable");
    expect(error.closest(".so-error")?.getAttribute("role")).toBe("alert");
  });

  it("charts the balance over time, ending at today's live balance, with its change in dollars and percent (#56)", async () => {
    renderList();
    // From the $3,000 stored on Dec 1 to the $3,960 the server read as today's live value, the Balance tile's.
    await waitFor(() => expect(screen.getByTestId("valuation-chart-change").textContent).toBe("+$960.00 ▲ (+32.00%)"));
    expect(screen.getByTestId("valuation-chart-label").textContent).toBe("BALANCE");
    // The chart's readout is the tile's balance, read out as live, never the last stored close.
    expect(tileValue("total")).toBe("$3,960.00");
    expect(screen.getByTestId("valuation-chart-readout").textContent).toMatch(/^\$3,960\.00 .* · live$/);
    // The gap on Dec 3 is drawn straight across: one unbroken line through the three stored days and today.
    const lines = screen.getByTestId("valuation-chart").querySelectorAll("path");
    expect(lines).toHaveLength(1);
    expect(lines[0].getAttribute("d")?.match(/[ML]/g)).toEqual(["M", "L", "L", "L"]);
    expect(screen.getAllByTestId("account-sparkline")).toHaveLength(4);
  });

  it("charts history as the server reads it, adding no live point of its own (#110)", async () => {
    // A history with no live point: the chart ends at the last stored close, though the tile is live.
    vi.mocked(apiGet).mockImplementation(async (path: string) => {
      if (path === "/api/portfolios") return portfolios;
      if (path === "/api/portfolios/values") return values;
      if (path.startsWith("/api/portfolios/valuations?range="))
        return { ...history, total: [point("2026-12-01", 3000), point("2026-12-04", 3300)], totalChange: { change: 300, percent: 10 } };
      return [];
    });
    renderList();
    await waitFor(() => expect(tileValue("total")).toBe("$3,960.00"));
    await waitFor(() => expect(screen.getByTestId("valuation-chart-change").textContent).toBe("+$300.00 ▲ (+10.00%)"));
    expect(screen.getByTestId("valuation-chart-readout").textContent).toMatch(/^\$3,300\.00 /);
    expect(screen.queryByTestId("valuation-chart-live")).toBeNull();
  });

  it("asks for the history again each time the values load, so its live point is read after their sync (#110)", async () => {
    let loadValues: (v: unknown) => void = () => {};
    vi.mocked(apiGet).mockImplementation(async (path: string) => {
      if (path === "/api/portfolios") return portfolios;
      if (path === "/api/portfolios/values") return new Promise((resolve) => (loadValues = resolve));
      if (path.startsWith("/api/portfolios/valuations?range=")) return history;
      return [];
    });
    const historyReads = () => vi.mocked(apiGet).mock.calls.filter(([path]) => String(path).startsWith("/api/portfolios/valuations?range=")).length;
    renderList();
    await screen.findByTestId("valuation-chart-change");
    expect(historyReads()).toBe(1);
    loadValues(values);
    await waitFor(() => expect(historyReads()).toBe(2));
  });

  it("charts a group or a Portfolio when it is chosen, and asks for another range (#56)", async () => {
    renderList();
    fireEvent.click(await screen.findByRole("radio", { name: /^Retirement/ }));
    await waitFor(() => expect(screen.getByTestId("valuation-chart-label").textContent).toBe("RETIREMENT"));
    // From $1,000 on Dec 1 to the $1,460 the IRA and the Roth are worth now.
    expect(screen.getByTestId("valuation-chart-change").textContent).toBe("+$460.00 ▲ (+46.00%)");

    fireEvent.click(screen.getByRole("button", { name: "Main" }));
    await waitFor(() => expect(screen.getByTestId("valuation-chart-label").textContent).toBe("MAIN"));
    expect(screen.getByTestId("valuation-chart-change").textContent).toBe("+$500.00 ▲ (+25.00%)");

    // No Daily Valuations yet: today's live value alone, with no change to tell.
    fireEvent.click(screen.getByRole("button", { name: "My Roth" }));
    // The readout flips in: what its value reads is its screen reader copy while it flips, its text after.
    const readValue = () => {
      const flap = screen.getByTestId("valuation-chart-readout").querySelector(".so-flip-text");
      return flap?.querySelector(".sr-only")?.textContent ?? flap?.textContent;
    };
    await waitFor(() => expect(readValue()).toBe("-$250.00"));
    expect(screen.getByTestId("valuation-chart-live")).toBeTruthy();
    expect(screen.queryByTestId("valuation-chart-change")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "YTD" }));
    await waitFor(() => expect(apiGet).toHaveBeenCalledWith("/api/portfolios/valuations?range=YTD"));
  });

  it("says a backfilled day is approximate (#57)", async () => {
    const backfilled = [point("2026-12-01", 3000, true), point("2026-12-02", 3100, true), point("2026-12-03", 3200), point("2026-12-04", 3300)];
    vi.mocked(apiGet).mockImplementation(async (path: string) => {
      if (path === "/api/portfolios") return portfolios;
      if (path === "/api/portfolios/values") return values;
      if (path.startsWith("/api/portfolios/valuations?range=")) return { ...history, total: [...backfilled, live(3960)] };
      return [];
    });
    renderList();
    await waitFor(() => expect(screen.getByTestId("valuation-chart").querySelectorAll("path")).toHaveLength(2));
    const [dashed, solid] = screen.getByTestId("valuation-chart").querySelectorAll("path");
    expect(dashed.getAttribute("stroke-dasharray")).toBe("4 3");
    expect(solid.getAttribute("stroke-dasharray")).toBeNull();
    // The latest day is live; the legend says what the dashes mean.
    expect(screen.queryByTestId("valuation-chart-approximate")).toBeNull();
    expect(screen.getByText("dashed: backfilled, approximate")).toBeTruthy();
  });

  describe("New Portfolio and the panels (#98)", () => {
    it("opens New Portfolio's panel under the table, which makes a Portfolio of the type chosen, taxable unless another is", async () => {
      vi.mocked(apiPost).mockImplementation(async (_path, body) => ({ id: 5, ...(body as object) }));
      renderList();
      const open = await screen.findByRole("button", { name: "New Portfolio" });
      expect(screen.queryByTestId("new-portfolio")).toBeNull();
      fireEvent.click(open);
      const panel = screen.getByTestId("new-portfolio");
      expect(document.activeElement).toBe(within(panel).getByRole("heading", { name: "New Portfolio" }));
      const add = within(panel).getByRole("button", { name: "Add" }) as HTMLButtonElement;
      expect(add.className).toContain("so-btn-primary");
      expect(panel.querySelectorAll(".so-btn-primary")).toHaveLength(1);
      expect(add.disabled).toBe(true);

      const typeSelect = screen.getByLabelText("New Portfolio's Account Type") as HTMLSelectElement;
      expect(typeSelect.value).toBe("taxable");
      fireEvent.change(screen.getByLabelText("New Portfolio's name"), { target: { value: " Work 401k " } });
      fireEvent.change(typeSelect, { target: { value: "401k" } });
      fireEvent.click(add);
      await waitFor(() => expect(apiPost).toHaveBeenCalledWith("/api/portfolios", { name: "Work 401k", accountType: "401k" }));
      expect((await within(panel).findByRole("status")).textContent).toBe("✓ Added Work 401k.");

      fireEvent.keyDown(screen.getByLabelText("New Portfolio's name"), { key: "Escape" });
      expect(screen.queryByTestId("new-portfolio")).toBeNull();
      expect(document.activeElement).toBe(open);
    });

    it("keeps one panel open at a time: an Edit panel closes New Portfolio's, asking first while its name is unsaved", async () => {
      const confirm = vi.fn(() => false);
      vi.stubGlobal("confirm", confirm);
      onTestFinished(() => {
        vi.unstubAllGlobals();
      });
      renderList();
      fireEvent.click(await screen.findByRole("button", { name: "New Portfolio" }));
      fireEvent.change(screen.getByLabelText("New Portfolio's name"), { target: { value: "Work" } });
      fireEvent.click(screen.getByRole("button", { name: "Edit Main" }));
      expect(confirm).toHaveBeenCalled();
      expect(screen.queryByTestId("edit-panel")).toBeNull();
      confirm.mockReturnValue(true);
      fireEvent.click(screen.getByRole("button", { name: "Edit Main" }));
      expect(screen.getByTestId("edit-panel")).toBeTruthy();
      expect(screen.queryByTestId("new-portfolio")).toBeNull();
    });

    it("tells the page's leave guard while a panel has unsaved edits, and when they're gone", async () => {
      const report = vi.fn();
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <UnsavedEditsContext.Provider value={report}>
          <QueryClientProvider client={client}>
            <AccountsList />
          </QueryClientProvider>
        </UnsavedEditsContext.Provider>
      );
      fireEvent.click(await screen.findByRole("button", { name: "Edit Main" }));
      fireEvent.change(screen.getByLabelText("Main's Cash Balance"), { target: { value: "9" } });
      expect(report).toHaveBeenLastCalledWith(true);
      fireEvent.click(screen.getByRole("button", { name: "Discard" }));
      expect(report).toHaveBeenLastCalledWith(false);
    });

    it("saves an Edit panel's Account Type and Cash Balance, then lists the Portfolios, their values and history again", async () => {
      renderList();
      fireEvent.click(await screen.findByRole("button", { name: "Edit Main" }));
      const asked = vi.mocked(apiGet).mock.calls.length;
      fireEvent.change(screen.getByLabelText("Main's Account Type"), { target: { value: "401k" } });
      fireEvent.change(screen.getByLabelText("Main's Cash Balance"), { target: { value: "900" } });
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(apiPatch).toHaveBeenCalledWith("/api/portfolios/1", { accountType: "401k", cashBalance: 900 }));
      await waitFor(() => {
        const again = vi.mocked(apiGet).mock.calls.slice(asked).map(([path]) => path);
        expect(again).toEqual(expect.arrayContaining(["/api/portfolios", "/api/portfolios/values", "/api/portfolios/valuations?range=1Y"]));
      });
    });

    it("keeps an Edit panel open, saying it saved, when its new Account Type moves the row to another group", async () => {
      vi.mocked(apiPatch).mockImplementation(async (_path, body) => {
        portfolios = portfolios.map((p) => ((p as { id: number }).id === 1 ? { ...(p as object), ...(body as object) } : p));
        // The server groups it under Retirement now, after the IRAs.
        values = snapshot((values as { portfolios: Value[] }).portfolios, { taxable: [], retirement: [2, 3, 1], other: [4] });
        return portfolios[0];
      });
      renderList();
      fireEvent.click(await screen.findByRole("button", { name: "Edit Main" }));
      fireEvent.change(screen.getByLabelText("Main's Account Type"), { target: { value: "401k" } });
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(within(screen.getByTestId("account-group-retirement")).queryByRole("button", { name: "Main" })).toBeTruthy());
      const panel = screen.getByTestId("edit-panel");
      expect(panel.closest("tbody")).toBe(screen.getByTestId("account-group-retirement"));
      expect(within(panel).getByRole("status").textContent).toBe("✓ Saved");
      expect((screen.getByLabelText("Main's Account Type") as HTMLSelectElement).value).toBe("401k");
    });

    it("with no Portfolios, explains them in one line, with New Portfolio's panel open and no chart or tiles", async () => {
      portfolios = [];
      values = snapshot([], { taxable: [], retirement: [], other: [] });
      renderList();
      expect((await screen.findByTestId("accounts-empty")).textContent).toMatch(/^A Portfolio holds/);
      const panel = screen.getByTestId("new-portfolio");
      expect(within(panel).getByRole("button", { name: "Add" }).className).toContain("so-btn-primary");
      // It's the page's one panel: it stays open, and takes no focus on its own.
      expect(within(panel).queryByRole("button", { name: "Close" })).toBeNull();
      expect(document.activeElement).toBe(document.body);
      expect(screen.queryByRole("button", { name: "New Portfolio" })).toBeNull();
      expect(screen.queryByTestId("valuation-chart")).toBeNull();
      expect(screen.queryByRole("radiogroup")).toBeNull();
      expect(screen.queryByRole("table")).toBeNull();

      // Adding the first Portfolio lists it, and the panel stays open saying so.
      vi.mocked(apiPost).mockImplementation(async (_path, body) => {
        const made = { id: 5, ...manual, ...(body as object) };
        portfolios = [made];
        return made;
      });
      fireEvent.change(screen.getByLabelText("New Portfolio's name"), { target: { value: "Main" } });
      fireEvent.click(within(panel).getByRole("button", { name: "Add" }));
      await screen.findByRole("table", { name: "Portfolios" });
      expect(screen.queryByTestId("accounts-empty")).toBeNull();
      expect(within(screen.getByTestId("new-portfolio")).getByRole("status").textContent).toBe("✓ Added Main.");
    });
  });

  describe("Link account (#227)", () => {
    const accounts = [
      { id: "PAPER-IRA", name: "Paper IRA", environment: "sandbox", accountType: "traditional_ira", accountTypeSource: "broker", linkedPortfolioId: 2 },
      { id: "PAPER-MARGIN", name: "Paper margin", environment: "sandbox", accountType: "taxable", accountTypeSource: "broker", linkedPortfolioId: null },
    ];
    const margin = { id: 5, name: "Paper margin", accountType: "taxable", link: { ...link, accountId: "PAPER-MARGIN", accountName: "Paper margin" }, cashBalance: null, cashUpdatedAt: null };
    /** The stubbed API, with the paper broker's accounts, and POST /api/portfolios/linked adding `margin`, worth `worth`. */
    function stubLinking(worth: number, before: Value[]) {
      const get = vi.mocked(apiGet).getMockImplementation()!;
      vi.mocked(apiGet).mockImplementation(async (path: string) => (path === "/api/brokers/paper-broker/accounts" ? accounts : get(path)));
      vi.mocked(apiPost).mockImplementation(async (path) => {
        if (path !== "/api/portfolios/linked") return {};
        portfolios = [...portfolios, margin];
        values = snapshot([...before, value(5, worth, 0)], { ...GROUPS, taxable: [...GROUPS.taxable, 5] });
        accounts[1] = { ...accounts[1], linkedPortfolioId: 5 };
        return margin;
      });
      onTestFinished(() => {
        accounts[1] = { ...accounts[1], linkedPortfolioId: null };
      });
    }

    it("opens the Portfolio widget's Link form in its panel under the table, one panel at a time", async () => {
      const get = vi.mocked(apiGet).getMockImplementation()!;
      vi.mocked(apiGet).mockImplementation(async (path: string) => (path === "/api/brokers/paper-broker/accounts" ? accounts : get(path)));
      renderList();
      const open = await screen.findByRole("button", { name: "Link account" });
      expect(screen.queryByTestId("link-account-panel")).toBeNull();
      fireEvent.click(open);
      const panel = screen.getByTestId("link-account-panel");
      expect(open.getAttribute("aria-expanded")).toBe("true");
      expect(document.activeElement).toBe(within(panel).getByRole("heading", { name: "Link account" }));
      expect(within(panel).getByTestId("link-account")).toBeTruthy();

      fireEvent.click(screen.getByRole("button", { name: "New Portfolio" }));
      await waitFor(() => expect(screen.queryByTestId("link-account-panel")).toBeNull());
      expect(screen.getByTestId("new-portfolio")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Import positions CSV" }));
      fireEvent.click(screen.getByRole("button", { name: "Link account" }));
      await waitFor(() => expect(screen.queryByTestId("positions-import")).toBeNull());

      fireEvent.keyDown(screen.getByRole("heading", { name: "Link account" }), { key: "Escape" });
      expect(screen.queryByTestId("link-account-panel")).toBeNull();
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Link account" }));
    });

    it("links an account through POST /api/portfolios/linked, listing the new Linked Portfolio in the table, tiles and balance at once", async () => {
      const before = [value(1, 2000, 500, "2026-12-01T15:00:00.000Z"), value(2, 710, 1000, "2026-12-14T15:00:00.000Z"), value(3, 0, -250), value(4, 0, 0)];
      stubLinking(1000, before);
      renderList();
      await waitFor(() => expect(tileValue("total")).toBe("$3,960.00"));
      fireEvent.click(await screen.findByRole("button", { name: "Link account" }));
      const panel = screen.getByTestId("link-account-panel");
      // The account already linked can't be picked; the other one is.
      const link = await within(panel).findByRole("button", { name: "LINK" });
      await waitFor(() => expect((link as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(link);
      await waitFor(() =>
        expect(apiPost).toHaveBeenCalledWith("/api/portfolios/linked", { brokerId: "paper-broker", accountId: "PAPER-MARGIN", accountType: "taxable" })
      );
      expect((await within(panel).findByRole("status")).textContent).toBe("✓ Linked Paper margin.");
      await waitFor(() => expect(rowOf("Paper margin")).toBeTruthy());
      await waitFor(() => expect(tileValue("total")).toBe("$4,960.00"));
      expect(tileValue("taxable")).toBe("$3,500.00");
      // The panel stays open, and every account at the Broker is now linked.
      expect(await within(panel).findByText("Every account at this Broker is already linked.")).toBeTruthy();
    });

    it("says so when no Broker is switched on", async () => {
      const get = vi.mocked(apiGet).getMockImplementation()!;
      vi.mocked(apiGet).mockImplementation(async (path: string) => (path === "/api/brokers" ? [{ id: "paper-broker", name: "Paper broker", enabled: false }] : get(path)));
      renderList();
      fireEvent.click(await screen.findByRole("button", { name: "Link account" }));
      const panel = screen.getByTestId("link-account-panel");
      expect((await within(panel).findByTestId("link-account")).textContent).toBe(
        "No Broker is switched on. Switch on a Broker Plugin (such as the paper broker) in Settings."
      );
    });

    it("is offered on the empty page beside New Portfolio's panel, and lists the first Portfolio it links", async () => {
      portfolios = [];
      values = snapshot([], { taxable: [], retirement: [], other: [] });
      stubLinking(1000, []);
      renderList();
      await screen.findByTestId("accounts-empty");
      expect(screen.getByTestId("new-portfolio")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Link account" }));
      expect(screen.queryByTestId("new-portfolio")).toBeNull();
      const panel = screen.getByTestId("link-account-panel");
      const link = await within(panel).findByRole("button", { name: "LINK" });
      await waitFor(() => expect((link as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(link);
      await screen.findByRole("table", { name: "Portfolios" });
      expect(screen.queryByTestId("accounts-empty")).toBeNull();
      expect(within(screen.getByTestId("link-account-panel")).getByRole("status").textContent).toBe("✓ Linked Paper margin.");
    });
  });

  describe("Import positions CSV (#103)", () => {
    it("opens its panel beside New Portfolio's button, one panel at a time", async () => {
      renderList();
      const open = await screen.findByRole("button", { name: "Import positions CSV" });
      fireEvent.click(open);
      const panel = await screen.findByTestId("positions-import");
      expect(within(panel).getByRole("heading", { name: "Import positions CSV" })).toBeTruthy();
      expect(open.getAttribute("aria-expanded")).toBe("true");
      fireEvent.click(screen.getByRole("button", { name: "New Portfolio" }));
      await waitFor(() => expect(screen.queryByTestId("positions-import")).toBeNull());
    });

    it("marks the day a Portfolio's first import landed on the balance and its group, not on another group", async () => {
      vi.mocked(apiGet).mockImplementation(async (path: string) => {
        if (path === "/api/portfolios") return portfolios;
        if (path === "/api/portfolios/values") return values;
        if (path === "/api/brokers") return [];
        if (path.startsWith("/api/portfolios/valuations?range=")) return { ...history, marks: [{ portfolioId: 3, date: "2026-12-02", label: "My Roth added" }] };
        return [];
      });
      renderList();
      expect((await screen.findByTestId("valuation-chart-mark")).textContent).toBe("My Roth added");
      fireEvent.click(tile("Taxable"));
      await waitFor(() => expect(screen.queryByTestId("valuation-chart-mark")).toBeNull());
      fireEvent.click(tile("Retirement"));
      expect((await screen.findByTestId("valuation-chart-mark")).textContent).toBe("My Roth added");
    });
  });
});
