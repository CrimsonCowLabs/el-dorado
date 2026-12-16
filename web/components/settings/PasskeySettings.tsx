"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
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

type Result = { ok: boolean; message: string } | null;

/**
 * Settings' Passkeys section: register a passkey on this device, one per device (#18), and see,
 * rename and remove the registered ones (#19). Removing asks first. Even the last passkey can be
 * removed: the password always stays, so the owner keeps a way in. Not part of the Settings
 * draft; each change is made straight away.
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
    <section className="mt-4" aria-labelledby="settings-passkeys-title">
      <div id="settings-passkeys-title" className="panel-title">
        Passkeys
      </div>
      <div className="pt-3 flex flex-col gap-2">
        {passkeys === null && <span className="down">Couldn&apos;t load your passkeys.</span>}
        {passkeys?.length === 0 && <span className="dim">No passkeys yet. You sign in with your password.</span>}
        {passkeys && passkeys.length > 0 && (
          <ul className="flex flex-col gap-2">
            {passkeys.map((p) => (
              <li key={p.id} className="flex flex-col gap-1 border border-[var(--border)] p-2">
                {renaming?.id === p.id ? (
                  <span className="flex items-center gap-2">
                    <input
                      aria-label="Passkey name"
                      className="flex-1"
                      maxLength={64}
                      autoFocus
                      value={renaming.name}
                      onChange={(e) => onRenameChange?.(e.target.value)}
                      onKeyDown={(e) => {
                        // Inside the Settings form: Enter saves this name, not the Settings.
                        if (e.key === "Enter") {
                          e.preventDefault();
                          if (!busy) onSaveName?.();
                        }
                      }}
                    />
                    <button type="button" className="term-btn amber" disabled={busy} onClick={onSaveName}>
                      Save name
                    </button>
                    <button type="button" className="term-btn" disabled={busy} onClick={onCancel}>
                      Cancel
                    </button>
                  </span>
                ) : (
                  <span className="flex items-center justify-between gap-2">
                    <span>{p.name}</span>
                    <span className="flex gap-2 shrink-0">
                      <button type="button" className="term-btn" disabled={busy} onClick={() => onStartRename?.(p)}>
                        Rename
                      </button>
                      <button type="button" className="term-btn" disabled={busy} onClick={() => onStartRemove?.(p.id)}>
                        Remove
                      </button>
                    </span>
                  </span>
                )}
                <span className="dim">
                  Added {when(p.addedAt)} · {p.lastUsedAt ? `Last used ${when(p.lastUsedAt)}` : "Never used"}
                </span>
                {confirmingRemove === p.id && (
                  <span className="flex items-center justify-between gap-2" role="alertdialog" aria-label="Remove passkey">
                    <span className="down">
                      Remove &ldquo;{p.name}&rdquo;? It can no longer sign in. Your password still works.
                    </span>
                    <span className="flex gap-2 shrink-0">
                      <button type="button" className="term-btn amber" disabled={busy} onClick={() => onRemove?.(p.id)}>
                        Yes, remove
                      </button>
                      <button type="button" className="term-btn" disabled={busy} onClick={onCancel}>
                        Cancel
                      </button>
                    </span>
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
        {choice === undefined && <span className="dim">…</span>}
        {choice && !choice.usable && <span className="dim">{choice.reason}</span>}
        {choice?.usable && (
          <p className="flex items-center justify-between gap-2">
            <span className="dim">Sign in with this device&apos;s fingerprint, face or PIN. Add one per device.</span>
            <button type="button" className="term-btn amber shrink-0" disabled={busy} onClick={onRegister}>
              {busy ? "Waiting…" : "Add a passkey"}
            </button>
          </p>
        )}
        {result && (
          <span className={result.ok ? "up" : "down"} role={result.ok ? "status" : "alert"}>
            {result.message}
          </span>
        )}
      </div>
    </section>
  );
}
