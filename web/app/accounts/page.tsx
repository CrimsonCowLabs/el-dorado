import PageFrame from "../../components/PageFrame";

/**
 * The Accounts page (ADR-0018, #52), behind the sign-in gate like every page. Empty for now: the
 * balance, the Portfolios grouped by Account Type, their valuation history and the AI panel come
 * with ADR-0019 and ADR-0020.
 */
export default function AccountsPage() {
  return (
    <PageFrame>
      <main className="p-4 text-[12px]">
        <h1 className="amber font-bold tracking-widest">ACCOUNTS</h1>
        <p className="dim mt-2">
          Your balance, your Portfolios by Account Type and their valuation history will show here.
        </p>
      </main>
    </PageFrame>
  );
}
