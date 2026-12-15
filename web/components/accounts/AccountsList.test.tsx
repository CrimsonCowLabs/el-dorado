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

function renderList() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <AccountsList />
    </QueryClientProvider>
  );
}

const namesIn = (groupId: string) =>
  within(screen.getByTestId(`account-group-${groupId}`))
    .getAllByTestId("account-row")
    .map((row) => row.querySelector(".font-bold")?.textContent);

describe("AccountsList", () => {
  beforeEach(() => {
    portfolios = [
      { id: 1, name: "Main", accountType: "taxable", link: null },
      { id: 2, name: "Paper IRA", accountType: "traditional_ira", link },
      { id: 3, name: "My Roth", accountType: "roth_ira", link: null },
      { id: 4, name: "Kids", accountType: "529", link: null },
    ];
    vi.mocked(apiGet).mockImplementation(async (path: string) =>
      path === "/api/portfolios" ? portfolios : path === "/api/brokers" ? [{ id: "paper-broker", name: "Paper broker", enabled: true }] : undefined
    );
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
    portfolios = [{ id: 1, name: "Main", accountType: "taxable", link: null }];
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
