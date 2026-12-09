// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { apiGet, apiPost } from "../../lib/api";
import OrderTicketWidget from "./OrderTicketWidget";

// An Order Preview's warnings stop the order until a person ticks that they read them (#26):
// the real ticket in happy-dom, previewed and placed against a stubbed API.

vi.mock("../../lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("../../lib/api")>()), apiGet: vi.fn(), apiPost: vi.fn() }));

const WARNING = "this order needs $150000.00 of buying power, more than the account's $50000.00";
const link = {
  brokerId: "paper-broker",
  accountId: "PAPER-MARGIN",
  accountName: "Paper margin",
  environment: "sandbox",
  linkedAt: "x",
  fillsFrom: null,
  fillsThrough: null,
  brokerAvailable: true,
};
const apiGetAnswers: Record<string, unknown> = {
  "/api/portfolios": [{ id: 2, name: "Paper margin", link }],
  "/api/brokers": [{ id: "paper-broker", name: "Paper broker", enabled: true, limits: { maxLegs: 4, instrumentTypes: ["EQUITY", "OPTION"], orderTypes: ["market", "limit"], timeInForce: ["day"] } }],
  "/api/settings": { settings: [{ name: "TRADING_ENABLED", tier: "advanced", source: "stored", editable: true, secret: false, value: "true" }] },
};

const PLACE_PATH = "/api/portfolios/2/orders";

/** Renders the ticket, fills in an order and previews it; the preview answers with `warnings`. */
async function previewWith(warnings: string[]) {
  vi.mocked(apiPost).mockImplementation(async (path: string) =>
    path === `${PLACE_PATH}/preview`
      ? { clientOrderId: "c-1", environment: "sandbox", preview: { buyingPowerEffect: -150_000, fees: 0, warnings }, expiresAt: "2999-01-01T00:00:00.000Z" }
      : { environment: "sandbox", order: { id: "PAPER-1", clientOrderId: "c-1", status: "open" } },
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <OrderTicketWidget />
    </QueryClientProvider>,
  );
  fireEvent.change(await screen.findByPlaceholderText("Symbol"), { target: { value: "AAPL" } });
  fireEvent.change(screen.getByPlaceholderText("Shares"), { target: { value: "1000" } });
  fireEvent.change(screen.getByPlaceholderText("Limit price"), { target: { value: "150" } });
  fireEvent.click(screen.getByRole("button", { name: "PREVIEW" }));
  await screen.findByTestId("order-preview");
}
const placeButton = () => screen.getByTestId("place-order") as HTMLButtonElement;
const placeCall = () => vi.mocked(apiPost).mock.calls.find(([path]) => path === PLACE_PATH);

describe("OrderTicketWidget with an Order Preview on show", () => {
  beforeEach(() => {
    vi.mocked(apiGet).mockImplementation(async (path: string) => apiGetAnswers[path]);
  });
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("shows the warnings with an unticked box, and PLACE stays off until it is ticked", async () => {
    await previewWith([WARNING]);
    expect(screen.getByText(`⚠ ${WARNING}`)).toBeTruthy();
    expect(screen.getByText("I've read these warnings")).toBeTruthy();
    expect((screen.getByTestId("acknowledge-warnings") as HTMLInputElement).checked).toBe(false);
    expect(placeButton().disabled).toBe(true);
    fireEvent.click(placeButton());
    expect(placeCall()).toBeUndefined();
  });

  it("turns PLACE on once the box is ticked, and places the order with the warnings acknowledged", async () => {
    await previewWith([WARNING]);
    fireEvent.click(screen.getByTestId("acknowledge-warnings"));
    expect((screen.getByTestId("acknowledge-warnings") as HTMLInputElement).checked).toBe(true);
    expect(placeButton().disabled).toBe(false);
    fireEvent.click(placeButton());
    await screen.findByTestId("order-placed");
    expect(placeCall()?.[1]).toMatchObject({ clientOrderId: "c-1", acknowledgedWarnings: [WARNING] });
  });

  it("turns PLACE off again when the box is unticked", async () => {
    await previewWith([WARNING]);
    fireEvent.click(screen.getByTestId("acknowledge-warnings"));
    fireEvent.click(screen.getByTestId("acknowledge-warnings"));
    expect(placeButton().disabled).toBe(true);
  });

  it("shows no box for a preview without warnings, and PLACE works as before", async () => {
    await previewWith([]);
    expect(screen.queryByTestId("acknowledge-warnings")).toBeNull();
    expect(placeButton().disabled).toBe(false);
    fireEvent.click(placeButton());
    await screen.findByTestId("order-placed");
    expect(placeCall()?.[1]).toMatchObject({ clientOrderId: "c-1" });
    expect((placeCall()?.[1] as { acknowledgedWarnings?: unknown }).acknowledgedWarnings).toBeUndefined();
  });
});
