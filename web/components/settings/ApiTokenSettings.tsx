"use client";

import { APP_LABELS } from "@crimsoncowlabs/el-dorado-settings-catalogue/help";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { ResultLine, type ActionResult } from "./PanelFoot";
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

type Result = ActionResult;

const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** A stored ISO time as the User's locale shows a date and time. */
function when(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/**
 * The API Tokens panel's body (ADR-0021, #68; in the board look since #86): the signed-in User's own credentials for
 * calling the API from a script. Each is named, read-only or full, and expires after 30, 90 or
 * 365 days or never. A new token's value is shown once, here, to copy; after that only its name,
 * dates and when it was last used. Revoking one asks first, and it stops working at once. Each
 * acts straight away, with no Save; Make API Token is the panel's one amber button.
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
    <>
      <p className="so-intro">
        For your own scripts: send one to the API server as <code>Authorization: Bearer &lt;token&gt;</code>, and it acts as
        you. A token can&apos;t change your password, passkeys or tokens.
      </p>
      {isLoading && <p className="so-note">Loading…</p>}
      {error && (
        <p className="so-error" role="alert">
          {messageOf(error)}
        </p>
      )}
      {tokens?.length === 0 && <p className="so-note">No API Tokens yet.</p>}
      {tokens && tokens.length > 0 && (
        <ul className="settings-item-list" aria-label="API Tokens">
          {tokens.map((t) => (
            <li key={t.id} aria-label={t.name}>
              <span className="settings-item-row">
                <span>
                  <span className="settings-item-name">{t.name}</span>{" "}
                  <span className="settings-field-note">· {scopeText(t.scope)}</span>
                </span>
                <button
                  type="button"
                  className="so-btn settings-btn-small"
                  disabled={busy}
                  onClick={() => setConfirmingRevoke(confirmingRevoke === t.id ? null : t.id)}
                >
                  {APP_LABELS.REVOKE}
                </button>
              </span>
              <span className="settings-field-note">
                Made {when(t.createdAt)} ·{" "}
                {t.expiresAt === null ? (
                  "Never expires"
                ) : isExpired(t) ? (
                  <span data-expired>Expired {when(t.expiresAt)}</span>
                ) : (
                  `Expires ${when(t.expiresAt)}`
                )}{" "}
                · {t.lastUsedAt ? `Last used ${when(t.lastUsedAt)}` : "Never used"}
              </span>
              {confirmingRevoke === t.id && (
                <span className="settings-item-row settings-confirm" role="alertdialog" aria-label="Revoke API Token">
                  <span>Revoke &ldquo;{t.name}&rdquo;? Scripts using it stop working at once.</span>
                  <span className="settings-row-actions">
                    <button type="button" className="so-btn settings-btn-small" disabled={busy} onClick={() => void revoke(t)}>
                      Yes, revoke
                    </button>
                    <button type="button" className="so-btn settings-btn-small" disabled={busy} onClick={() => setConfirmingRevoke(null)}>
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
      <ResultLine result={result} />
      <NewApiToken
        onMade={async (name, value) => {
          setResult(null);
          setMade({ name, value });
          await reload();
        }}
      />
    </>
  );
}

/** A token just made: its value, shown this once, to copy. */
function NewTokenValue({ made, onDone }: { made: { name: string; value: string }; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="settings-field settings-made" role="status">
      <span>Made &ldquo;{made.name}&rdquo;. Copy it now: it won&apos;t be shown again.</span>
      <span className="settings-field-secret">
        <input aria-label="New API Token" readOnly value={made.value} onFocus={(e) => e.target.select()} />
        <button
          type="button"
          className="so-btn"
          onClick={() => void navigator.clipboard?.writeText(made.value).then(() => setCopied(true), () => setCopied(false))}
        >
          {copied ? "Copied" : "Copy"}
        </button>
        <button type="button" className="so-btn" onClick={onDone}>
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
    <form className="settings-add-form" onSubmit={(e) => void submit(e)} aria-label="Make an API Token">
      <h3 className="settings-subhead">Make an API Token</h3>
      <label className="so-field">
        Token name
        <input name="api-token-name" autoComplete="off" maxLength={64} value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <div className="settings-field">
        <label htmlFor="api-token-scope" className="so-field">
          Access
        </label>
        <select id="api-token-scope" value={scope} onChange={(e) => setScope(e.target.value as ApiTokenScope)}>
          <option value="read">Read-only: can only read your data</option>
          <option value="full">Full: can do what you can, except manage your sign-in</option>
        </select>
      </div>
      <div className="settings-field">
        <label htmlFor="api-token-expiry" className="so-field">
          Expires after
        </label>
        <select
          id="api-token-expiry"
          value={expiresInDays === null ? "never" : String(expiresInDays)}
          onChange={(e) => setExpiresInDays(e.target.value === "never" ? null : Number(e.target.value))}
        >
          {EXPIRY_CHOICES.map((c) => (
            <option key={c.label} value={c.days === null ? "never" : String(c.days)}>
              {c.label}
            </option>
          ))}
        </select>
      </div>
      {problem && (
        <p className="so-error" role="alert">
          {problem}
        </p>
      )}
      <button type="submit" className="so-btn so-btn-primary settings-align-start" disabled={busy}>
        {busy ? "Waiting…" : APP_LABELS.MAKE_API_TOKEN}
      </button>
    </form>
  );
}
