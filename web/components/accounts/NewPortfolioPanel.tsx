"use client";

import { useMutation } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { apiPost } from "../../lib/api";
import { DEFAULT_ACCOUNT_TYPE, type AccountType } from "../../lib/accountTypes";
import type { Portfolio } from "../../lib/linkedPortfolio";
import AccountTypeSelect from "../AccountTypeSelect";
import PanelBody from "../settings/PanelBody";
import { ResultLine } from "../settings/PanelFoot";
import AccountsPanel from "./AccountsPanel";

/**
 * New Portfolio's panel (#98): makes a manual Portfolio of the name and Account Type given,
 * `taxable` unless another is chosen (#54), by its one amber Add. A name typed and not added is
 * an unsaved edit (`onUnsaved`). It stays open once one is added, saying so, ready for another.
 */
export default function NewPortfolioPanel({
  autoFocus,
  onClose,
  onUnsaved,
  onCreated,
}: {
  autoFocus: boolean;
  /** Close; left out while it is the empty page's one panel. */
  onClose?: () => void;
  onUnsaved: (unsaved: boolean) => void;
  onCreated: () => void;
}) {
  const [name, setName] = useState("");
  const [accountType, setAccountType] = useState<AccountType>(DEFAULT_ACCOUNT_TYPE);
  const dirty = name.trim() !== "";
  useEffect(() => {
    onUnsaved(dirty);
  }, [onUnsaved, dirty]);
  useEffect(() => () => onUnsaved(false), [onUnsaved]);

  const create = useMutation({
    mutationFn: () => apiPost<Portfolio>("/api/portfolios", { name: name.trim(), accountType }),
    onSuccess: () => {
      setName("");
      setAccountType(DEFAULT_ACCOUNT_TYPE);
      onCreated();
    },
  });

  return (
    <AccountsPanel title="New Portfolio" autoFocus={autoFocus} onClose={onClose} data-testid="new-portfolio">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (dirty && !create.isPending) create.mutate();
        }}
      >
        <PanelBody>
          <label className="so-field">
            Name
            <input
              aria-label="New Portfolio's name"
              maxLength={64}
              value={name}
              onChange={(e) => {
                if (!create.isPending) create.reset();
                setName(e.target.value);
              }}
            />
          </label>
          <label className="so-field">
            Account Type
            <AccountTypeSelect label="New Portfolio's Account Type" value={accountType} onChange={setAccountType} />
          </label>
        </PanelBody>
        <div className="so-panel-foot accounts-panel-foot">
          <div className="accounts-panel-actions">
            <button type="submit" className="so-btn so-btn-primary" disabled={!dirty || create.isPending}>
              {create.isPending ? "Adding…" : "Add"}
            </button>
          </div>
          {create.error ? (
            <ResultLine result={{ ok: false, message: create.error.message }} />
          ) : create.isSuccess ? (
            <ResultLine result={{ ok: true, message: `Added ${create.data?.name ?? "the Portfolio"}.` }} />
          ) : (
            <p className="settings-status" data-status="hint">
              A manual Portfolio: you enter its Transactions and Cash Balance.
            </p>
          )}
        </div>
      </form>
    </AccountsPanel>
  );
}
