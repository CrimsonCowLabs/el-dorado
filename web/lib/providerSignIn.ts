// Signing in to the OpenAI Codex LLM Provider with a ChatGPT device code (ADR-0014, eodgooch/OpenTerminal#237),
// kept free of React. Mirrors the server's /api/provider-sign-in/openai-codex
// (server/src/routes/providerSignIn.ts). The server runs the whole flow; the browser only
// ever sees the code, the link, the time left and who is signed in, never a token.

export const PROVIDER_SIGN_IN_PATH = "/api/provider-sign-in/openai-codex";
export const DEVICE_CODE_PATH = `${PROVIDER_SIGN_IN_PATH}/device-code`;
export const PROVIDER_SIGN_IN_QUERY_KEY = ["provider-sign-in", "openai-codex"];
/** How often the panel asks the server whether a pending code was approved. */
export const SIGN_IN_POLL_MS = 2000;

export type ProviderSignInStatus =
  | { state: "signed-in"; email: string | null; plan: string | null }
  | { state: "expired"; email: string | null; plan: string | null }
  | { state: "not-signed-in" };

export type DeviceCodeView =
  | { state: "idle" }
  | { state: "pending"; userCode: string; verificationUrl: string; expiresInSeconds: number }
  | { state: "expired" }
  | { state: "not-enabled"; message: string; settingsUrl: string }
  | { state: "failed"; message: string };

export type ProviderSignInResponse = { signIn: ProviderSignInStatus; deviceCode: DeviceCodeView };

/** The one line Settings shows about the sign-in. */
export function describeSignIn(status: ProviderSignInStatus): string {
  if (status.state === "not-signed-in") return "Not signed in";
  if (status.state === "expired") return "Expired: sign in again";
  const who = status.email ?? "your ChatGPT account";
  return status.plan ? `Signed in as ${who} (${planLabel(status.plan)})` : `Signed in as ${who}`;
}

/** "plus" -> "Plus". */
function planLabel(plan: string): string {
  return plan.charAt(0).toUpperCase() + plan.slice(1);
}

/** Seconds as m:ss, for the countdown. */
export function formatCountdown(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** The seconds a pending code has left, `elapsedMs` after the server reported `expiresInSeconds`.
 * Counted from when the answer arrived rather than from a server timestamp, so a server whose
 * clock differs from the browser's still shows the right time. */
export function secondsLeft(expiresInSeconds: number, elapsedMs: number): number {
  return Math.max(0, expiresInSeconds - Math.floor(elapsedMs / 1000));
}

/** Whether the panel should keep asking the server for news: only while a code is pending. */
export function isWaitingForApproval(response: ProviderSignInResponse | undefined): boolean {
  return response?.deviceCode.state === "pending";
}
