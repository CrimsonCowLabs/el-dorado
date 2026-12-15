import PageFrame from "../../components/PageFrame";
import AccountsList from "../../components/accounts/AccountsList";

/**
 * The Accounts page (ADR-0018, #52), behind the sign-in gate like every page: the user's
 * balance and each Account Type group's subtotal, then their Portfolios under those groups, each
 * type editable (ADR-0019, #54), each with its value and cash, a manual one's Cash Balance set
 * here (#55). The valuation history and the AI panel come with ADR-0020 and the rest of ADR-0018.
 */
export default function AccountsPage() {
  return (
    <PageFrame>
      <main className="p-4 text-[12px]">
        <h1 className="amber font-bold tracking-widest">ACCOUNTS</h1>
        <AccountsList />
      </main>
    </PageFrame>
  );
}
