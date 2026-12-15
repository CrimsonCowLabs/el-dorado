import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FIRST_ADMIN_ID } from "../users.js";
import { activeProvider, chatWithFallback, fallbackProvider, isAiAvailable, LlmConfigError, resolveChatModel } from "./index.js";
import { anthropicProviderFor } from "./anthropic.js";
import { ollamaProviderFor, ollamaSelfHostedProviderFor } from "./ollama.js";
import { groqProviderFor } from "./groq.js";
import type { ChatMessage, LlmChatRequest, LlmProvider } from "./types.js";

// The first Admin's, whom the env vars below configure (#69).
const anthropicProvider = anthropicProviderFor(FIRST_ADMIN_ID);
const ollamaProvider = ollamaProviderFor(FIRST_ADMIN_ID);
const ollamaSelfHostedProvider = ollamaSelfHostedProviderFor(FIRST_ADMIN_ID);
const groqProvider = groqProviderFor(FIRST_ADMIN_ID);

describe("activeProvider", () => {
  const ORIGINAL_ENV = { ...process.env };

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it("defaults to anthropic when LLM_PROVIDER is unset", () => {
    delete process.env.LLM_PROVIDER;
    expect(activeProvider(FIRST_ADMIN_ID).name).toBe("anthropic");
  });

  it('resolves LLM_PROVIDER="ollama-cloud" to the hosted ollamaProvider', () => {
    process.env.LLM_PROVIDER = "ollama-cloud";
    expect(activeProvider(FIRST_ADMIN_ID).name).toBe("ollama-cloud");
  });

  it('resolves LLM_PROVIDER="ollama" to the self-hosted ollamaSelfHostedProvider', () => {
    process.env.LLM_PROVIDER = "ollama";
    expect(activeProvider(FIRST_ADMIN_ID).name).toBe("ollama");
  });

  it('resolves LLM_PROVIDER="groq" to the groqProvider', () => {
    process.env.LLM_PROVIDER = "groq";
    expect(activeProvider(FIRST_ADMIN_ID).name).toBe("groq");
  });

  it("throws LlmConfigError naming all four valid providers for an unrecognized key", () => {
    process.env.LLM_PROVIDER = "bogus";
    expect(() => activeProvider(FIRST_ADMIN_ID)).toThrow(LlmConfigError);
    expect(() => activeProvider(FIRST_ADMIN_ID)).toThrow(/"anthropic"/);
    expect(() => activeProvider(FIRST_ADMIN_ID)).toThrow(/"ollama-cloud"/);
    expect(() => activeProvider(FIRST_ADMIN_ID)).toThrow(/"ollama"/);
    expect(() => activeProvider(FIRST_ADMIN_ID)).toThrow(/"groq"/);
    expect(() => activeProvider(FIRST_ADMIN_ID)).toThrow(/"none"/);
  });

  it('treats LLM_PROVIDER="none" as AI turned off: a config error pointing at Settings, and not available', () => {
    process.env.LLM_PROVIDER = "none";
    expect(() => activeProvider(FIRST_ADMIN_ID)).toThrow(LlmConfigError);
    expect(() => activeProvider(FIRST_ADMIN_ID)).toThrow(/Settings/);
    expect(isAiAvailable(FIRST_ADMIN_ID)).toBe(false);
  });
});

describe("resolveChatModel", () => {
  const ORIGINAL_ENV = { ...process.env };

  beforeEach(() => {
    delete process.env.OLLAMA_VISION_MODEL;
    delete process.env.GROQ_VISION_MODEL;
    delete process.env.LLM_MODEL;
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  const textOnly: ChatMessage[] = [{ role: "user", content: "hi" }];
  const withImage: ChatMessage[] = [
    { role: "user", content: [{ type: "text", text: "what is this?" }, { type: "image", mimeType: "image/png", data: "aGVsbG8=" }] },
  ];

  /** A minimal provider with no `resolveVisionModel` at all -- same shape as anthropic's
   * "natively multimodal, nothing to resolve" case, but under a name that isn't
   * "anthropic", to prove the dispatch is no longer a name-based check. */
  const noPolicyProvider: LlmProvider = {
    name: "test-no-policy",
    hasCredentials: () => true,
    missingCredentialHint: () => "",
    chat: async () => ({ text: "", refused: false }),
    isAuthError: () => false,
  };

  /** A test double proving the seam can express a THIRD policy -- distinct from both
   * anthropic's "never override" and ollama-family's "fall back to LLM_MODEL": decline
   * outright rather than silently falling back to a model that can't see the image.
   * groqProvider now implements this policy for real (see its own dedicated tests
   * below and in groq.test.ts); this double exists to prove resolveChatModel surfaces
   * the policy correctly end-to-end independent of any one provider's implementation. */
  const decliningProvider: LlmProvider = {
    name: "test-declining",
    hasCredentials: () => true,
    missingCredentialHint: () => "",
    chat: async () => ({ text: "", refused: false }),
    isAuthError: () => false,
    resolveVisionModel: () => ({ unsupported: true, reason: "test-declining has no vision model configured" }),
  };

  it("returns no override for a text-only turn regardless of provider", () => {
    expect(resolveChatModel(anthropicProvider, textOnly)).toEqual({ model: undefined });
    expect(resolveChatModel(ollamaProvider, textOnly)).toEqual({ model: undefined });
  });

  it("returns no override for a text-only turn even under a provider whose vision policy would decline", () => {
    // The decline policy must only ever be consulted for an image-bearing turn -- a
    // text-only turn never needs a vision model in the first place.
    expect(resolveChatModel(decliningProvider, textOnly)).toEqual({ model: undefined });
  });

  it("returns no override for an image-bearing turn under anthropic (Claude is natively multimodal)", () => {
    expect(resolveChatModel(anthropicProvider, withImage)).toEqual({ model: undefined });
  });

  it("returns no override for an image-bearing turn under any provider that omits resolveVisionModel entirely", () => {
    expect(resolveChatModel(noPolicyProvider, withImage)).toEqual({ model: undefined });
  });

  it("returns OLLAMA_VISION_MODEL for an image-bearing turn under ollama-cloud when it's set", () => {
    process.env.OLLAMA_VISION_MODEL = "llama3.2-vision";
    expect(resolveChatModel(ollamaProvider, withImage)).toEqual({ model: "llama3.2-vision" });
  });

  it("falls back to LLM_MODEL for an image-bearing turn under ollama-cloud when OLLAMA_VISION_MODEL is unset", () => {
    process.env.LLM_MODEL = "qwen2.5vl";
    expect(resolveChatModel(ollamaProvider, withImage)).toEqual({ model: "qwen2.5vl" });
  });

  it("prefers OLLAMA_VISION_MODEL over LLM_MODEL when both are set for an image-bearing turn", () => {
    process.env.OLLAMA_VISION_MODEL = "llama3.2-vision";
    process.env.LLM_MODEL = "qwen2.5vl";
    expect(resolveChatModel(ollamaProvider, withImage)).toEqual({ model: "llama3.2-vision" });
  });

  it("returns no override for an image-bearing turn when neither OLLAMA_VISION_MODEL nor LLM_MODEL is set", () => {
    expect(resolveChatModel(ollamaProvider, withImage)).toEqual({ model: undefined });
  });

  it("does not require OLLAMA_VISION_MODEL for an ollama-cloud turn with no image", () => {
    expect(() => resolveChatModel(ollamaProvider, textOnly)).not.toThrow();
  });

  it("applies the same LLM_MODEL fallback to the self-hosted ollama provider too, not just ollama-cloud by name", () => {
    process.env.LLM_MODEL = "qwen2.5vl";
    expect(resolveChatModel(ollamaSelfHostedProvider, withImage)).toEqual({ model: "qwen2.5vl" });
  });

  it("surfaces a provider's decline policy distinctly for an image-bearing turn, instead of falling back to LLM_MODEL", () => {
    process.env.LLM_MODEL = "some-text-only-model";
    expect(resolveChatModel(decliningProvider, withImage)).toEqual({
      unsupported: true,
      reason: "test-declining has no vision model configured",
    });
  });

  it("returns GROQ_VISION_MODEL for an image-bearing turn under groq when it's set", () => {
    process.env.GROQ_VISION_MODEL = "qwen/qwen3.8-27b";
    expect(resolveChatModel(groqProvider, withImage)).toEqual({ model: "qwen/qwen3.8-27b" });
  });

  it("declines an image-bearing turn under groq when GROQ_VISION_MODEL is unset, instead of falling back to LLM_MODEL", () => {
    process.env.LLM_MODEL = "openai/gpt-oss-120b";
    const result = resolveChatModel(groqProvider, withImage);
    expect(result).toMatchObject({ unsupported: true });
    expect((result as { reason: string }).reason).toMatch(/GROQ_VISION_MODEL/);
  });
});

describe("fallbackProvider (eodgooch/OpenTerminal#85)", () => {
  const ORIGINAL_ENV = { ...process.env };

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it("returns undefined when FALLBACK_LLM_PROVIDER is unset -- no fallback behavior by default", () => {
    delete process.env.FALLBACK_LLM_PROVIDER;
    expect(fallbackProvider(FIRST_ADMIN_ID)).toBeUndefined();
  });

  it('resolves FALLBACK_LLM_PROVIDER="ollama" to the self-hosted ollamaSelfHostedProvider', () => {
    process.env.FALLBACK_LLM_PROVIDER = "ollama";
    expect(fallbackProvider(FIRST_ADMIN_ID)?.name).toBe("ollama");
  });

  it("throws LlmConfigError for an unrecognized FALLBACK_LLM_PROVIDER value, rather than silently disabling fallback", () => {
    process.env.FALLBACK_LLM_PROVIDER = "bogus";
    expect(() => fallbackProvider(FIRST_ADMIN_ID)).toThrow(LlmConfigError);
    expect(() => fallbackProvider(FIRST_ADMIN_ID)).toThrow(/bogus/);
  });
});

describe("chatWithFallback (eodgooch/OpenTerminal#85)", () => {
  const ORIGINAL_ENV = { ...process.env };

  const baseRequest: LlmChatRequest = { system: "sys", messages: [{ role: "user", content: "hi" }] };

  /** Minimal LlmProvider test double -- `chat` and `isRateLimitError` are swapped per test. */
  function makeProvider(name: string, overrides: Partial<LlmProvider> = {}): LlmProvider {
    return {
      name,
      hasCredentials: () => true,
      missingCredentialHint: () => "",
      chat: vi.fn(),
      isAuthError: () => false,
      ...overrides,
    };
  }

  beforeEach(() => {
    delete process.env.FALLBACK_LLM_PROVIDER;
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it("returns the primary's response untouched on success, never consulting FALLBACK_LLM_PROVIDER", async () => {
    process.env.FALLBACK_LLM_PROVIDER = "ollama";
    const primary = makeProvider("primary", { chat: vi.fn().mockResolvedValue({ text: "ok", refused: false }) });
    const buildFallbackRequest = vi.fn();

    const result = await chatWithFallback(primary, baseRequest, buildFallbackRequest, { userId: FIRST_ADMIN_ID });

    expect(result).toEqual({ response: { text: "ok", refused: false }, provider: primary, usedFallback: false });
    expect(buildFallbackRequest).not.toHaveBeenCalled();
  });

  it("retries against the given fallback when the primary throws a rate-limit error, building the retry request via buildFallbackRequest rather than reusing the primary's request verbatim", async () => {
    const rateLimitErr = new Error("429");
    const primary = makeProvider("primary", {
      chat: vi.fn().mockRejectedValue(rateLimitErr),
      isRateLimitError: (err) => err === rateLimitErr,
    });
    const fallbackRequest: LlmChatRequest = { ...baseRequest, model: "fallback-model" };
    const fallback = makeProvider("stub-fallback", {
      chat: vi.fn().mockResolvedValue({ text: "fallback answer", refused: false }),
    });
    const buildFallbackRequest = vi.fn().mockReturnValue(fallbackRequest);

    const result = await chatWithFallback(primary, baseRequest, buildFallbackRequest, { userId: FIRST_ADMIN_ID, fallback });

    expect(buildFallbackRequest).toHaveBeenCalledWith(fallback);
    expect(fallback.chat).toHaveBeenCalledWith(fallbackRequest);
    expect(result).toEqual({ response: { text: "fallback answer", refused: false }, provider: fallback, usedFallback: true });
  });

  it("resolves the fallback from FALLBACK_LLM_PROVIDER when no explicit fallback is passed", async () => {
    process.env.FALLBACK_LLM_PROVIDER = "ollama";
    process.env.OLLAMA_BASE_URL = "http://localhost:11434";
    const rateLimitErr = new Error("429");
    const primary = makeProvider("primary", {
      chat: vi.fn().mockRejectedValue(rateLimitErr),
      isRateLimitError: () => true,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ message: { content: "fallback answer" } }),
        text: async () => "",
      })
    );

    const result = await chatWithFallback(primary, baseRequest, () => baseRequest, { userId: FIRST_ADMIN_ID });

    expect(result.usedFallback).toBe(true);
    expect(result.provider.name).toBe("ollama");
    expect(result.response).toEqual({ text: "fallback answer", refused: false });
    vi.unstubAllGlobals();
  });

  it("rethrows the original error when the primary fails with something other than a rate limit, even with a fallback configured", async () => {
    process.env.FALLBACK_LLM_PROVIDER = "ollama";
    const otherErr = new Error("boom");
    const primary = makeProvider("primary", {
      chat: vi.fn().mockRejectedValue(otherErr),
      isRateLimitError: () => false,
    });
    const fallback = makeProvider("stub-fallback");

    await expect(chatWithFallback(primary, baseRequest, () => baseRequest, { userId: FIRST_ADMIN_ID, fallback })).rejects.toBe(otherErr);
    expect(fallback.chat).not.toHaveBeenCalled();
  });

  it("rethrows the original rate-limit error when no fallback is configured", async () => {
    delete process.env.FALLBACK_LLM_PROVIDER;
    const rateLimitErr = new Error("429");
    const primary = makeProvider("primary", {
      chat: vi.fn().mockRejectedValue(rateLimitErr),
      isRateLimitError: () => true,
    });

    await expect(chatWithFallback(primary, baseRequest, () => baseRequest, { userId: FIRST_ADMIN_ID })).rejects.toBe(rateLimitErr);
  });

  it("rethrows the original error when the primary has no isRateLimitError implementation at all", async () => {
    process.env.FALLBACK_LLM_PROVIDER = "ollama";
    const err = new Error("429-shaped but unclassified");
    const primary = makeProvider("primary", { chat: vi.fn().mockRejectedValue(err) });

    await expect(chatWithFallback(primary, baseRequest, () => baseRequest, { userId: FIRST_ADMIN_ID })).rejects.toBe(err);
  });

  it("surfaces the FALLBACK's own error, not the original rate-limit error, when the fallback's chat() call also fails -- one hop only", async () => {
    process.env.FALLBACK_LLM_PROVIDER = "ollama";
    const rateLimitErr = new Error("429");
    const primary = makeProvider("primary", {
      chat: vi.fn().mockRejectedValue(rateLimitErr),
      isRateLimitError: () => true,
    });
    const fallbackErr = new Error("fallback also failed");
    const fallback = makeProvider("stub-fallback", { chat: vi.fn().mockRejectedValue(fallbackErr) });

    await expect(chatWithFallback(primary, baseRequest, () => baseRequest, { userId: FIRST_ADMIN_ID, fallback })).rejects.toBe(fallbackErr);
  });

  it("never evaluates FALLBACK_LLM_PROVIDER when the primary succeeds, even if it's invalid (code review: was a default-parameter value, evaluated unconditionally on every call)", async () => {
    process.env.FALLBACK_LLM_PROVIDER = "totally-bogus-provider-name";
    const primary = makeProvider("primary", { chat: vi.fn().mockResolvedValue({ text: "ok", refused: false }) });

    await expect(chatWithFallback(primary, baseRequest, () => baseRequest, { userId: FIRST_ADMIN_ID })).resolves.toEqual({
      response: { text: "ok", refused: false },
      provider: primary,
      usedFallback: false,
    });
  });

  it("surfaces the FALLBACK_LLM_PROVIDER config error only once the primary actually rate-limits, not before", async () => {
    process.env.FALLBACK_LLM_PROVIDER = "totally-bogus-provider-name";
    const rateLimitErr = new Error("429");
    const primary = makeProvider("primary", {
      chat: vi.fn().mockRejectedValue(rateLimitErr),
      isRateLimitError: () => true,
    });

    await expect(chatWithFallback(primary, baseRequest, () => baseRequest, { userId: FIRST_ADMIN_ID })).rejects.toThrow(LlmConfigError);
  });

  it("calls onFallbackAttempt the instant a fallback attempt begins, before buildFallbackRequest runs, so the caller's attribution updates even if buildFallbackRequest itself throws", async () => {
    const rateLimitErr = new Error("429");
    const primary = makeProvider("primary", {
      chat: vi.fn().mockRejectedValue(rateLimitErr),
      isRateLimitError: () => true,
    });
    const fallback = makeProvider("stub-fallback");
    const buildFailure = new Error("fallback declines this turn");
    const buildFallbackRequest = vi.fn().mockImplementation(() => {
      throw buildFailure;
    });
    const onFallbackAttempt = vi.fn();

    await expect(
      chatWithFallback(primary, baseRequest, buildFallbackRequest, { userId: FIRST_ADMIN_ID, fallback, onFallbackAttempt })
    ).rejects.toBe(buildFailure);

    expect(onFallbackAttempt).toHaveBeenCalledWith(fallback);
    expect(fallback.chat).not.toHaveBeenCalled();
  });

  it("does not call onFallbackAttempt when the primary succeeds or when no fallback ends up being attempted", async () => {
    const onFallbackAttempt = vi.fn();
    const successfulPrimary = makeProvider("primary", { chat: vi.fn().mockResolvedValue({ text: "ok", refused: false }) });
    await chatWithFallback(successfulPrimary, baseRequest, () => baseRequest, { userId: FIRST_ADMIN_ID, onFallbackAttempt });
    expect(onFallbackAttempt).not.toHaveBeenCalled();

    const otherErr = new Error("boom");
    const failingPrimary = makeProvider("primary", {
      chat: vi.fn().mockRejectedValue(otherErr),
      isRateLimitError: () => false,
    });
    await expect(
      chatWithFallback(failingPrimary, baseRequest, () => baseRequest, { userId: FIRST_ADMIN_ID, onFallbackAttempt })
    ).rejects.toBe(otherErr);
    expect(onFallbackAttempt).not.toHaveBeenCalled();
  });
});
