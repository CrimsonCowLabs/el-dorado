"use client";

import { APP_LABELS } from "@crimsoncowlabs/el-dorado-settings-catalogue/help";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { apiGet, apiPost } from "../../lib/api";
import { ACCOUNT_TYPE_LABELS, DEFAULT_ACCOUNT_TYPE, type AccountType } from "../../lib/accountTypes";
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
 * or change.
 *
 * Link into (#228) links it into one of the User's manual Portfolios instead of a new one: that
 * Portfolio keeps its name, Account Type, Daily Valuations and Transactions (the server's
 * linkAccount), so no Type is picked, and the form says when the Broker's differs. `onLinked`
 * gets the Linked Portfolio, new or linked into.
 */
export default function LinkAccountForm({ onLinked }: { onLinked: (portfolio: Portfolio) => void }) {
  const qc = useQueryClient();
  const [brokerId, setBrokerId] = useState("");
  const [accountId, setAccountId] = useState("");
  // The type the user picked for the account picked, or null to take the account's own.
  const [chosenType, setChosenType] = useState<AccountType | null>(null);
  // The id of the manual Portfolio to link into, or "" for a new Portfolio.
  const [intoId, setIntoId] = useState("");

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
  // The same query as the Portfolio widget's and the Accounts page's list, so linking refreshes it.
  const { data: portfolios = [] } = useQuery({ queryKey: ["portfolios"], queryFn: () => apiGet<Portfolio[]>("/api/portfolios") });
  const manual = portfolios.filter((p) => p.link === null);
  const into = manual.find((p) => String(p.id) === intoId) ?? null;
  const accounts = accountsQuery.data ?? [];
  const unlinked = accounts.filter((a) => a.linkedPortfolioId === null);
  const account = accountId && unlinked.some((a) => a.id === accountId) ? accountId : unlinked[0]?.id ?? "";
  const picked = unlinked.find((a) => a.id === account);
  const accountType = chosenType ?? picked?.accountType ?? DEFAULT_ACCOUNT_TYPE;

  const link = useMutation({
    mutationFn: () =>
      apiPost<Portfolio>(
        "/api/portfolios/linked",
        into ? { brokerId: broker, accountId: account, portfolioId: into.id } : { brokerId: broker, accountId: account, accountType }
      ),
    onSuccess: (portfolio) => {
      setAccountId("");
      setChosenType(null);
      setIntoId("");
      // A Portfolio linked into has its Broker's Positions, cash and fills now, wherever it is shown.
      for (const key of ["positions", "transactions", "balances"]) qc.invalidateQueries({ queryKey: [key, portfolio.id] });
      onLinked(portfolio);
    },
  });

  if (offered.length === 0) {
    return (
      <div className="p-1 dim" data-testid="link-account">
        No Broker is switched on. Switch on a Broker Plugin (such as the paper broker) in Settings.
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
      <span className="dim">{APP_LABELS.LINK_INTO}</span>
      <select aria-label={APP_LABELS.LINK_INTO} value={into ? String(into.id) : ""} onChange={(e) => setIntoId(e.target.value)}>
        <option value="">{APP_LABELS.LINK_INTO_NEW}</option>
        {manual.map((p) => (
          <option key={p.id} value={String(p.id)}>{p.name}</option>
        ))}
      </select>
      {into ? (
        <span className="dim" data-testid="link-into-keeps">
          keeps its name, {ACCOUNT_TYPE_LABELS[into.accountType]}, valuation history and Transactions
          {picked && picked.accountType !== into.accountType ? ` (the Broker's is ${ACCOUNT_TYPE_LABELS[picked.accountType]})` : ""}
        </span>
      ) : (
        <>
          <span className="dim">{APP_LABELS.ACCOUNT_TYPE}</span>
          <AccountTypeSelect value={accountType} onChange={setChosenType} disabled={!picked} />
          {picked && chosenType === null && picked.accountTypeSource === "guess" && (
            <span className="dim" data-testid="account-type-guess">guessed from the account&apos;s name: confirm or change it</span>
          )}
        </>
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
