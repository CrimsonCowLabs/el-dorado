"use client";

import { APP_LABELS } from "@crimsoncowlabs/el-dorado-settings-catalogue/help";
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { apiPost } from "../../lib/api";
import { money } from "../../lib/accountBalances";
import {
  accountSummary,
  choiceFor,
  describeApplied,
  describePlannedChange,
  readyToApply,
  type AccountPreview,
  type ApplyResponse,
  type ImportChoice,
  type ImportTarget,
  type PositionsPreview,
} from "../../lib/positionsImport";
import AccountTypeSelect from "../AccountTypeSelect";
import PanelBody from "../settings/PanelBody";
import { ResultLine, type ActionResult } from "../settings/PanelFoot";
import AccountsPanel from "./AccountsPanel";

const PREVIEW = "/api/portfolios/positions-import/preview";
/** How long a typed Portfolio name waits before the preview is asked for again. */
const RETYPE_MS = 300;

const day = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString(undefined, { dateStyle: "medium", timeZone: "UTC" });

/**
 * Import positions CSV's panel (ADR-0024, #103): the owner loads a broker's positions file
 * (Fidelity's Portfolio Positions CSV), and each account in it makes its manual Portfolio match
 * the file. The server parses it and previews, per account: the Portfolio it goes into (the one
 * its account number matches, else one the owner picks or a new one named from the file), the
 * holdings added, changed and closed, the new Cash Balance and the rows skipped with why. Nothing
 * is written until its one amber Apply, which writes it all at once; each import it made can then
 * be undone on a steel button (and later from its Portfolio's Edit panel).
 */
export default function PositionsImportPanel({ onClose, onChanged }: { onClose: () => void; onChanged: () => void }) {
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [choices, setChoices] = useState<Record<string, ImportChoice>>({});
  const [sent, setSent] = useState<Record<string, ImportChoice>>({});
  const [done, setDone] = useState<ActionResult>(null);
  const [applied, setApplied] = useState<Array<{ importId: number; name: string; undone: boolean }>>([]);
  useEffect(() => {
    const t = setTimeout(() => setSent(choices), RETYPE_MS);
    return () => clearTimeout(t);
  }, [choices]);

  const preview = useQuery({
    queryKey: ["positions-import-preview", file?.text, sent],
    queryFn: () => apiPost<PositionsPreview>(PREVIEW, { text: file!.text, choices: sent }),
    enabled: file !== null,
    placeholderData: keepPreviousData,
    gcTime: 0,
  });

  const apply = useMutation({
    mutationFn: () => apiPost<ApplyResponse>("/api/portfolios/positions-import/apply", { text: file!.text, choices: sent }),
    onSuccess: (result) => {
      setDone({ ok: true, message: describeApplied(result.applied, result.preview) });
      setApplied(
        result.applied.map((a) => ({
          importId: a.importId,
          name: result.preview.accounts.find((p) => p.accountNumber === a.accountNumber)?.target.name ?? "its Portfolio",
          undone: false,
        }))
      );
      setChoices({});
      setSent({});
      onChanged();
      void preview.refetch();
    },
    onError: (error) => setDone({ ok: false, message: error.message }),
  });

  const undo = useMutation({
    mutationFn: (importId: number) => apiPost(`/api/portfolios/positions-import/${importId}/undo`, {}),
    onSuccess: (_, importId) => {
      const name = applied.find((a) => a.importId === importId)?.name;
      setApplied((list) => list.map((a) => (a.importId === importId ? { ...a, undone: true } : a)));
      setDone({ ok: true, message: `Undid the import into ${name ?? "its Portfolio"}.` });
      onChanged();
      void preview.refetch();
    },
    onError: (error) => setDone({ ok: false, message: error.message }),
  });

  const choose = async (picked: File | undefined) => {
    setDone(null);
    setApplied([]);
    setChoices({});
    setSent({});
    setReadError(null);
    if (!picked) return setFile(null);
    try {
      setFile({ name: picked.name, text: await picked.text() });
    } catch {
      setFile(null);
      setReadError("That file couldn't be read.");
    }
  };
  const setTarget = (account: AccountPreview, target: ImportTarget) => {
    const choice = choiceFor(target);
    setDone(null);
    setChoices((c) => {
      const { [account.accountNumber]: _, ...rest } = c;
      return choice ? { ...rest, [account.accountNumber]: choice } : rest;
    });
  };

  const shown = preview.data;
  const busy = apply.isPending || preview.isFetching || JSON.stringify(sent) !== JSON.stringify(choices);
  return (
    <AccountsPanel title={APP_LABELS.IMPORT_POSITIONS_CSV} autoFocus onClose={onClose} data-testid="positions-import">
      <PanelBody>
        <label className="so-field">
          {APP_LABELS.POSITIONS_FILE}
          <input type="file" aria-label={APP_LABELS.POSITIONS_FILE} accept=".csv,text/csv" onChange={(e) => void choose(e.target.files?.[0])} />
          <span className="accounts-panel-hint">
            Fidelity&apos;s Portfolio Positions CSV. Each account in it makes its manual Portfolio match the file, by adjusting Transactions dated the
            file&apos;s date. Your other Portfolios are left alone.
          </span>
        </label>
        {readError && <ResultLine result={{ ok: false, message: readError }} />}
        {preview.error && <ResultLine result={{ ok: false, message: preview.error.message }} />}
        {shown && file && (
          <div className="positions-import-preview" data-testid="positions-import-preview">
            <p className="accounts-panel-hint">
              {shown.brokerLabel} positions, downloaded {day(shown.fileDate)}.
            </p>
            {shown.accounts.map((account) => (
              <AccountPreviewCard
                key={account.accountNumber}
                account={account}
                choice={choices[account.accountNumber]}
                disabled={apply.isPending}
                onTarget={(t) => setTarget(account, t)}
              />
            ))}
          </div>
        )}
      </PanelBody>
      <div className="so-panel-foot accounts-panel-foot">
        <div className="accounts-panel-actions">
          <button
            type="button"
            className="so-btn so-btn-primary"
            disabled={!shown || !file || busy || !readyToApply(shown)}
            onClick={() => {
              setDone(null);
              apply.mutate();
            }}
          >
            {apply.isPending ? "Applying…" : APP_LABELS.APPLY}
          </button>
          {applied
            .filter((a) => !a.undone)
            .map((a) => (
              <button key={a.importId} type="button" className="so-btn" disabled={undo.isPending} onClick={() => undo.mutate(a.importId)}>
                Undo {a.name}
              </button>
            ))}
        </div>
        {done ? (
          <ResultLine result={done} />
        ) : (
          <p className="settings-status" data-status="hint">
            {shown && file && !readyToApply(shown) && shown.accounts.every((a) => a.problem === null)
              ? "Nothing to apply: no account has changes."
              : "Nothing is written until Apply, and an import can be undone."}
          </p>
        )}
      </div>
    </AccountsPanel>
  );
}

/** One account of the file: where it goes, and what it would change. */
function AccountPreviewCard({
  account,
  choice,
  disabled,
  onTarget,
}: {
  account: AccountPreview;
  choice: ImportChoice | undefined;
  disabled: boolean;
  onTarget: (target: ImportTarget) => void;
}) {
  const { target, plan } = account;
  // The draft follows what the owner typed, not the server's echo, so typing isn't overwritten mid-word.
  const draft = choice && "create" in choice ? choice.create : target.kind === "create" ? target : account.suggested;
  return (
    <section className="positions-import-account" aria-label={`Account ${account.masked}`} data-testid="positions-import-account">
      <h3 className="positions-import-head">
        {account.masked} · {account.accountName}
      </h3>
      {target.kind === "matched" ? (
        <p className="accounts-panel-hint">Into {target.name}, which this account number matches.</p>
      ) : (
        <div className="accounts-panel-line">
          <label className="so-field">
            Into
            <select
              aria-label={`Portfolio for account ${account.masked}`}
              value={target.kind === "existing" ? String(target.portfolioId) : "new"}
              disabled={disabled}
              onChange={(e) => {
                const id = e.target.value;
                if (id === "new") onTarget({ kind: "create", ...draft });
                else onTarget({ kind: "existing", portfolioId: Number(id), name: account.candidates.find((c) => c.id === Number(id))?.name ?? "" });
              }}
            >
              <option value="new">A new Portfolio</option>
              {account.candidates.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          {target.kind === "create" && (
            <>
              <label className="so-field">
                Name
                <input
                  aria-label={`New Portfolio's name for account ${account.masked}`}
                  maxLength={64}
                  value={draft.name}
                  disabled={disabled}
                  onChange={(e) => onTarget({ kind: "create", name: e.target.value, accountType: draft.accountType })}
                />
              </label>
              <label className="so-field">
                Account Type
                <AccountTypeSelect
                  label={`New Portfolio's Account Type for account ${account.masked}`}
                  value={draft.accountType}
                  disabled={disabled}
                  onChange={(accountType) => onTarget({ kind: "create", name: draft.name, accountType })}
                />
              </label>
            </>
          )}
        </div>
      )}
      {account.refused || account.problem ? (
        <ResultLine result={{ ok: false, message: (account.refused ?? account.problem) as string }} />
      ) : (
        <p className="positions-import-summary" data-testid="positions-import-summary">
          {accountSummary(account)}
        </p>
      )}
      {plan && plan.changes.length > 0 && (
        <ul className="positions-import-list" aria-label={`Changes for account ${account.masked}`}>
          {plan.changes.map((c) => (
            <li key={`${c.kind}-${c.symbol}`}>{describePlannedChange(c)}</li>
          ))}
        </ul>
      )}
      {plan?.cash && (
        <p className="positions-import-cash">
          Cash Balance {money(plan.cash.from)} → {money(plan.cash.to)}
        </p>
      )}
      {plan && plan.skipped.length > 0 && (
        <ul className="positions-import-list positions-import-skipped" aria-label={`Rows skipped for account ${account.masked}`}>
          {plan.skipped.map((s, i) => (
            <li key={`${s.symbol}-${i}`}>
              Skipped {s.symbol || s.description}: {s.reason}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
