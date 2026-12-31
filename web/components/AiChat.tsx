"use client";

import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import AiSetUpNotice from "./widgets/AiSetUpNotice";
import { apiGet, type Quote } from "../lib/api";
import type { AccountsBalance } from "../lib/accountBalances";
import type { BrokerSummary, Portfolio } from "../lib/linkedPortfolio";
import { aiAvailabilityQuery } from "../lib/aiAvailability";
import type { ImageAttachment } from "../lib/chatMessageParts";
import { chatTextParts } from "../lib/chatLinks";
import { buildPositionsContext, type PositionSnapshot } from "../lib/positionsContext";
import { buildPortfoliosContext } from "../lib/portfoliosContext";
import { fetchWatchlists, WATCHLISTS_QUERY_KEY, WATCHLISTS_STALE_MS } from "../lib/watchlists";
import { useAiChat } from "../store/aiChat";
import { useTerminal } from "../store/terminal";

// The AI chat (#58): the Workspace's AI widget and the Accounts page's AI panel are both this,
// showing the one conversation in store/aiChat.ts.

// Same mime-type allowlist and size cap as the server's SUPPORTED_IMAGE_MIME_TYPES /
// MAX_IMAGE_BYTES (server/src/llm/types.ts) -- kept here too so a bad attachment is
// rejected at paste/drop time with an immediate, specific message instead of a round
// trip to the server just to find out the same thing.
export const SUPPORTED_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

function toDataUrl(image: ImageAttachment): string {
  return `data:${image.mimeType};base64,${image.data}`;
}

/** Reads a File into an ImageAttachment (base64, no data: prefix) via FileReader. */
function readImageFile(file: File): Promise<ImageAttachment> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result);
      const comma = result.indexOf(",");
      resolve({ mimeType: file.type, data: comma >= 0 ? result.slice(comma + 1) : result });
    };
    reader.onerror = () => reject(reader.error ?? new Error("failed to read image file"));
    reader.readAsDataURL(file);
  });
}

// A lightweight slice of GET /api/portfolios/:id/transactions, capped to the most recent
// MAX_RECENT_TRANSACTIONS rows — gives the model transaction ids so it can target an
// existing row via the propose_transaction Tool Call's EDIT/DELETE operations (ADR-0002:
// the model never writes to `transactions` directly, only proposes a Pending Action).
type TransactionSnapshot = { id: number; symbol: string; side: string; quantity: number; price: number; executed_at: string };

const MAX_RECENT_TRANSACTIONS = 20;

// How long the Portfolios and their values the Accounts page already fetched are reused for a
// turn's context, so a turn there doesn't sync every Linked Portfolio's Broker again.
const PORTFOLIOS_CONTEXT_STALE_MS = 60_000;

/**
 * Every turn's context, looked up best-effort (any one lookup failing never blocks the chat) and
 * concurrently: the active symbol's quote and the User's Watchlists (#196); the first Portfolio's Positions and
 * recent Transactions (so the model can target an existing row's id for propose_transaction's
 * EDIT/DELETE); and every Portfolio with its Account Type, value and cash (#58), and a Linked one's Broker (#226).
 */
async function chatContext(qc: QueryClient, activeSymbol: string): Promise<Record<string, unknown>> {
  const context: Record<string, unknown> = { activeSymbol };
  // Each list by name with its symbols, from the page's copy when it has one.
  const watchlists = qc.fetchQuery({ queryKey: WATCHLISTS_QUERY_KEY, queryFn: fetchWatchlists, staleTime: WATCHLISTS_STALE_MS });
  // Shared with the Accounts page and the other widgets under the same query keys.
  const portfolios = qc.fetchQuery({
    queryKey: ["portfolios"],
    queryFn: () => apiGet<Portfolio[]>("/api/portfolios"),
    staleTime: PORTFOLIOS_CONTEXT_STALE_MS,
  });
  const values = qc.fetchQuery({
    queryKey: ["portfolio-values"],
    queryFn: () => apiGet<AccountsBalance>("/api/portfolios/values"),
    staleTime: PORTFOLIOS_CONTEXT_STALE_MS,
  });
  // To name each Linked Portfolio's Broker (#226); the Accounts page and Link account form share it.
  const brokers = qc.fetchQuery({ queryKey: ["brokers"], queryFn: () => apiGet<BrokerSummary[]>("/api/brokers"), staleTime: PORTFOLIOS_CONTEXT_STALE_MS });
  const [quoteResult, positionsResult, transactionsResult, portfoliosResult, valuesResult, watchlistsResult, brokersResult] = await Promise.allSettled([
    apiGet<Quote[]>(`/api/quotes?symbols=${encodeURIComponent(activeSymbol)}`),
    portfolios.then((p) => {
      const pid = p[0]?.id;
      return pid ? apiGet<PositionSnapshot[]>(`/api/portfolios/${pid}/positions`) : [];
    }),
    portfolios.then((p) => {
      const pid = p[0]?.id;
      return pid ? apiGet<TransactionSnapshot[]>(`/api/portfolios/${pid}/transactions`) : [];
    }),
    portfolios,
    values,
    watchlists,
    brokers,
  ]);
  if (quoteResult.status === "fulfilled") context.quote = quoteResult.value[0];
  if (watchlistsResult.status === "fulfilled") {
    context.watchlists = watchlistsResult.value.map(({ name, symbols }) => ({ name, symbols }));
  }
  if (positionsResult.status === "fulfilled") {
    const positions = buildPositionsContext(positionsResult.value);
    if (positions) context.positions = positions;
  }
  if (transactionsResult.status === "fulfilled" && transactionsResult.value.length > 0) {
    context.recentTransactions = transactionsResult.value
      .slice(0, MAX_RECENT_TRANSACTIONS)
      .map(
        (t): TransactionSnapshot => ({
          id: t.id,
          symbol: t.symbol,
          side: t.side,
          quantity: t.quantity,
          price: t.price,
          executed_at: t.executed_at,
        })
      );
  }
  if (portfoliosResult.status === "fulfilled" && portfoliosResult.value.length > 0) {
    context.portfolios = buildPortfoliosContext(
      portfoliosResult.value,
      valuesResult.status === "fulfilled" ? valuesResult.value.portfolios : [],
      brokersResult.status === "fulfilled" ? brokersResult.value : []
    );
  }
  return context;
}

/**
 * Reads a pasted, dropped or chosen screenshot for a turn, rejecting an unsupported type or an
 * over-limit file with an immediate, specific message (see SUPPORTED_IMAGE_TYPES/MAX_IMAGE_BYTES).
 */
export async function readChatImage(file: File): Promise<{ ok: true; image: ImageAttachment } | { ok: false; error: string }> {
  if (!SUPPORTED_IMAGE_TYPES.has(file.type)) return { ok: false, error: `Unsupported image type "${file.type || "unknown"}".` };
  if (file.size > MAX_IMAGE_BYTES) {
    return { ok: false, error: `Image too large (${(file.size / (1024 * 1024)).toFixed(1)}MB, max ${MAX_IMAGE_BYTES / (1024 * 1024)}MB).` };
  }
  try {
    return { ok: true, image: await readImageFile(file) };
  } catch {
    return { ok: false, error: "Couldn't read that image — try again." };
  }
}

/**
 * Sends a turn to the one conversation with every turn's context, then refreshes the Pending
 * Actions, which the reply may have proposed (a statement import's on the Accounts page, #59), and
 * what a Recorded Fill (ADR-0023) changes at once: every Portfolio's Positions, Transactions and values.
 */
export function useSendChatTurn(): (turn: { text: string; image: ImageAttachment | null }) => Promise<void> {
  const qc = useQueryClient();
  const activeSymbol = useTerminal((s) => s.activeSymbol);
  const sendTurn = useAiChat((s) => s.send);
  return async ({ text, image }) => {
    await sendTurn({ text, image, context: () => chatContext(qc, activeSymbol) });
    await Promise.all(
      ["pending-actions", "positions", "transactions", "portfolio-values"].map((key) => qc.invalidateQueries({ queryKey: [key] }))
    );
  };
}

/** An AI reply, its links to settings items (#220) clickable in the app. */
export function ReplyText({ text }: { text: string }) {
  return (
    <>
      {chatTextParts(text).map((part, i) =>
        "href" in part ? (
          <Link key={i} href={part.href} className="underline hover:text-[var(--text)]">
            {part.label}
          </Link>
        ) : "strong" in part ? (
          <strong key={i}>{part.strong}</strong>
        ) : (
          part.text
        )
      )}
    </>
  );
}

export default function AiChat({ intro, placeholder }: { intro: ReactNode; placeholder: string }) {
  // Whether the User's AI can answer (#69), for the set-up link while it can't.
  const { data: ai } = useQuery(aiAvailabilityQuery);
  const messages = useAiChat((s) => s.messages);
  const pending = useAiChat((s) => s.pending);
  const error = useAiChat((s) => s.error);
  const sendTurn = useSendChatTurn();
  const [input, setInput] = useState("");
  const [attachedImage, setAttachedImage] = useState<ImageAttachment | null>(null);
  const [attachError, setAttachError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  // Keeps the latest turn in view, on whichever page shows the conversation.
  useEffect(() => {
    scrollRef.current?.scrollTo?.({ top: 1e9 });
  }, [messages.length, pending]);

  // Shared by paste and drop: reads the file and attaches it for the next send(), or says why not.
  const attachImageFile = async (file: File) => {
    const read = await readChatImage(file);
    if (!read.ok) return setAttachError(read.error);
    setAttachedImage(read.image);
    setAttachError(null);
  };

  const send = () => {
    const text = input.trim();
    if ((!text && !attachedImage) || pending) return;
    const image = attachedImage;
    setInput("");
    setAttachedImage(null);
    void sendTurn({ text, image });
  };

  return (
    <div
      className="flex flex-col h-full"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        const file = Array.from(e.dataTransfer.files).find((f) => f.type.startsWith("image/"));
        if (file) attachImageFile(file);
      }}
    >
      {/* ai-chat-log, ai-chat-speaker and ai-chat-compose carry no style of their own: they name the
          parts a page may restyle (the Accounts board, accountsBoard.css), not Tailwind's classes */}
      <div ref={scrollRef} className="ai-chat-log flex-1 overflow-auto p-2 space-y-2 min-h-0">
        <AiSetUpNotice aiConfigured={ai?.available} />
        {messages.length === 0 && <div className="dim">{intro}</div>}
        {messages.map((m, i) => (
          <div key={i} data-testid="ai-message">
            <span className={`ai-chat-speaker ${m.role === "user" ? "amber" : "up"}`}>{m.role === "user" ? "YOU" : "AI"} ›</span>{" "}
            {m.image && (
              // A data: URL of a pasted screenshot; next/image has nothing to optimise.
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={toDataUrl(m.image)}
                alt="attached screenshot"
                className="inline-block h-16 w-auto rounded border border-[var(--border)] align-bottom mr-1"
              />
            )}
            <span className="whitespace-pre-wrap">{m.role === "assistant" ? <ReplyText text={m.content} /> : m.content}</span>
            {m.role === "assistant" && m.toolCalls && m.toolCalls.length > 0 && (
              <details className="dim text-xs mt-1">
                <summary className="cursor-pointer">looked up {m.toolCalls.length} thing{m.toolCalls.length === 1 ? "" : "s"}</summary>
                <ul className="pl-4 list-disc">
                  {m.toolCalls.map((t, j) => (
                    <li key={j}>
                      {t.name}
                      {Object.keys(t.arguments).length > 0 ? `(${JSON.stringify(t.arguments)})` : "()"}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        ))}
        {pending && <div className="dim">thinking…</div>}
        {error && <div className="down">{error}</div>}
      </div>
      {attachError && <div className="down text-xs px-1">{attachError}</div>}
      {attachedImage && (
        <div className="flex items-center gap-2 px-1 pb-1 shrink-0">
          {/* A data: URL of a pasted screenshot; next/image has nothing to optimise. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={toDataUrl(attachedImage)}
            alt="attached screenshot preview"
            className="h-12 w-auto rounded border border-[var(--border)]"
          />
          <span className="dim text-xs">image attached</span>
          <button className="term-btn text-xs" onClick={() => setAttachedImage(null)}>
            REMOVE
          </button>
        </div>
      )}
      <div className="ai-chat-compose flex gap-1 p-1 border-t border-[var(--border)] shrink-0">
        <input
          className="flex-1"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && send()}
          onPaste={(e) => {
            const item = Array.from(e.clipboardData.items).find((i) => i.type.startsWith("image/"));
            if (!item) return;
            e.preventDefault();
            const file = item.getAsFile();
            if (file) attachImageFile(file);
          }}
          placeholder={placeholder}
        />
        <button className="term-btn" onClick={send}>
          SEND
        </button>
      </div>
    </div>
  );
}
