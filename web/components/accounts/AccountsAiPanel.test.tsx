// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { apiGet, apiPost } from "../../lib/api";
import { useAiChat } from "../../store/aiChat";
import AiWidget from "../widgets/AiWidget";
import AccountsAiPanel from "./AccountsAiPanel";

// The Accounts page's AI panel (#58): the AI chat, sharing the AI widget's conversation, with every
// Portfolio's Account Type, value and cash in each turn's context. Against a stubbed API.

vi.mock("../../lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/api")>()),
  apiGet: vi.fn(),
  apiPost: vi.fn(),
}));

const portfolios = [
  { id: 1, name: "Main", accountType: "taxable", link: null, cashBalance: 500, cashUpdatedAt: "2026-12-01T15:00:00.000Z" },
  { id: 2, name: "My Roth", accountType: "roth_ira", link: null, cashBalance: -250, cashUpdatedAt: null },
];
const values = [
  { id: 1, positionsValue: 2000, cash: 500, cashAsOf: "2026-12-01T15:00:00.000Z", value: 2500 },
  { id: 2, positionsValue: 1000, cash: -250, cashAsOf: null, value: 750 },
];

function renderBoth() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <div data-testid="widget">
        <AiWidget />
      </div>
      <AccountsAiPanel />
    </QueryClientProvider>
  );
}

const transcript = (container: HTMLElement) => within(container).queryAllByTestId("ai-message").map((m) => m.textContent);

describe("AccountsAiPanel", () => {
  beforeEach(() => {
    useAiChat.setState({ messages: [], pending: false, error: null });
    vi.mocked(apiGet).mockImplementation(async (path: string) => {
      if (path === "/api/status") return { ai: true };
      if (path === "/api/portfolios") return portfolios;
      if (path === "/api/portfolios/values") return values;
      return [];
    });
    vi.mocked(apiPost).mockResolvedValue({ text: "Your Roth is up 25% this year.", toolCalls: [{ name: "get_valuation_history", arguments: { range: "YTD" } }] });
  });
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("shows the same conversation as the AI widget", async () => {
    renderBoth();
    const panel = screen.getByTestId("accounts-ai-panel");
    fireEvent.change(within(panel).getByPlaceholderText("Ask about your Portfolios…"), { target: { value: "How did my Roth do this year?" } });
    fireEvent.click(within(panel).getByText("SEND"));

    const expected = ["YOU › How did my Roth do this year?", expect.stringContaining("AI › Your Roth is up 25% this year.")];
    await waitFor(() => expect(transcript(panel)).toEqual(expected));
    expect(transcript(screen.getByTestId("widget"))).toEqual(expected);

    // And the other way round: a turn asked in the widget shows in the panel.
    fireEvent.change(within(screen.getByTestId("widget")).getByRole("textbox"), { target: { value: "And the balance?" } });
    fireEvent.click(within(screen.getByTestId("widget")).getByText("SEND"));
    await waitFor(() => expect(transcript(panel)).toHaveLength(4));
    expect(transcript(panel)[2]).toBe("YOU › And the balance?");
  });

  it("sends every Portfolio with its Account Type, value and cash as context", async () => {
    renderBoth();
    const panel = screen.getByTestId("accounts-ai-panel");
    fireEvent.change(within(panel).getByRole("textbox"), { target: { value: "What am I worth?" } });
    fireEvent.click(within(panel).getByText("SEND"));

    await waitFor(() => expect(apiPost).toHaveBeenCalledTimes(1));
    const [path, body] = vi.mocked(apiPost).mock.calls[0] as [string, { messages: unknown[]; context: Record<string, unknown> }];
    expect(path).toBe("/api/ai/chat");
    expect(body.messages).toEqual([{ role: "user", content: "What am I worth?" }]);
    expect(body.context.portfolios).toEqual([
      expect.objectContaining({ id: 1, name: "Main", accountType: "taxable", value: 2500, cash: 500 }),
      expect.objectContaining({ id: 2, name: "My Roth", accountType: "roth_ira", accountTypeName: "Roth IRA", value: 750, cash: -250 }),
    ]);
  });

  it("shows a failed turn in both", async () => {
    vi.mocked(apiPost).mockRejectedValue(new Error("AI assistant unavailable"));
    renderBoth();
    const panel = screen.getByTestId("accounts-ai-panel");
    fireEvent.change(within(panel).getByRole("textbox"), { target: { value: "Hi" } });
    fireEvent.click(within(panel).getByText("SEND"));
    await waitFor(() => expect(screen.getAllByText("AI assistant unavailable")).toHaveLength(2));
  });
});
