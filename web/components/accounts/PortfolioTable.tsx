"use client";

import { useCallback, useRef, type MouseEvent } from "react";
import { ACCOUNT_TYPE_LABELS } from "../../lib/accountTypes";
import { money, type TableGroup } from "../../lib/accountBalances";
import { describeLink, type BrokerSummary, type Portfolio } from "../../lib/linkedPortfolio";
import { cashAsOfText, centsApart, portfolioLamp, type PortfolioLamp } from "../../lib/portfolioTable";
import { changeParts, sameSelection, selectedChange, selectedSeries, type ChartSelection, type ValuationHistory } from "../../lib/valuationHistory";
import type { PanelSwitch } from "./panelSwitch";
import PortfolioEditPanel, { usePendingActions, type PortfolioRow } from "./PortfolioEditPanel";
import FlapText from "../auth/FlapText";
import { Sparkline } from "./ValuationChart";

/**
 * When cash was set or synced, short enough for its column: "Dec 14, 3:00 PM". The date and the
 * time each hold together (no-break spaces), so a narrow column wraps it once, between them (#100).
 */
export const formatWhen = (iso: string) => {
  const at = new Date(iso);
  const unbroken = (part: string) => part.replace(/\s/g, "\u00a0");
  return `${unbroken(at.toLocaleDateString(undefined, { month: "short", day: "numeric" }))}, ${unbroken(at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }))}`;
};

/** What a screen reader hears for a row's lamp; an unlit lamp says nothing. */
const LAMP_TEXT: Record<PortfolioLamp, string> = { lit: "AI proposals waiting", unknown: "Value couldn't load", unlit: "" };

/** How many columns the table has, for the rows that span them all. */
const COLUMN_COUNT = 9;

/** What charting a Portfolio selects. */
const ownSelection = (p: Portfolio): ChartSelection => ({ kind: "portfolio", id: p.id });

/**
 * The Accounts page's Portfolio table (#97, #95): one semantic table, its rows grouped under
 * Taxable, Retirement and Other (only groups with a Portfolio), each group's heading with its
 * subtotal, as the server groups and totals them (#112); until its groups come, every Portfolio
 * under no heading. Columns: lamp · name (board caps; a Linked Portfolio says what it's linked to) ·
 * Account Type · sparkline · value · change over the range (sign and arrow, never colour) · cash
 * · how old the cash is (synced or set). A lamp is lit amber while AI proposals wait on its
 * Portfolio, glass while its value couldn't load, unlit otherwise. Clicking a row, or Enter on its
 * name's button, charts that Portfolio, and the charted row is marked; the sparkline is steel,
 * amber when charted. Narrow tables drop columns by priority (accountsBoard.css). When the
 * 60-second refresh changes a value, its changed characters flip into the cell (#100, FlapText's
 * plain flip); with reduced motion it swaps.
 *
 * Each row's Edit button opens its Portfolio's Edit panel (#98) in a row under it, one panel at a
 * time (`panels`, shared with New Portfolio's): opening another, or closing one, asks first while
 * it has unsaved edits, and a row whose panel has some is marked. Closed by Esc or Close, the
 * panel gives focus back to its row's Edit button.
 */
export default function PortfolioTable({
  groups,
  valuesFailed,
  brokers,
  history,
  selection,
  onSelect,
  panels,
  onChanged,
  onRebuilt,
}: {
  /** The table's groups (tableGroups): a total or value that is null reads "—". */
  groups: ReadonlyArray<TableGroup<Portfolio>>;
  /** Whether asking for the values failed: a Portfolio left without one has a glass lamp. */
  valuesFailed: boolean;
  brokers: readonly BrokerSummary[];
  history: ValuationHistory | undefined;
  selection: ChartSelection;
  onSelect: (selection: ChartSelection) => void;
  /** Which panel is open, and which has unsaved edits. */
  panels: PanelSwitch;
  /** After a Portfolio's Account Type or cash changes. */
  onChanged: () => void;
  /** After a Portfolio's history is rebuilt. */
  onRebuilt: () => void;
}) {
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
            <tbody key={group.id} aria-labelledby={group.label === null ? undefined : `accounts-group-${group.id}`} data-testid={`account-group-${group.id}`}>
              {group.label !== null && (
                <tr className="accounts-group-row">
                  <th scope="colgroup" colSpan={COLUMN_COUNT} id={`accounts-group-${group.id}`} data-testid="account-group-head">
                    <span>{group.label}</span>
                    <span className="accounts-group-subtotal">{group.total === null ? "—" : money(group.total)}</span>
                  </th>
                </tr>
              )}
              {group.portfolios.map((p) => (
                <PortfolioTableRow
                  key={p.id}
                  portfolio={p}
                  valuesFailed={valuesFailed}
                  brokers={brokers}
                  history={history}
                  selected={sameSelection(selection, ownSelection(p))}
                  onSelect={() => onSelect(ownSelection(p))}
                  panels={panels}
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

/**
 * A figure in the table, its cents in their own span, which the narrowest table drops so a large
 * value still fits on a phone (#100, accountsBoard.css). With `flips`, a new figure's changed
 * characters flip in (FlapText's plain flip).
 */
export function Figure({ text, flips = false }: { text: string; flips?: boolean }) {
  const [whole, cents, rest] = centsApart(text);
  const part = (t: string) => (flips ? <FlapText text={t} plain /> : t);
  return (
    <>
      {part(whole)}
      {cents && <span className="accounts-cents">{part(cents)}</span>}
      {rest}
    </>
  );
}

/** A Portfolio's row, and while it is being edited the row of its Edit panel under it. */
function PortfolioTableRow({
  portfolio: p,
  valuesFailed,
  brokers,
  history,
  selected,
  onSelect,
  panels: { open, unsaved, saved, go, report, markSaved },
  onChanged,
  onRebuilt,
}: {
  portfolio: PortfolioRow;
  valuesFailed: boolean;
  brokers: readonly BrokerSummary[];
  history: ValuationHistory | undefined;
  selected: boolean;
  onSelect: () => void;
  panels: PanelSwitch;
  onChanged: () => void;
  onRebuilt: () => void;
}) {
  const editing = open === p.id;
  const proposals = usePendingActions(p);
  const lamp = portfolioLamp({ proposals: proposals.length, value: p.value, valuesFailed });
  const points = selectedSeries(history, ownSelection(p));
  const change = selectedChange(history, ownSelection(p));
  const parts = change && changeParts(change);
  const panelId = `accounts-edit-${p.id}`;
  const editRef = useRef<HTMLButtonElement>(null);
  const onUnsaved = useCallback((edits: boolean) => report(p.id, edits), [report, p.id]);
  const onSaved = useCallback((done: boolean) => markSaved(p.id, done), [markSaved, p.id]);
  // Esc or Close: the row's Edit button has focus again, unless leaving the edits was refused.
  const close = () => {
    if (go(null)) editRef.current?.focus();
  };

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
          {unsaved === p.id && <span className="accounts-unsaved">Unsaved edits</span>}
        </th>
        <td className="accounts-col-type" data-testid="account-type">
          {ACCOUNT_TYPE_LABELS[p.accountType]}
        </td>
        <td className="accounts-col-trend">
          <Sparkline points={points} selected={selected} />
        </td>
        <td className="accounts-col-num" data-testid="account-value">
          {/* Mounted with its first value, so only a refresh that changes it flips it (#100) */}
          {p.value ? <Figure text={money(p.value.value)} flips /> : "—"}
        </td>
        <td className="accounts-col-num accounts-col-change" data-testid="account-change">
          {parts ? (
            <>
              <span className="accounts-change-amount">
                <Figure text={parts.amount} />
              </span>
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
            ref={editRef}
            type="button"
            className="so-btn accounts-edit-btn"
            aria-label={`Edit ${p.name}`}
            aria-expanded={editing}
            aria-controls={editing ? panelId : undefined}
            onClick={() => go(editing ? null : p.id)}
          >
            Edit
          </button>
        </td>
      </tr>
      {editing && (
        <tr className="accounts-panel-row" id={panelId}>
          <td colSpan={COLUMN_COUNT}>
            <PortfolioEditPanel
              portfolio={p}
              autoFocus
              onClose={close}
              onUnsaved={onUnsaved}
              saved={saved === p.id}
              onSaved={onSaved}
              onChanged={onChanged}
              onRebuilt={onRebuilt}
              when={formatWhen}
            />
          </td>
        </tr>
      )}
    </>
  );
}
