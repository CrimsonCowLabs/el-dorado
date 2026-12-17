"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { apiGet, apiPatch, apiPost } from "../../lib/api";
import { money, parseCash, type AccountBalances } from "../../lib/accountBalances";
import type { Portfolio } from "../../lib/linkedPortfolio";
import { portfolioEdit, type PortfolioDraft, type PortfolioUpdate } from "../../lib/portfolioEdit";
import { cashAsOfText } from "../../lib/portfolioTable";
import { describeRebuild, type RebuildResult } from "../../lib/valuationHistory";
import AccountTypeSelect from "../AccountTypeSelect";
import PanelBody from "../settings/PanelBody";
import PanelFoot, { ResultLine, type ActionResult } from "../settings/PanelFoot";
import { PendingActionCard, type PendingAction } from "../widgets/PendingActionsWidget";
import AccountsPanel from "./AccountsPanel";

export type PortfolioRow = AccountBalances<Portfolio>["groups"][number]["portfolios"][number];

/** A Portfolio's open Pending Actions, shared by its row's lamp and its Edit panel's proposals. */
export const usePendingActions = (portfolio: Portfolio) =>
  useQuery({
    queryKey: ["pending-actions", portfolio.id],
    queryFn: () => apiGet<PendingAction[]>(`/api/portfolios/${portfolio.id}/pending-actions`),
  }).data ?? [];

/**
 * A Portfolio's Edit panel (#98, #95), a steel panel under its row in the Portfolio table. Its
 * Account Type and, for a manual Portfolio, its Cash Balance are drafted, and its one amber Save
 * sends only what differs (portfolioEdit) in one PATCH; Discard drops the draft, and both are
 * disabled while nothing differs. A Linked Portfolio's cash is its Broker's, shown read-only with
 * when it was synced. It reports its unsaved edits (`onUnsaved`), so leaving it asks first.
 *
 * Under them, what acts at once, each on a steel button saying what it did: Rebuild history
 * (manual only), Undo its latest Positions Import (#103), and the Portfolio's waiting AI proposals, cash and Transaction ones, each
 * confirmed (perhaps changed) or rejected as before (ADR-0002).
 */
export default function PortfolioEditPanel({
  portfolio: p,
  autoFocus,
  onClose,
  onUnsaved,
  saved,
  onSaved,
  onChanged,
  onRebuilt,
  when,
}: {
  portfolio: PortfolioRow;
  autoFocus: boolean;
  onClose: () => void;
  onUnsaved: (unsaved: boolean) => void;
  /** Its last save worked and it hasn't been edited since: kept by the page (usePanelSwitch), as
   * a new Account Type moves the panel to another group, which mounts it anew. */
  saved: boolean;
  /** Says its save worked (true), or that it has been edited since (false). */
  onSaved: (saved: boolean) => void;
  /** After its Account Type or cash changes. */
  onChanged: () => void;
  /** After its history is rebuilt. */
  onRebuilt: () => void;
  /** How a time reads, for when its cash was synced. */
  when: (iso: string) => string;
}) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState<PortfolioDraft>({});
  const edit = portfolioEdit(p, draft);
  const [done, setDone] = useState<ActionResult>(null);

  useEffect(() => {
    onUnsaved(edit.dirty);
  }, [onUnsaved, edit.dirty]);
  useEffect(() => () => onUnsaved(false), [onUnsaved]);

  const save = useMutation({
    mutationFn: (update: PortfolioUpdate) => apiPatch<Portfolio>(`/api/portfolios/${p.id}`, update),
    onSuccess: (saved) => {
      // Show what's stored at once, before the Portfolios are listed again.
      if (saved?.id === p.id) qc.setQueryData<Portfolio[]>(["portfolios"], (list) => list?.map((q) => (q.id === saved.id ? saved : q)));
      setDraft({});
      onSaved(true);
      onChanged();
    },
  });
  const change = (next: PortfolioDraft) => {
    // The next edit ends the save's confirmation (and a failed save's error), but never a save under way.
    if (!save.isPending) save.reset();
    onSaved(false);
    setDraft((d) => ({ ...d, ...next }));
  };
  const discard = () => {
    setDraft({});
    save.reset();
    onSaved(false);
  };
  // A confirmed cash proposal sets the Cash Balance, so a Cash Balance drafted before it is dropped.
  const cashConfirmed = () => {
    setDraft(({ cash: _, ...rest }) => rest);
    onChanged();
  };

  const linkedCash = p.link ? `${p.value ? money(p.value.cash) : "—"} · ${cashAsOfText({ linked: true, cashUpdatedAt: null }, p.value, when)}` : null;

  return (
    <AccountsPanel title={p.name} autoFocus={autoFocus} onClose={onClose} data-testid="edit-panel">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!edit.dirty || edit.cashInvalid || save.isPending) return;
          save.mutate(edit.update);
        }}
      >
        <PanelBody>
          <label className="so-field">
            Account Type
            <AccountTypeSelect
              label={`${p.name}'s Account Type`}
              value={edit.accountType}
              disabled={save.isPending}
              onChange={(accountType) => change({ accountType })}
            />
          </label>
          {edit.cashText !== null ? (
            <label className="so-field">
              Cash Balance
              <input
                aria-label={`${p.name}'s Cash Balance`}
                inputMode="decimal"
                value={edit.cashText}
                disabled={save.isPending}
                aria-invalid={edit.cashInvalid || undefined}
                onChange={(e) => change({ cash: e.target.value })}
              />
            </label>
          ) : (
            <div className="so-field">
              Cash
              <span className="accounts-panel-readonly" data-testid="linked-cash">
                {linkedCash}
              </span>
              <span className="accounts-panel-hint">Its Broker&apos;s, as last synced.</span>
            </div>
          )}
        </PanelBody>
        <PanelFoot
          status={
            save.error
              ? { kind: "error", text: (save.error as Error).message }
              : edit.cashInvalid
                ? { kind: "warning", text: "The Cash Balance isn't a number." }
                : (save.isSuccess || saved) && !edit.dirty
                  ? { kind: "saved", text: "Saved" }
                  : { kind: "hint", text: p.link ? "Save changes the Account Type." : "Save changes the Account Type and Cash Balance together." }
          }
          dirty={edit.dirty}
          invalid={edit.cashInvalid}
          saving={save.isPending}
          onDiscard={discard}
        />
      </form>
      <ActsAtOnce portfolio={p} onDone={setDone} onCashConfirmed={cashConfirmed} onRebuilt={onRebuilt} onChanged={onChanged} />
      <div className="accounts-panel-done">
        <ResultLine result={done} />
      </div>
    </AccountsPanel>
  );
}

/** What acts at once in a Portfolio's Edit panel: Rebuild history, undoing its latest Positions Import, and the AI's proposals. */
function ActsAtOnce({
  portfolio: p,
  onDone,
  onCashConfirmed,
  onRebuilt,
  onChanged,
}: {
  portfolio: PortfolioRow;
  onDone: (result: ActionResult) => void;
  onCashConfirmed: () => void;
  onRebuilt: () => void;
  onChanged: () => void;
}) {
  const proposals = usePendingActions(p);
  const cash = proposals.filter((pa) => pa.operation === "SET_CASH");
  const transactions = proposals.filter((pa) => pa.operation !== "SET_CASH");
  const said = (message: string) => onDone({ ok: true, message });
  if (p.link && proposals.length === 0) return null;
  return (
    <div className="so-panel-body accounts-panel-now">
      {!p.link && <RebuildHistory portfolio={p} onDone={onDone} onRebuilt={onRebuilt} />}
      {!p.link && p.positionsImport?.latest && (
        <UndoImport portfolio={p} account={p.positionsImport.account} latest={p.positionsImport.latest} onDone={onDone} onChanged={onChanged} />
      )}
      {/* A Linked Portfolio's are listed too: one proposed before it was linked can still be rejected. */}
      {proposals.length > 0 && (
        <div className="accounts-proposals" data-testid="proposals">
          <h3 className="accounts-proposals-head">
            AI proposes {proposals.length} change{proposals.length === 1 ? "" : "s"}
          </h3>
          {cash.map((pa) => (
            <CashProposal key={pa.id} portfolio={p} pa={pa} onDone={onDone} onConfirmed={onCashConfirmed} />
          ))}
          {transactions.length > 0 && (
            <div data-testid="transaction-proposals">
              {transactions.map((pa) => (
                <PendingActionCard key={pa.id} pa={pa} pid={p.id} onDone={said} />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Rebuild history (ADR-0020, #57): backfills a manual Portfolio's every trading day from its first
 * Transaction, replacing backfilled Daily Valuations and never a live one, then says what it did.
 */
function RebuildHistory({ portfolio, onDone, onRebuilt }: { portfolio: Portfolio; onDone: (result: ActionResult) => void; onRebuilt: () => void }) {
  const rebuild = useMutation({
    mutationFn: () => apiPost<RebuildResult>(`/api/portfolios/valuations/${portfolio.id}/rebuild`, {}),
    onSuccess: (result) => {
      onDone({ ok: true, message: describeRebuild(result) });
      onRebuilt();
    },
    onError: (error) => onDone({ ok: false, message: error.message }),
  });
  return (
    <div className="accounts-panel-line">
      <button type="button" className="so-btn" disabled={rebuild.isPending} aria-label={`Rebuild ${portfolio.name}'s history`} onClick={() => rebuild.mutate()}>
        {rebuild.isPending ? "Rebuilding…" : "Rebuild history"}
      </button>
      <span className="accounts-panel-hint">
        Recomputes its value on every trading day since its first Transaction. Rebuilt days are approximate and never replace one taken at the close.
      </span>
    </div>
  );
}

/**
 * Undo latest import (ADR-0024, #103): removes every Transaction the Portfolio's latest Positions
 * Import wrote and puts back the Cash Balance it replaced. Only the latest can be undone.
 */
function UndoImport({
  portfolio,
  account,
  latest,
  onDone,
  onChanged,
}: {
  portfolio: Portfolio;
  account: string;
  latest: { id: number; fileDate: string };
  onDone: (result: ActionResult) => void;
  onChanged: () => void;
}) {
  const on = new Date(`${latest.fileDate}T12:00:00Z`).toLocaleDateString(undefined, { dateStyle: "medium", timeZone: "UTC" });
  const undo = useMutation({
    mutationFn: () => apiPost(`/api/portfolios/positions-import/${latest.id}/undo`, {}),
    onSuccess: () => {
      onDone({ ok: true, message: `Undid the positions import of ${on}.` });
      onChanged();
    },
    onError: (error) => onDone({ ok: false, message: error.message }),
  });
  return (
    <div className="accounts-panel-line">
      <button type="button" className="so-btn" disabled={undo.isPending} aria-label={`Undo ${portfolio.name}'s latest positions import`} onClick={() => undo.mutate()}>
        {undo.isPending ? "Undoing…" : "Undo latest import"}
      </button>
      <span className="accounts-panel-hint">
        Removes the Transactions and Cash Balance that account {account}&apos;s positions file of {on} wrote.
      </span>
    </div>
  );
}

/** An AI-proposed Cash Balance (a SET_CASH Pending Action, #55): confirmed, perhaps changed, or rejected. */
function CashProposal({
  portfolio,
  pa,
  onDone,
  onConfirmed,
}: {
  portfolio: Portfolio;
  pa: PendingAction;
  onDone: (result: ActionResult) => void;
  onConfirmed: () => void;
}) {
  const qc = useQueryClient();
  const [text, setText] = useState(() => String((JSON.parse(pa.payload) as { cash: number }).cash));
  const cash = parseCash(text);
  const settled = () => qc.invalidateQueries({ queryKey: ["pending-actions", portfolio.id] });
  const failed = (error: Error) => onDone({ ok: false, message: error.message });
  const confirm = useMutation({
    mutationFn: (value: number) => apiPost(`/api/portfolios/${portfolio.id}/pending-actions/${pa.id}/confirm`, { cash: value }),
    onSuccess: (_, value) => {
      settled();
      onConfirmed();
      onDone({ ok: true, message: `Confirmed the Cash Balance: ${money(value)}.` });
    },
    onError: failed,
  });
  const reject = useMutation({
    mutationFn: () => apiPost(`/api/portfolios/${portfolio.id}/pending-actions/${pa.id}/reject`, {}),
    onSuccess: () => {
      settled();
      onDone({ ok: true, message: "Rejected the proposed Cash Balance." });
    },
    onError: failed,
  });
  const busy = confirm.isPending || reject.isPending;
  return (
    <div className="accounts-panel-line" data-testid="cash-proposal">
      <label className="so-field">
        Proposed Cash Balance
        <input aria-label={`${portfolio.name}'s proposed Cash Balance`} inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)} />
      </label>
      <button type="button" className="so-btn" disabled={busy || cash === null} onClick={() => cash !== null && confirm.mutate(cash)}>
        Confirm
      </button>
      <button type="button" className="so-btn" disabled={busy} onClick={() => reject.mutate()}>
        Reject
      </button>
    </div>
  );
}
