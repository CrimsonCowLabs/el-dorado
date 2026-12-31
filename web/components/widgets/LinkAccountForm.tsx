"use client";

import { APP_LABELS } from "@crimsoncowlabs/el-dorado-settings-catalogue/help";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { apiGet, apiPost } from "../../lib/api";
import { DEFAULT_ACCOUNT_TYPE, type AccountType } from "../../lib/accountTypes";
import AccountTypeSelect from "../AccountTypeSelect";
import {
  linkableBrokers,
  type BrokerAccountOption,
  type BrokerSummary,
  type Portfolio,
} from "../../lib/linkedPortfolio";

/**
 * Picks an account at a registered Broker and links it as a new Linked Portfolio (ADR-0011,
 * eodgooch/OpenTerminal#196). Only Brokers whose Plugin is switched on are offered, and an account that is already
 * linked can't be picked again. The Linked Portfolio's Account Type (ADR-0019, #54) starts as the
 * one the Broker reports for the account, else a guess from its label, for the user to confirm
 * or change. `onLinked` gets the new Linked Portfolio.
 */
export default function LinkAccountForm({ onLinked }: { onLinked: (portfolio: Portfolio) => void }) {
  const [brokerId, setBrokerId] = useState("");
  const [accountId, setAccountId] = useState("");
  // The type the user picked for the account picked, or null to take the account's own.
  const [chosenType, setChosenType] = useState<AccountType | null>(null);

  const { data: brokers = [] } = useQuery({
    queryKey: ["brokers"],
    queryFn: () => apiGet<BrokerSummary[]>("/api/brokers"),
  });
  const offered = linkableBrokers(brokers);
  const broker = brokerId || offered[0]?.id || "";

  const accountsQuery = useQuery({
    queryKey: ["broker-accounts", broker],
    queryFn: () => apiGet<BrokerAccountOption[]>(`/api/brokers/${encodeURIComponent(broker)}/accounts`),
    enabled: !!broker,
  });
  const accounts = accountsQuery.data ?? [];
  const unlinked = accounts.filter((a) => a.linkedPortfolioId === null);
  const account = accountId && unlinked.some((a) => a.id === accountId) ? accountId : unlinked[0]?.id ?? "";
  const picked = unlinked.find((a) => a.id === account);
  const accountType = chosenType ?? picked?.accountType ?? DEFAULT_ACCOUNT_TYPE;

  const link = useMutation({
    mutationFn: () => apiPost<Portfolio>("/api/portfolios/linked", { brokerId: broker, accountId: account, accountType }),
    onSuccess: (portfolio) => {
      setAccountId("");
      setChosenType(null);
      onLinked(portfolio);
    },
  });

  if (offered.length === 0) {
    return (
      <div className="p-1 dim" data-testid="link-account">
        No Broker is switched on. Switch on a Broker Plugin (such as the paper broker) on the Plugins page.
      </div>
    );
  }

  return (
    <form
      className="flex gap-1 p-1 border-b border-[var(--border)] items-center flex-wrap"
      data-testid="link-account"
      onSubmit={(e) => {
        e.preventDefault();
        if (broker && account) link.mutate();
      }}
    >
      <span className="dim">Broker</span>
      <select
        value={broker}
        onChange={(e) => {
          setBrokerId(e.target.value);
          setAccountId("");
          setChosenType(null);
        }}
      >
        {offered.map((b) => (
          <option key={b.id} value={b.id}>{b.name}</option>
        ))}
      </select>
      <span className="dim">Account</span>
      <select
        value={account}
        onChange={(e) => {
          setAccountId(e.target.value);
          setChosenType(null);
        }}
        disabled={unlinked.length === 0}
      >
        {accounts.map((a) => (
          <option key={a.id} value={a.id} disabled={a.linkedPortfolioId !== null}>
            {a.name} ({a.environment}){a.linkedPortfolioId !== null ? " · linked" : ""}
          </option>
        ))}
      </select>
      <span className="dim">{APP_LABELS.ACCOUNT_TYPE}</span>
      <AccountTypeSelect value={accountType} onChange={setChosenType} disabled={!picked} />
      {picked && chosenType === null && picked.accountTypeSource === "guess" && (
        <span className="dim" data-testid="account-type-guess">guessed from the account&apos;s name: confirm or change it</span>
      )}
      <button className="term-btn" type="submit" disabled={!account || link.isPending}>
        {APP_LABELS.LINK}
      </button>
      {accountsQuery.error && <span className="down">{(accountsQuery.error as Error).message}</span>}
      {!accountsQuery.isLoading && !accountsQuery.error && unlinked.length === 0 && (
        <span className="dim">Every account at this Broker is already linked.</span>
      )}
      {link.error && <span className="down">{(link.error as Error).message}</span>}
    </form>
  );
}
