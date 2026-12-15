"use client";

import { useEffect, useRef, useState } from "react";
import {
  fetchPasskeyStatus,
  passkeyChoice,
  signInWithPasskey,
  thisPage,
  type PasskeyChoice,
  type PasskeyStatus,
} from "../../lib/passkeys";
import { SIGN_UP_PATH } from "../../lib/pageGate";
import { fetchSignUpStatus, offersSignUp } from "../../lib/signUp";
import AuthPanel from "./AuthPanel";
import CredentialsForm, { goToNextPage } from "./CredentialsForm";
import FlapText from "./FlapText";
import SessionBoard from "./SessionBoard";

const TITLE = "SIGN IN";

/**
 * The sign-in page (#17, #18). With a passkey registered and a page that can use one, it leads
 * with "Sign in with passkey" and keeps the password one click away. Otherwise it shows the
 * password form straight away and says briefly why no passkey is offered. It is also the landing
 * page (ADR-0018, #53): the wordmark, one line of welcome and the session board sit beside the
 * form, in the split-flap board look (#73, #74). While Sign-up mode is Open
 * (ADR-0021, #71) and there is room for another User, it offers Create account, which opens /sign-up.
 */
export default function SignIn() {
  // undefined while loading; null when the web app couldn't say.
  const [status, setStatus] = useState<PasskeyStatus | null | undefined>(undefined);
  const [usePassword, setUsePassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [canSignUp, setCanSignUp] = useState(false);

  useEffect(() => {
    void fetchPasskeyStatus().then(setStatus);
    void fetchSignUpStatus(undefined).then((signUp) => setCanSignUp(offersSignUp(signUp)));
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
      canSignUp={canSignUp}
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
  canSignUp = false,
  onPasskey,
  onUsePassword,
}: {
  choice: PasskeyChoice;
  usePassword: boolean;
  busy?: boolean;
  error?: string | null;
  /** Sign-up mode is Open, with room for another User: offer Create account. */
  canSignUp?: boolean;
  onPasskey?: () => void;
  onUsePassword?: (usePassword: boolean) => void;
}) {
  // The button is disabled while the passkey prompt is open, which drops its focus: give it
  // back with the refusal, so Enter tries again.
  const passkeyButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (error) passkeyButton.current?.focus();
  }, [error]);

  if (!choice.usable || usePassword) {
    return (
      <CredentialsForm
        title={TITLE}
        submitLabel="Sign in"
        aside={<SignInWelcome />}
        notice={choice.usable ? undefined : choice.reason}
        footer={
          (choice.usable || canSignUp) && (
            <>
              {choice.usable && (
                <button type="button" className="so-link" onClick={() => onUsePassword?.(false)}>
                  Use a passkey instead
                </button>
              )}
              {canSignUp && <CreateAccountLink />}
            </>
          )
        }
      />
    );
  }
  return (
    <AuthPanel
      title={TITLE}
      aside={<SignInWelcome />}
      footer={
        <>
          <button type="button" className="so-link" onClick={() => onUsePassword?.(true)}>
            Use password instead
          </button>
          {canSignUp && <CreateAccountLink />}
        </>
      }
    >
      <button
        ref={passkeyButton}
        type="button"
        className="so-btn so-btn-primary so-btn-wide"
        autoFocus
        disabled={busy}
        aria-busy={busy || undefined}
        onClick={onPasskey}
      >
        {busy ? "Waiting for your passkey…" : "Sign in with passkey"}
      </button>
      {error && (
        <p className="so-error" role="alert">
          {error}
        </p>
      )}
    </AuthPanel>
  );
}

/** Opens the sign-up page, while Sign-up mode is Open (#71). */
function CreateAccountLink() {
  return (
    <a className="so-link so-link-muted" href={SIGN_UP_PATH}>
      No account? Create account
    </a>
  );
}

/** While it asks whether a passkey can be offered. */
export function SignInLoading() {
  return (
    <AuthPanel title={TITLE} aside={<SignInWelcome />}>
      <p className="so-intro" role="status">
        Checking for a passkey…
      </p>
    </AuthPanel>
  );
}

/**
 * The wordmark, one line of welcome and the session board (#74), which make the sign-in page the
 * landing page too (ADR-0018): there is no public page apart from it. Wide, they sit to the form's
 * left; below about 800px they sit above it, the board down to the current session's row. They
 * follow the form in the markup, so the form comes first for screen readers and the keyboard.
 */
function SignInWelcome() {
  return (
    <section aria-label="Welcome" className="so-welcome">
      <p className="so-wordmark">
        <FlapText text="El Dorado" flipIn />
      </p>
      <p className="so-welcome-line">A terminal for the rest of us, on free, public market data.</p>
      <SessionBoard />
    </section>
  );
}
