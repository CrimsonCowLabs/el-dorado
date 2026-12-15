"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { apiGet, apiPatch, apiPost } from "../../lib/api";
import { DEFAULT_ACCOUNT_TYPE, groupByAccountType, type AccountType } from "../../lib/accountTypes";
import { describeLink, type BrokerSummary, type Portfolio } from "../../lib/linkedPortfolio";
import AccountTypeSelect from "../AccountTypeSelect";

/**
 * The Accounts page's list of the user's Portfolios (ADR-0018, ADR-0019, #54): under Taxable,
 * Retirement and Other, each with its Account Type, which the user changes in place, a Linked
 * Portfolio's included. Below them, a form makes a new manual Portfolio of a chosen type.
 */
export default function AccountsList() {
  const qc = useQueryClient();
  const portfoliosQuery = useQuery({ queryKey: ["portfolios"], queryFn: () => apiGet<Portfolio[]>("/api/portfolios") });
  const { data: brokers = [] } = useQuery({ queryKey: ["brokers"], queryFn: () => apiGet<BrokerSummary[]>("/api/brokers") });
  const portfolios = portfoliosQuery.data ?? [];

  const changeType = useMutation({
    mutationFn: ({ id, accountType }: { id: number; accountType: AccountType }) =>
      apiPatch<Portfolio>(`/api/portfolios/${id}`, { accountType }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["portfolios"] }),
  });

  if (portfoliosQuery.error) return <p className="down mt-2">{(portfoliosQuery.error as Error).message}</p>;

  return (
    <div className="mt-3 flex flex-col gap-3" data-testid="accounts-list">
      {groupByAccountType(portfolios)
        .filter((group) => group.portfolios.length > 0)
        .map((group) => (
          <section key={group.id} data-testid={`account-group-${group.id}`}>
            <h2 className="amber tracking-widest border-b border-[var(--border)] pb-1">{group.label.toUpperCase()}</h2>
            <ul>
              {group.portfolios.map((p) => (
                <li key={p.id} className="flex gap-2 items-center py-1 border-b border-[var(--border)]" data-testid="account-row">
                  <span className="font-bold">{p.name}</span>
                  {p.link && <span className="dim">LINKED · {describeLink(p.link, brokers)}</span>}
                  <span className="ml-auto">
                    <AccountTypeSelect
                      label={`${p.name}'s Account Type`}
                      value={p.accountType}
                      disabled={changeType.isPending}
                      onChange={(accountType) => changeType.mutate({ id: p.id, accountType })}
                    />
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      {changeType.error && <p className="down">{(changeType.error as Error).message}</p>}
      {!portfoliosQuery.isLoading && portfolios.length === 0 && <p className="dim">No Portfolios yet.</p>}
      <NewPortfolioForm onCreated={() => qc.invalidateQueries({ queryKey: ["portfolios"] })} />
    </div>
  );
}

/** Makes a new manual Portfolio of the Account Type chosen, `taxable` unless another is (#54). */
function NewPortfolioForm({ onCreated }: { onCreated: () => void }) {
  const [name, setName] = useState("");
  const [accountType, setAccountType] = useState<AccountType>(DEFAULT_ACCOUNT_TYPE);
  const create = useMutation({
    mutationFn: () => apiPost<Portfolio>("/api/portfolios", { name: name.trim(), accountType }),
    onSuccess: () => {
      setName("");
      setAccountType(DEFAULT_ACCOUNT_TYPE);
      onCreated();
    },
  });
  return (
    <form
      className="flex gap-1 items-center flex-wrap"
      data-testid="new-portfolio"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) create.mutate();
      }}
    >
      <span className="dim">New Portfolio</span>
      <input aria-label="New Portfolio's name" placeholder="Name" maxLength={64} value={name} onChange={(e) => setName(e.target.value)} />
      <AccountTypeSelect label="New Portfolio's Account Type" value={accountType} onChange={setAccountType} />
      <button className="term-btn" type="submit" disabled={!name.trim() || create.isPending}>
        ADD
      </button>
      {create.error && <span className="down">{(create.error as Error).message}</span>}
    </form>
  );
}
