import PageFrame from "../../components/PageFrame";
import AccountsList from "../../components/accounts/AccountsList";

/**
 * The Accounts page (ADR-0018, #52), behind the sign-in gate like every page: the user's
 * Portfolios under their Account Type groups, each type editable (ADR-0019, #54). The balance,
 * valuation history and the AI panel come with the rest of ADR-0019 and ADR-0020.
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
