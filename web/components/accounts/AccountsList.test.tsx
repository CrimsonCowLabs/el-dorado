// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { apiGet, apiPatch, apiPost } from "../../lib/api";
import AccountsList from "./AccountsList";

// The Accounts page's Portfolios under their Account Type groups (ADR-0019, #54), each type
// changed in place, a Linked Portfolio's included: the real list in happy-dom against a stubbed API.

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
let values: unknown[];
let pendingActions: Record<number, unknown[]>;
// Valuation history (#56): the balance went from $3,000 to $3,300, with a gap on Dec 3.
const point = (date: string, value: number, backfilled = false) => ({ date, value, backfilled });
const history = {
  range: "1Y",
  from: "2025-12-14",
  total: [point("2026-12-01", 3000), point("2026-12-02", 3100), point("2026-12-04", 3300)],
  groups: [
    { id: "taxable", points: [point("2026-12-01", 2000), point("2026-12-04", 2500)] },
    { id: "retirement", points: [point("2026-12-01", 1000), point("2026-12-04", 800)] },
    { id: "other", points: [] },
  ],
  portfolios: [
    { id: 1, points: [point("2026-12-01", 2000), point("2026-12-04", 2500)] },
    { id: 2, points: [point("2026-12-01", 1000), point("2026-12-04", 800)] },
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

const namesIn = (groupId: string) =>
  within(screen.getByTestId(`account-group-${groupId}`))
    .getAllByTestId("account-row")
    .map((row) => row.querySelector(".font-bold")?.textContent);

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
    values = [value(1, 2000, 500, "2026-12-01T15:00:00.000Z"), value(2, 710, 1000, "2026-12-14T15:00:00.000Z"), value(3, 0, -250), value(4, 0, 0)];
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

  it("lists the Portfolios under Taxable, Retirement and Other, each with its Account Type", async () => {
    renderList();
    await screen.findByTestId("account-group-taxable");
    expect(screen.getAllByRole("heading").map((h) => h.textContent)).toEqual(["TAXABLE", "RETIREMENT", "OTHER"]);
    expect(namesIn("taxable")).toEqual(["Main"]);
    expect(namesIn("retirement")).toEqual(["Paper IRA", "My Roth"]);
    expect(namesIn("other")).toEqual(["Kids"]);
    expect((screen.getByLabelText("My Roth's Account Type") as HTMLSelectElement).value).toBe("roth_ira");
    expect((screen.getByLabelText("Kids's Account Type") as HTMLSelectElement).value).toBe("529");
    // A Linked Portfolio says which Broker account it follows.
    expect(screen.getByText("LINKED · Paper broker · Paper IRA (sandbox)")).toBeTruthy();
  });

  it("leaves out a group with no Portfolios", async () => {
    portfolios = [{ id: 1, name: "Main", accountType: "taxable", ...manual }];
    values = [value(1, 0, 0)];
    renderList();
    await screen.findByTestId("account-group-taxable");
    expect(screen.queryByTestId("account-group-retirement")).toBeNull();
    expect(screen.queryByTestId("account-group-other")).toBeNull();
  });

  it("changes a Portfolio's type, a Linked Portfolio's included, and lists it again", async () => {
    renderList();
    fireEvent.change(await screen.findByLabelText("Paper IRA's Account Type"), { target: { value: "roth_ira" } });
    await waitFor(() => expect(apiPatch).toHaveBeenCalledWith("/api/portfolios/2", { accountType: "roth_ira" }));
    await waitFor(() => expect(vi.mocked(apiGet).mock.calls.filter(([p]) => p === "/api/portfolios").length).toBeGreaterThan(1));
  });

  it("shows the balance, each group's subtotal, and each Portfolio's value (#55)", async () => {
    renderList();
    await waitFor(() => expect(tileValue("total")).toBe("$3,960.00"));
    expect(tileValue("taxable")).toBe("$2,500.00");
    expect(tileValue("retirement")).toBe("$1,460.00");
    expect(tileValue("other")).toBe("$0.00");
    const rowOf = (name: string) => screen.getAllByTestId("account-row").find((r) => r.querySelector(".font-bold")?.textContent === name)!;
    expect(within(rowOf("My Roth")).getByTestId("account-value").textContent).toBe("-$250.00");
    expect(within(rowOf("Kids")).getByTestId("account-value").textContent).toBe("$0.00");
    // A Linked Portfolio's cash is its Broker's, with when it was synced, and can't be set here.
    expect(within(rowOf("Paper IRA")).getByTestId("account-cash").textContent).toMatch(/^cash \$1,000\.00 · synced /);
    expect(screen.queryByLabelText("Paper IRA's Cash Balance")).toBeNull();
    // A manual one's says when it was set, or that it never was.
    expect(within(rowOf("Main")).getByTestId("account-cash").textContent).toMatch(/set /);
    expect(within(rowOf("Kids")).getByTestId("account-cash").textContent).toMatch(/never set/);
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
    fireEvent.click(await screen.findByRole("button", { name: "Chart Main's value" }));
    await waitFor(() => expect(screen.getByTestId("valuation-chart-label").textContent).toBe("MAIN"));
    expect(screen.getAllByRole("radio").filter((r) => r.getAttribute("aria-checked") === "true")).toEqual([]);
    expect(screen.getAllByRole("radio").filter((r) => r.tabIndex === 0)).toEqual([tile("Balance")]);
  });

  it("dims an empty group's tile rather than hiding it, and shows — until values load (#96)", async () => {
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
    expect(["total", "taxable", "retirement", "other"].map(tileValue)).toEqual(["—", "—", "—", "—"]);
    expect(tile("Retirement").hasAttribute("data-empty")).toBe(true);
    expect(tile("Other").hasAttribute("data-empty")).toBe(true);
    expect(tile("Taxable").hasAttribute("data-empty")).toBe(false);
    expect(tile("Balance").hasAttribute("data-empty")).toBe(false);
    loadValues([value(1, 100, 0)]);
    await waitFor(() => expect(tileValue("total")).toBe("$100.00"));
  });

  it("says a loss by sign and down arrow, never by colour (#96)", async () => {
    vi.mocked(apiGet).mockImplementation(async (path: string) => {
      if (path === "/api/portfolios") return portfolios;
      if (path === "/api/portfolios/values") return values;
      if (path.startsWith("/api/portfolios/valuations?range=")) return { ...history, total: [point("2026-12-01", 3000), point("2026-12-04", 2700)] };
      return [];
    });
    renderList();
    const change = await screen.findByTestId("valuation-chart-change");
    await waitFor(() => expect(change.textContent).toBe("-$300.00 ▼ (-10.00%)"));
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

  it("charts the balance over time, with its change in dollars and percent (#56)", async () => {
    renderList();
    await waitFor(() => expect(screen.getByTestId("valuation-chart-change").textContent).toBe("+$300.00 ▲ (+10.00%)"));
    expect(screen.getByTestId("valuation-chart-label").textContent).toBe("BALANCE");
    expect(screen.getByTestId("valuation-chart-readout").textContent).toMatch(/^\$3,300\.00/);
    // The gap on Dec 3 is drawn straight across: one unbroken line through the three days.
    const lines = screen.getByTestId("valuation-chart").querySelectorAll("path");
    expect(lines).toHaveLength(1);
    expect(lines[0].getAttribute("d")?.match(/[ML]/g)).toEqual(["M", "L", "L"]);
    expect(screen.getAllByTestId("account-sparkline")).toHaveLength(4);
  });

  it("charts a group or a Portfolio when it is chosen, and asks for another range (#56)", async () => {
    renderList();
    fireEvent.click(await screen.findByRole("radio", { name: /^Retirement/ }));
    await waitFor(() => expect(screen.getByTestId("valuation-chart-label").textContent).toBe("RETIREMENT"));
    expect(screen.getByTestId("valuation-chart-change").textContent).toBe("-$200.00 ▼ (-20.00%)");

    fireEvent.click(screen.getByRole("button", { name: "Chart Main's value" }));
    await waitFor(() => expect(screen.getByTestId("valuation-chart-label").textContent).toBe("MAIN"));
    expect(screen.getByTestId("valuation-chart-change").textContent).toBe("+$500.00 ▲ (+25.00%)");

    fireEvent.click(screen.getByRole("button", { name: "Chart My Roth's value" }));
    await waitFor(() => expect(screen.getByTestId("valuation-chart-empty")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "YTD" }));
    await waitFor(() => expect(apiGet).toHaveBeenCalledWith("/api/portfolios/valuations?range=YTD"));
  });

  it("says a backfilled day is approximate (#57)", async () => {
    const backfilled = [point("2026-12-01", 3000, true), point("2026-12-02", 3100, true), point("2026-12-03", 3200), point("2026-12-04", 3300)];
    vi.mocked(apiGet).mockImplementation(async (path: string) => {
      if (path === "/api/portfolios") return portfolios;
      if (path === "/api/portfolios/values") return values;
      if (path.startsWith("/api/portfolios/valuations?range=")) return { ...history, total: backfilled };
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

  it("rebuilds a manual Portfolio's history, not a Linked one's, and charts it again (#57)", async () => {
    vi.mocked(apiPost).mockImplementation(async () => ({ stored: ["2026-12-01", "2026-12-02"], skipped: [] }));
    renderList();
    fireEvent.click(await screen.findByRole("button", { name: "Rebuild Main's history" }));
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith("/api/portfolios/valuations/1/rebuild", {}));
    expect(await screen.findByText("Rebuilt 2 trading days.")).toBeTruthy();
    await waitFor(() => expect(vi.mocked(apiGet).mock.calls.filter(([p]) => p.startsWith("/api/portfolios/valuations")).length).toBeGreaterThan(1));
    expect(screen.queryByRole("button", { name: "Rebuild Paper IRA's history" })).toBeNull();
  });

  it("sets a manual Portfolio's Cash Balance, a negative one included, and asks for the values again", async () => {
    renderList();
    const input = await screen.findByLabelText("My Roth's Cash Balance");
    fireEvent.change(input, { target: { value: "-1,250.50" } });
    fireEvent.click(within(input.closest("form")!).getByRole("button", { name: "SET" }));
    await waitFor(() => expect(apiPatch).toHaveBeenCalledWith("/api/portfolios/3", { cashBalance: -1250.5 }));
    await waitFor(() => expect(vi.mocked(apiGet).mock.calls.filter(([p]) => p === "/api/portfolios/values").length).toBeGreaterThan(1));
  });

  it("confirms an AI-proposed Cash Balance, as changed, or rejects it", async () => {
    pendingActions = {
      3: [
        { id: 7, operation: "SET_CASH", payload: '{"cash":12000}', created_at: "x" },
        { id: 8, operation: "ADD", payload: "{}", created_at: "x" },
      ],
      4: [{ id: 9, operation: "SET_CASH", payload: '{"cash":10}', created_at: "x" }],
    };
    renderList();
    const proposed = await screen.findByLabelText("My Roth's proposed Cash Balance");
    expect((proposed as HTMLInputElement).value).toBe("12000");
    expect(screen.getAllByTestId("cash-proposal")).toHaveLength(2);
    fireEvent.change(proposed, { target: { value: "11500" } });
    fireEvent.click(within(proposed.closest("[data-testid=cash-proposal]") as HTMLElement).getByRole("button", { name: "CONFIRM" }));
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith("/api/portfolios/3/pending-actions/7/confirm", { cash: 11500 }));
    const kids = (await screen.findByLabelText("Kids's proposed Cash Balance")).closest("[data-testid=cash-proposal]") as HTMLElement;
    fireEvent.click(within(kids).getByRole("button", { name: "REJECT" }));
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith("/api/portfolios/4/pending-actions/9/reject", {}));
  });

  it("lists a statement's opening Transactions on the Portfolio's row, to confirm as changed or reject (#59)", async () => {
    const opening = (symbol: string, quantity: number, price: number) =>
      JSON.stringify({ symbol, side: "BUY", quantity, price, executed_at: "2026-03-31T12:00:00.000Z", instrument_type: "EQUITY", option_type: null, strike: null, expiration: null });
    pendingActions = {
      3: [
        { id: 11, operation: "ADD", payload: opening("AAPL", 10, 150), created_at: "2026-04-01T00:00:00Z" },
        { id: 12, operation: "ADD", payload: opening("VTI", 25.5, 200), created_at: "2026-04-01T00:00:00Z" },
        { id: 13, operation: "SET_CASH", payload: '{"cash":12345.67}', created_at: "2026-04-01T00:00:00Z" },
      ],
    };
    renderList();
    const proposals = await screen.findByTestId("transaction-proposals");
    expect(proposals.closest("[data-testid=account-row]")?.textContent).toContain("My Roth");
    expect(within(proposals).getByText("AI proposes 2 Transaction changes")).toBeTruthy();
    expect(screen.getAllByTestId("transaction-proposals")).toHaveLength(1);
    expect(screen.getAllByTestId("cash-proposal")).toHaveLength(1);

    const [aapl] = within(proposals).getAllByRole("button", { name: "CONFIRM" });
    fireEvent.change(within(proposals).getByDisplayValue("150"), { target: { value: "151.5" } });
    fireEvent.click(aapl);
    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith("/api/portfolios/3/pending-actions/11/confirm", {
        symbol: "AAPL",
        side: "BUY",
        quantity: 10,
        price: 151.5,
        executed_at: "2026-03-31T12:00:00.000Z",
        instrument_type: "EQUITY",
      })
    );
    fireEvent.click(within(proposals).getAllByRole("button", { name: "REJECT" })[1]);
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith("/api/portfolios/3/pending-actions/12/reject", {}));
  });

  it("makes a new Portfolio of the type chosen, taxable unless another is", async () => {
    renderList();
    const typeSelect = (await screen.findByLabelText("New Portfolio's Account Type")) as HTMLSelectElement;
    expect(typeSelect.value).toBe("taxable");
    fireEvent.change(screen.getByLabelText("New Portfolio's name"), { target: { value: " Work 401k " } });
    fireEvent.change(typeSelect, { target: { value: "401k" } });
    fireEvent.click(screen.getByRole("button", { name: "ADD" }));
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith("/api/portfolios", { name: "Work 401k", accountType: "401k" }));
  });
});
