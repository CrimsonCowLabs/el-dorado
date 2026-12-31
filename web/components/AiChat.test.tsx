// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, renderHook } from "@testing-library/react";
import { apiPost } from "../lib/api";
import { useAiChat } from "../store/aiChat";
import { ReplyText, useSendChatTurn } from "./AiChat";

// A chat turn can change the ledger at once (a Recorded Fill, ADR-0023), so the Portfolio widget's
// data is stale after every turn, not only the Pending Actions.
vi.mock("../lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/api")>()),
  apiGet: vi.fn(async () => []),
  apiPost: vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("useSendChatTurn", () => {
  it("refreshes the Positions, Transactions, values and Pending Actions a turn may have changed", async () => {
    useAiChat.setState({ messages: [], pending: false, error: null });
    vi.mocked(apiPost).mockResolvedValue({ text: "Recorded the NVDA close.", toolCalls: [{ name: "record_broker_fills", arguments: {} }] });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const keys = [["positions", 1], ["transactions", 1], ["portfolio-values"], ["pending-actions", 1, "applied"]];
    for (const key of keys) client.setQueryData(key, []);
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useSendChatTurn(), { wrapper });

    await act(() => result.current({ text: "Update my portfolio from this", image: null }));

    for (const key of keys) expect(client.getQueryState(key)?.isInvalidated, JSON.stringify(key)).toBe(true);
  });
});

describe("an AI reply", () => {
  it("links each settings item it names, in the app, and nothing else", () => {
    const { container } = render(
      <ReplyText text="Trading is on. See [Trading Switch](/settings/trading-switch), /settings/brokers/tastytrade or [this](https://evil.example)." />
    );
    const links = [...container.querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href")]);
    expect(links).toEqual([
      ["Trading Switch", "/settings/trading-switch"],
      ["/settings/brokers/tastytrade", "/settings/brokers/tastytrade"],
    ]);
    expect(container.textContent).toBe("Trading is on. See Trading Switch, /settings/brokers/tastytrade or [this](https://evil.example).");
  });
});
