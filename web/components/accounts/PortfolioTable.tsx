"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type MouseEvent } from "react";
import { apiGet, apiPatch, apiPost } from "../../lib/api";
import { ACCOUNT_TYPE_LABELS, type AccountType } from "../../lib/accountTypes";
import { money, parseCash, type AccountBalances } from "../../lib/accountBalances";
import { describeLink, type BrokerSummary, type Portfolio } from "../../lib/linkedPortfolio";
import { cashAsOfText, portfolioLamp, type PortfolioLamp } from "../../lib/portfolioTable";
import {
  changeParts,
  describeRebuild,
  rangeChange,
  sameSelection,
  selectedSeries,
  type ChartSelection,
  type RebuildResult,
  type ValuationHistory,
} from "../../lib/valuationHistory";
import AccountTypeSelect from "../AccountTypeSelect";
import { PendingActionCard, type PendingAction } from "../widgets/PendingActionsWidget";
import BoardError from "./BoardError";
import { Sparkline } from "./ValuationChart";

/** When cash was set or synced, short enough for its column: "Dec 14, 3:00 PM". */
const formatWhen = (iso: string) => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** What a screen reader hears for a row's lamp; an unlit lamp says nothing. */
const LAMP_TEXT: Record<PortfolioLamp, string> = { lit: "AI proposals waiting", unknown: "Value couldn't load", unlit: "" };

/** How many columns the table has, for the rows that span them all. */
const COLUMN_COUNT = 9;

type PortfolioRow = AccountBalances<Portfolio>["groups"][number]["portfolios"][number];

/** What charting a Portfolio selects. */
const ownSelection = (p: Portfolio): ChartSelection => ({ kind: "portfolio", id: p.id });

/**
 * The Accounts page's Portfolio table (#97, #95): one semantic table, its rows grouped under
 * Taxable, Retirement and Other (only groups with a Portfolio), each group's heading with its
 * subtotal. Columns: lamp · name (board caps; a Linked Portfolio says what it's linked to) ·
 * Account Type · sparkline · value · change over the range (sign and arrow, never colour) · cash
 * · how old the cash is (synced or set). A lamp is lit amber while AI proposals wait on its
 * Portfolio, glass while its value couldn't load, unlit otherwise. Clicking a row, or Enter on its
 * name's button, charts that Portfolio, and the charted row is marked; the sparkline is steel,
 * amber when charted. Narrow tables drop columns by priority (accountsBoard.css).
 *
 * Until the Edit panel (#98), each row's Edit button opens a row under it holding the controls
 * the old list had: its Account Type (saved when picked), a manual Portfolio's Cash Balance and
 * Rebuild history, and its AI-proposed Cash Balances and Transactions.
 */
export default function PortfolioTable({
  groups,
  valuesLoaded,
  valuesFailed,
  brokers,
  history,
  selection,
  onSelect,
  onChanged,
  onRebuilt,
}: {
  groups: AccountBalances<Portfolio>["groups"];
  /** Whether the Portfolios' values have loaded; until then values and subtotals read "—". */
  valuesLoaded: boolean;
  /** Whether asking for the values failed: a Portfolio left without one has a glass lamp. */
  valuesFailed: boolean;
  brokers: readonly BrokerSummary[];
  history: ValuationHistory | undefined;
  selection: ChartSelection;
  onSelect: (selection: ChartSelection) => void;
  /** After a Portfolio's Account Type or cash changes. */
  onChanged: () => void;
  /** After a Portfolio's history is rebuilt. */
  onRebuilt: () => void;
}) {
  const [editing, setEditing] = useState<ReadonlySet<number>>(new Set());
  const toggleEdit = (id: number) =>
    setEditing((open) => {
      const next = new Set(open);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const shown = groups.filter((g) => g.portfolios.length > 0);

  return (
    <div className="accounts-table-frame">
      <div className="accounts-table-face">
        <table className="accounts-table">
          <caption>Portfolios</caption>
          <thead>
            <tr>
              <th scope="col" className="accounts-col-lamp">
                <span className="sr-only">State</span>
              </th>
              <th scope="col">Portfolio</th>
              <th scope="col" className="accounts-col-type">
                Account Type
              </th>
              <th scope="col" className="accounts-col-trend">
                Trend
              </th>
              <th scope="col" className="accounts-col-num">
                Value
              </th>
              <th scope="col" className="accounts-col-num">
                Change
              </th>
              <th scope="col" className="accounts-col-num accounts-col-cash">
                Cash
              </th>
              <th scope="col" className="accounts-col-asof">
                Cash as of
              </th>
              <th scope="col" className="accounts-col-edit">
                <span className="sr-only">Edit</span>
              </th>
            </tr>
          </thead>
          {shown.map((group) => (
            <tbody key={group.id} aria-labelledby={`accounts-group-${group.id}`} data-testid={`account-group-${group.id}`}>
              <tr className="accounts-group-row">
                <th scope="colgroup" colSpan={COLUMN_COUNT} id={`accounts-group-${group.id}`} data-testid="account-group-head">
                  <span>{group.label}</span>
                  <span className="accounts-group-subtotal">{valuesLoaded ? money(group.subtotal) : "—"}</span>
                </th>
              </tr>
              {group.portfolios.map((p) => (
                <PortfolioTableRow
                  key={p.id}
                  portfolio={p}
                  valuesFailed={valuesFailed}
                  brokers={brokers}
                  history={history}
                  selected={sameSelection(selection, ownSelection(p))}
                  onSelect={() => onSelect(ownSelection(p))}
                  editing={editing.has(p.id)}
                  onToggleEdit={() => toggleEdit(p.id)}
                  onChanged={onChanged}
                  onRebuilt={onRebuilt}
                />
              ))}
            </tbody>
          ))}
        </table>
      </div>
    </div>
  );
}

/** A Portfolio's row, and while it is being edited the row of its controls under it. */
function PortfolioTableRow({
  portfolio: p,
  valuesFailed,
  brokers,
  history,
  selected,
  onSelect,
  editing,
  onToggleEdit,
  onChanged,
  onRebuilt,
}: {
  portfolio: PortfolioRow;
  valuesFailed: boolean;
  brokers: readonly BrokerSummary[];
  history: ValuationHistory | undefined;
  selected: boolean;
  onSelect: () => void;
  editing: boolean;
  onToggleEdit: () => void;
  onChanged: () => void;
  onRebuilt: () => void;
}) {
  const proposals = usePendingActions(p);
  const lamp = portfolioLamp({ proposals: proposals.length, value: p.value, valuesFailed });
  const points = selectedSeries(history, ownSelection(p));
  const change = rangeChange(points);
  const parts = change && changeParts(change);
  const toolsId = `accounts-edit-${p.id}`;

  // The whole row charts its Portfolio; its own controls (Edit) keep their clicks. The name's
  // button (named by the name alone, so it stays the row's header) is the row's keyboard way in,
  // and its click comes through here too.
  const onRowClick = (e: MouseEvent<HTMLTableRowElement>) => {
    const control = (e.target as Element).closest("button, a, input, select, textarea, label");
    if (control && !control.hasAttribute("data-chart")) return;
    onSelect();
  };

  return (
    <>
      <tr className="accounts-row" data-testid="account-row" data-lamp={lamp} data-selected={selected ? "" : undefined} onClick={onRowClick}>
        <td className="accounts-col-lamp">
          <span className="so-lamp" data-lamp={lamp} aria-hidden="true" />
          {LAMP_TEXT[lamp] && <span className="sr-only">{LAMP_TEXT[lamp]}</span>}
        </td>
        <th scope="row" className="accounts-col-name">
          <button type="button" className="accounts-row-name" data-chart="" aria-pressed={selected} title={`Chart ${p.name}`}>
            {p.name}
          </button>
          {p.link && <span className="accounts-row-link">LINKED · {describeLink(p.link, brokers)}</span>}
        </th>
        <td className="accounts-col-type" data-testid="account-type">
          {ACCOUNT_TYPE_LABELS[p.accountType]}
        </td>
        <td className="accounts-col-trend">
          <Sparkline points={points} selected={selected} />
        </td>
        <td className="accounts-col-num" data-testid="account-value">
          {p.value ? money(p.value.value) : "—"}
        </td>
        <td className="accounts-col-num accounts-col-change" data-testid="account-change">
          {parts ? (
            <>
              <span>{parts.amount}</span>
              {parts.percent && <span className="accounts-change-pct"> {parts.percent}</span>}
            </>
          ) : (
            "—"
          )}
        </td>
        <td className="accounts-col-num accounts-col-cash" data-testid="account-cash">
          {p.value ? money(p.value.cash) : "—"}
        </td>
        <td className="accounts-col-asof" data-testid="account-cash-as-of">
          {cashAsOfText({ linked: p.link !== null, cashUpdatedAt: p.cashUpdatedAt }, p.value, formatWhen)}
        </td>
        <td className="accounts-col-edit">
          <button
            type="button"
            className="so-btn accounts-edit-btn"
            aria-label={`Edit ${p.name}`}
            aria-expanded={editing}
            aria-controls={editing ? toolsId : undefined}
            onClick={onToggleEdit}
          >
            Edit
          </button>
        </td>
      </tr>
      {editing && (
        <tr className="accounts-tools-row" id={toolsId}>
          <td colSpan={COLUMN_COUNT}>
            <PortfolioTools portfolio={p} onChanged={onChanged} onRebuilt={onRebuilt} />
          </td>
        </tr>
      )}
    </>
  );
}

/** A Portfolio's controls, under its row until the Edit panel (#98) replaces them. */
function PortfolioTools({ portfolio: p, onChanged, onRebuilt }: { portfolio: PortfolioRow; onChanged: () => void; onRebuilt: () => void }) {
  const changeType = useMutation({
    mutationFn: (accountType: AccountType) => apiPatch<Portfolio>(`/api/portfolios/${p.id}`, { accountType }),
    onSuccess: onChanged,
  });
  return (
    <div className="accounts-tools">
      <div className="accounts-tools-line">
        <AccountTypeSelect
          label={`${p.name}'s Account Type`}
          value={p.accountType}
          disabled={changeType.isPending}
          onChange={(accountType) => changeType.mutate(accountType)}
        />
        {changeType.error && <BoardError error={changeType.error} />}
        {!p.link && (
          <>
            <CashBalanceEditor key={`${p.id}-${p.cashUpdatedAt}`} portfolio={p} onSaved={onChanged} />
            <RebuildHistory portfolio={p} onRebuilt={onRebuilt} />
          </>
        )}
      </div>
      {/* A Linked Portfolio's are listed too: one proposed before it was linked can still be rejected. */}
      <CashProposals portfolio={p} onConfirmed={onChanged} />
      <TransactionProposals portfolio={p} />
    </div>
  );
}

/** Sets a manual Portfolio's Cash Balance (#55), negative allowed. */
function CashBalanceEditor({ portfolio, onSaved }: { portfolio: Portfolio; onSaved: () => void }) {
  const [text, setText] = useState(String(portfolio.cashBalance ?? 0));
  const cash = parseCash(text);
  const save = useMutation({
    mutationFn: (cashBalance: number) => apiPatch<Portfolio>(`/api/portfolios/${portfolio.id}`, { cashBalance }),
    onSuccess: onSaved,
  });
  return (
    <form
      className="accounts-tools-line"
      onSubmit={(e) => {
        e.preventDefault();
        if (cash !== null) save.mutate(cash);
      }}
    >
      <span className="dim">cash $</span>
      <input aria-label={`${portfolio.name}'s Cash Balance`} inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)} />
      <button className="term-btn" type="submit" disabled={cash === null || save.isPending}>
        SET
      </button>
      {save.error && <BoardError error={save.error} />}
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
    <span className="accounts-tools-line" data-testid="rebuild-history">
      <button
        type="button"
        className="term-btn"
        disabled={rebuild.isPending}
        aria-label={`Rebuild ${portfolio.name}'s history`}
        title="Recompute this Portfolio's value on every trading day since its first Transaction. Rebuilt days are approximate (today's cash, options without a stored price left out) and never replace a Daily Valuation taken at the close."
        onClick={() => rebuild.mutate()}
      >
        {rebuild.isPending ? "REBUILDING…" : "REBUILD HISTORY"}
      </button>
      {rebuild.data && <span className="dim">{describeRebuild(rebuild.data)}</span>}
      {rebuild.error && <BoardError error={rebuild.error} />}
    </span>
  );
}

/** A Portfolio's open Pending Actions, shared by its lamp and its cash and Transaction proposals. */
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
    <div className="accounts-proposals" data-testid="transaction-proposals">
      <div className="amber">
        AI proposes {proposals.length} Transaction change{proposals.length === 1 ? "" : "s"}
      </div>
      {proposals.map((pa) => (
        <PendingActionCard key={pa.id} pa={pa} pid={portfolio.id} />
      ))}
    </div>
  );
}

/** A Portfolio's AI-proposed Cash Balances (SET_CASH Pending Actions, #55): each confirmed, perhaps changed, or rejected. */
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
    <span className="accounts-tools-line" data-testid="cash-proposal">
      <span className="amber">AI proposes cash $</span>
      <input aria-label={`${portfolio.name}'s proposed Cash Balance`} inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)} />
      <button type="button" className="term-btn" disabled={busy || cash === null} onClick={() => cash !== null && confirm.mutate(cash)}>
        CONFIRM
      </button>
      <button type="button" className="term-btn" disabled={busy} onClick={() => reject.mutate()}>
        REJECT
      </button>
      {(confirm.error || reject.error) && <BoardError error={confirm.error ?? reject.error} />}
    </span>
  );
}
