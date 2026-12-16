// The Settings board's on-load check of the User's LLM Provider and Fallback Provider (#88),
// kept free of React. Mirrors GET /api/settings/llm-checks (server/src/llm/onLoadCheck.ts): the
// server checks each with Test connection's probe, or answers from a check in the last 5
// minutes. ollama-cloud is never checked on load (its probe costs tokens), so it answers
// `not-checked`.
import type { ConnectionTestFailure } from "./connectionTest";

export const LLM_CHECKS_PATH = "/api/settings/llm-checks";
export const LLM_CHECKS_QUERY_KEY = ["llm-checks"] as const;

/** One LLM Provider row's on-load answer. `none`: nothing to check (AI off, no Fallback Provider). */
export type LlmOnLoadCheck =
  | { state: "none" }
  | { state: "not-checked" }
  | { state: "ok"; message: string; checkedAt: string }
  | { state: "failed"; reason: ConnectionTestFailure; message: string; checkedAt: string };

export type LlmOnLoadChecks = { provider: LlmOnLoadCheck; fallback: LlmOnLoadCheck };

/** The LLM Providers the server never checks on load: their probe costs tokens. */
export const NOT_CHECKED_ON_LOAD: readonly string[] = ["ollama-cloud"];

const FAILURE_TEXT: Record<ConnectionTestFailure, string> = {
  "missing-key": "no key",
  "missing-base-url": "no base URL",
  "bad-key": "key refused",
  unreachable: "unreachable",
  "unknown-model": "unknown model",
  "not-signed-in": "sign-in refused",
  "provider-error": "provider error",
  "request-failed": "check failed",
};

/** A failed check's reason as a row's value cell says it, short enough to tell a refused key
 * from a provider that is down at a glance. */
export function llmFailureText(reason: ConnectionTestFailure): string {
  return FAILURE_TEXT[reason] ?? "check failed";
}
