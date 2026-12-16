import AccountsShell from "../../components/accounts/AccountsShell";
import AccountsAiPanel from "../../components/accounts/AccountsAiPanel";
import AccountsList from "../../components/accounts/AccountsList";
import "../../components/board/board.css";
import "../../components/accounts/accountsBoard.css";

/**
 * The Accounts page (ADR-0018, #52), behind the sign-in gate like every page: the user's
 * balance and each Account Type group's subtotal, then their Portfolios under those groups, each
 * type editable (ADR-0019, #54), each with its value and cash, a manual one's Cash Balance set
 * here (#55), and above them the valuation history from Daily Valuations (ADR-0020, #56). Beside
 * them, the AI panel, sharing the AI widget's conversation (#58).
 *
 * In the board world since #96 (#95): its root carries `.board-world`, and the chart leads the
 * page. Its own layout is accountsBoard.css, every rule under `.accounts-board`. The TopBar keeps
 * the terminal look. AccountsShell asks before leaving a panel's unsaved edits (#98).
 */
export default function AccountsPage() {
  return (
    <AccountsShell>
      <main className="board-world accounts-board">
        <h1 className="sr-only">Accounts</h1>
        <div className="accounts-board-main">
          <AccountsList />
        </div>
        <aside className="accounts-board-ai">
          <AccountsAiPanel />
        </aside>
      </main>
    </AccountsShell>
  );
}
