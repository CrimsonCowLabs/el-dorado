"use client";

import { useEffect, useState, type KeyboardEvent } from "react";
import { fetchPasskeyStatus, passkeyChoice, thisPage } from "../../lib/passkeys";
import {
  changePassword,
  newPasswordProblem,
  signOutOtherSessions,
  type PasswordProof,
} from "../../lib/signInSettings";

type Result = { ok: boolean; message: string } | null;
type PasswordFields = { currentPassword: string; newPassword: string; confirm: string };

const EMPTY_FIELDS: PasswordFields = { currentPassword: "", newPassword: "", confirm: "" };

/**
 * Settings' Password section (#19): change the password after entering the current one, or
 * after a fresh passkey sign-in where a passkey can be used here. The password can be changed
 * but never cleared. Every other session ends; this browser stays signed in. Not part of the
 * Settings draft.
 */
export function PasswordSettings() {
  const [fields, setFields] = useState<PasswordFields>(EMPTY_FIELDS);
  const [proof, setProof] = useState<PasswordProof>("password");
  const [canUsePasskey, setCanUsePasskey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result>(null);

  const passkeyUsableHere = () =>
    fetchPasskeyStatus().then((status) => passkeyChoice("sign-in", status, thisPage()).usable);

  useEffect(() => {
    void passkeyUsableHere().then(setCanUsePasskey);
  }, []);

  async function submit() {
    // The proof the form shows: a passkey only while one can be used here.
    const shown: PasswordProof = proof === "passkey" && canUsePasskey ? "passkey" : "password";
    const problem = newPasswordProblem({ proof: shown, ...fields });
    if (problem) return setResult({ ok: false, message: problem });
    setBusy(true);
    setResult(null);
    // Checked again: the last passkey may have been removed since the section loaded.
    if (shown === "passkey" && !(await passkeyUsableHere())) {
      setBusy(false);
      setCanUsePasskey(false);
      setProof("password");
      return setResult({ ok: false, message: "No passkey can be used here now. Enter your current password." });
    }
    const refused = await changePassword(shown, fields);
    setBusy(false);
    if (refused) return setResult({ ok: false, message: refused });
    setFields(EMPTY_FIELDS);
    setResult({ ok: true, message: "Password changed. Every other session is signed out." });
  }

  return (
    <PasswordSettingsView
      fields={fields}
      proof={proof}
      canUsePasskey={canUsePasskey}
      busy={busy}
      result={result}
      onChange={(change) => setFields((f) => ({ ...f, ...change }))}
      onProofChange={(next) => {
        setProof(next);
        setResult(null);
      }}
      onSubmit={() => void submit()}
    />
  );
}

export function PasswordSettingsView({
  fields,
  proof,
  canUsePasskey,
  busy = false,
  result = null,
  onChange,
  onProofChange,
  onSubmit,
}: {
  fields: PasswordFields;
  proof: PasswordProof;
  /** Whether a passkey is registered and can be used on this page. */
  canUsePasskey: boolean;
  busy?: boolean;
  result?: Result;
  onChange?: (change: Partial<PasswordFields>) => void;
  onProofChange?: (proof: PasswordProof) => void;
  onSubmit?: () => void;
}) {
  const withPasskey = proof === "passkey" && canUsePasskey;
  // Inside the Settings form: Enter changes the password, not the Settings.
  const submitOnEnter = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    if (!busy) onSubmit?.();
  };
  return (
    <section className="mt-4" aria-labelledby="settings-password-title">
      <div id="settings-password-title" className="panel-title">
        Password
      </div>
      <div className="pt-3 flex flex-col gap-2">
        {!withPasskey && (
          <label className="flex flex-col gap-1">
            Current password
            <input
              name="current-password"
              type="password"
              autoComplete="current-password"
              value={fields.currentPassword}
              onChange={(e) => onChange?.({ currentPassword: e.target.value })}
              onKeyDown={submitOnEnter}
            />
          </label>
        )}
        <label className="flex flex-col gap-1">
          New password
          <input
            name="new-password"
            type="password"
            autoComplete="new-password"
            value={fields.newPassword}
            onChange={(e) => onChange?.({ newPassword: e.target.value })}
            onKeyDown={submitOnEnter}
          />
        </label>
        <label className="flex flex-col gap-1">
          Repeat the new password
          <input
            name="confirm-new-password"
            type="password"
            autoComplete="new-password"
            value={fields.confirm}
            onChange={(e) => onChange?.({ confirm: e.target.value })}
            onKeyDown={submitOnEnter}
          />
        </label>
        <p className="flex items-center justify-between gap-2">
          {canUsePasskey ? (
            <button
              type="button"
              className="term-btn"
              disabled={busy}
              onClick={() => onProofChange?.(withPasskey ? "password" : "passkey")}
            >
              {withPasskey ? "Use the current password instead" : "Use a passkey instead"}
            </button>
          ) : (
            <span />
          )}
          <button type="button" className="term-btn amber shrink-0" disabled={busy} onClick={onSubmit}>
            {busy ? "Waiting…" : withPasskey ? "Confirm with passkey and change" : "Change password"}
          </button>
        </p>
        <span className="dim">Changing it signs out every other session. This one stays signed in.</span>
        {result && (
          <span className={result.ok ? "up" : "down"} role={result.ok ? "status" : "alert"}>
            {result.message}
          </span>
        )}
      </div>
    </section>
  );
}

/** Settings' Sessions section (#19): **Sign out other sessions** ends every Web Session but this
 * browser's. */
export function SessionSettings() {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result>(null);

  async function signOutOthers() {
    setBusy(true);
    setResult(null);
    setResult(await signOutOtherSessions());
    setBusy(false);
  }

  return <SessionSettingsView busy={busy} result={result} onSignOutOthers={() => void signOutOthers()} />;
}

export function SessionSettingsView({
  busy = false,
  result = null,
  onSignOutOthers,
}: {
  busy?: boolean;
  result?: Result;
  onSignOutOthers?: () => void;
}) {
  return (
    <section className="mt-4" aria-labelledby="settings-sessions-title">
      <div id="settings-sessions-title" className="panel-title">
        Sessions
      </div>
      <div className="pt-3 flex flex-col gap-2">
        <p className="flex items-center justify-between gap-2">
          <span className="dim">Sign out every other browser and device. This one stays signed in.</span>
          <button type="button" className="term-btn amber shrink-0" disabled={busy} onClick={onSignOutOthers}>
            {busy ? "Waiting…" : "Sign out other sessions"}
          </button>
        </p>
        {result && (
          <span className={result.ok ? "up" : "down"} role={result.ok ? "status" : "alert"}>
            {result.message}
          </span>
        )}
      </div>
    </section>
  );
}
