import PageFrame from "../../components/PageFrame";
import AccountsAiPanel from "../../components/accounts/AccountsAiPanel";
import AccountsList from "../../components/accounts/AccountsList";

/**
 * The Accounts page (ADR-0018, #52), behind the sign-in gate like every page: the user's
 * balance and each Account Type group's subtotal, then their Portfolios under those groups, each
 * type editable (ADR-0019, #54), each with its value and cash, a manual one's Cash Balance set
 * here (#55), and above them the valuation history from Daily Valuations (ADR-0020, #56). Beside
 * them, the AI panel, sharing the AI widget's conversation (#58).
 */
export default function AccountsPage() {
  return (
    <PageFrame>
      <main className="p-4 text-[12px]">
        <h1 className="amber font-bold tracking-widest">ACCOUNTS</h1>
        <div className="flex flex-col lg:flex-row lg:items-start gap-4">
          <div className="flex-1 min-w-0">
            <AccountsList />
          </div>
          <aside className="lg:w-[380px] lg:shrink-0 lg:sticky lg:top-0 mt-3">
            <AccountsAiPanel />
          </aside>
        </div>
      </main>
    </PageFrame>
  );
}
