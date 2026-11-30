import { anthropicProvider } from "./anthropic.js";
import { ollamaProvider, ollamaSelfHostedProvider } from "./ollama.js";
import { groqProvider } from "./groq.js";
import type { ChatMessage, LlmProvider, VisionModelResolution } from "./types.js";
import { LlmConfigError, messageHasImage } from "./types.js";

export * from "./types.js";

const PROVIDERS: Record<string, LlmProvider> = {
  anthropic: anthropicProvider,
  "ollama-cloud": ollamaProvider,
  ollama: ollamaSelfHostedProvider,
  groq: groqProvider,
};

/** Resolves LLM_PROVIDER (default "anthropic") to its provider, or throws LlmConfigError. */
export function activeProvider(): LlmProvider {
  const key = process.env.LLM_PROVIDER || "anthropic";
  const provider = PROVIDERS[key];
  if (!provider) {
    throw new LlmConfigError(
      `Unrecognized LLM_PROVIDER "${key}". Expected "anthropic", "ollama-cloud", "ollama", or "groq".`
    );
  }
  return provider;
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
 *   provider (e.g. Groq, #82) that declines rather than falling back to a text-only model.
 */
export function resolveChatModel(provider: LlmProvider, messages: ChatMessage[]): VisionModelResolution {
  if (!messages.some(messageHasImage)) return { model: undefined };
  if (!provider.resolveVisionModel) return { model: undefined };
  return provider.resolveVisionModel();
}

/** Whether the active provider is configured and ready to serve requests — used by /api/status. */
export function isAiAvailable(): boolean {
  try {
    return activeProvider().hasCredentials();
  } catch {
    return false;
  }
}
