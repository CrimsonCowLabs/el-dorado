"use client";

import AiChat from "../AiChat";
import { useTerminal } from "../../store/terminal";

/** The Workspace's AI widget: the AI chat, whose conversation the Accounts page's AI panel shares (#58). */
export default function AiWidget() {
  const activeSymbol = useTerminal((s) => s.activeSymbol);
  return (
    <AiChat
      intro={
        <>
          Ask about {activeSymbol}, the market, an indicator, or a headline. The current quote is shared as context. Paste or drag in a
          screenshot to ask about it.
        </>
      }
      placeholder={`Ask about ${activeSymbol}… (paste or drop a screenshot)`}
    />
  );
}
