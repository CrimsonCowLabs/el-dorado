// The Provider Sign-in store (ADR-0014, CONTEXT.md "Provider Sign-in"; eodgooch/OpenTerminal#237): the tokens an
// LLM Provider holds when the user signs in to an account instead of pasting an API key.
// Today only `openai-codex` has one, from a ChatGPT device-code sign-in (see openaiCodexAuth.ts).
//
// It is kept among its User's values in terminal.db's `user_settings` table (config.ts,
// `providerSignIn.<provider>`), one per User and LLM Provider (ADR-0021, #69); saving replaces it. Like a secret it is write-only: nothing here hands a token to
// a route. What the browser may see is providerSignInStatus(): "signed in as <email> (<plan>)",
// expired, or not signed in, read from the ID token's claims.
//
// Later issues extend this module rather than reading the stored JSON themselves: chat (eodgooch/OpenTerminal#238)
// reads the tokens with readProviderSignIn(), and refresh (eodgooch/OpenTerminal#239) saves rotated tokens with
// saveProviderSignIn() and marks a sign-in that can't be renewed with markProviderSignInExpired().
import { deleteStoredProviderSignIn, getStoredProviderSignIn, setStoredProviderSignIn } from "../config.js";

/** The LLM Providers that sign in rather than take an API key. */
export type SignInLlmProvider = "openai-codex";

/** The tokens a sign-in returns. They never leave the server. */
export interface ProviderSignInTokens {
  accessToken: string;
  refreshToken: string;
  idToken: string;
  /** The ChatGPT account the tokens act for (`chatgpt_account_id`), sent as ChatGPT-Account-ID. */
  accountId?: string;
  /** When the server allows the next refresh (`earliest_refresh_at`, as epoch ms), if it said
   * (eodgooch/OpenTerminal#239). A refresh before then is skipped while the access token still works. */
  earliestRefreshAt?: number;
}

/** A stored Provider Sign-in. */
export interface ProviderSignIn extends ProviderSignInTokens {
  /** When the user signed in (ISO 8601). */
  signedInAt: string;
  /** Set when the sign-in can no longer be renewed (eodgooch/OpenTerminal#239). Kept, not deleted, until the user
   * signs in again or out. */
  expired?: boolean;
}

/** What Settings shows of a Provider Sign-in. Never a token. */
export type ProviderSignInStatus =
  | { state: "signed-in"; email: string | null; plan: string | null }
  | { state: "expired"; email: string | null; plan: string | null }
  | { state: "not-signed-in" };

/** The stored Provider Sign-in, or undefined when there is none (or it can't be read). */
export function readProviderSignIn(userId: number, provider: SignInLlmProvider): ProviderSignIn | undefined {
  const raw = getStoredProviderSignIn(userId, provider);
  if (!raw) return undefined;
  try {
    const value = JSON.parse(raw) as Partial<ProviderSignIn>;
    if (typeof value.accessToken !== "string" || typeof value.refreshToken !== "string" || typeof value.idToken !== "string") {
      return undefined;
    }
    return value as ProviderSignIn;
  } catch {
    return undefined;
  }
}

/** Saves a new sign-in, replacing any earlier one (and clearing its expired mark). A refresh
 * (eodgooch/OpenTerminal#239) passes the original `at`, so signedInAt stays when the user signed in. */
export function saveProviderSignIn(userId: number, provider: SignInLlmProvider, tokens: ProviderSignInTokens, at: Date = new Date()): void {
  const value: ProviderSignIn = { ...tokens, signedInAt: at.toISOString() };
  setStoredProviderSignIn(userId, provider, JSON.stringify(value));
}

/** Marks the sign-in expired: it stays stored, so Settings can say "Expired: sign in again". */
export function markProviderSignInExpired(userId: number, provider: SignInLlmProvider): void {
  const current = readProviderSignIn(userId, provider);
  if (!current) return;
  setStoredProviderSignIn(userId, provider, JSON.stringify({ ...current, expired: true }));
}

/** Signs out: deletes the sign-in from El Dorado. The session itself can only be ended from
 * the account's own side (no revocation endpoint is known). */
export function deleteProviderSignIn(userId: number, provider: SignInLlmProvider): void {
  deleteStoredProviderSignIn(userId, provider);
}

/** Whether the LLM Provider has a sign-in it can use: stored and not expired. */
export function hasUsableProviderSignIn(userId: number, provider: SignInLlmProvider): boolean {
  const signIn = readProviderSignIn(userId, provider);
  return signIn !== undefined && !signIn.expired;
}

/** What Settings shows: the account's email and plan from the ID token, and whether it expired. */
export function providerSignInStatus(userId: number, provider: SignInLlmProvider): ProviderSignInStatus {
  const signIn = readProviderSignIn(userId, provider);
  if (!signIn) return { state: "not-signed-in" };
  const { email, plan } = idTokenClaims(signIn.idToken);
  return { state: signIn.expired ? "expired" : "signed-in", email: email ?? null, plan: plan ?? null };
}

/** The OpenAI auth claim inside a ChatGPT ID token. */
const OPENAI_AUTH_CLAIM = "https://api.openai.com/auth";

/** What El Dorado reads from a ChatGPT ID token: the email, the plan
 * (`chatgpt_plan_type`, e.g. "plus") and the account id (`chatgpt_account_id`). Anything
 * missing or unreadable is undefined. The signature isn't checked: the token came straight
 * from auth.openai.com over TLS, and these claims only label the sign-in. */
export function idTokenClaims(idToken: string): { email?: string; plan?: string; accountId?: string } {
  const payload = decodeJwtPayload(idToken);
  if (!payload) return {};
  const auth = payload[OPENAI_AUTH_CLAIM];
  const authClaims = auth && typeof auth === "object" ? (auth as Record<string, unknown>) : {};
  const str = (v: unknown) => (typeof v === "string" && v !== "" ? v : undefined);
  return {
    email: str(payload.email),
    plan: str(authClaims.chatgpt_plan_type),
    accountId: str(authClaims.chatgpt_account_id),
  };
}

/** When a JWT expires (its `exp` claim, as epoch ms), or undefined when it can't be read. */
export function jwtExpiresAt(token: string): number | undefined {
  const exp = decodeJwtPayload(token)?.exp;
  return typeof exp === "number" && Number.isFinite(exp) ? exp * 1000 : undefined;
}

function decodeJwtPayload(token: string): Record<string, unknown> | undefined {
  const part = token.split(".")[1];
  if (!part) return undefined;
  try {
    const payload: unknown = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    return payload && typeof payload === "object" ? (payload as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}
