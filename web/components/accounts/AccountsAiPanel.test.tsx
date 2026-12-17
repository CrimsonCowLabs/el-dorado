// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { apiGet, apiPost } from "../../lib/api";
import { useAiChat } from "../../store/aiChat";
import { ACCOUNTS_AI_KEY, useAccountsAi } from "../../store/accountsAi";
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
  return render(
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
    window.localStorage.clear();
    useAccountsAi.setState({ collapsed: false });
    useAiChat.setState({ messages: [], pending: false, error: null });
    vi.mocked(apiGet).mockImplementation(async (path: string) => {
      if (path === "/api/status") return { ai: true };
      if (path === "/api/portfolios") return portfolios;
      // The Accounts page's balance (#112), of which a turn's context takes each Portfolio's value.
      if (path === "/api/portfolios/values") return { total: 3250, holdings: { total: 3250, rows: [] }, groups: [], portfolios: values };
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

  describe("importing a statement (#59)", () => {
    const lastTurn = () => {
      const calls = vi.mocked(apiPost).mock.calls.filter(([p]) => p === "/api/ai/chat");
      const body = calls[calls.length - 1][1] as { messages: Array<{ role: string; content: unknown }> };
      return body.messages[body.messages.length - 1];
    };

    it("sends pasted text for the Portfolio chosen, then looks for the Pending Actions it proposed", async () => {
      renderBoth();
      const importer = screen.getByTestId("statement-import");
      const into = (await within(importer).findByLabelText("Portfolio to import into")) as HTMLSelectElement;
      await waitFor(() => expect(within(into).getAllByRole("option", { hidden: true })).toHaveLength(2));
      fireEvent.change(into, { target: { value: "2" } });
      fireEvent.change(within(importer).getByLabelText("Statement text"), { target: { value: "AAPL 10 @ $150.00\nCash $1,000.00" } });
      fireEvent.click(within(importer).getByText("IMPORT"));

      await waitFor(() => expect(apiPost).toHaveBeenCalledWith("/api/ai/chat", expect.anything()));
      const turn = lastTurn();
      expect(turn.role).toBe("user");
      expect(turn.content).toEqual(expect.stringContaining('my Portfolio "My Roth" (id 2) with propose_statement_import'));
      expect(turn.content).toEqual(expect.stringContaining("Statement:\nAAPL 10 @ $150.00\nCash $1,000.00"));
      expect((within(importer).getByLabelText("Statement text") as HTMLTextAreaElement).value).toBe("");
      await waitFor(() => expect(transcript(screen.getByTestId("widget"))).toHaveLength(2));
    });

    it("sends a screenshot for the Vision Model to read", async () => {
      renderBoth();
      const importer = screen.getByTestId("statement-import");
      await within(importer).findByLabelText("Portfolio to import into");
      const shot = new File([new Uint8Array([137, 80, 78, 71])], "statement.png", { type: "image/png" });
      fireEvent.change(within(importer).getByLabelText("Statement screenshot"), { target: { files: [shot] } });
      const button = within(importer).getByText("IMPORT") as HTMLButtonElement;
      await waitFor(() => expect(button.disabled).toBe(false));
      fireEvent.click(button);

      await waitFor(() => expect(apiPost).toHaveBeenCalledWith("/api/ai/chat", expect.anything()));
      expect(lastTurn().content).toEqual([
        { type: "text", text: expect.stringMatching(/"Main" \(id 1\)[\s\S]*The statement is in the attached screenshot\.$/) },
        { type: "image", mimeType: "image/png", data: "iVBORw==" },
      ]);
    });

    it("refuses a file that isn't a supported image, and offers no Linked Portfolio", async () => {
      vi.mocked(apiGet).mockImplementation(async (path: string) => {
        if (path === "/api/status") return { ai: true };
        if (path === "/api/portfolios") return [portfolios[0], { ...portfolios[1], link: { brokerId: "b", accountId: "a" } }];
        return [];
      });
      renderBoth();
      const importer = screen.getByTestId("statement-import");
      const into = await within(importer).findByLabelText("Portfolio to import into");
      expect(within(into).getAllByRole("option", { hidden: true }).map((o) => o.textContent)).toEqual(["Main"]);
      fireEvent.change(within(importer).getByLabelText("Statement screenshot"), {
        target: { files: [new File(["%PDF"], "statement.pdf", { type: "application/pdf" })] },
      });
      expect(await within(importer).findByText('Unsupported image type "application/pdf".')).toBeTruthy();
      expect((within(importer).getByText("IMPORT") as HTMLButtonElement).disabled).toBe(true);
    });
  });

  describe("collapsing the column (#99)", () => {
    const toggle = () => within(screen.getByTestId("accounts-ai-panel")).getByRole("button", { name: /the AI panel$/ });
    const body = () => screen.getByTestId("accounts-ai-body");

    it("hides the import and the chat behind a labelled button, and opens them again", async () => {
      renderBoth();
      const panel = screen.getByTestId("accounts-ai-panel");
      expect(toggle().getAttribute("aria-expanded")).toBe("true");
      expect(toggle().getAttribute("aria-controls")).toBe(body().id);
      expect(body().hidden).toBe(false);

      fireEvent.click(within(panel).getByRole("button", { name: "Hide the AI panel" }));
      expect(toggle().getAttribute("aria-expanded")).toBe("false");
      expect(toggle().textContent).toBe("Show");
      expect(body().hidden).toBe(true);
      expect(panel.hasAttribute("data-collapsed")).toBe(true);
      // The heading still names the strip.
      expect(within(panel).getByRole("heading", { name: "AI" })).toBeTruthy();

      fireEvent.click(within(panel).getByRole("button", { name: "Show the AI panel" }));
      expect(body().hidden).toBe(false);
      expect(panel.hasAttribute("data-collapsed")).toBe(false);
    });

    it("keeps focus on the button, so the keyboard can open it again at once", () => {
      renderBoth();
      const button = toggle();
      button.focus();
      fireEvent.click(button);
      expect(document.activeElement).toBe(toggle());
      expect(toggle()).toBe(button);
    });

    it("keeps what was typed in the chat while collapsed", () => {
      renderBoth();
      const panel = screen.getByTestId("accounts-ai-panel");
      fireEvent.change(within(panel).getByPlaceholderText("Ask about your Portfolios…"), { target: { value: "half-typed" } });
      fireEvent.click(toggle());
      fireEvent.click(toggle());
      expect((within(panel).getByPlaceholderText("Ask about your Portfolios…") as HTMLInputElement).value).toBe("half-typed");
    });

    it("remembers being collapsed on this device, across a reload", async () => {
      const first = renderBoth();
      fireEvent.click(toggle());
      expect(JSON.parse(window.localStorage.getItem(ACCOUNTS_AI_KEY) ?? "{}").state).toEqual({ collapsed: true });
      first.unmount();

      // A reload: the store starts open, as the server renders it, then reads what this device kept.
      // (Setting the state writes it through, so what was kept is put back after.)
      const kept = window.localStorage.getItem(ACCOUNTS_AI_KEY);
      useAccountsAi.setState({ collapsed: false });
      window.localStorage.setItem(ACCOUNTS_AI_KEY, kept ?? "");
      renderBoth();
      await waitFor(() => expect(body().hidden).toBe(true));
      expect(toggle().getAttribute("aria-expanded")).toBe("false");

      fireEvent.click(toggle());
      expect(JSON.parse(window.localStorage.getItem(ACCOUNTS_AI_KEY) ?? "{}").state).toEqual({ collapsed: false });
    });

    it("opens by default when nothing is remembered", async () => {
      renderBoth();
      await act(async () => {});
      expect(body().hidden).toBe(false);
    });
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
