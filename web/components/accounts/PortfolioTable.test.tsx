// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { apiGet, apiPatch, apiPost } from "../../lib/api";
import { accountBalances, type PortfolioValue } from "../../lib/accountBalances";
import type { Portfolio } from "../../lib/linkedPortfolio";
import type { ChartSelection, ValuationHistory } from "../../lib/valuationHistory";
import PortfolioTable from "./PortfolioTable";

// The Accounts page's Portfolio table (#97): one row per Portfolio under Taxable, Retirement and
// Other, each with its lamp, Account Type, sparkline, value, change over the range, cash and how
// old that cash is; a row charts its Portfolio. Until the Edit panel (#98), each row's Edit opens
// its cash, Account Type, Rebuild history and proposal controls under it. Rendered in happy-dom
// against a stubbed API, as on the page.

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
const manual = { link: null, cashBalance: 0, cashUpdatedAt: null };
const value = (id: number, positionsValue: number, cash: number, cashAsOf: string | null = null): PortfolioValue => ({
  id,
  positionsValue,
  cash,
  cashAsOf,
  value: positionsValue + cash,
});
const point = (date: string, value: number) => ({ date, value, backfilled: false });

let portfolios: Portfolio[];
let values: PortfolioValue[] | null;
let pendingActions: Record<number, unknown[]>;
let history: ValuationHistory;

function renderTable({
  selection = { kind: "total" } as ChartSelection,
  valuesFailed = false,
  onSelect = vi.fn(),
  onChanged = vi.fn(),
  onRebuilt = vi.fn(),
} = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const { groups } = accountBalances(portfolios, values ?? []);
  const table = (s: ChartSelection) => (
    <QueryClientProvider client={client}>
      <PortfolioTable
        groups={groups}
        valuesLoaded={values !== null}
        valuesFailed={valuesFailed}
        brokers={[{ id: "paper-broker", name: "Paper broker", enabled: true }]}
        history={history}
        selection={s}
        onSelect={onSelect}
        onChanged={onChanged}
        onRebuilt={onRebuilt}
      />
    </QueryClientProvider>
  );
  const view = render(table(selection));
  return { onSelect, onChanged, onRebuilt, rerender: (s: ChartSelection) => view.rerender(table(s)) };
}

const rowOf = (name: string) => screen.getByRole("button", { name: `Chart ${name}` }).closest("tr")!;
const namesIn = (groupId: string) =>
  within(screen.getByTestId(`account-group-${groupId}`))
    .getAllByTestId("account-row")
    .map((row) => row.querySelector("th[scope=row] button")?.textContent);
const lampOf = (name: string) => rowOf(name).querySelector(".so-lamp")!.getAttribute("data-lamp");
const cell = (name: string, testId: string) => within(rowOf(name)).getByTestId(testId).textContent;
const openEdit = (name: string) => fireEvent.click(screen.getByRole("button", { name: `Edit ${name}` }));

describe("PortfolioTable", () => {
  beforeEach(() => {
    portfolios = [
      { id: 1, name: "Main", accountType: "taxable", ...manual, cashBalance: 500, cashUpdatedAt: "2026-12-01T15:00:00.000Z" },
      { id: 2, name: "Paper IRA", accountType: "traditional_ira", link, cashBalance: null, cashUpdatedAt: null },
      { id: 3, name: "My Roth", accountType: "roth_ira", ...manual },
      { id: 4, name: "Kids", accountType: "529", ...manual },
    ] as Portfolio[];
    // Main holds $2,000 of Positions and $500 cash; the Linked IRA $710 and $1,000 its Broker reports;
    // the Roth is only a margin debit; Kids is empty.
    values = [value(1, 2000, 500, "2026-12-01T15:00:00.000Z"), value(2, 710, 1000, "2026-12-14T15:00:00.000Z"), value(3, 0, -250), value(4, 0, 0)];
    history = {
      range: "1Y",
      from: "2025-12-14",
      total: [],
      groups: [],
      portfolios: [
        { id: 1, points: [point("2026-12-01", 2000), point("2026-12-04", 2500)] },
        { id: 2, points: [point("2026-12-01", 1000), point("2026-12-04", 800)] },
        { id: 4, points: [point("2026-12-01", 0), point("2026-12-04", 0)] },
      ],
    };
    pendingActions = {};
    vi.mocked(apiGet).mockImplementation(async (path: string) => {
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

  describe("grouping", () => {
    it("lists the Portfolios in one table under Taxable, Retirement and Other, each heading with its subtotal", () => {
      renderTable();
      const table = screen.getByRole("table", { name: "Portfolios" });
      const heads = within(table.querySelector("thead")!).getAllByRole("columnheader").map((h) => h.textContent);
      expect(heads).toEqual(["State", "Portfolio", "Account Type", "Trend", "Value", "Change", "Cash", "Cash as of", "Edit"]);
      expect(within(table).getAllByTestId("account-group-head").map((h) => h.textContent)).toEqual([
        "Taxable$2,500.00",
        "Retirement$1,460.00",
        "Other$0.00",
      ]);
      expect(namesIn("taxable")).toEqual(["Main"]);
      expect(namesIn("retirement")).toEqual(["Paper IRA", "My Roth"]);
      expect(namesIn("other")).toEqual(["Kids"]);
      // Each group's rows are a row group named by its heading.
      expect(within(table).getByRole("rowgroup", { name: /^Retirement/ })).toBe(screen.getByTestId("account-group-retirement"));
    });

    it("leaves out a group with no Portfolios", () => {
      portfolios = [portfolios[0]];
      renderTable();
      expect(screen.getByTestId("account-group-taxable")).toBeTruthy();
      expect(screen.queryByTestId("account-group-retirement")).toBeNull();
      expect(screen.queryByTestId("account-group-other")).toBeNull();
    });

    it("shows each Portfolio's Account Type, value and cash, and — until the values load", () => {
      renderTable();
      expect(cell("My Roth", "account-type")).toBe("Roth IRA");
      expect(cell("Kids", "account-type")).toBe("529 plan");
      expect(cell("Main", "account-value")).toBe("$2,500.00");
      expect(cell("My Roth", "account-value")).toBe("-$250.00");
      expect(cell("Paper IRA", "account-cash")).toBe("$1,000.00");
      cleanup();
      values = null;
      renderTable();
      expect(cell("Main", "account-value")).toBe("—");
      expect(cell("Main", "account-cash")).toBe("—");
      expect(screen.getAllByTestId("account-group-head")[0].textContent).toBe("Taxable—");
    });

    it("says what a Linked Portfolio is linked to, and how old each Portfolio's cash is", () => {
      renderTable();
      expect(within(rowOf("Paper IRA")).getByText("LINKED · Paper broker · Paper IRA (sandbox)")).toBeTruthy();
      expect(cell("Paper IRA", "account-cash-as-of")).toMatch(/^synced /);
      expect(cell("Main", "account-cash-as-of")).toMatch(/^set /);
      expect(cell("Kids", "account-cash-as-of")).toBe("never set");
      cleanup();
      values = values!.map((v) => (v.id === 2 ? { ...v, cashAsOf: null } : v));
      renderTable();
      expect(cell("Paper IRA", "account-cash-as-of")).toBe("not synced yet");
    });
  });

  describe("lamps", () => {
    it("lights a row's lamp while AI proposals wait on its Portfolio, and leaves the others unlit", async () => {
      pendingActions = { 3: [{ id: 7, operation: "SET_CASH", payload: '{"cash":12000}', created_at: "x" }] };
      renderTable();
      await waitFor(() => expect(lampOf("My Roth")).toBe("lit"));
      expect(within(rowOf("My Roth")).getByText("AI proposals waiting")).toBeTruthy();
      expect(lampOf("Main")).toBe("unlit");
      expect(lampOf("Paper IRA")).toBe("unlit");
    });

    it("shows a glass lamp on a row whose value couldn't load", () => {
      values = null;
      renderTable({ valuesFailed: true });
      expect(lampOf("Main")).toBe("unknown");
      expect(within(rowOf("Main")).getByText("Value couldn't load")).toBeTruthy();
      expect(cell("Main", "account-value")).toBe("—");
    });
  });

  describe("the change column", () => {
    it("says each Portfolio's change over the range by sign and arrow, never by colour", () => {
      renderTable();
      expect(cell("Main", "account-change")).toBe("+$500.00 ▲ +25.00%");
      expect(cell("Paper IRA", "account-change")).toBe("-$200.00 ▼ -20.00%");
      expect(cell("Kids", "account-change")).toBe("$0.00");
      // No history in the range: nothing to say.
      expect(cell("My Roth", "account-change")).toBe("—");
      for (const el of rowOf("Paper IRA").querySelectorAll("*")) expect(el.getAttribute("class") ?? "").not.toMatch(/\b(up|down)\b/);
    });

    it("draws each sparkline steel, and the charted Portfolio's amber", () => {
      renderTable({ selection: { kind: "portfolio", id: 1 } });
      const stroke = (name: string) => rowOf(name).querySelector("[data-testid=account-sparkline] path")!.getAttribute("stroke");
      expect(stroke("Main")).toBe("var(--so-amber)");
      expect(stroke("Paper IRA")).toBe("var(--so-steel)");
    });
  });

  describe("selecting", () => {
    it("charts a Portfolio when its row is clicked, and marks the charted row", () => {
      const { onSelect, rerender } = renderTable();
      expect(screen.getByRole("button", { name: "Chart Main" }).getAttribute("aria-pressed")).toBe("false");
      fireEvent.click(screen.getByRole("button", { name: "Chart Main" }));
      expect(onSelect).toHaveBeenCalledWith({ kind: "portfolio", id: 1 });
      rerender({ kind: "portfolio", id: 1 });
      expect(screen.getByRole("button", { name: "Chart Main" }).getAttribute("aria-pressed")).toBe("true");
      expect(rowOf("Main").hasAttribute("data-selected")).toBe(true);
      expect(rowOf("Kids").hasAttribute("data-selected")).toBe(false);
    });

    it("charts a Portfolio from anywhere on its row, but not from its Edit button", () => {
      const { onSelect } = renderTable();
      fireEvent.click(within(rowOf("Paper IRA")).getByTestId("account-value"));
      expect(onSelect).toHaveBeenLastCalledWith({ kind: "portfolio", id: 2 });
      onSelect.mockClear();
      openEdit("Kids");
      expect(onSelect).not.toHaveBeenCalled();
    });

    it("charts a Portfolio from the keyboard: its row is a button that Enter presses", () => {
      const { onSelect } = renderTable();
      const button = screen.getByRole("button", { name: "Chart Kids" });
      expect(button.tagName).toBe("BUTTON");
      expect(button.getAttribute("type")).toBe("button");
      // A native button turns Enter into a click.
      fireEvent.click(button);
      expect(onSelect).toHaveBeenCalledWith({ kind: "portfolio", id: 4 });
    });
  });

  describe("interim editing, until the Edit panel (#98)", () => {
    it("opens a row's controls under it from its Edit button, and closes them again", () => {
      renderTable();
      const edit = screen.getByRole("button", { name: "Edit Main" });
      expect(edit.getAttribute("aria-expanded")).toBe("false");
      expect(screen.queryByLabelText("Main's Cash Balance")).toBeNull();
      fireEvent.click(edit);
      expect(edit.getAttribute("aria-expanded")).toBe("true");
      expect(screen.getByLabelText("Main's Cash Balance")).toBeTruthy();
      fireEvent.click(edit);
      expect(screen.queryByLabelText("Main's Cash Balance")).toBeNull();
    });

    it("changes a Portfolio's type, a Linked Portfolio's included, and lists it again", async () => {
      const { onChanged } = renderTable();
      openEdit("Paper IRA");
      expect((screen.getByLabelText("Paper IRA's Account Type") as HTMLSelectElement).value).toBe("traditional_ira");
      fireEvent.change(screen.getByLabelText("Paper IRA's Account Type"), { target: { value: "roth_ira" } });
      await waitFor(() => expect(apiPatch).toHaveBeenCalledWith("/api/portfolios/2", { accountType: "roth_ira" }));
      await waitFor(() => expect(onChanged).toHaveBeenCalled());
    });

    it("sets a manual Portfolio's Cash Balance, a negative one included, and asks for the values again", async () => {
      const { onChanged } = renderTable();
      openEdit("My Roth");
      const input = screen.getByLabelText("My Roth's Cash Balance");
      fireEvent.change(input, { target: { value: "-1,250.50" } });
      fireEvent.click(within(input.closest("form")!).getByRole("button", { name: "SET" }));
      await waitFor(() => expect(apiPatch).toHaveBeenCalledWith("/api/portfolios/3", { cashBalance: -1250.5 }));
      await waitFor(() => expect(onChanged).toHaveBeenCalled());
    });

    it("doesn't let a Linked Portfolio's cash or history be set here", () => {
      renderTable();
      openEdit("Paper IRA");
      expect(screen.queryByLabelText("Paper IRA's Cash Balance")).toBeNull();
      expect(screen.queryByRole("button", { name: "Rebuild Paper IRA's history" })).toBeNull();
    });

    it("rebuilds a manual Portfolio's history and says what it did (#57)", async () => {
      vi.mocked(apiPost).mockImplementation(async () => ({ stored: ["2026-12-01", "2026-12-02"], skipped: [] }));
      const { onRebuilt } = renderTable();
      openEdit("Main");
      fireEvent.click(screen.getByRole("button", { name: "Rebuild Main's history" }));
      await waitFor(() => expect(apiPost).toHaveBeenCalledWith("/api/portfolios/valuations/1/rebuild", {}));
      expect(await screen.findByText("Rebuilt 2 trading days.")).toBeTruthy();
      expect(onRebuilt).toHaveBeenCalled();
    });

    it("confirms an AI-proposed Cash Balance, as changed, or rejects it", async () => {
      pendingActions = {
        3: [
          { id: 7, operation: "SET_CASH", payload: '{"cash":12000}', created_at: "x" },
          { id: 8, operation: "ADD", payload: "{}", created_at: "x" },
        ],
        4: [{ id: 9, operation: "SET_CASH", payload: '{"cash":10}', created_at: "x" }],
      };
      renderTable();
      openEdit("My Roth");
      openEdit("Kids");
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

    it("lists a statement's opening Transactions under the Portfolio's row, to confirm as changed or reject (#59)", async () => {
      const opening = (symbol: string, quantity: number, price: number) =>
        JSON.stringify({ symbol, side: "BUY", quantity, price, executed_at: "2026-03-31T12:00:00.000Z", instrument_type: "EQUITY", option_type: null, strike: null, expiration: null });
      pendingActions = {
        3: [
          { id: 11, operation: "ADD", payload: opening("AAPL", 10, 150), created_at: "2026-04-01T00:00:00Z" },
          { id: 12, operation: "ADD", payload: opening("VTI", 25.5, 200), created_at: "2026-04-01T00:00:00Z" },
          { id: 13, operation: "SET_CASH", payload: '{"cash":12345.67}', created_at: "2026-04-01T00:00:00Z" },
        ],
      };
      renderTable();
      openEdit("My Roth");
      const proposals = await screen.findByTestId("transaction-proposals");
      expect(proposals.closest("tr")?.previousElementSibling).toBe(rowOf("My Roth"));
      expect(within(proposals).getByText("AI proposes 2 Transaction changes")).toBeTruthy();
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
  });
});
