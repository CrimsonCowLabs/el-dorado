// Passkeys in the browser (#18, ADR-0016): whether this page can offer one, and the two
// ceremonies through the web app's /auth routes. The API server derives the relying party from
// WEB_ORIGIN and verifies every answer (server/src/passkeys.ts); this side only asks the browser.

import { browserSupportsWebAuthn, startAuthentication, startRegistration } from "@simplewebauthn/browser";

/** GET /auth/passkeys: what the API server says about passkeys at the configured web origin. */
export interface PasskeyStatus {
  available: boolean;
  origin: string;
  reason?: string;
  registered: boolean;
}

export type PasskeyChoice = { usable: true } | { usable: false; reason: string };

/**
 * Whether this page can use a passkey to sign in or to register one, and if not, why. Browsers
 * allow passkeys only in a secure context (HTTPS, or localhost), and a passkey answers only at
 * the origin it was registered for, which the API server takes from WEB_ORIGIN.
 */
export function passkeyChoice(
  purpose: "sign-in" | "register",
  status: PasskeyStatus | null,
  page: { pageOrigin: string; secureContext: boolean; browserSupports: boolean }
): PasskeyChoice {
  if (!status) return { usable: false, reason: "Passkeys aren't available right now." };
  if (!status.available) return { usable: false, reason: status.reason ?? "Passkeys aren't set up on this server." };
  if (!page.secureContext) {
    return { usable: false, reason: "Passkeys need HTTPS (or localhost), and this page came over plain HTTP." };
  }
  if (page.pageOrigin !== status.origin) {
    return { usable: false, reason: `Passkeys work only at ${status.origin}. Open El Dorado there to use one.` };
  }
  if (!page.browserSupports) return { usable: false, reason: "This browser doesn't support passkeys." };
  if (purpose === "sign-in" && !status.registered) {
    return {
      usable: false,
      reason: "No passkey is registered yet. Sign in with your password, then add one from Settings.",
    };
  }
  return { usable: true };
}

/** This page's side of passkeyChoice. Browser only. */
export function thisPage() {
  return {
    pageOrigin: window.location.origin,
    secureContext: window.isSecureContext,
    browserSupports: browserSupportsWebAuthn(),
  };
}

/** Loads the status, or null when the web app can't say. */
export async function fetchPasskeyStatus(): Promise<PasskeyStatus | null> {
  try {
    const res = await fetch("/auth/passkeys", { cache: "no-store" });
    return res.ok ? ((await res.json()) as PasskeyStatus) : null;
  } catch {
    return null;
  }
}

/** POSTs JSON to one of the web app's /auth routes; throws when the web app can't be reached. */
export async function postJson(path: string, body: unknown): Promise<{ ok: boolean; body: Record<string, unknown> }> {
  const res = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { ok: res.ok, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}

/** The message for a ceremony the browser ended: the owner cancelled, or it timed out. */
function ceremonyProblem(err: unknown, cancelled: string): string {
  if (err instanceof Error && err.name === "NotAllowedError") return cancelled;
  return err instanceof Error ? err.message : String(err);
}

/** Signs in with a passkey; null on success (the session cookie is set), else the message. */
export async function signInWithPasskey(): Promise<string | null> {
  try {
    const options = await postJson("/auth/passkey-sign-in/options", {});
    if (!options.ok) return String(options.body.error ?? "Couldn't start the passkey sign-in.");
    const response = await startAuthentication({ optionsJSON: options.body as never });
    const result = await postJson("/auth/passkey-sign-in", { response });
    return result.ok ? null : String(result.body.error ?? "That passkey wasn't accepted.");
  } catch (err) {
    return ceremonyProblem(err, "The passkey sign-in was cancelled or timed out.");
  }
}

/** A registered passkey as Settings lists it (#19). */
export interface PasskeySummary {
  id: string;
  name: string;
  addedAt: string;
  lastUsedAt: string | null;
}

/** The cache key of the registered passkeys, which the Settings board's Passkeys row reads. */
export const PASSKEYS_QUERY_KEY = ["passkeys", "registered"];

/** The registered passkeys, oldest first, or null when they can't be loaded. */
export async function fetchRegisteredPasskeys(): Promise<PasskeySummary[] | null> {
  try {
    const res = await fetch("/auth/passkeys/registered", { cache: "no-store" });
    return res.ok ? ((await res.json()) as { passkeys: PasskeySummary[] }).passkeys : null;
  } catch {
    return null;
  }
}

async function changePasskey(method: "PATCH" | "DELETE", id: string, body?: unknown): Promise<string | null> {
  try {
    const res = await fetch(`/auth/passkeys/${encodeURIComponent(id)}`, {
      method,
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (res.ok) return null;
    const answer = (await res.json().catch(() => ({}))) as { error?: string };
    return answer.error ?? `HTTP ${res.status}`;
  } catch {
    return "The web app isn't reachable.";
  }
}

/** Renames a passkey; null on success, else the message. */
export function renamePasskey(id: string, name: string): Promise<string | null> {
  return changePasskey("PATCH", id, { name });
}

/** Removes a passkey, so it can no longer sign in; null on success, else the message. */
export function removePasskey(id: string): Promise<string | null> {
  return changePasskey("DELETE", id);
}

/**
 * Asks this device for a passkey to confirm it is the owner (#19), as before changing the
 * password. The answer is for one confirmation challenge, which can't be used to sign in.
 */
export async function confirmWithPasskey(): Promise<{ ok: true; response: unknown } | { ok: false; error: string }> {
  try {
    const options = await postJson("/auth/password/options", {});
    if (!options.ok) return { ok: false, error: String(options.body.error ?? "Couldn't ask for a passkey.") };
    return { ok: true, response: await startAuthentication({ optionsJSON: options.body as never }) };
  } catch (err) {
    return { ok: false, error: ceremonyProblem(err, "The passkey confirmation was cancelled or timed out.") };
  }
}

/** Registers a passkey on this device for the signed-in owner; null on success, else the message. */
export async function registerPasskey(): Promise<string | null> {
  try {
    const options = await postJson("/auth/passkeys/options", {});
    if (!options.ok) return String(options.body.error ?? "Couldn't start registering a passkey.");
    const response = await startRegistration({ optionsJSON: options.body as never });
    const result = await postJson("/auth/passkeys", { response });
    return result.ok ? null : String(result.body.error ?? "That passkey couldn't be registered.");
  } catch (err) {
    if (err instanceof Error && err.name === "InvalidStateError") return "This device already has a passkey for El Dorado.";
    return ceremonyProblem(err, "Registering the passkey was cancelled or timed out.");
  }
}
