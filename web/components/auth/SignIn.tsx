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
 * password form straight away and says briefly why no passkey is offered. It is also the landing
 * page (ADR-0018, #53): a short branded welcome sits beside the form.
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
        aside={<SignInWelcome />}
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
    <AuthPanel title={TITLE} aside={<SignInWelcome />}>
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

/** While it asks whether a passkey can be offered. */
export function SignInLoading() {
  return (
    <AuthPanel title={TITLE} aside={<SignInWelcome />}>
      <div className="dim">…</div>
    </AuthPanel>
  );
}

/**
 * The welcome beside the sign-in form, which makes the sign-in page the landing page too
 * (ADR-0018): there is no public page apart from it. Wide, it sits to the form's left; below
 * about 800px wide, where the two wouldn't fit side by side, it isn't shown, so the form comes
 * first. It follows the form in the markup too, for screen readers and the keyboard.
 */
function SignInWelcome() {
  return (
    <section
      aria-label="Welcome"
      className="hidden min-[800px]:flex order-first w-[320px] shrink-0 flex-col gap-3 text-[12px]"
    >
      <h1 className="amber font-bold tracking-widest text-[20px]">EL DORADO</h1>
      <p>A terminal-style workspace for the rest of us, built entirely on free, public market data.</p>
      <p className="dim">
        Charts, quotes, news and your Portfolios in one Workspace, with an AI assistant beside them. Dark, dense and
        keyboard-driven, and running on your own server.
      </p>
    </section>
  );
}
