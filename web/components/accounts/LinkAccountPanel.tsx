"use client";

import { APP_LABELS } from "@crimsoncowlabs/el-dorado-settings-catalogue/help";
import { useState } from "react";
import type { Portfolio } from "../../lib/linkedPortfolio";
import { ResultLine } from "../settings/PanelFoot";
import LinkAccountForm from "../widgets/LinkAccountForm";
import AccountsPanel from "./AccountsPanel";

/**
 * Link account's panel on the Accounts page (#227): the Portfolio widget's own Link form
 * (LinkAccountForm, POST /api/portfolios/linked) in a steel panel. Like New Portfolio's, it stays
 * open once an account is linked, saying which, ready for another; `onLinked` lists it.
 */
export default function LinkAccountPanel({
  autoFocus,
  onClose,
  onLinked,
}: {
  autoFocus: boolean;
  onClose: () => void;
  onLinked: (portfolio: Portfolio) => void;
}) {
  const [linked, setLinked] = useState<string | null>(null);
  return (
    <AccountsPanel title={APP_LABELS.ACCOUNTS_LINK_ACCOUNT} autoFocus={autoFocus} onClose={onClose} data-testid="link-account-panel">
      <LinkAccountForm
        onLinked={(portfolio) => {
          setLinked(portfolio.name);
          onLinked(portfolio);
        }}
      />
      {linked !== null && (
        <div className="so-panel-foot accounts-panel-foot">
          <ResultLine result={{ ok: true, message: `Linked ${linked}.` }} />
        </div>
      )}
    </AccountsPanel>
  );
}
