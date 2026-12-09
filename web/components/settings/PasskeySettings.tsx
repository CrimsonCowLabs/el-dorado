"use client";

import { useEffect, useState } from "react";
import {
  fetchPasskeyStatus,
  passkeyChoice,
  registerPasskey,
  thisPage,
  type PasskeyChoice,
} from "../../lib/passkeys";

/**
 * Settings' Passkeys section (#18): register a passkey on this device, one per device. Listing
 * and removing passkeys, and changing the password, come with #19.
 */
export default function PasskeySettings() {
  const [choice, setChoice] = useState<PasskeyChoice | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);

  useEffect(() => {
    void fetchPasskeyStatus().then((status) => setChoice(passkeyChoice("register", status, thisPage())));
  }, []);

  async function register() {
    setBusy(true);
    setResult(null);
    const refused = await registerPasskey();
    setBusy(false);
    setResult(refused ? { ok: false, message: refused } : { ok: true, message: "Passkey registered on this device." });
  }

  return <PasskeySettingsView choice={choice} busy={busy} result={result} onRegister={() => void register()} />;
}

export function PasskeySettingsView({
  choice,
  busy = false,
  result = null,
  onRegister,
}: {
  choice: PasskeyChoice | undefined;
  busy?: boolean;
  result?: { ok: boolean; message: string } | null;
  onRegister?: () => void;
}) {
  return (
    <section className="mt-4" aria-labelledby="settings-passkeys-title">
      <div id="settings-passkeys-title" className="panel-title">
        Passkeys
      </div>
      <div className="pt-3 flex flex-col gap-2">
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
