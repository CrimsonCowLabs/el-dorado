// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { PAPER_BROKER_LIMITS } from "@crimsoncowlabs/el-dorado-plugin-paper-broker/paperBroker";
import { apiGet, apiPost } from "../../lib/api";
import OpenOrdersWidget from "./OpenOrdersWidget";

// An Order Preview's warnings stop the replacement until a person ticks that they read them (#26):
// the real widget in happy-dom, a working order replaced against a stubbed API.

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
const working = {
  id: "PAPER-1",
  clientOrderId: "c-PAPER-1",
  status: "open",
  legs: [{ instrumentType: "EQUITY", symbol: "AAPL", side: "SELL", quantity: 10 }],
  type: "stop",
  timeInForce: "gtc",
  limitPrice: null,
  stopPrice: 120,
  priceEffect: null,
  submittedAt: "2026-12-01T15:00:00.000Z",
  placedBy: { kind: "user" },
};
const apiGetAnswers: Record<string, unknown> = {
  "/api/portfolios": [{ id: 2, name: "Paper margin", link }],
  "/api/brokers": [{ id: "paper-broker", name: "Paper broker", enabled: true, limits: PAPER_BROKER_LIMITS }],
  "/api/settings": { settings: [{ name: "TRADING_ENABLED", tier: "advanced", source: "stored", editable: true, secret: false, value: "true" }] },
  "/api/portfolios/2/orders": { environment: "sandbox", orders: [working] },
};
const REPLACE_PATH = "/api/portfolios/2/orders/PAPER-1/replace";

/** Renders the widget, opens REPLACE on the working order and previews it; the preview answers with `warnings`. */
async function previewWith(warnings: string[]) {
  vi.mocked(apiPost).mockImplementation(async (path: string) =>
    path === `${REPLACE_PATH}/preview`
      ? { clientOrderId: "c-2", environment: "sandbox", preview: { buyingPowerEffect: null, fees: 0, warnings }, expiresAt: "2999-01-01T00:00:00.000Z" }
      : { environment: "sandbox", order: { id: "PAPER-2", clientOrderId: "c-2", status: "open" } },
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <OpenOrdersWidget />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByTestId("replace-order"));
  fireEvent.click(within(screen.getByTestId("replace-form")).getByRole("button", { name: "PREVIEW" }));
  await screen.findByTestId("replace-preview");
}
const sendButton = () => screen.getByTestId("send-replacement") as HTMLButtonElement;
const replaceCall = () => vi.mocked(apiPost).mock.calls.find(([path]) => path === REPLACE_PATH);

describe("the replace view with an Order Preview on show", () => {
  beforeEach(() => {
    vi.mocked(apiGet).mockImplementation(async (path: string) => apiGetAnswers[path]);
  });
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("shows the warnings with an unticked box, and SEND REPLACEMENT stays off until it is ticked", async () => {
    await previewWith([WARNING]);
    expect(screen.getByText(`⚠ ${WARNING}`)).toBeTruthy();
    expect(screen.getByText("I've read these warnings")).toBeTruthy();
    expect((screen.getByTestId("acknowledge-warnings") as HTMLInputElement).checked).toBe(false);
    expect(sendButton().disabled).toBe(true);
    fireEvent.click(sendButton());
    expect(replaceCall()).toBeUndefined();
  });

  it("turns SEND REPLACEMENT on once the box is ticked, and sends it with the warnings acknowledged", async () => {
    await previewWith([WARNING]);
    fireEvent.click(screen.getByTestId("acknowledge-warnings"));
    expect((screen.getByTestId("acknowledge-warnings") as HTMLInputElement).checked).toBe(true);
    expect(sendButton().disabled).toBe(false);
    fireEvent.click(sendButton());
    await screen.findByTestId("order-answer");
    expect(replaceCall()?.[1]).toMatchObject({ clientOrderId: "c-2", acknowledgedWarnings: [WARNING] });
  });

  it("turns SEND REPLACEMENT off again when the box is unticked", async () => {
    await previewWith([WARNING]);
    fireEvent.click(screen.getByTestId("acknowledge-warnings"));
    fireEvent.click(screen.getByTestId("acknowledge-warnings"));
    expect(sendButton().disabled).toBe(true);
  });

  it("shows no box for a preview without warnings, and SEND REPLACEMENT works as before", async () => {
    await previewWith([]);
    expect(screen.queryByTestId("acknowledge-warnings")).toBeNull();
    expect(sendButton().disabled).toBe(false);
    fireEvent.click(sendButton());
    await screen.findByTestId("order-answer");
    expect(replaceCall()?.[1]).toMatchObject({ clientOrderId: "c-2" });
    expect((replaceCall()?.[1] as { acknowledgedWarnings?: unknown }).acknowledgedWarnings).toBeUndefined();
  });
});
