"use client";

import { useEffect, useRef } from "react";
import type { CopyResult } from "../../lib/copyText";
import { describeSignIn, formatCountdown, type ProviderSignInResponse } from "../../lib/providerSignIn";

/** ChatGPT's own Settings › Security page, where a personal account turns on device-code
 * login and can end sessions. */
const CHATGPT_SECURITY_URL = "https://chatgpt.com/#settings/Security";

export type ChatGptSignInViewProps = {
  /** Undefined while the status loads. */
  data: ProviderSignInResponse | undefined;
  loadError?: string | null;
  /** The pending code's time left, counted down in the browser. */
  secondsLeft: number;
  /** A request (start, cancel, sign out) is on its way. */
  busy: boolean;
  actionError?: string | null;
  /** How the last Copy click went; null before one (or after a new code). */
  copyResult: CopyResult | null;
  /** Set right after signing out, to say what signing out did and didn't do. */
  signedOut: boolean;
  onSignIn: () => void;
  onCancel: () => void;
  onSignOut: () => void;
  onCopy: (code: string) => void;
};

const external = { target: "_blank", rel: "noopener noreferrer" } as const;

/**
 * The OpenAI Codex sign-in panel's markup (ADR-0014, #237): where other LLM Providers have a key
 * field, it shows whether a ChatGPT account is signed in, and runs the device-code sign-in: a
 * short code in large type with a copy button, the link to enter it at, and a countdown. It
 * holds no state; ChatGptSignIn owns the requests and the timer. When Copy fails it selects the
 * code, so the user can copy it by hand (#243).
 */
export default function ChatGptSignInView(props: ChatGptSignInViewProps) {
  const { data, loadError, busy, actionError, copyResult } = props;
  const signIn = data?.signIn;
  const code = data?.deviceCode;

  const codeRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const element = codeRef.current;
    const selection = typeof window === "undefined" ? null : window.getSelection();
    if (copyResult !== "failed" || !element || !selection) return;
    const range = document.createRange();
    range.selectNodeContents(element);
    selection.removeAllRanges();
    selection.addRange(range);
  }, [copyResult]);

  let body;
  if (!data) {
    body = loadError ? <span className="down">Couldn&apos;t load the sign-in: {loadError}</span> : <span className="dim">Loading…</span>;
  } else if (code?.state === "pending") {
    body = (
      <div className="flex flex-col gap-2">
        <span>
          On any computer, open{" "}
          <a href={code.verificationUrl} {...external} className="amber underline">
            {code.verificationUrl.replace(/^https:\/\//, "")}
          </a>
          , sign in to ChatGPT and enter this code:
        </span>
        <div className="flex items-center gap-3">
          <code ref={codeRef} aria-label="Sign-in code" className="text-2xl tracking-widest amber select-all">
            {code.userCode}
          </code>
          <button
            type="button"
            className={copyResult === "failed" ? "term-btn down" : "term-btn"}
            onClick={() => props.onCopy(code.userCode)}
            title={copyResult === "failed" ? "Couldn't copy here. The code is selected: copy it by hand." : undefined}
          >
            {copyResult === "copied" ? "Copied" : copyResult === "failed" ? "Copy failed" : "Copy"}
          </button>
        </div>
        <div className="flex items-center gap-3">
          <span role="timer" aria-live="off" className="dim">
            Expires in {formatCountdown(props.secondsLeft)}. This panel updates by itself once you enter the code.
          </span>
          <button type="button" className="term-btn" onClick={props.onCancel} disabled={busy}>
            Cancel
          </button>
        </div>
        <span className="dim">
          If ChatGPT says device code sign-in isn&apos;t enabled, turn it on in{" "}
          <a href={CHATGPT_SECURITY_URL} {...external} className="underline">
            ChatGPT&apos;s Settings › Security
          </a>
          , or ask your workspace admin to allow it.
        </span>
      </div>
    );
  } else {
    const signedIn = signIn?.state === "signed-in" || signIn?.state === "expired";
    body = (
      <div className="flex flex-col gap-2">
        {code?.state === "expired" && (
          <span className="down" role="alert">
            The code expired before it was entered. Start again for a new one.
          </span>
        )}
        {code?.state === "not-enabled" && (
          <span className="down" role="alert">
            {code.message}{" "}
            <a href={code.settingsUrl} {...external} className="underline">
              Open ChatGPT&apos;s security settings
            </a>
          </span>
        )}
        {code?.state === "failed" && (
          <span className="down" role="alert">
            {code.message}
          </span>
        )}
        <div className="flex items-center gap-2">
          <button type="button" className="term-btn amber" onClick={props.onSignIn} disabled={busy}>
            {code && code.state !== "idle" ? "Start again" : signedIn ? "Sign in again" : "Sign in with ChatGPT"}
          </button>
          {signedIn && (
            <button type="button" className="term-btn" onClick={props.onSignOut} disabled={busy}>
              Sign out
            </button>
          )}
        </div>
        {(signedIn || props.signedOut) && (
          <span className="dim">
            {props.signedOut ? "Signed out of OpenTerminal. " : "Signing in again replaces this sign-in. Sign out deletes it from OpenTerminal. "}
            You can also end the session from{" "}
            <a href={CHATGPT_SECURITY_URL} {...external} className="underline">
              ChatGPT&apos;s Settings › Security
            </a>
            .
          </span>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1">
      <div className="flex justify-between">
        <span className="amber">ChatGPT sign-in</span>
        <span className={signIn?.state === "expired" ? "down" : "dim"} role="status">
          {signIn ? describeSignIn(signIn) : ""}
        </span>
      </div>
      {body}
      {actionError && <span className="down">{actionError}</span>}
      <span className="dim">
        Uses your ChatGPT plan&apos;s Codex allowance, not API billing, through an unofficial OpenAI endpoint that may
        change. The sign-in stays on the server and never reaches this browser.
      </span>
      <span className="dim">
        Needs device code login turned on for your ChatGPT account, in{" "}
        <a href={CHATGPT_SECURITY_URL} {...external} className="underline">
          ChatGPT&apos;s Settings › Security
        </a>{" "}
        or by your workspace admin. To use OpenAI Codex as the Fallback Provider, sign in here while it&apos;s the
        Active Provider.
      </span>
    </div>
  );
}
