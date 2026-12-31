"use client";

import { APP_LABELS } from "@crimsoncowlabs/el-dorado-settings-catalogue/help";
import { useEffect, useState, type KeyboardEvent } from "react";
import { ResultLine, type ActionResult } from "./PanelFoot";
import { fetchPasskeyStatus, passkeyChoice, thisPage } from "../../lib/passkeys";
import {
  changePassword,
  newPasswordProblem,
  signOutOtherSessions,
  type PasswordProof,
} from "../../lib/signInSettings";

type Result = ActionResult;
type PasswordFields = { currentPassword: string; newPassword: string; confirm: string };

const EMPTY_FIELDS: PasswordFields = { currentPassword: "", newPassword: "", confirm: "" };

/**
 * The Password panel's body (#19; in the board look since #86): change the password after entering the current one, or
 * after a fresh passkey sign-in where a passkey can be used here. The password can be changed
 * but never cleared. Every other session ends; this browser stays signed in. It acts straight
 * away, with no Save; Change password is the panel's one amber button.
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
  // Enter changes the password.
  const submitOnEnter = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    if (!busy) onSubmit?.();
  };
  return (
    <>
      {!withPasskey && (
        <label className="so-field">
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
      <label className="so-field">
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
      <label className="so-field">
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
      <p className="settings-field-note">Changing it signs out every other session. This one stays signed in.</p>
      <div className="settings-panel-actions">
        <button type="button" className="so-btn so-btn-primary" disabled={busy} onClick={onSubmit}>
          {busy ? "Waiting…" : withPasskey ? "Confirm with passkey and change" : APP_LABELS.CHANGE_PASSWORD}
        </button>
        {canUsePasskey && (
          <button
            type="button"
            className="so-btn"
            disabled={busy}
            onClick={() => onProofChange?.(withPasskey ? "password" : "passkey")}
          >
            {withPasskey ? "Use the current password instead" : "Use a passkey instead"}
          </button>
        )}
      </div>
      <ResultLine result={result} />
    </>
  );
}

/** The Sessions panel's body (#19; in the board look since #86): **Sign out other sessions**, its
 * one amber button, ends every Web Session but this browser's. */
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
    <>
      <p className="settings-field-note">Sign out every other browser and device. This one stays signed in.</p>
      <button type="button" className="so-btn so-btn-primary settings-align-start" disabled={busy} onClick={onSignOutOthers}>
        {busy ? "Waiting…" : APP_LABELS.SIGN_OUT_OTHER_SESSIONS}
      </button>
      <ResultLine result={result} />
    </>
  );
}
