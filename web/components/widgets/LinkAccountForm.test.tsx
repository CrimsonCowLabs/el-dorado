// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { apiGet, apiPost } from "../../lib/api";
import LinkAccountForm from "./LinkAccountForm";

// The link picker's Account Type (ADR-0019, #54): it starts as the Broker's own for the account,
// else the server's guess from its label, which the user confirms or changes before linking.

vi.mock("../../lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/api")>()),
  apiGet: vi.fn(),
  apiPost: vi.fn(),
}));

const accounts = [
  { id: "M-1", name: "Individual (5WT1)", environment: "sandbox", accountType: "taxable", accountTypeSource: "guess", linkedPortfolioId: null },
  { id: "R-1", name: "Roth IRA (5WT2)", environment: "sandbox", accountType: "roth_ira", accountTypeSource: "guess", linkedPortfolioId: null },
  { id: "H-1", name: "Savings (5WT3)", environment: "sandbox", accountType: "hsa", accountTypeSource: "broker", linkedPortfolioId: null },
];

function renderForm() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <LinkAccountForm onLinked={() => undefined} />
    </QueryClientProvider>
  );
}

const typeSelect = () => screen.getByLabelText("Account Type") as HTMLSelectElement;
const accountSelect = () => screen.getAllByRole("combobox")[1] as HTMLSelectElement;

describe("LinkAccountForm's Account Type", () => {
  beforeEach(() => {
    vi.mocked(apiGet).mockImplementation(async (path: string) =>
      path === "/api/brokers"
        ? [{ id: "fake", name: "Fake broker", enabled: true }]
        : path === "/api/brokers/fake/accounts"
          ? accounts
          : path === "/api/portfolios"
            ? []
            : undefined
    );
    vi.mocked(apiPost).mockImplementation(async () => ({ id: 9, name: "x", accountType: "taxable", link: null }));
  });
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("pre-selects the guess from the account's label and says it is a guess", async () => {
    renderForm();
    await waitFor(() => expect(accountSelect().value).toBe("M-1"));
    fireEvent.change(accountSelect(), { target: { value: "R-1" } });
    expect(typeSelect().value).toBe("roth_ira");
    expect(screen.getByTestId("account-type-guess")).toBeTruthy();
  });

  it("pre-selects the Broker's own type, with no word of a guess", async () => {
    renderForm();
    await waitFor(() => expect(accountSelect().value).toBe("M-1"));
    fireEvent.change(accountSelect(), { target: { value: "H-1" } });
    expect(typeSelect().value).toBe("hsa");
    expect(screen.queryByTestId("account-type-guess")).toBeNull();
  });

  it("links with the type pre-selected, or the one the user changed it to", async () => {
    renderForm();
    await waitFor(() => expect(accountSelect().value).toBe("M-1"));
    fireEvent.change(accountSelect(), { target: { value: "R-1" } });
    fireEvent.click(screen.getByRole("button", { name: "LINK" }));
    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith("/api/portfolios/linked", { brokerId: "fake", accountId: "R-1", accountType: "roth_ira" })
    );

    fireEvent.change(accountSelect(), { target: { value: "M-1" } });
    fireEvent.change(typeSelect(), { target: { value: "traditional_ira" } });
    expect(screen.queryByTestId("account-type-guess")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "LINK" }));
    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith("/api/portfolios/linked", { brokerId: "fake", accountId: "M-1", accountType: "traditional_ira" })
    );
  });

  it("goes back to the account's own type when another account is picked", async () => {
    renderForm();
    await waitFor(() => expect(accountSelect().value).toBe("M-1"));
    fireEvent.change(typeSelect(), { target: { value: "other" } });
    fireEvent.change(accountSelect(), { target: { value: "R-1" } });
    expect(typeSelect().value).toBe("roth_ira");
  });
});

describe("LinkAccountForm's Link into (#228)", () => {
  const portfolios = [
    { id: 1, name: "Main", accountType: "roth_ira", link: null, cashBalance: 0, cashUpdatedAt: null },
    { id: 2, name: "tastytrade Individual", accountType: "taxable", link: { brokerId: "fake" }, cashBalance: null, cashUpdatedAt: null },
  ];
  const intoSelect = () => screen.getByLabelText("Link into") as HTMLSelectElement;

  beforeEach(() => {
    vi.mocked(apiGet).mockImplementation(async (path: string) =>
      path === "/api/brokers"
        ? [{ id: "fake", name: "Fake broker", enabled: true }]
        : path === "/api/brokers/fake/accounts"
          ? accounts
          : path === "/api/portfolios"
            ? portfolios
            : undefined
    );
    vi.mocked(apiPost).mockImplementation(async () => ({ id: 1, name: "Main", accountType: "roth_ira", link: null }));
  });
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("offers a new Portfolio, the default, or each manual Portfolio, not a Linked one", async () => {
    renderForm();
    await waitFor(() => expect(screen.getAllByRole("option", { name: "Main" })).toHaveLength(1));
    expect(intoSelect().value).toBe("");
    expect([...intoSelect().options].map((o) => o.text)).toEqual(["a new Portfolio", "Main"]);
  });

  it("links into the manual Portfolio picked, sending no Type, and says what it keeps", async () => {
    renderForm();
    await waitFor(() => expect(accountSelect().value).toBe("M-1"));
    await waitFor(() => expect(intoSelect().options).toHaveLength(2));
    fireEvent.change(intoSelect(), { target: { value: "1" } });
    expect(screen.queryByLabelText("Account Type")).toBeNull();
    // Main stays a Roth IRA, though the Broker's guess for the account is Taxable.
    expect(screen.getByTestId("link-into-keeps").textContent).toMatch(/keeps its name, Roth IRA.*\(the Broker's is Taxable\)/);
    fireEvent.click(screen.getByRole("button", { name: "LINK" }));
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith("/api/portfolios/linked", { brokerId: "fake", accountId: "M-1", portfolioId: 1 }));
  });
});
