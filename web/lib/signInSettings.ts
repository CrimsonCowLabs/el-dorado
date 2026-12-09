// Settings' Password and Sessions sections (#19, ADR-0016), in the browser: the checks made
// before asking the API server (which applies the same rules and has the last word), and the
// calls through the web app's /auth routes.

import { MIN_PASSWORD_LENGTH } from "./accountForm";
import { confirmWithPasskey } from "./passkeys";

/** How the owner proves it is them before changing the password. */
export type PasswordProof = "password" | "passkey";

/** Why the Password section can't be sent yet, or null. A new password is never empty, so the
 * password can't be cleared: the owner always keeps a way in besides their passkeys. */
export function newPasswordProblem({
  proof,
  currentPassword,
  newPassword,
  confirm,
}: {
  proof: PasswordProof;
  currentPassword: string;
  newPassword: string;
  confirm: string;
}): string | null {
  if (proof === "password" && !currentPassword) return "Enter your current password.";
  if (newPassword.length < MIN_PASSWORD_LENGTH) return `Use a password of at least ${MIN_PASSWORD_LENGTH} characters.`;
  if (newPassword !== confirm) return "The new passwords don't match.";
  return null;
}

/** What **Sign out other sessions** reports. */
export function signedOutMessage(ended: number): string {
  if (ended === 0) return "No other session was signed in.";
  return `Signed out ${ended} other session${ended === 1 ? "" : "s"}.`;
}

async function postJson(path: string, body: unknown): Promise<{ ok: boolean; body: Record<string, unknown> }> {
  try {
    const res = await fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { ok: res.ok, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
  } catch {
    return { ok: false, body: { error: "The web app isn't reachable." } };
  }
}

/**
 * Changes the password; null on success, else the message. With `proof: "passkey"` the browser
 * asks for a passkey first: a fresh sign-in whose answer is sent with the new password. This
 * browser stays signed in, and every other session ends.
 */
export async function changePassword(
  proof: PasswordProof,
  { currentPassword, newPassword }: { currentPassword: string; newPassword: string }
): Promise<string | null> {
  let body: Record<string, unknown> = { newPassword, currentPassword };
  if (proof === "passkey") {
    const confirmed = await confirmWithPasskey();
    if (!confirmed.ok) return confirmed.error;
    body = { newPassword, passkey: confirmed.response };
  }
  const result = await postJson("/auth/password", body);
  return result.ok ? null : String(result.body.error ?? "The password couldn't be changed.");
}

/** Ends every other Web Session; the message to show either way. */
export async function signOutOtherSessions(): Promise<{ ok: boolean; message: string }> {
  const result = await postJson("/auth/sign-out-others", {});
  if (!result.ok) return { ok: false, message: String(result.body.error ?? "Couldn't sign out the other sessions.") };
  return { ok: true, message: signedOutMessage(Number(result.body.ended ?? 0)) };
}
