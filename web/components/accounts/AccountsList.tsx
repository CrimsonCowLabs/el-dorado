"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { apiGet, apiPatch, apiPost } from "../../lib/api";
import { DEFAULT_ACCOUNT_TYPE, type AccountType } from "../../lib/accountTypes";
import { accountBalances, money, parseCash, type PortfolioValue } from "../../lib/accountBalances";
import { describeLink, type BrokerSummary, type Portfolio } from "../../lib/linkedPortfolio";
import {
  describeRebuild,
  sameSelection,
  selectedSeries,
  type ChartSelection,
  type RebuildResult,
  type ValuationHistory,
  type ValuationRange,
} from "../../lib/valuationHistory";
import AccountTypeSelect from "../AccountTypeSelect";
import { PendingActionCard, type PendingAction } from "../widgets/PendingActionsWidget";
import { Sparkline, ValuationChart } from "./ValuationChart";

/** How long the Accounts page waits before asking for its Portfolios' values again. */
const VALUES_REFRESH_MS = 60_000;

const formatWhen = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/**
 * The Accounts page's list of the user's Portfolios (ADR-0018, ADR-0019, #54, #55): first the
 * balance, the sum of every Portfolio's value, and each Account Type group's subtotal; then the
 * Portfolios under Taxable, Retirement and Other, each with its Account Type, which the user
 * changes in place, its value and its cash. A manual Portfolio's Cash Balance is set here, and an
 * AI-proposed one (a SET_CASH Pending Action) is confirmed or rejected here; a Linked Portfolio's
 * cash is its Broker's, with when it was synced. Below them, a form makes a new manual Portfolio.
 * Above it all, the valuation history (ADR-0020, #56) charts the balance, a group or a Portfolio
 * over the range chosen: the balance and each subtotal choose what it shows, and so does each
 * Portfolio's sparkline. A manual Portfolio's history can be rebuilt from its Transactions (#57).
 */
export default function AccountsList() {
  const qc = useQueryClient();
  const [range, setRange] = useState<ValuationRange>("1Y");
  const [selection, setSelection] = useState<ChartSelection>({ kind: "total" });
  const valuationHistoryQuery = useQuery({
    queryKey: ["valuation-history", range],
    queryFn: () => apiGet<ValuationHistory>(`/api/portfolios/valuations?range=${range}`),
  });
  const valuationHistory = valuationHistoryQuery.data;
  const isSelected = (s: ChartSelection) => sameSelection(s, selection);
  const seriesOf = (id: number) => valuationHistory?.portfolios.find((p) => p.id === id)?.points ?? [];
  const portfoliosQuery = useQuery({ queryKey: ["portfolios"], queryFn: () => apiGet<Portfolio[]>("/api/portfolios") });
  const valuesQuery = useQuery({
    queryKey: ["portfolio-values"],
    queryFn: () => apiGet<PortfolioValue[]>("/api/portfolios/values"),
    refetchInterval: VALUES_REFRESH_MS,
  });
  const { data: brokers = [] } = useQuery({ queryKey: ["brokers"], queryFn: () => apiGet<BrokerSummary[]>("/api/brokers") });
  const portfolios = portfoliosQuery.data ?? [];
  const { total, groups } = accountBalances(portfolios, valuesQuery.data ?? []);
  const chartLabel =
    selection.kind === "total"
      ? "Balance"
      : selection.kind === "group"
        ? (groups.find((g) => g.id === selection.id)?.label ?? "")
        : (portfolios.find((p) => p.id === selection.id)?.name ?? "");
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["portfolios"] });
    qc.invalidateQueries({ queryKey: ["portfolio-values"] });
    // A changed Account Type moves a Portfolio's history to another group.
    qc.invalidateQueries({ queryKey: ["valuation-history"] });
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
        <ValuationChart
          label={chartLabel}
          points={selectedSeries(valuationHistory, selection)}
          range={range}
          onRange={setRange}
          loading={valuationHistoryQuery.isLoading}
        />
      )}
      {valuationHistoryQuery.error && <p className="down">{(valuationHistoryQuery.error as Error).message}</p>}
      {portfolios.length > 0 && (
        <div data-testid="account-balance">
          <button
            type="button"
            className="text-[16px] text-left"
            aria-pressed={isSelected({ kind: "total" })}
            aria-label="Chart the balance"
            onClick={() => setSelection({ kind: "total" })}
          >
            <span className="dim">BALANCE </span>
            <span className="amber font-bold" data-testid="account-balance-total">
              {valuesQuery.data ? money(total) : "—"}
            </span>
          </button>
          <div className="flex gap-3 dim">
            {groups.map((g) => (
              <button
                type="button"
                key={g.id}
                className={isSelected({ kind: "group", id: g.id }) ? "amber" : undefined}
                aria-pressed={isSelected({ kind: "group", id: g.id })}
                onClick={() => setSelection({ kind: "group", id: g.id })}
                data-testid={`account-subtotal-${g.id}`}
              >
                {g.label.toUpperCase()} {valuesQuery.data ? money(g.subtotal) : "—"}
              </button>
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
                    <span className="ml-auto">
                      <Sparkline
                        label={p.name}
                        points={seriesOf(p.id)}
                        selected={isSelected({ kind: "portfolio", id: p.id })}
                        onSelect={() => setSelection({ kind: "portfolio", id: p.id })}
                      />
                    </span>
                    <span data-testid="account-value">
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
                        {p.value?.cashAsOf ? ` · synced ${formatWhen(p.value.cashAsOf)}` : " · not synced yet"}
                      </span>
                    ) : (
                      <>
                        <CashBalanceEditor key={`${p.id}-${p.cashUpdatedAt}`} portfolio={p} onSaved={refresh} />
                        <RebuildHistory portfolio={p} onRebuilt={() => qc.invalidateQueries({ queryKey: ["valuation-history"] })} />
                      </>
                    )}
                    {/* A Linked Portfolio's are listed too: one proposed before it was linked can still be rejected. */}
                    <CashProposals portfolio={p} onConfirmed={refresh} />
                  </div>
                  {/* A Linked Portfolio's too, so one proposed before it was linked can be rejected. */}
                  <TransactionProposals portfolio={p} />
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
      <button className="term-btn" type="submit" disabled={cash === null || save.isPending}>
        SET
      </button>
      <span>{portfolio.cashUpdatedAt ? `set ${formatWhen(portfolio.cashUpdatedAt)}` : "never set"}</span>
      {save.error && <span className="down">{(save.error as Error).message}</span>}
    </form>
  );
}

/**
 * Rebuild history (ADR-0020, #57): backfills a manual Portfolio's every trading day from its first
 * Transaction, replacing backfilled Daily Valuations and never a live one, then says what it did.
 */
function RebuildHistory({ portfolio, onRebuilt }: { portfolio: Portfolio; onRebuilt: () => void }) {
  const rebuild = useMutation({
    mutationFn: () => apiPost<RebuildResult>(`/api/portfolios/valuations/${portfolio.id}/rebuild`, {}),
    onSuccess: onRebuilt,
  });
  return (
    <span className="flex gap-1 items-center" data-testid="rebuild-history">
      <button
        className="term-btn"
        disabled={rebuild.isPending}
        aria-label={`Rebuild ${portfolio.name}'s history`}
        title="Recompute this Portfolio's value on every trading day since its first Transaction. Rebuilt days are approximate (today's cash, options without a stored price left out) and never replace a Daily Valuation taken at the close."
        onClick={() => rebuild.mutate()}
      >
        {rebuild.isPending ? "REBUILDING…" : "REBUILD HISTORY"}
      </button>
      {rebuild.data && <span>{describeRebuild(rebuild.data)}</span>}
      {rebuild.error && <span className="down">{(rebuild.error as Error).message}</span>}
    </span>
  );
}

/** A Portfolio's open Pending Actions, shared by its cash and Transaction proposals. */
const usePendingActions = (portfolio: Portfolio) =>
  useQuery({
    queryKey: ["pending-actions", portfolio.id],
    queryFn: () => apiGet<PendingAction[]>(`/api/portfolios/${portfolio.id}/pending-actions`),
  }).data ?? [];

/**
 * A Portfolio's AI-proposed Transactions, such as a statement's opening ones (#59): each confirmed,
 * perhaps changed, or rejected, as in the Workspace's Pending Actions widget.
 */
function TransactionProposals({ portfolio }: { portfolio: Portfolio }) {
  const proposals = usePendingActions(portfolio).filter((pa) => pa.operation !== "SET_CASH");
  if (proposals.length === 0) return null;
  return (
    <div className="mt-1 border border-[var(--border)]" data-testid="transaction-proposals">
      <div className="amber px-2 pt-1">
        AI proposes {proposals.length} Transaction{proposals.length === 1 ? "" : "s"}
      </div>
      {proposals.map((pa) => (
        <PendingActionCard key={pa.id} pa={pa} pid={portfolio.id} />
      ))}
    </div>
  );
}

/** A manual Portfolio's AI-proposed Cash Balances (SET_CASH Pending Actions, #55): each confirmed, perhaps changed, or rejected. */
function CashProposals({ portfolio, onConfirmed }: { portfolio: Portfolio; onConfirmed: () => void }) {
  const proposals = usePendingActions(portfolio).filter((pa) => pa.operation === "SET_CASH");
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
