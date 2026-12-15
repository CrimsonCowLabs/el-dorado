"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import {
  apiTokensQueryKey,
  createApiToken,
  EXPIRY_CHOICES,
  fetchApiTokens,
  isExpired,
  newApiTokenProblem,
  revokeApiToken,
  scopeText,
  type ApiToken,
  type ApiTokenScope,
} from "../../lib/apiTokens";

type Result = { ok: boolean; message: string } | null;

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** A stored ISO time as the User's locale shows a date and time. */
function when(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/**
 * Settings › Profile's API Tokens (ADR-0021, #68): the signed-in User's own credentials for
 * calling the API from a script. Each is named, read-only or full, and expires after 30, 90 or
 * 365 days or never. A new token's value is shown once, here, to copy; after that only its name,
 * dates and when it was last used. Revoking one asks first, and it stops working at once.
 */
export default function ApiTokenSettings() {
  const queryClient = useQueryClient();
  const { data: tokens, error, isLoading } = useQuery({ queryKey: apiTokensQueryKey, queryFn: fetchApiTokens });
  const [result, setResult] = useState<Result>(null);
  const [made, setMade] = useState<{ name: string; value: string } | null>(null);
  const [confirmingRevoke, setConfirmingRevoke] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = () => queryClient.invalidateQueries({ queryKey: apiTokensQueryKey });

  async function revoke(token: ApiToken) {
    setBusy(true);
    setResult(null);
    try {
      await revokeApiToken(token.id);
      setResult({ ok: true, message: `Revoked “${token.name}”. It no longer works.` });
      setConfirmingRevoke(null);
    } catch (err) {
      setResult({ ok: false, message: messageOf(err) });
    } finally {
      await reload();
      setBusy(false);
    }
  }

  return (
    <section className="mt-4" aria-labelledby="settings-api-tokens-title">
      <div id="settings-api-tokens-title" className="panel-title">
        API Tokens
      </div>
      <div className="pt-3 flex flex-col gap-2">
        <span className="dim">
          For your own scripts: send one to the API server as <code>Authorization: Bearer &lt;token&gt;</code>, and it acts as
          you. A token can&apos;t change your password, passkeys or tokens.
        </span>
        {isLoading && <span className="dim">Loading…</span>}
        {error && (
          <span className="down" role="alert">
            {messageOf(error)}
          </span>
        )}
        {tokens?.length === 0 && <span className="dim">No API Tokens yet.</span>}
        {tokens && tokens.length > 0 && (
          <ul className="flex flex-col gap-2">
            {tokens.map((t) => (
              <li key={t.id} className="flex flex-col gap-1 border border-[var(--border)] p-2" aria-label={t.name}>
                <span className="flex items-center justify-between gap-2">
                  <span>
                    {t.name} <span className="dim">· {scopeText(t.scope)}</span>
                  </span>
                  <button
                    type="button"
                    className="term-btn shrink-0"
                    disabled={busy}
                    onClick={() => setConfirmingRevoke(confirmingRevoke === t.id ? null : t.id)}
                  >
                    Revoke
                  </button>
                </span>
                <span className="dim">
                  Made {when(t.createdAt)} ·{" "}
                  {t.expiresAt === null ? "Never expires" : isExpired(t) ? <span className="down">Expired {when(t.expiresAt)}</span> : `Expires ${when(t.expiresAt)}`}{" "}
                  · {t.lastUsedAt ? `Last used ${when(t.lastUsedAt)}` : "Never used"}
                </span>
                {confirmingRevoke === t.id && (
                  <span className="flex items-center justify-between gap-2" role="alertdialog" aria-label="Revoke API Token">
                    <span className="down">Revoke &ldquo;{t.name}&rdquo;? Scripts using it stop working at once.</span>
                    <span className="flex gap-2 shrink-0">
                      <button type="button" className="term-btn amber" disabled={busy} onClick={() => void revoke(t)}>
                        Yes, revoke
                      </button>
                      <button type="button" className="term-btn" disabled={busy} onClick={() => setConfirmingRevoke(null)}>
                        Cancel
                      </button>
                    </span>
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
        {made && <NewTokenValue made={made} onDone={() => setMade(null)} />}
        <NewApiToken
          onMade={async (name, value) => {
            setResult(null);
            setMade({ name, value });
            await reload();
          }}
        />
        {result && (
          <span className={result.ok ? "up" : "down"} role={result.ok ? "status" : "alert"}>
            {result.message}
          </span>
        )}
      </div>
    </section>
  );
}

/** A token just made: its value, shown this once, to copy. */
function NewTokenValue({ made, onDone }: { made: { name: string; value: string }; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-col gap-1 border border-[var(--border)] p-2" role="status">
      <span className="up">Made &ldquo;{made.name}&rdquo;. Copy it now: it won&apos;t be shown again.</span>
      <span className="flex items-center gap-2">
        <input aria-label="New API Token" className="flex-1" readOnly value={made.value} onFocus={(e) => e.target.select()} />
        <button
          type="button"
          className="term-btn amber"
          onClick={() => void navigator.clipboard?.writeText(made.value).then(() => setCopied(true), () => setCopied(false))}
        >
          {copied ? "Copied" : "Copy"}
        </button>
        <button type="button" className="term-btn" onClick={onDone}>
          Done
        </button>
      </span>
    </div>
  );
}

/** The form that makes a token: a name, read-only or full, and when it expires. */
function NewApiToken({ onMade }: { onMade: (name: string, value: string) => Promise<void> }) {
  const [name, setName] = useState("");
  const [scope, setScope] = useState<ApiTokenScope>("read");
  const [expiresInDays, setExpiresInDays] = useState<number | null>(90);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const bad = newApiTokenProblem({ name });
    setProblem(bad);
    if (bad) return;
    setBusy(true);
    try {
      const { token, value } = await createApiToken({ name, scope, expiresInDays });
      setName("");
      await onMade(token.name, value);
    } catch (err) {
      setProblem(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="flex flex-col gap-2" onSubmit={(e) => void submit(e)} aria-label="Make an API Token">
      <label className="flex flex-col gap-1">
        Token name
        <input name="api-token-name" autoComplete="off" maxLength={64} value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="flex flex-col gap-1">
        Access
        <select value={scope} onChange={(e) => setScope(e.target.value as ApiTokenScope)}>
          <option value="read">Read-only: can only read your data</option>
          <option value="full">Full: can do what you can, except manage your sign-in</option>
        </select>
      </label>
      <label className="flex flex-col gap-1">
        Expires after
        <select
          value={expiresInDays === null ? "never" : String(expiresInDays)}
          onChange={(e) => setExpiresInDays(e.target.value === "never" ? null : Number(e.target.value))}
        >
          {EXPIRY_CHOICES.map((c) => (
            <option key={c.label} value={c.days === null ? "never" : String(c.days)}>
              {c.label}
            </option>
          ))}
        </select>
      </label>
      {problem && (
        <span className="down" role="alert">
          {problem}
        </span>
      )}
      <button type="submit" className="term-btn amber self-end" disabled={busy}>
        {busy ? "Waiting…" : "Make API Token"}
      </button>
    </form>
  );
}
