// A User's API Tokens (ADR-0021, #68), in Settings › Profile: the calls to the API server's
// /api/api-tokens through the /api proxy, and what the section says about a token. The API server
// applies every rule and has the last word; a token's value is shown once, when it is made.

import { apiGet, apiPost, ApiError } from "./api";

export type ApiTokenScope = "read" | "full";

/** A token as Settings › Profile lists one: never its value. */
export type ApiToken = {
  id: number;
  name: string;
  scope: ApiTokenScope;
  createdAt: string;
  /** When it stops working, or null when it never expires. */
  expiresAt: string | null;
  lastUsedAt: string | null;
};

export type NewApiToken = { name: string; scope: ApiTokenScope; expiresInDays: number | null };

export const API_TOKENS_API_PATH = "/api/api-tokens";

export const apiTokensQueryKey = ["api-tokens"];

/** The expiry choices, in the order the form offers them. */
export const EXPIRY_CHOICES: ReadonlyArray<{ days: number | null; label: string }> = [
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
  { days: 365, label: "365 days" },
  { days: null, label: "Never" },
];

export async function fetchApiTokens(): Promise<ApiToken[]> {
  return (await apiGet<{ tokens: ApiToken[] }>(API_TOKENS_API_PATH)).tokens;
}

/** Makes a token; `value` is the token itself, which the API server never gives again. */
export function createApiToken(input: NewApiToken): Promise<{ token: ApiToken; value: string }> {
  return apiPost(API_TOKENS_API_PATH, { ...input, name: input.name.trim() });
}

/** Revokes a token: it stops working at once. */
export async function revokeApiToken(id: number): Promise<void> {
  const res = await fetch(`${API_TOKENS_API_PATH}/${id}`, { method: "DELETE" });
  if (res.ok) return;
  const data = await res.json().catch(() => ({}));
  throw new ApiError(data.error ?? `HTTP ${res.status}`, res.status, data);
}

/** Why the new-token form can't be sent yet, or null. */
export function newApiTokenProblem({ name }: { name: string }): string | null {
  if (!name.trim()) return "Name the token, so you know which script it is for.";
  if (name.trim().length > 64) return "Use a name of at most 64 characters.";
  return null;
}

/** Whether the token has expired at `now`. */
export function isExpired(token: Pick<ApiToken, "expiresAt">, now: number = Date.now()): boolean {
  return token.expiresAt !== null && Date.parse(token.expiresAt) <= now;
}

/** What a token's scope lets it do, in a few words. */
export function scopeText(scope: ApiTokenScope): string {
  return scope === "read" ? "Read-only" : "Full access";
}
