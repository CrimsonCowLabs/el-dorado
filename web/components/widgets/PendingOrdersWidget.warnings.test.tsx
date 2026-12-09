// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PAPER_BROKER_LIMITS } from "@crimsoncowlabs/el-dorado-plugin-paper-broker/paperBroker";
import { apiGet, apiPost } from "../../lib/api";
import PendingOrdersWidget from "./PendingOrdersWidget";

// An Order Preview's warnings stop the order until a person ticks that they read them (#26):
// the real widget in happy-dom, a Pending Order previewed and confirmed against a stubbed API.

vi.mock("../../lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("../../lib/api")>()), apiGet: vi.fn(), apiPost: vi.fn() }));

const WARNING = "this order needs $150000.00 of buying power, more than the account's $50000.00";
const pendingOrder = {
  id: 7,
  portfolioId: 2,
  portfolioName: "Paper margin",
  status: "pending",
  order: {
    legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "BUY", quantity: 10, optionType: null, strike: null, expiration: null, positionEffect: null }],
    type: "limit",
    timeInForce: "day",
    limitPrice: 150,
    stopPrice: null,
    priceEffect: null,
  },
  rationale: "AAPL looks cheap",
  environment: "sandbox",
  brokerId: "paper-broker",
  brokerAvailable: true,
  clientOrderId: null,
  brokerOrderId: null,
  createdAt: "2026-12-01 15:00:00",
};
const apiGetAnswers: Record<string, unknown> = {
  "/api/pending-orders": [pendingOrder],
  "/api/brokers": [{ id: "paper-broker", name: "Paper broker", enabled: true, limits: PAPER_BROKER_LIMITS }],
  "/api/settings": { settings: [{ name: "TRADING_ENABLED", tier: "advanced", source: "stored", editable: true, secret: false, value: "true" }] },
};
const CONFIRM_PATH = "/api/pending-orders/7/confirm";

/** Renders the widget and previews the Pending Order as proposed; the preview answers with `warnings`. */
async function previewWith(warnings: string[]) {
  vi.mocked(apiPost).mockImplementation(async (path: string) =>
    path === "/api/pending-orders/7/preview"
      ? { clientOrderId: "c-1", environment: "sandbox", preview: { buyingPowerEffect: -1_500, fees: 0, warnings }, expiresAt: "2999-01-01T00:00:00.000Z" }
      : { environment: "sandbox", order: { id: "PAPER-1", clientOrderId: "c-1", status: "open" } },
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <PendingOrdersWidget />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "PREVIEW" }));
  await screen.findByTestId("pending-order-preview");
}
const confirmButton = () => screen.getByTestId("confirm-pending-order") as HTMLButtonElement;
const confirmCall = () => vi.mocked(apiPost).mock.calls.find(([path]) => path === CONFIRM_PATH);

describe("a Pending Order with an Order Preview on show", () => {
  beforeEach(() => {
    vi.mocked(apiGet).mockImplementation(async (path: string) => apiGetAnswers[path]);
  });
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("shows the warnings with an unticked box, and CONFIRM stays off until it is ticked", async () => {
    await previewWith([WARNING]);
    expect(screen.getByText(`⚠ ${WARNING}`)).toBeTruthy();
    expect(screen.getByText("I've read these warnings")).toBeTruthy();
    expect((screen.getByTestId("acknowledge-warnings") as HTMLInputElement).checked).toBe(false);
    expect(confirmButton().disabled).toBe(true);
    fireEvent.click(confirmButton());
    expect(confirmCall()).toBeUndefined();
  });

  it("turns CONFIRM on once the box is ticked, and confirms with the warnings acknowledged", async () => {
    await previewWith([WARNING]);
    fireEvent.click(screen.getByTestId("acknowledge-warnings"));
    expect((screen.getByTestId("acknowledge-warnings") as HTMLInputElement).checked).toBe(true);
    expect(confirmButton().disabled).toBe(false);
    fireEvent.click(confirmButton());
    await screen.findByText(/Order PAPER-1 open/);
    expect(confirmCall()?.[1]).toEqual({ acknowledgedWarnings: [WARNING] });
  });

  it("turns CONFIRM off again when the box is unticked", async () => {
    await previewWith([WARNING]);
    fireEvent.click(screen.getByTestId("acknowledge-warnings"));
    fireEvent.click(screen.getByTestId("acknowledge-warnings"));
    expect(confirmButton().disabled).toBe(true);
  });

  it("shows no box for a preview without warnings, and CONFIRM works as before", async () => {
    await previewWith([]);
    expect(screen.queryByTestId("acknowledge-warnings")).toBeNull();
    expect(confirmButton().disabled).toBe(false);
    fireEvent.click(confirmButton());
    await screen.findByText(/Order PAPER-1 open/);
    expect(confirmCall()?.[1]).toEqual({});
  });
});
