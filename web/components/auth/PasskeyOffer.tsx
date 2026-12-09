"use client";

import { useEffect, useState } from "react";
import {
  fetchPasskeyStatus,
  passkeyChoice,
  registerPasskey,
  thisPage,
  type PasskeyChoice,
} from "../../lib/passkeys";
import AuthPanel from "./AuthPanel";

const TITLE = "SETUP · ADD A PASSKEY";

/**
 * Offered right after the Setup Wizard creates the Owner Account (#18): register a passkey on
 * this device, or skip it. Where a passkey can't work it says why and goes on with the password.
 * Either way `onDone` opens the workspace, where the rest of the wizard runs.
 */
export default function PasskeyOffer({ onDone }: { onDone: () => void }) {
  const [choice, setChoice] = useState<PasskeyChoice | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void fetchPasskeyStatus().then((status) => setChoice(passkeyChoice("register", status, thisPage())));
  }, []);

  async function register() {
    setBusy(true);
    setError(null);
    const refused = await registerPasskey();
    if (!refused) return onDone();
    setBusy(false);
    setError(refused);
  }

  return <PasskeyOfferView choice={choice} busy={busy} error={error} onRegister={() => void register()} onSkip={onDone} />;
}

export function PasskeyOfferView({
  choice,
  busy = false,
  error = null,
  onRegister,
  onSkip,
}: {
  choice: PasskeyChoice | undefined;
  busy?: boolean;
  error?: string | null;
  onRegister?: () => void;
  onSkip?: () => void;
}) {
  if (!choice) {
    return (
      <AuthPanel title={TITLE}>
        <div className="dim">…</div>
      </AuthPanel>
    );
  }
  if (!choice.usable) {
    return (
      <AuthPanel title={TITLE}>
        <div className="dim">
          Your account is ready. You&apos;ll sign in with your password: {choice.reason} The README explains how to
          serve El Dorado over HTTPS so passkeys work.
        </div>
        <button type="button" className="term-btn amber self-end" autoFocus onClick={onSkip}>
          Continue
        </button>
      </AuthPanel>
    );
  }
  return (
    <AuthPanel title={TITLE}>
      <div className="dim">
        Your account is ready. Register a passkey to sign in with this device&apos;s fingerprint, face or PIN instead
        of your password. Your password still works, and you can add a passkey for each of your devices later from
        Settings.
      </div>
      {error && (
        <div className="down" role="alert">
          {error}
        </div>
      )}
      <div className="flex justify-end gap-2">
        <button type="button" className="term-btn" disabled={busy} onClick={onSkip}>
          Skip for now
        </button>
        <button type="button" className="term-btn amber" autoFocus disabled={busy} onClick={onRegister}>
          {busy ? "Waiting for your passkey…" : "Register a passkey"}
        </button>
      </div>
    </AuthPanel>
  );
}
