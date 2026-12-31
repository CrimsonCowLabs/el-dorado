// The Settings board's on-load check of a User's LLM Providers (#88): when the board loads, the
// LLM Provider and the Fallback Provider are each checked with the probe Test connection uses
// (connectionTest.ts), so a refused key or a provider that is down shows red without opening
// the row.
//
// - ollama-cloud is never checked here: its probe is a 1-token chat, which costs tokens. It stays
//   "not checked yet" until the User runs Test connection. Every other provider's probe is free.
// - Each User's answer is kept for about 5 minutes (ON_LOAD_CHECK_TTL_MS), so reloading the page
//   doesn't probe again, and forgotten when the User saves one of their LLM Settings
//   (forgetLlmOnLoadChecks) or when what the check would send changes (a new key, model, base
//   URL or Provider Sign-in), whichever comes first. Test connection never reads it.
// - openai-codex's probe lists models with the User's Provider Sign-in, which, as a chat would,
//   renews a sign-in that is due first (see connectionTest.ts); it spends nothing.
// - What is kept is the answer only: ok, or the failure's reason and Test connection's message,
//   neither of which ever holds a key or the response body. The inputs are kept as a hash.
// - Kept in memory, by User: each User is only ever told their own.
import { createHash } from "node:crypto";
import { getSetting, type SettingName } from "../config.js";
import {
  CONNECTION_CHECKS,
  testLlmConnection,
  type ConnectionTestFailure,
  type ConnectionTestValues,
} from "./connectionTest.js";
import { readProviderSignIn } from "./providerSignIn.js";

/** How long an on-load answer is reused. */
export const ON_LOAD_CHECK_TTL_MS = 5 * 60_000;

/** The LLM Providers whose probe costs something, so are never checked on load. */
export const NOT_CHECKED_ON_LOAD: readonly string[] = ["ollama-cloud"];

/** One LLM Provider row's on-load answer. `none`: there is nothing to check (AI off, or no
 * Fallback Provider). `not-checked`: one that is never checked on load. `checkedAt` is ISO 8601. */
export type LlmOnLoadCheck =
  | { state: "none" }
  | { state: "not-checked" }
  | { state: "ok"; message: string; checkedAt: string }
  | { state: "failed"; reason: ConnectionTestFailure; message: string; checkedAt: string };

/** GET /api/settings/llm-checks: the LLM Provider's answer and the Fallback Provider's. */
export type LlmOnLoadChecks = { provider: LlmOnLoadCheck; fallback: LlmOnLoadCheck };

type Role = keyof LlmOnLoadChecks;

/** Each User's answers, by `<userId> <role>`, with the hash of what was checked and when. */
const answers = new Map<string, { inputs: string; at: number; check: LlmOnLoadCheck }>();
/** Checks running now, by the same key, so two loads at once probe once. */
const running = new Map<string, { inputs: string; promise: Promise<LlmOnLoadCheck> }>();

const keyOf = (userId: number, role: Role) => `${userId} ${role}`;

/** Forgets a User's on-load answers: when they save an LLM Setting, or are deleted. */
export function forgetLlmOnLoadChecks(userId: number): void {
  for (const role of ["provider", "fallback"] as const) {
    answers.delete(keyOf(userId, role));
    running.delete(keyOf(userId, role));
  }
}

/** Forgets every answer (tests). */
export function resetLlmOnLoadChecks(): void {
  answers.clear();
  running.clear();
}

/**
 * The values a chat would use for `provider` as `userId` has it saved: the same Settings Test
 * connection falls back to. The model mirrors each provider's chat: LLM_MODEL (OLLAMA_MODEL
 * first for Ollama), except openai-codex as the Fallback Provider, which skips LLM_MODEL since it
 * names the Active Provider's model (openaiCodex.ts). `get` reads a Setting: the saved one, or for
 * a SET_SETTING checked before it is saved (#224), the saved ones with the change in place.
 */
export function savedLlmCheckValues(
  userId: number,
  provider: string,
  role: Role,
  get: (name: SettingName) => string | undefined = (name) => getSetting(name, userId)
): ConnectionTestValues {
  const { apiKey, baseUrl, modelOverride } = CONNECTION_CHECKS[provider].settings;
  const skipsModel = role === "fallback" && provider === "openai-codex" && get("LLM_PROVIDER") !== provider;
  return {
    userId,
    provider,
    model: skipsModel ? undefined : get("LLM_MODEL"),
    apiKey: apiKey && get(apiKey),
    baseUrl: baseUrl && get(baseUrl),
    modelOverride: modelOverride && get(modelOverride),
  };
}

/** A hash of everything a check sends, and the Provider Sign-in it uses, so a change is a new check. */
function inputsOf(values: ConnectionTestValues): string {
  const signIn = values.provider === "openai-codex" ? readProviderSignIn(values.userId, "openai-codex") : undefined;
  const signInMark = signIn ? `${signIn.signedInAt} ${signIn.expired ? "expired" : ""}` : "";
  return createHash("sha256").update(JSON.stringify([values, signInMark])).digest("hex");
}

async function checkOne(userId: number, role: Role, provider: string | undefined, now: number): Promise<LlmOnLoadCheck> {
  if (!provider || !CONNECTION_CHECKS[provider]) return { state: "none" };
  if (NOT_CHECKED_ON_LOAD.includes(provider)) return { state: "not-checked" };
  const values = savedLlmCheckValues(userId, provider, role);
  const inputs = inputsOf(values);
  const key = keyOf(userId, role);
  const kept = answers.get(key);
  if (kept && kept.inputs === inputs && now - kept.at < ON_LOAD_CHECK_TTL_MS) return kept.check;
  const already = running.get(key);
  if (already && already.inputs === inputs) return already.promise;

  const promise = testLlmConnection(values).then((result): LlmOnLoadCheck => {
    const checkedAt = new Date(now).toISOString();
    return result.ok
      ? { state: "ok", message: result.message, checkedAt }
      : { state: "failed", reason: result.reason, message: result.message, checkedAt };
  });
  running.set(key, { inputs, promise });
  try {
    const check = await promise;
    // Kept only if nothing forgot or replaced this check while it ran (a save, say).
    if (running.get(key)?.promise === promise) answers.set(key, { inputs, at: now, check });
    return check;
  } finally {
    if (running.get(key)?.promise === promise) running.delete(key);
  }
}

/**
 * `userId`'s last on-load answer for their LLM Provider or Fallback Provider, without checking
 * (the AI assistant's get_settings, #220): what was kept, however old, while it is still for what
 * a check would send now; else "not checked yet". `none` when there is nothing to check.
 */
export function lastLlmOnLoadCheck(userId: number, role: Role): LlmOnLoadCheck {
  const provider = getSetting(role === "provider" ? "LLM_PROVIDER" : "FALLBACK_LLM_PROVIDER", userId);
  if (!provider || !CONNECTION_CHECKS[provider]) return { state: "none" };
  if (NOT_CHECKED_ON_LOAD.includes(provider)) return { state: "not-checked" };
  const kept = answers.get(keyOf(userId, role));
  if (!kept || kept.inputs !== inputsOf(savedLlmCheckValues(userId, provider, role))) return { state: "not-checked" };
  return kept.check;
}

/** Checks `userId`'s LLM Provider and Fallback Provider, or answers from what was kept. Never
 * throws for a provider that can't be reached: that is a failed answer. */
export async function llmOnLoadChecks(userId: number, { now = Date.now() }: { now?: number } = {}): Promise<LlmOnLoadChecks> {
  const [provider, fallback] = await Promise.all([
    checkOne(userId, "provider", getSetting("LLM_PROVIDER", userId), now),
    checkOne(userId, "fallback", getSetting("FALLBACK_LLM_PROVIDER", userId), now),
  ]);
  return { provider, fallback };
}
