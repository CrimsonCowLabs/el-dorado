"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { apiGet, apiPatch, apiPost, fmt } from "../../lib/api";
import { DEFAULT_ACCOUNT_TYPE, type AccountType } from "../../lib/accountTypes";
import { accountBalances, type PortfolioValue } from "../../lib/accountBalances";
import { describeLink, type BrokerSummary, type Portfolio } from "../../lib/linkedPortfolio";
import AccountTypeSelect from "../AccountTypeSelect";

/** How long the Accounts page waits before asking for its Portfolios' values again. */
const VALUES_REFRESH_MS = 60_000;

const money = (n: number) => `${n < 0 ? "-" : ""}$${fmt(Math.abs(n))}`;
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/**
 * The Accounts page's list of the user's Portfolios (ADR-0018, ADR-0019, #54, #55): first the
 * balance, the sum of every Portfolio's value, and each Account Type group's subtotal; then the
 * Portfolios under Taxable, Retirement and Other, each with its Account Type, which the user
 * changes in place, its value and its cash. A manual Portfolio's Cash Balance is set here, and an
 * AI-proposed one (a SET_CASH Pending Action) is confirmed or rejected here; a Linked Portfolio's
 * cash is its Broker's, with when it was synced. Below them, a form makes a new manual Portfolio.
 */
export default function AccountsList() {
  const qc = useQueryClient();
  const portfoliosQuery = useQuery({ queryKey: ["portfolios"], queryFn: () => apiGet<Portfolio[]>("/api/portfolios") });
  const valuesQuery = useQuery({
    queryKey: ["portfolio-values"],
    queryFn: () => apiGet<PortfolioValue[]>("/api/portfolios/values"),
    refetchInterval: VALUES_REFRESH_MS,
  });
  const { data: brokers = [] } = useQuery({ queryKey: ["brokers"], queryFn: () => apiGet<BrokerSummary[]>("/api/brokers") });
  const portfolios = portfoliosQuery.data ?? [];
  const { total, groups } = accountBalances(portfolios, valuesQuery.data ?? []);
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["portfolios"] });
    qc.invalidateQueries({ queryKey: ["portfolio-values"] });
  };

  const changeType = useMutation({
    mutationFn: ({ id, accountType }: { id: number; accountType: AccountType }) =>
      apiPatch<Portfolio>(`/api/portfolios/${id}`, { accountType }),
    onSuccess: refresh,
  });

  if (portfoliosQuery.error) return <p className="down mt-2">{(portfoliosQuery.error as Error).message}</p>;

  return (
    <div className="mt-3 flex flex-col gap-3" data-testid="accounts-list">
      {portfolios.length > 0 && (
        <div data-testid="account-balance">
          <div className="text-[16px]">
            <span className="dim">BALANCE </span>
            <span className="amber font-bold" data-testid="account-balance-total">
              {valuesQuery.data ? money(total) : "—"}
            </span>
          </div>
          <div className="flex gap-3 dim">
            {groups.map((g) => (
              <span key={g.id} data-testid={`account-subtotal-${g.id}`}>
                {g.label.toUpperCase()} {valuesQuery.data ? money(g.subtotal) : "—"}
              </span>
            ))}
          </div>
          {valuesQuery.error && <p className="down">{(valuesQuery.error as Error).message}</p>}
        </div>
      )}
      {groups
        .filter((group) => group.portfolios.length > 0)
        .map((group) => (
          <section key={group.id} data-testid={`account-group-${group.id}`}>
            <div className="flex items-baseline border-b border-[var(--border)] pb-1">
              <h2 className="amber tracking-widest">{group.label.toUpperCase()}</h2>
              <span className="ml-auto amber">{valuesQuery.data ? money(group.subtotal) : "—"}</span>
            </div>
            <ul>
              {group.portfolios.map((p) => (
                <li key={p.id} className="py-1 border-b border-[var(--border)]" data-testid="account-row">
                  <div className="flex gap-2 items-center flex-wrap">
                    <span className="font-bold">{p.name}</span>
                    {p.link && <span className="dim">LINKED · {describeLink(p.link, brokers)}</span>}
                    <span className="ml-auto" data-testid="account-value">
                      {p.value ? money(p.value.value) : "—"}
                    </span>
                    <AccountTypeSelect
                      label={`${p.name}'s Account Type`}
                      value={p.accountType}
                      disabled={changeType.isPending}
                      onChange={(accountType) => changeType.mutate({ id: p.id, accountType })}
                    />
                  </div>
                  <div className="flex gap-2 items-center flex-wrap dim" data-testid="account-cash">
                    {p.link ? (
                      <span>
                        cash {p.value ? money(p.value.cash) : "—"}
                        {p.value?.cashAsOf ? ` · synced ${when(p.value.cashAsOf)}` : " · not synced yet"}
                      </span>
                    ) : (
                      <>
                        <CashBalanceEditor key={`${p.id}-${p.cashUpdatedAt}`} portfolio={p} onSaved={refresh} />
                        <CashProposals portfolio={p} onConfirmed={refresh} />
                      </>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        ))}
      {changeType.error && <p className="down">{(changeType.error as Error).message}</p>}
      {!portfoliosQuery.isLoading && portfolios.length === 0 && <p className="dim">No Portfolios yet.</p>}
      <NewPortfolioForm onCreated={refresh} />
    </div>
  );
}

/** A dollar amount typed in, or null when it isn't one. */
function parseCash(text: string): number | null {
  const n = Number(text.replace(/[$,\s]/g, ""));
  return text.trim() !== "" && Number.isFinite(n) ? n : null;
}

/** Sets a manual Portfolio's Cash Balance (#55), negative allowed, and says when it was last set. */
function CashBalanceEditor({ portfolio, onSaved }: { portfolio: Portfolio; onSaved: () => void }) {
  const [text, setText] = useState(String(portfolio.cashBalance ?? 0));
  const cash = parseCash(text);
  const save = useMutation({
    mutationFn: (cashBalance: number) => apiPatch<Portfolio>(`/api/portfolios/${portfolio.id}`, { cashBalance }),
    onSuccess: onSaved,
  });
  return (
    <form
      className="flex gap-1 items-center"
      onSubmit={(e) => {
        e.preventDefault();
        if (cash !== null) save.mutate(cash);
      }}
    >
      <span>cash $</span>
      <input
        className="w-28"
        aria-label={`${portfolio.name}'s Cash Balance`}
        inputMode="decimal"
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <button className="term-btn" type="submit" disabled={cash === null || cash === portfolio.cashBalance || save.isPending}>
        SET
      </button>
      <span>{portfolio.cashUpdatedAt ? `set ${when(portfolio.cashUpdatedAt)}` : "never set"}</span>
      {save.error && <span className="down">{(save.error as Error).message}</span>}
    </form>
  );
}

type PendingAction = { id: number; operation: string; payload: string; created_at: string };

/** A manual Portfolio's AI-proposed Cash Balances (SET_CASH Pending Actions, #55): each confirmed, perhaps changed, or rejected. */
function CashProposals({ portfolio, onConfirmed }: { portfolio: Portfolio; onConfirmed: () => void }) {
  const { data = [] } = useQuery({
    queryKey: ["pending-actions", portfolio.id],
    queryFn: () => apiGet<PendingAction[]>(`/api/portfolios/${portfolio.id}/pending-actions`),
  });
  const proposals = data.filter((pa) => pa.operation === "SET_CASH");
  return (
    <>
      {proposals.map((pa) => (
        <CashProposal key={pa.id} portfolio={portfolio} pa={pa} onConfirmed={onConfirmed} />
      ))}
    </>
  );
}

function CashProposal({ portfolio, pa, onConfirmed }: { portfolio: Portfolio; pa: PendingAction; onConfirmed: () => void }) {
  const qc = useQueryClient();
  const [text, setText] = useState(() => String((JSON.parse(pa.payload) as { cash: number }).cash));
  const cash = parseCash(text);
  const settled = () => qc.invalidateQueries({ queryKey: ["pending-actions", portfolio.id] });
  const confirm = useMutation({
    mutationFn: (value: number) => apiPost(`/api/portfolios/${portfolio.id}/pending-actions/${pa.id}/confirm`, { cash: value }),
    onSuccess: () => {
      settled();
      onConfirmed();
    },
  });
  const reject = useMutation({
    mutationFn: () => apiPost(`/api/portfolios/${portfolio.id}/pending-actions/${pa.id}/reject`, {}),
    onSuccess: settled,
  });
  const busy = confirm.isPending || reject.isPending;
  return (
    <span className="flex gap-1 items-center" data-testid="cash-proposal">
      <span className="amber">AI proposes cash $</span>
      <input className="w-28" aria-label={`${portfolio.name}'s proposed Cash Balance`} value={text} onChange={(e) => setText(e.target.value)} />
      <button className="term-btn" disabled={busy || cash === null} onClick={() => cash !== null && confirm.mutate(cash)}>
        CONFIRM
      </button>
      <button className="term-btn" disabled={busy} onClick={() => reject.mutate()}>
        REJECT
      </button>
      {(confirm.error || reject.error) && <span className="down">{((confirm.error ?? reject.error) as Error).message}</span>}
    </span>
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
