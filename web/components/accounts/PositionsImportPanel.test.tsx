// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { apiPost } from "../../lib/api";
import type { AccountPreview, PositionsPreview } from "../../lib/positionsImport";
import PositionsImportPanel from "./PositionsImportPanel";

// Import positions CSV's panel (ADR-0024, #103) in happy-dom against a stubbed API: a file
// previewed account by account, a choice for an unknown account sent back, one Apply, and Undo.
vi.mock("../../lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/api")>()),
  apiPost: vi.fn(),
}));

const ira = (over: Partial<AccountPreview> = {}): AccountPreview => ({
  accountNumber: "Z90000017",
  masked: "…0017",
  accountName: "Rollover IRA",
  target: { kind: "create", name: "Fidelity Rollover IRA", accountType: "traditional_ira" },
  suggested: { name: "Fidelity Rollover IRA", accountType: "traditional_ira" },
  candidates: [{ id: 3, name: "My IRA" }],
  refused: null,
  problem: null,
  plan: {
    changes: [{ kind: "added", symbol: "QZXA", side: "BUY", quantity: 40, price: 100, from: 0, to: 40 }],
    cash: { from: 0, to: 1520.33 },
    skipped: [{ symbol: "99999Z123", description: "DEFUNCT HOLDINGS INC", reason: "no price (delisted or not traded)" }],
  },
  noChanges: false,
  ...over,
});
const preview = (accounts: AccountPreview[]): PositionsPreview => ({ broker: "fidelity", brokerLabel: "Fidelity", fileDate: "2026-12-15", downloadedAt: "x", accounts });

let previews: Array<{ choices: unknown }>;
let current: PositionsPreview;
let onChanged: () => void;

beforeEach(() => {
  previews = [];
  current = preview([ira()]);
  onChanged = vi.fn();
  vi.mocked(apiPost).mockImplementation(async (path: string, body: unknown) => {
    const b = body as { text: string; choices: Record<string, { portfolioId?: number }> };
    if (path.endsWith("/preview")) {
      previews.push({ choices: b.choices });
      const choice = b.choices?.Z90000017;
      return choice?.portfolioId ? preview([ira({ target: { kind: "existing", portfolioId: 3, name: "My IRA" } })]) : current;
    }
    if (path.endsWith("/apply")) return { applied: [{ accountNumber: "Z90000017", portfolioId: 9, importId: 41 }], preview: current };
    return { portfolioId: 9, removed: 1 };
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <PositionsImportPanel onClose={() => {}} onChanged={onChanged} />
    </QueryClientProvider>
  );
}

const load = () =>
  fireEvent.change(screen.getByLabelText("Positions file"), {
    target: { files: [new File(["Account number,Symbol\r\n"], "Portfolio_Positions.csv", { type: "text/csv" })] },
  });

describe("PositionsImportPanel", () => {
  it("previews each account: where it goes, its changes, its new Cash Balance and the rows skipped, writing nothing", async () => {
    renderPanel();
    load();
    const account = await screen.findByRole("region", { name: "Account …0017" });
    expect(within(account).getByText("…0017 · Rollover IRA")).toBeTruthy();
    expect((within(account).getByLabelText("New Portfolio's name for account …0017") as HTMLInputElement).value).toBe("Fidelity Rollover IRA");
    expect(within(account).getByTestId("positions-import-summary").textContent).toBe("1 added · cash $0.00 → $1,520.33");
    expect(within(account).getByText("Buy 40 QZXA at $100.00 · new holding")).toBeTruthy();
    expect(within(account).getByText("Skipped 99999Z123: no price (delisted or not traded)")).toBeTruthy();
    expect(vi.mocked(apiPost).mock.calls.every(([path]) => path.endsWith("/preview"))).toBe(true);
  });

  it("sends the Portfolio picked for an unknown account back with the preview", async () => {
    renderPanel();
    load();
    fireEvent.change(await screen.findByLabelText("Portfolio for account …0017"), { target: { value: "3" } });
    await waitFor(() => expect(previews.at(-1)?.choices).toEqual({ Z90000017: { portfolioId: 3 } }));
    await waitFor(() => expect(screen.queryByLabelText("New Portfolio's name for account …0017")).toBeNull());
  });

  it("applies at once with its one amber Apply, says what it did, and undoes it", async () => {
    renderPanel();
    load();
    await screen.findByRole("region", { name: "Account …0017" });
    const apply = screen.getByRole("button", { name: "Apply" });
    await waitFor(() => expect((apply as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(apply);
    await screen.findByText("Imported …0017 into Fidelity Rollover IRA.", { exact: false });
    expect(vi.mocked(apiPost)).toHaveBeenCalledWith("/api/portfolios/positions-import/apply", expect.objectContaining({ choices: {} }));
    expect(onChanged).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Undo Fidelity Rollover IRA" }));
    await screen.findByText("Undid the import into Fidelity Rollover IRA.", { exact: false });
    expect(vi.mocked(apiPost)).toHaveBeenCalledWith("/api/portfolios/positions-import/41/undo", {});
    expect(screen.queryByRole("button", { name: "Undo Fidelity Rollover IRA" })).toBeNull();
  });

  it("can't apply a file with no changes, or one whose account is refused", async () => {
    current = preview([ira({ plan: { changes: [], cash: null, skipped: [] }, noChanges: true })]);
    renderPanel();
    load();
    expect(await screen.findByText("No changes")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Apply" }) as HTMLButtonElement).disabled).toBe(true);
    cleanup();

    current = preview([ira({ plan: null, refused: "This file is older than this account's latest import (Dec 16, 2026)." })]);
    renderPanel();
    load();
    expect((await screen.findByRole("alert")).textContent).toMatch(/older than/);
    expect((screen.getByRole("button", { name: "Apply" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
