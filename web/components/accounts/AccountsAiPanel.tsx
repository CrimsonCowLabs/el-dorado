"use client";

import AiChat from "../AiChat";
import StatementImport from "./StatementImport";

/**
 * The Accounts page's AI panel (ADR-0018, #58): the AI chat, sharing the AI widget's conversation,
 * which sees every Portfolio with its Account Type, value and cash and can look up their valuation
 * history. What it would change it only proposes, as Pending Actions (ADR-0002), a statement
 * imported above the chat included (#59).
 */
export default function AccountsAiPanel() {
  return (
    <section aria-label="AI" data-testid="accounts-ai-panel" className="flex flex-col border border-[var(--border)] h-[480px]">
      <h2 className="amber font-bold tracking-widest px-2 py-1 border-b border-[var(--border)] shrink-0">AI</h2>
      <StatementImport />
      <div className="flex-1 min-h-0">
        <AiChat
          intro="Ask about your Portfolios: what they hold, their cash, or how they did over time, such as how your Roth did this year. Import a statement above to propose its holdings and cash. The same conversation is in the Workspace's AI widget."
          placeholder="Ask about your Portfolios…"
        />
      </div>
    </section>
  );
}
