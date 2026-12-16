"use client";

import { useId, useLayoutEffect } from "react";
import { useAccountsAi } from "../../store/accountsAi";
import AiChat from "../AiChat";
import StatementImport from "./StatementImport";

/**
 * The Accounts page's AI panel (ADR-0018, #58): the AI chat, sharing the AI widget's conversation,
 * which sees every Portfolio with its Account Type, value and cash and can look up their valuation
 * history. What it would change it only proposes, as Pending Actions (ADR-0002), a statement
 * imported above the chat included (#59).
 *
 * In the board look since #99 (#95): a steel-framed column with its heading in board caps, which
 * its Hide button collapses to a narrow strip and Show opens again, remembered on this device
 * (store/accountsAi.ts). Collapsed, the import and the chat are only hidden, so a half-typed turn
 * stays. The chat is the Workspace widget's own markup: accountsBoard.css restyles it here only.
 */
export default function AccountsAiPanel() {
  const collapsed = useAccountsAi((s) => s.collapsed);
  const setCollapsed = useAccountsAi((s) => s.setCollapsed);
  const bodyId = useId();

  // What this device kept, read after the first render so that render matches the server's, and
  // before the browser paints it, so a column kept collapsed never shows open for a frame (#100).
  useLayoutEffect(() => {
    void useAccountsAi.persist.rehydrate();
  }, []);

  return (
    <section aria-label="AI" data-testid="accounts-ai-panel" className="so-panel accounts-ai" data-collapsed={collapsed || undefined}>
      <div className="so-panel-face accounts-ai-face">
        <div className="accounts-ai-head">
          <h2 className="so-panel-title">AI</h2>
          <button
            type="button"
            className="so-btn accounts-ai-toggle"
            aria-expanded={!collapsed}
            aria-controls={bodyId}
            aria-label={collapsed ? "Show the AI panel" : "Hide the AI panel"}
            onClick={() => setCollapsed(!collapsed)}
          >
            {collapsed ? "Show" : "Hide"}
          </button>
        </div>
        <div id={bodyId} data-testid="accounts-ai-body" className="accounts-ai-body" hidden={collapsed}>
          <StatementImport />
          <div className="accounts-ai-chat">
            <AiChat
              intro="Ask about your Portfolios: what they hold, their cash, or how they did over time, such as how your Roth did this year. Import a statement above to propose its holdings and cash. The same conversation is in the Workspace's AI widget."
              placeholder="Ask about your Portfolios…"
            />
          </div>
        </div>
      </div>
    </section>
  );
}
