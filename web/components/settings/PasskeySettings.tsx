"use client";

import { APP_LABELS } from "@crimsoncowlabs/el-dorado-settings-catalogue/help";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { ResultLine, type ActionResult } from "./PanelFoot";
import {
  fetchPasskeyStatus,
  fetchRegisteredPasskeys,
  PASSKEYS_QUERY_KEY,
  passkeyChoice,
  registerPasskey,
  removePasskey,
  renamePasskey,
  thisPage,
  type PasskeyChoice,
  type PasskeySummary,
} from "../../lib/passkeys";

type Result = ActionResult;

/**
 * The Passkeys panel's body (in the board look since #86): register a passkey on this device, one per device (#18), and see,
 * rename and remove the registered ones (#19). Removing asks first. Even the last passkey can be
 * removed: the password always stays, so the owner keeps a way in. Each change is made straight
 * away, with no Save; Add a passkey is the panel's one amber button.
 */
export default function PasskeySettings() {
  const [choice, setChoice] = useState<PasskeyChoice | undefined>(undefined);
  const [passkeys, setPasskeys] = useState<PasskeySummary[] | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result>(null);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [confirmingRemove, setConfirmingRemove] = useState<string | null>(null);

  const queryClient = useQueryClient();
  // Each reload also updates the Settings board's Passkeys row.
  const reload = useCallback(
    () =>
      fetchRegisteredPasskeys().then((list) => {
        setPasskeys(list);
        queryClient.setQueryData(PASSKEYS_QUERY_KEY, list);
      }),
    [queryClient]
  );

  useEffect(() => {
    void fetchPasskeyStatus().then((status) => setChoice(passkeyChoice("register", status, thisPage())));
    void reload();
  }, [reload]);

  async function act(change: () => Promise<string | null>, done: string) {
    setBusy(true);
    setResult(null);
    const refused = await change();
    await reload();
    setBusy(false);
    if (refused) return setResult({ ok: false, message: refused });
    // Only on success, so a refused name stays in the field to fix.
    setRenaming(null);
    setConfirmingRemove(null);
    setResult({ ok: true, message: done });
  }

  return (
    <PasskeySettingsView
      choice={choice}
      passkeys={passkeys}
      busy={busy}
      result={result}
      renaming={renaming}
      confirmingRemove={confirmingRemove}
      onRegister={() => void act(registerPasskey, "Passkey registered on this device.")}
      onStartRename={(p) => {
        setConfirmingRemove(null);
        setRenaming({ id: p.id, name: p.name });
      }}
      onRenameChange={(name) => setRenaming((r) => (r ? { ...r, name } : r))}
      onSaveName={() => renaming && void act(() => renamePasskey(renaming.id, renaming.name), "Passkey renamed.")}
      onStartRemove={(id) => {
        setRenaming(null);
        setConfirmingRemove(id);
      }}
      onRemove={(id) => void act(() => removePasskey(id), "Passkey removed. It can no longer sign in.")}
      onCancel={() => {
        setRenaming(null);
        setConfirmingRemove(null);
      }}
    />
  );
}

/** A stored ISO time as the owner's locale shows a date and time. */
function when(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export function PasskeySettingsView({
  choice,
  passkeys,
  busy = false,
  result = null,
  renaming = null,
  confirmingRemove = null,
  onRegister,
  onStartRename,
  onRenameChange,
  onSaveName,
  onStartRemove,
  onRemove,
  onCancel,
}: {
  choice: PasskeyChoice | undefined;
  /** undefined while loading, null when they couldn't be loaded. */
  passkeys?: PasskeySummary[] | null;
  busy?: boolean;
  result?: Result;
  renaming?: { id: string; name: string } | null;
  confirmingRemove?: string | null;
  onRegister?: () => void;
  onStartRename?: (passkey: PasskeySummary) => void;
  onRenameChange?: (name: string) => void;
  onSaveName?: () => void;
  onStartRemove?: (id: string) => void;
  onRemove?: (id: string) => void;
  onCancel?: () => void;
}) {
  return (
    <>
      {passkeys === null && (
        <p className="so-error" role="alert">
          Couldn&apos;t load your passkeys.
        </p>
      )}
      {passkeys?.length === 0 && <p className="so-note">No passkeys yet. You sign in with your password.</p>}
      {passkeys && passkeys.length > 0 && (
        <ul className="settings-item-list" aria-label="Passkeys">
          {passkeys.map((p) => (
            <li key={p.id}>
              {renaming?.id === p.id ? (
                <span className="settings-field-secret">
                  <input
                    aria-label="Passkey name"
                    maxLength={64}
                    autoFocus
                    value={renaming.name}
                    onChange={(e) => onRenameChange?.(e.target.value)}
                    onKeyDown={(e) => {
                      // Enter saves this name, and submits nothing else.
                      if (e.key === "Enter") {
                        e.preventDefault();
                        if (!busy) onSaveName?.();
                      }
                    }}
                  />
                  <button type="button" className="so-btn" disabled={busy} onClick={onSaveName}>
                    Save name
                  </button>
                  <button type="button" className="so-btn" disabled={busy} onClick={onCancel}>
                    Cancel
                  </button>
                </span>
              ) : (
                <span className="settings-item-row">
                  <span className="settings-item-name">{p.name}</span>
                  <span className="settings-row-actions">
                    <button type="button" className="so-btn settings-btn-small" disabled={busy} onClick={() => onStartRename?.(p)}>
                      Rename
                    </button>
                    <button type="button" className="so-btn settings-btn-small" disabled={busy} onClick={() => onStartRemove?.(p.id)}>
                      Remove
                    </button>
                  </span>
                </span>
              )}
              <span className="settings-field-note">
                Added {when(p.addedAt)} · {p.lastUsedAt ? `Last used ${when(p.lastUsedAt)}` : "Never used"}
              </span>
              {confirmingRemove === p.id && (
                <span className="settings-item-row settings-confirm" role="alertdialog" aria-label="Remove passkey">
                  <span>Remove &ldquo;{p.name}&rdquo;? It can no longer sign in. Your password still works.</span>
                  <span className="settings-row-actions">
                    <button type="button" className="so-btn settings-btn-small" disabled={busy} onClick={() => onRemove?.(p.id)}>
                      Yes, remove
                    </button>
                    <button type="button" className="so-btn settings-btn-small" disabled={busy} onClick={onCancel}>
                      Cancel
                    </button>
                  </span>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {choice === undefined && <p className="settings-field-note">…</p>}
      {choice && !choice.usable && <p className="so-note">{choice.reason}</p>}
      {choice?.usable && (
        <div className="settings-field">
          <p className="settings-field-note">Sign in with this device&apos;s fingerprint, face or PIN. Add one per device.</p>
          <button type="button" className="so-btn so-btn-primary settings-align-start" disabled={busy} onClick={onRegister}>
            {busy ? "Waiting…" : APP_LABELS.ADD_A_PASSKEY}
          </button>
        </div>
      )}
      <ResultLine result={result} />
    </>
  );
}
