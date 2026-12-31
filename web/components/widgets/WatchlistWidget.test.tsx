// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { apiDelete, apiGet, apiPatch, apiPost, apiPut } from "../../lib/api";
import { useTerminal, type WidgetInstance } from "../../store/terminal";
import WatchlistWidget from "./WatchlistWidget";

// The Watchlist widget (#196): a list picker over the User's Watchlists, kept on the server
// (stubbed here), with the widget's pick saved in its Workspace entry.

vi.mock("../../lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/api")>()),
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPatch: vi.fn(),
  apiPut: vi.fn(),
  apiDelete: vi.fn(),
}));
vi.mock("../../lib/useQuotes", () => ({ useQuotes: () => ({ bySymbol: new Map() }) }));

const MAIN = { id: 4, name: "Watchlist", symbols: ["AAPL", "SPY"] };
const TECH = { id: 9, name: "Tech", symbols: ["NVDA"] };
const WIDGET_ID = "w-watchlist";

function show(lists: (typeof MAIN)[], state?: Record<string, unknown>) {
  vi.mocked(apiGet).mockResolvedValue({ watchlists: lists });
  const widget: WidgetInstance = { id: WIDGET_ID, type: "watchlist", link: null, ...(state && { state }) };
  useTerminal.setState({ widgets: [widget] });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const Shown = () => <WatchlistWidget widget={useTerminal((s) => s.widgets.find((w) => w.id === WIDGET_ID)!)} />;
  render(
    <QueryClientProvider client={client}>
      <Shown />
    </QueryClientProvider>
  );
}
const savedState = () => useTerminal.getState().widgets.find((w) => w.id === WIDGET_ID)?.state;
const picker = () => screen.getByLabelText("Watchlist") as HTMLSelectElement;

describe("the Watchlist widget", () => {
  beforeEach(() => vi.spyOn(window, "confirm").mockReturnValue(true));
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  it("shows the list its Workspace entry names, and saves another one picked there", async () => {
    show([MAIN, TECH], { watchlistId: 9 });
    expect(await screen.findByText("NVDA")).toBeTruthy();
    expect(screen.queryByText("SPY")).toBeNull();

    fireEvent.change(picker(), { target: { value: "4" } });
    expect(savedState()).toEqual({ watchlistId: 4 });
    expect(await screen.findByText("SPY")).toBeTruthy();
  });

  it("shows the User's first list when its entry names none", async () => {
    show([MAIN, TECH]);
    expect(await screen.findByText("SPY")).toBeTruthy();
    expect(picker().value).toBe("4");
  });

  it("makes a new list and shows it", async () => {
    vi.mocked(apiPost).mockResolvedValue({ watchlist: { id: 12, name: "Energy", symbols: [] } });
    show([MAIN]);
    fireEvent.click(await screen.findByRole("button", { name: "New" }));
    fireEvent.change(screen.getByLabelText("New Watchlist's name"), { target: { value: "Energy" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(savedState()).toEqual({ watchlistId: 12 }));
    expect(apiPost).toHaveBeenCalledWith("/api/watchlists", { name: "Energy" });
    expect(picker().selectedOptions[0].textContent).toBe("Energy");
  });

  it("says why the server refused a name, and keeps the name being typed", async () => {
    vi.mocked(apiPost).mockRejectedValue(new Error("Another of your Watchlists has that name."));
    show([MAIN]);
    fireEvent.click(await screen.findByRole("button", { name: "New" }));
    fireEvent.change(screen.getByLabelText("New Watchlist's name"), { target: { value: "watchlist" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/has that name/);
    expect(screen.getByLabelText("New Watchlist's name")).toBeTruthy();
  });

  it("renames and moves the shown list", async () => {
    vi.mocked(apiPatch).mockResolvedValue({});
    vi.mocked(apiPut).mockResolvedValue({});
    show([MAIN, TECH], { watchlistId: 9 });
    fireEvent.click(await screen.findByTitle("Rename this list"));
    fireEvent.change(screen.getByLabelText("Watchlist's name"), { target: { value: "Chips" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(apiPatch).toHaveBeenCalledWith("/api/watchlists/9", { name: "Chips" }));

    expect((screen.getByTitle("Move this list down") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTitle("Move this list up"));
    await waitFor(() => expect(apiPut).toHaveBeenCalledWith("/api/watchlists/order", { ids: [9, 4] }));
    expect([...picker().options].map((o) => o.textContent)).toEqual(["Chips", "Watchlist"]);
  });

  it("deletes a list, but never the User's last", async () => {
    vi.mocked(apiDelete).mockResolvedValue(undefined);
    show([MAIN, TECH], { watchlistId: 9 });
    fireEvent.click(await screen.findByTitle("Delete this list"));
    await waitFor(() => expect(apiDelete).toHaveBeenCalledWith("/api/watchlists/9"));
    // The widget falls back to the first list, and that one, now the last, can't be deleted.
    expect(await screen.findByText("SPY")).toBeTruthy();
    expect((screen.getByTitle("Your last list can't be deleted") as HTMLButtonElement).disabled).toBe(true);
  });

  it("adds a symbol to the shown list and removes one from it", async () => {
    vi.mocked(apiPatch).mockResolvedValue({});
    show([MAIN, TECH], { watchlistId: 9 });
    fireEvent.change(await screen.findByPlaceholderText("Add ticker…"), { target: { value: "amd" } });
    await act(async () => fireEvent.submit(screen.getByPlaceholderText("Add ticker…").closest("form")!));
    await waitFor(() => expect(apiPatch).toHaveBeenCalledWith("/api/watchlists/9", { symbols: ["NVDA", "AMD"] }));
    expect(await screen.findByText("AMD")).toBeTruthy();

    fireEvent.click(screen.getAllByRole("button", { name: "✕" })[0]);
    await waitFor(() => expect(apiPatch).toHaveBeenLastCalledWith("/api/watchlists/9", { symbols: expect.any(Array) }));
    expect(vi.mocked(apiPatch).mock.calls.at(-1)?.[1]).toEqual({ symbols: ["NVDA"] });
  });
});
