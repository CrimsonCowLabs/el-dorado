// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { apiGet, apiPatch, apiPost } from "../../lib/api";
import { tableGroups, type AccountsBalance, type PortfolioValue } from "../../lib/accountBalances";
import type { Portfolio } from "../../lib/linkedPortfolio";
import type { ChartSelection, ValuationHistory } from "../../lib/valuationHistory";
import { usePanelSwitch } from "./panelSwitch";
import PortfolioTable from "./PortfolioTable";

// The Accounts page's Portfolio table (#97): one row per Portfolio under Taxable, Retirement and
// Other, each with its lamp, Account Type, sparkline, value, change over the range, cash and how
// old that cash is; a row charts its Portfolio, and its Edit button opens its Edit panel under it
// (#98). Rendered in happy-dom against a stubbed API, with the page's panel switch, as on the page.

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
const opening = (symbol: string, quantity: number, price: number) =>
  JSON.stringify({ symbol, side: "BUY", quantity, price, executed_at: "2026-03-31T12:00:00.000Z", instrument_type: "EQUITY", option_type: null, strike: null, expiration: null });

/** The table with the page's panel switch (AccountsList's), which it is always given. */
function Table(props: Omit<Parameters<typeof PortfolioTable>[0], "panels">) {
  return <PortfolioTable {...props} panels={usePanelSwitch()} />;
}

let portfolios: Portfolio[];
let values: PortfolioValue[] | null;

/**
 * The table's groups from `vs` as the server's balance gives them (#112): Main under Taxable, the
 * IRA then the Roth under Retirement, Kids under Other, each group's total its Portfolios' values;
 * before the values come (null), every Portfolio under no group.
 */
function groupsOf(vs: PortfolioValue[] | null) {
  if (vs === null) return tableGroups(portfolios, undefined);
  const none = { total: 0, rows: [] };
  const listed = (ids: number[]) => ids.filter((id) => portfolios.some((p) => p.id === id));
  const totalOf = (ids: number[]) => vs.filter((v) => ids.includes(v.id)).reduce((sum, v) => sum + v.value, 0);
  const group = (id: string, label: string, ids: number[]) => ({ id, label, total: totalOf(listed(ids)), portfolioIds: listed(ids), holdings: none });
  const balance: AccountsBalance = {
    total: totalOf(vs.map((v) => v.id)),
    holdings: none,
    groups: [group("taxable", "Taxable", [1]), group("retirement", "Retirement", [2, 3]), group("other", "Other", [4])],
    portfolios: vs,
  };
  return tableGroups(portfolios, balance);
}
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
  const groups = groupsOf(values);
  const table = (s: ChartSelection) => (
    <QueryClientProvider client={client}>
      <Table
        groups={groups}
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

const rowOf = (name: string) => screen.getByRole("button", { name }).closest("tr")!;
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
      totalChange: null,
      groups: [],
      // Each with its change over the range, as the server works it out (#110).
      portfolios: [
        { id: 1, points: [point("2026-12-01", 2000), point("2026-12-04", 2500)], change: { change: 500, percent: 25 } },
        { id: 2, points: [point("2026-12-01", 1000), point("2026-12-04", 800)], change: { change: -200, percent: -20 } },
        { id: 4, points: [point("2026-12-01", 0), point("2026-12-04", 0)], change: { change: 0, percent: null } },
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
      // The groups are the server's: until they come, the Portfolios are listed under no heading.
      expect(screen.queryAllByTestId("account-group-head")).toEqual([]);
      expect(screen.getAllByTestId("account-row")).toHaveLength(4);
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

  // #100: the 60-second refresh's new value flips into its cell; the first values, and an
  // unchanged refresh, sit still, and with reduced motion a new value swaps in.
  describe("the value refresh's flip", () => {
    function renderValues(first: PortfolioValue[] | null) {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const table = (vs: PortfolioValue[] | null) => (
        <QueryClientProvider client={client}>
          <Table
            groups={groupsOf(vs)}
            valuesFailed={false}
            brokers={[]}
            history={history}
            selection={{ kind: "total" }}
            onSelect={vi.fn()}
            onChanged={vi.fn()}
            onRebuilt={vi.fn()}
          />
        </QueryClientProvider>
      );
      const view = render(table(first));
      return (vs: PortfolioValue[] | null) => view.rerender(table(vs));
    }
    const flips = (name: string) => within(rowOf(name)).getByTestId("account-value").querySelectorAll("[data-flip]").length;
    /** What the cell reads: its flipping characters are drawn for the eye only. */
    const reads = (name: string) => {
      const el = within(rowOf(name)).getByTestId("account-value").cloneNode(true) as HTMLElement;
      el.querySelectorAll("[aria-hidden]").forEach((hidden) => hidden.remove());
      return el.textContent;
    };
    function prefersReducedMotion(reduce: boolean) {
      vi.stubGlobal(
        "matchMedia",
        (query: string) => ({ matches: reduce && query.includes("prefers-reduced-motion: reduce"), media: query }) as MediaQueryList
      );
    }
    afterEach(() => vi.unstubAllGlobals());

    it("flips the characters of a value the refresh changed, and only that cell", () => {
      prefersReducedMotion(false);
      const refresh = renderValues(null);
      refresh(values);
      expect(reads("Main")).toBe("$2,500.00");
      expect(flips("Main")).toBe(0);
      refresh(values!.map((v) => (v.id === 1 ? value(1, 2100, 500) : v)));
      expect(reads("Main")).toBe("$2,600.00");
      // "$2,500.00" to "$2,600.00": the one changed digit flips.
      expect(flips("Main")).toBe(1);
      expect(flips("Paper IRA")).toBe(0);
    });

    it("swaps the new value in when the reader prefers reduced motion", () => {
      prefersReducedMotion(true);
      const refresh = renderValues(values);
      refresh(values!.map((v) => (v.id === 1 ? value(1, 2100, 500) : v)));
      expect(cell("Main", "account-value")).toBe("$2,600.00");
      expect(flips("Main")).toBe(0);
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
      expect(cell("Paper IRA", "account-change")).toBe("−$200.00 ▼ −20.00%");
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
      expect(screen.getByRole("button", { name: "Main" }).getAttribute("aria-pressed")).toBe("false");
      fireEvent.click(screen.getByRole("button", { name: "Main" }));
      expect(onSelect).toHaveBeenCalledWith({ kind: "portfolio", id: 1 });
      rerender({ kind: "portfolio", id: 1 });
      expect(screen.getByRole("button", { name: "Main" }).getAttribute("aria-pressed")).toBe("true");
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
      const button = screen.getByRole("button", { name: "Kids" });
      expect(button.tagName).toBe("BUTTON");
      expect(button.getAttribute("type")).toBe("button");
      // A native button turns Enter into a click.
      fireEvent.click(button);
      expect(onSelect).toHaveBeenCalledWith({ kind: "portfolio", id: 4 });
    });
  });

  describe("the Edit panel (#98)", () => {
    const panel = () => screen.getByTestId("edit-panel");
    const button = (name: string) => within(panel()).getByRole("button", { name }) as HTMLButtonElement;

    it("opens a steel panel under its row, which takes focus; Esc or Close gives it back to the row", () => {
      renderTable();
      const edit = screen.getByRole("button", { name: "Edit Main" });
      expect(edit.getAttribute("aria-expanded")).toBe("false");
      fireEvent.click(edit);
      expect(edit.getAttribute("aria-expanded")).toBe("true");
      expect(panel().closest("tr")?.previousElementSibling).toBe(rowOf("Main"));
      expect(screen.getByRole("region", { name: "Main" })).toBe(panel());
      expect(document.activeElement).toBe(within(panel()).getByRole("heading", { name: "Main" }));

      fireEvent.keyDown(screen.getByLabelText("Main's Cash Balance"), { key: "Escape" });
      expect(screen.queryByTestId("edit-panel")).toBeNull();
      expect(document.activeElement).toBe(edit);

      fireEvent.click(edit);
      fireEvent.click(button("Close"));
      expect(screen.queryByTestId("edit-panel")).toBeNull();
      expect(document.activeElement).toBe(edit);
    });

    it("opens one panel at a time, and closes it from its Edit button again", () => {
      renderTable();
      openEdit("Main");
      openEdit("Kids");
      expect(screen.getAllByTestId("edit-panel")).toHaveLength(1);
      expect(screen.getByLabelText("Kids's Cash Balance")).toBeTruthy();
      openEdit("Kids");
      expect(screen.queryByTestId("edit-panel")).toBeNull();
    });

    it("has exactly one amber button, Save, whatever else it holds", async () => {
      pendingActions = {
        3: [
          { id: 7, operation: "SET_CASH", payload: '{"cash":12000}', created_at: "x" },
          { id: 8, operation: "ADD", payload: opening("AAPL", 10, 150), created_at: "2026-04-01T00:00:00Z" },
        ],
      };
      renderTable();
      openEdit("My Roth");
      await within(panel()).findByTestId("cash-proposal");
      const amber = panel().querySelectorAll(".so-btn-primary, .amber button, button.amber");
      expect([...amber].map((b) => b.textContent)).toEqual(["Save"]);
    });

    it("drafts the Account Type and Cash Balance, and its one Save sends them together", async () => {
      vi.mocked(apiPatch).mockImplementation(async (_path, body) => ({ ...portfolios[0], ...(body as object) }));
      const { onChanged } = renderTable();
      openEdit("Main");
      expect(button("Save").disabled).toBe(true);
      expect(button("Discard").disabled).toBe(true);

      fireEvent.change(screen.getByLabelText("Main's Account Type"), { target: { value: "roth_ira" } });
      // Picking an Account Type no longer saves it.
      expect(apiPatch).not.toHaveBeenCalled();
      fireEvent.change(screen.getByLabelText("Main's Cash Balance"), { target: { value: "-1,250.50" } });
      expect(button("Save").disabled).toBe(false);
      fireEvent.click(button("Save"));

      await waitFor(() => expect(apiPatch).toHaveBeenCalledWith("/api/portfolios/1", { accountType: "roth_ira", cashBalance: -1250.5 }));
      expect(apiPatch).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(onChanged).toHaveBeenCalled());
      expect(await within(panel()).findByText("✓ Saved")).toBeTruthy();
    });

    it("sends only what differs, and nothing when the draft says what's stored again", async () => {
      renderTable();
      openEdit("Main");
      fireEvent.change(screen.getByLabelText("Main's Cash Balance"), { target: { value: "600" } });
      fireEvent.change(screen.getByLabelText("Main's Cash Balance"), { target: { value: "500.00" } });
      expect(button("Save").disabled).toBe(true);
      fireEvent.change(screen.getByLabelText("Main's Cash Balance"), { target: { value: "750" } });
      fireEvent.click(button("Save"));
      await waitFor(() => expect(apiPatch).toHaveBeenCalledWith("/api/portfolios/1", { cashBalance: 750 }));
    });

    it("can't save a Cash Balance that isn't a number, and says so", () => {
      renderTable();
      openEdit("Main");
      fireEvent.change(screen.getByLabelText("Main's Cash Balance"), { target: { value: "lots" } });
      expect(button("Save").disabled).toBe(true);
      expect(within(panel()).getByRole("alert").textContent).toBe("The Cash Balance isn't a number.");
      // It still differs, so Discard drops it.
      fireEvent.click(button("Discard"));
      expect((screen.getByLabelText("Main's Cash Balance") as HTMLInputElement).value).toBe("500");
    });

    it("drops the draft on Discard", () => {
      renderTable();
      openEdit("Main");
      fireEvent.change(screen.getByLabelText("Main's Account Type"), { target: { value: "401k" } });
      fireEvent.click(button("Discard"));
      expect((screen.getByLabelText("Main's Account Type") as HTMLSelectElement).value).toBe("taxable");
      expect(button("Save").disabled).toBe(true);
    });

    it("shows a Linked Portfolio's cash read-only, as its Broker synced it, and saves only its Account Type", async () => {
      renderTable();
      openEdit("Paper IRA");
      expect(screen.queryByLabelText("Paper IRA's Cash Balance")).toBeNull();
      expect(screen.queryByRole("button", { name: "Rebuild Paper IRA's history" })).toBeNull();
      expect(within(panel()).getByTestId("linked-cash").textContent).toMatch(/^\$1,000\.00 · synced /);
      fireEvent.change(screen.getByLabelText("Paper IRA's Account Type"), { target: { value: "roth_ira" } });
      fireEvent.click(button("Save"));
      await waitFor(() => expect(apiPatch).toHaveBeenCalledWith("/api/portfolios/2", { accountType: "roth_ira" }));
    });

    it("shows a failed save in place", async () => {
      vi.mocked(apiPatch).mockRejectedValue(new Error("portfolio is linked"));
      renderTable();
      openEdit("Main");
      fireEvent.change(screen.getByLabelText("Main's Account Type"), { target: { value: "401k" } });
      fireEvent.click(button("Save"));
      expect((await within(panel()).findByRole("alert")).textContent).toBe("portfolio is linked");
    });

    it("rebuilds a manual Portfolio's history at once and says what it did (#57)", async () => {
      vi.mocked(apiPost).mockImplementation(async () => ({ stored: ["2026-12-01", "2026-12-02"], skipped: [] }));
      const { onRebuilt } = renderTable();
      openEdit("Main");
      fireEvent.click(screen.getByRole("button", { name: "Rebuild Main's history" }));
      await waitFor(() => expect(apiPost).toHaveBeenCalledWith("/api/portfolios/valuations/1/rebuild", {}));
      expect((await within(panel()).findByRole("status")).textContent).toBe("✓ Rebuilt 2 trading days.");
      expect(onRebuilt).toHaveBeenCalled();
    });

    it("undoes a manual Portfolio's latest positions import at once, and has none to undo without one (#103)", async () => {
      portfolios = portfolios.map((p) => (p.name === "Main" ? { ...p, positionsImport: { account: "…0017", latest: { id: 41, fileDate: "2026-12-15" } } } : p));
      vi.mocked(apiPost).mockImplementation(async () => ({ portfolioId: 1, removed: 3 }));
      const { onChanged } = renderTable();
      openEdit("Main");
      fireEvent.click(screen.getByRole("button", { name: "Undo Main's latest positions import" }));
      await waitFor(() => expect(apiPost).toHaveBeenCalledWith("/api/portfolios/positions-import/41/undo", {}));
      expect((await within(panel()).findByRole("status")).textContent).toMatch(/^✓ Undid the positions import of /);
      expect(onChanged).toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Edit My Roth" }));
      expect(screen.queryByRole("button", { name: /latest positions import/ })).toBeNull();
    });

    describe("unsaved edits", () => {
      let confirm: ReturnType<typeof vi.fn>;
      beforeEach(() => {
        confirm = vi.fn(() => false);
        vi.stubGlobal("confirm", confirm);
      });
      afterEach(() => vi.unstubAllGlobals());

      it("marks the row, and asks before another row's panel opens; staying keeps the edits", () => {
        renderTable();
        openEdit("Main");
        expect(within(rowOf("Main")).queryByText("Unsaved edits")).toBeNull();
        fireEvent.change(screen.getByLabelText("Main's Account Type"), { target: { value: "401k" } });
        expect(within(rowOf("Main")).getByText("Unsaved edits")).toBeTruthy();

        openEdit("Kids");
        expect(confirm).toHaveBeenCalledWith("You have unsaved changes. Leave without saving them?");
        expect((screen.getByLabelText("Main's Account Type") as HTMLSelectElement).value).toBe("401k");
        fireEvent.keyDown(screen.getByLabelText("Main's Account Type"), { key: "Escape" });
        expect(screen.getByTestId("edit-panel")).toBeTruthy();
      });

      it("drops the edits when going on", () => {
        confirm.mockReturnValue(true);
        renderTable();
        openEdit("Main");
        fireEvent.change(screen.getByLabelText("Main's Account Type"), { target: { value: "401k" } });
        openEdit("Kids");
        expect(screen.getByLabelText("Kids's Cash Balance")).toBeTruthy();
        expect(within(rowOf("Main")).queryByText("Unsaved edits")).toBeNull();
        openEdit("Main");
        expect((screen.getByLabelText("Main's Account Type") as HTMLSelectElement).value).toBe("taxable");
      });

      it("doesn't ask with nothing unsaved", () => {
        renderTable();
        openEdit("Main");
        openEdit("Kids");
        expect(confirm).not.toHaveBeenCalled();
      });
    });

    it("confirms an AI-proposed Cash Balance, as changed, or rejects it, at once, saying what it did", async () => {
      pendingActions = {
        3: [{ id: 7, operation: "SET_CASH", payload: '{"cash":12000}', created_at: "x" }],
        4: [{ id: 9, operation: "SET_CASH", payload: '{"cash":10}', created_at: "x" }],
      };
      const { onChanged } = renderTable();
      openEdit("My Roth");
      const proposed = await screen.findByLabelText("My Roth's proposed Cash Balance");
      expect((proposed as HTMLInputElement).value).toBe("12000");
      fireEvent.change(proposed, { target: { value: "11500" } });
      fireEvent.click(within(panel()).getByRole("button", { name: "Confirm" }));
      await waitFor(() => expect(apiPost).toHaveBeenCalledWith("/api/portfolios/3/pending-actions/7/confirm", { cash: 11500 }));
      expect((await within(panel()).findByRole("status")).textContent).toBe("✓ Confirmed the Cash Balance: $11,500.00.");
      expect(onChanged).toHaveBeenCalled();

      openEdit("Kids");
      await screen.findByLabelText("Kids's proposed Cash Balance");
      fireEvent.click(within(panel()).getByRole("button", { name: "Reject" }));
      await waitFor(() => expect(apiPost).toHaveBeenCalledWith("/api/portfolios/4/pending-actions/9/reject", {}));
      expect((await within(panel()).findByRole("status")).textContent).toBe("✓ Rejected the proposed Cash Balance.");
    });

    it("lists a statement's opening Transactions in the panel, to confirm as changed or reject (#59)", async () => {
      pendingActions = {
        3: [
          { id: 11, operation: "ADD", payload: opening("AAPL", 10, 150), created_at: "2026-04-01T00:00:00Z" },
          { id: 12, operation: "ADD", payload: opening("VTI", 25.5, 200), created_at: "2026-04-01T00:00:00Z" },
          { id: 13, operation: "SET_CASH", payload: '{"cash":12345.67}', created_at: "2026-04-01T00:00:00Z" },
        ],
      };
      renderTable();
      openEdit("My Roth");
      const proposals = await within(panel()).findByTestId("transaction-proposals");
      expect(within(panel()).getByText("AI proposes 3 changes")).toBeTruthy();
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
      expect((await within(panel()).findByRole("status")).textContent).toBe("✓ Confirmed ADD AAPL.");
      fireEvent.click(within(proposals).getAllByRole("button", { name: "REJECT" })[1]);
      await waitFor(() => expect(apiPost).toHaveBeenCalledWith("/api/portfolios/3/pending-actions/12/reject", {}));
      await waitFor(() => expect(within(panel()).getByRole("status").textContent).toBe("✓ Rejected ADD VTI."));
    });
  });
});
