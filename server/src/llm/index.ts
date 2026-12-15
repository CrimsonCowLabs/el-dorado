import { getSetting, sharedAi } from "../config.js";
import { FIRST_ADMIN_ID } from "../users.js";
import { anthropicProviderFor } from "./anthropic.js";
import { ollamaProviderFor, ollamaSelfHostedProviderFor } from "./ollama.js";
import { groqProviderFor } from "./groq.js";
import { openaiCodexProviderFor } from "./openaiCodex.js";
import type { ChatMessage, LlmChatRequest, LlmChatResponse, LlmProvider, VisionModelResolution } from "./types.js";
import { LlmConfigError, messageHasImage } from "./types.js";

export * from "./types.js";

/** Each LLM Provider, as a given User has it set up: their own keys, base URLs, models and
 * Provider Sign-in (ADR-0021, #69). */
const PROVIDERS: Record<string, (userId: number) => LlmProvider> = {
  anthropic: anthropicProviderFor,
  "ollama-cloud": ollamaProviderFor,
  ollama: ollamaSelfHostedProviderFor,
  groq: groqProviderFor,
  "openai-codex": openaiCodexProviderFor,
};

/** The LLM_PROVIDER value that turns the AI assistant off ("skip AI for now", ADR-0010). */
export const NO_LLM_PROVIDER = "none";

/** Every value LLM_PROVIDER accepts: one per LLM Provider, plus "none". */
export const LLM_PROVIDER_CHOICES: readonly string[] = [...Object.keys(PROVIDERS), NO_LLM_PROVIDER];

/** Every value FALLBACK_LLM_PROVIDER accepts: one per LLM Provider. No Fallback Provider is
 * FALLBACK_LLM_PROVIDER left unset, not "none". */
export const FALLBACK_LLM_PROVIDER_CHOICES: readonly string[] = Object.keys(PROVIDERS);

/** Resolves `userId`'s LLM_PROVIDER (default "anthropic") to their LLM Provider, or throws
 * LlmConfigError. */
export function activeProvider(userId: number): LlmProvider {
  const key = getSetting("LLM_PROVIDER", userId);
  if (key === NO_LLM_PROVIDER) {
    throw new LlmConfigError("no LLM Provider is chosen (LLM_PROVIDER is \"none\"). Choose one in Settings.");
  }
  const provider = PROVIDERS[key];
  if (!provider) {
    throw new LlmConfigError(
      `Unrecognized LLM_PROVIDER "${key}". Expected one of: ${LLM_PROVIDER_CHOICES.map((c) => `"${c}"`).join(", ")}.`
    );
  }
  return provider(userId);
}

/** Whether `userId` has an LLM Provider of their own to chat with: chosen, known, and with its
 * key, base URL or Provider Sign-in. */
function hasOwnLlmProvider(userId: number): boolean {
  try {
    return activeProvider(userId).hasCredentials();
  } catch {
    return false;
  }
}

/** Whose LLM Provider serves a User's AI assistant: `own` is theirs, `shared` the server's. */
export type AiSource = { userId: number; source: "own" | "shared" };

/**
 * Whose LLM Provider serves `userId`'s AI assistant (ADR-0021, #69): their own when they have one
 * set up; else, while an Admin has Shared AI on, the server's, which is the first Admin's; else
 * none, and the AI widget asks them to set one up. Read on every chat, so a change applies from
 * the next one.
 */
export function aiSourceFor(userId: number): AiSource | null {
  if (hasOwnLlmProvider(userId)) return { userId, source: "own" };
  if (userId !== FIRST_ADMIN_ID && sharedAi() && hasOwnLlmProvider(FIRST_ADMIN_ID)) {
    return { userId: FIRST_ADMIN_ID, source: "shared" };
  }
  return null;
}

/**
 * Picks the model override for one chat turn, if any (see LlmChatRequest.model), by
 * dispatching to the active provider's own vision-model policy (`LlmProvider.resolveVisionModel`)
 * rather than a single hardcoded "anthropic vs. everyone else" branch. A text-only turn never
 * needs a vision model at all, so that policy is never even consulted for one. For an
 * image-bearing turn:
 * - A provider that omits `resolveVisionModel` entirely (anthropic -- natively multimodal)
 *   gets no override.
 * - A provider that defines it (every Ollama-family provider, today) gets whatever that
 *   policy returns, verbatim -- including `{ unsupported: true, reason }` for a future
 *   provider (e.g. Groq, eodgooch/OpenTerminal#82) that declines rather than falling back to a text-only model.
 */
export function resolveChatModel(provider: LlmProvider, messages: ChatMessage[]): VisionModelResolution {
  if (!messages.some(messageHasImage)) return { model: undefined };
  if (!provider.resolveVisionModel) return { model: undefined };
  return provider.resolveVisionModel();
}

/**
 * Resolves FALLBACK_LLM_PROVIDER (eodgooch/OpenTerminal#85) to its provider, or undefined when it's unset --
 * which is the default and means no fallback behavior at all, regardless of which provider
 * is active (current behavior unchanged). Unlike activeProvider() above, an unset value is
 * fine (opt-in feature); an unrecognized value is still a config error, not a silent
 * no-fallback, for the same reason activeProvider() never silently substitutes a default
 * for a bad LLM_PROVIDER. Like the Active Provider, it is `userId`'s own, with their credentials
 * (#69).
 */
export function fallbackProvider(userId: number): LlmProvider | undefined {
  const key = getSetting("FALLBACK_LLM_PROVIDER", userId);
  if (!key) return undefined;
  const provider = PROVIDERS[key];
  if (!provider) {
    throw new LlmConfigError(
      `Unrecognized FALLBACK_LLM_PROVIDER "${key}". Expected one of: ${FALLBACK_LLM_PROVIDER_CHOICES.join(", ")}.`
    );
  }
  return provider(userId);
}

/** Result of chatWithFallback below: which provider actually served the call, and whether
 * that was the fallback. `provider` is always the one whose response is returned. */
export type ChatWithFallbackResult = {
  response: LlmChatResponse;
  provider: LlmProvider;
  usedFallback: boolean;
};

export type ChatWithFallbackOptions = {
  /** The User whose LLM Provider `primary` is, so whose Fallback Provider to use (#69). */
  userId: number;
  /** Explicit fallback provider, bypassing env resolution -- lets a caller resolve
   * FALLBACK_LLM_PROVIDER once per request and reuse that same instance on every
   * subsequent call, and lets tests inject a stub. Defaults to fallbackProvider(userId) when
   * omitted. */
  fallback?: LlmProvider;
  /**
   * Called the instant a fallback attempt actually begins -- after confirming primary
   * rate-limited and a fallback is available, but BEFORE `buildFallbackRequest` or
   * `fallback.chat()` run. Lets the caller update its own "who's serving this request"
   * bookkeeping even if the fallback attempt itself then fails before ever reaching
   * fallback.chat() (e.g. `buildFallbackRequest` throws because the fallback's own
   * vision-model policy declines the turn) -- otherwise that failure would be
   * misattributed to the primary, which never even saw it.
   */
  onFallbackAttempt?: (fallback: LlmProvider) => void;
};

/**
 * Calls `primary.chat(request)`. If that throws an error `primary.isRateLimitError` (eodgooch/OpenTerminal#85)
 * classifies as rate-limiting, and a fallback provider is available (FALLBACK_LLM_PROVIDER
 * by default, or `options.fallback` -- see routes/ai.ts, which resolves it once per request
 * and passes it in on every subsequent call so the same fallback instance keeps serving the
 * rest of that request's tool-calling loop), retries the SAME request against that fallback
 * instead of failing.
 *
 * `options.fallback`/FALLBACK_LLM_PROVIDER is resolved lazily, only once primary has
 * actually thrown a rate-limit error -- never upfront -- so an invalid FALLBACK_LLM_PROVIDER
 * value only breaks a request that genuinely needed the fallback, never one the primary
 * would have served fine on its own (a code-review catch on an earlier draft of this
 * function, which evaluated it as the 4th parameter's default value and so paid for it on
 * every call).
 *
 * The retry is never just `request` reused verbatim: the fallback's own model resolution
 * (e.g. its own vision-model policy) can differ from the primary's, so the caller supplies
 * `buildFallbackRequest` to construct the fallback's request from scratch -- and that
 * construction can itself throw (e.g. the fallback declines an image-bearing turn), which is
 * why `onFallbackAttempt` fires before it runs rather than only after a successful response.
 *
 * One hop only: if the fallback's own `chat()` call also throws (or `buildFallbackRequest`
 * does), THAT error propagates to the caller as-is (never the original rate-limit error, and
 * never retried again against anything else) -- matching routes/ai.ts's requirement to
 * surface the fallback's own failure, not mask it behind the rate limit that triggered the
 * retry.
 *
 * Deliberately NOT built on server/src/providers/registry.ts's `withFallback`: that helper
 * is for market-data providers and falls through on ANY error; this one only falls through
 * when the provider's own `isRateLimitError` says so, and only one hop.
 */
export async function chatWithFallback(
  primary: LlmProvider,
  request: LlmChatRequest,
  buildFallbackRequest: (fallback: LlmProvider) => LlmChatRequest,
  options: ChatWithFallbackOptions
): Promise<ChatWithFallbackResult> {
  try {
    const response = await primary.chat(request);
    return { response, provider: primary, usedFallback: false };
  } catch (err) {
    if (!primary.isRateLimitError?.(err)) throw err;
    const fallback = options.fallback ?? fallbackProvider(options.userId);
    if (!fallback) throw err;
    options.onFallbackAttempt?.(fallback);
    const response = await fallback.chat(buildFallbackRequest(fallback));
    return { response, provider: fallback, usedFallback: true };
  }
}

/** Whether `userId`'s LLM Provider is configured and ready to serve requests. /api/status asks
 * it of the server's, the first Admin's (#69). */
export function isAiAvailable(userId: number): boolean {
  return hasOwnLlmProvider(userId);
}
