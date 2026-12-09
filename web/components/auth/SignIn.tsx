"use client";

import { useEffect, useState } from "react";
import {
  fetchPasskeyStatus,
  passkeyChoice,
  signInWithPasskey,
  thisPage,
  type PasskeyChoice,
  type PasskeyStatus,
} from "../../lib/passkeys";
import AuthPanel from "./AuthPanel";
import CredentialsForm, { goToNextPage } from "./CredentialsForm";

const TITLE = "SIGN IN";
const INTRO = "Sign in to El Dorado.";

/**
 * The sign-in page (#17, #18). With a passkey registered and a page that can use one, it leads
 * with "Sign in with passkey" and keeps the password one click away. Otherwise it shows the
 * password form straight away and says briefly why no passkey is offered.
 */
export default function SignIn() {
  // undefined while loading; null when the web app couldn't say.
  const [status, setStatus] = useState<PasskeyStatus | null | undefined>(undefined);
  const [usePassword, setUsePassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void fetchPasskeyStatus().then(setStatus);
  }, []);

  if (status === undefined) return <SignInLoading />;

  async function signIn() {
    setBusy(true);
    setError(null);
    const refused = await signInWithPasskey();
    if (!refused) return goToNextPage();
    setBusy(false);
    setError(refused);
  }

  return (
    <SignInView
      choice={passkeyChoice("sign-in", status, thisPage())}
      usePassword={usePassword}
      busy={busy}
      error={error}
      onPasskey={() => void signIn()}
      onUsePassword={setUsePassword}
    />
  );
}

/** What the sign-in page shows, given whether a passkey can be offered. */
export function SignInView({
  choice,
  usePassword,
  busy = false,
  error = null,
  onPasskey,
  onUsePassword,
}: {
  choice: PasskeyChoice;
  usePassword: boolean;
  busy?: boolean;
  error?: string | null;
  onPasskey?: () => void;
  onUsePassword?: (usePassword: boolean) => void;
}) {
  if (!choice.usable || usePassword) {
    return (
      <CredentialsForm
        title={TITLE}
        intro={INTRO}
        submitLabel="Sign in"
        notice={choice.usable ? undefined : choice.reason}
        footer={
          choice.usable && (
            <button type="button" className="dim underline" onClick={() => onUsePassword?.(false)}>
              Use a passkey instead
            </button>
          )
        }
      />
    );
  }
  return (
    <AuthPanel title={TITLE}>
      <div className="dim">{INTRO}</div>
      <button type="button" className="term-btn amber" autoFocus disabled={busy} onClick={onPasskey}>
        {busy ? "Waiting for your passkey…" : "Sign in with passkey"}
      </button>
      {error && (
        <div className="down" role="alert">
          {error}
        </div>
      )}
      <button type="button" className="dim underline self-start" onClick={() => onUsePassword?.(true)}>
        Use password instead
      </button>
    </AuthPanel>
  );
}

function SignInLoading() {
  return (
    <AuthPanel title={TITLE}>
      <div className="dim">…</div>
    </AuthPanel>
  );
}
