"use client";

import { useState, type FormEvent } from "react";
import { changePassword, newPasswordProblem } from "../../lib/signInSettings";
import AuthPanel from "./AuthPanel";

type Fields = { currentPassword: string; newPassword: string; confirm: string };

/**
 * The page a User signed in with a temporary password sees, and the only one (#67, ADR-0021): an
 * Admin gave it to them, adding them or resetting their password, and they choose their own here
 * before going on. They enter the temporary one again as the current password, as Settings ›
 * Profile asks. Once it is changed, the web app opens. Sign out leaves it for later. It is drawn on
 * the signed-out panel, in the split-flap board look (#73, #77), errors in place under the fields.
 */
export default function ChooseOwnPassword({ onChanged = () => window.location.assign("/") }: { onChanged?: () => void }) {
  const [fields, setFields] = useState<Fields>({ currentPassword: "", newPassword: "", confirm: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const problem = newPasswordProblem({ proof: "password", ...fields });
    if (problem) return setError(problem);
    if (fields.newPassword === fields.currentPassword) return setError("Choose a password other than the temporary one.");
    setBusy(true);
    setError(null);
    const refused = await changePassword("password", fields);
    setBusy(false);
    if (refused) return setError(refused);
    onChanged();
  }

  const field = (name: keyof Fields, label: string, autoComplete: string, autoFocus = false) => (
    <label className="so-field">
      {label}
      <input
        name={name}
        type="password"
        autoComplete={autoComplete}
        autoFocus={autoFocus}
        value={fields[name]}
        onChange={(e) => setFields((f) => ({ ...f, [name]: e.target.value }))}
      />
    </label>
  );

  // Sign out is a form of its own, so it sits in the footer, outside the password form.
  return (
    <AuthPanel
      title="Choose your password"
      footer={
        <form method="post" action="/auth/sign-out">
          <button type="submit" className="so-link so-link-muted">
            Sign out
          </button>
        </form>
      }
    >
      <p className="so-intro">You signed in with a temporary password an Admin gave you. Choose your own to go on.</p>
      <form className="so-stack" onSubmit={(e) => void submit(e)}>
        {field("currentPassword", "Temporary password", "current-password", true)}
        {field("newPassword", "New password", "new-password")}
        {field("confirm", "Repeat the new password", "new-password")}
        {error && (
          <p className="so-error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="so-btn so-btn-primary so-btn-wide" disabled={busy}>
          {busy ? "Waiting…" : "Set password and continue"}
        </button>
      </form>
    </AuthPanel>
  );
}
