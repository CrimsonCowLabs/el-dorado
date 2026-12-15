"use client";

import { useState, type ReactNode } from "react";
import { newAccountProblem, submitCredentials } from "../../lib/accountForm";
import { safeNextPath } from "../../lib/pageGate";
import AuthScreen from "./AuthScreen";

/** Opens the page the user was going to before signing in (`?next=`), or the workspace. */
export function goToNextPage() {
  window.location.assign(safeNextPath(new URLSearchParams(window.location.search).get("next")));
}

/**
 * The username-and-password form (#17): the sign-in page's, or with `createAccount` the Setup
 * Wizard's first step, which asks for the password twice. On success the server has set the
 * session cookie, so this loads the page the user was going to (or the workspace) in full, or
 * calls `onSignedIn` instead. With `signUp` it is the sign-up page's (ADR-0021, #70): it asks for the
 * password twice too, and signs up at /auth/sign-up, with the invite when there is one. On the sign-in page it is the fallback to a passkey (#18):
 * `notice` says why no passkey is offered, `footer` holds the way back to one, and `aside` is
 * the welcome beside the form (see AuthScreen).
 */
export default function CredentialsForm({
  title,
  intro,
  submitLabel,
  createAccount: firstUser = false,
  signUp,
  notice,
  footer,
  aside,
  onSignedIn,
}: {
  title: string;
  intro: ReactNode;
  submitLabel: string;
  createAccount?: boolean;
  /** Signing up as Sign-up mode allows: with Invite, `invite` is the link's token. */
  signUp?: { invite?: string };
  notice?: ReactNode;
  footer?: ReactNode;
  aside?: ReactNode;
  onSignedIn?: () => void;
}) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Making an account, the first User's or by signing up: the password is asked for twice. */
  const newAccount = firstUser || signUp !== undefined;

  async function submit() {
    const problem = newAccount ? newAccountProblem({ username, password, confirm }) : null;
    if (problem) return setError(problem);
    setBusy(true);
    setError(null);
    const refused = signUp
      ? await submitCredentials("/auth/sign-up", { username, password, ...(signUp.invite === undefined ? {} : { invite: signUp.invite }) })
      : await submitCredentials(firstUser ? "/auth/account" : "/auth/sign-in", { username, password });
    if (refused) {
      setBusy(false);
      setError(refused);
      return;
    }
    if (onSignedIn) onSignedIn();
    else goToNextPage();
  }

  return (
    <AuthScreen aside={aside}>
      <form
        className="w-full max-w-[380px] flex flex-col bg-[var(--panel)] border border-[var(--amber-dim)] text-[12px]"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) void submit();
        }}
      >
        <div className="panel-title">
          <span>{title}</span>
        </div>
        <div className="p-4 flex flex-col gap-3">
          <div className="dim">{intro}</div>
          {notice && (
            <div className="dim" role="status">
              {notice}
            </div>
          )}
          <label className="flex flex-col gap-1">
            Username
            <input
              name="username"
              autoComplete="username"
              autoFocus
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
          </label>
          <label className="flex flex-col gap-1">
            Password
            <input
              name="password"
              type="password"
              autoComplete={newAccount ? "new-password" : "current-password"}
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          {newAccount && (
            <label className="flex flex-col gap-1">
              Repeat the password
              <input
                name="confirm"
                type="password"
                autoComplete="new-password"
                required
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
              />
            </label>
          )}
          {error && (
            <div className="down" role="alert">
              {error}
            </div>
          )}
        </div>
        <div className="flex justify-end items-center gap-2 px-3 py-2 border-t border-[var(--border)]">
          {footer && <div className="mr-auto">{footer}</div>}
          <button type="submit" className="term-btn amber" disabled={busy}>
            {busy ? "…" : submitLabel}
          </button>
        </div>
      </form>
    </AuthScreen>
  );
}
