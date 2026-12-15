"use client";

import { create } from "zustand";
import { apiPost } from "../lib/api";
import { appendMessage, type ChatTranscriptMessage, type ToolCallTrace } from "../lib/chatMessages";
import { toApiMessages, type ImageAttachment } from "../lib/chatMessageParts";

/**
 * The one AI conversation (#58): the Workspace's AI widget and the Accounts page's AI panel both
 * show and add to it, so a question asked on one page is there on the other. Kept in memory for
 * the tab's life, like the widget's own transcript was; it isn't part of the Workspace. A reply
 * that arrives after the user has moved to the other page still lands here.
 */
type AiChatState = {
  messages: ChatTranscriptMessage[];
  /** A turn is waiting on its reply. */
  pending: boolean;
  /** The last turn's failure, cleared by the next one. */
  error: string | null;
  /**
   * Adds the user's turn and asks for the reply, with `context` (looked up once the turn is shown)
   * sent beside the conversation. Does nothing while a turn is pending.
   */
  send: (turn: { text: string; image: ImageAttachment | null; context: () => Promise<Record<string, unknown>> }) => Promise<void>;
};

export const useAiChat = create<AiChatState>()((set, get) => ({
  messages: [],
  pending: false,
  error: null,
  send: async ({ text, image, context }) => {
    if (get().pending) return;
    // See appendMessage's doc comment (eodgooch/OpenTerminal#69): every append goes through it, and
    // the request is shaped from the transcript as it is with this turn in it.
    set((s) => ({ messages: appendMessage(s.messages, { role: "user", content: text, image: image ?? undefined }), pending: true, error: null }));
    try {
      const messages = get().messages;
      const res = await apiPost<{ text: string; toolCalls?: ToolCallTrace[] }>("/api/ai/chat", {
        messages: toApiMessages(messages),
        context: await context(),
      });
      set((s) => ({ messages: appendMessage(s.messages, { role: "assistant", content: res.text, toolCalls: res.toolCalls }) }));
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) });
    } finally {
      set({ pending: false });
    }
  },
}));
