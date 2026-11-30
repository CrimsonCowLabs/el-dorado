import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { activeProvider, LlmConfigError, resolveChatModel } from "./index.js";
import { anthropicProvider } from "./anthropic.js";
import { ollamaProvider, ollamaSelfHostedProvider } from "./ollama.js";
import { groqProvider } from "./groq.js";
import type { ChatMessage, LlmProvider } from "./types.js";

describe("activeProvider", () => {
  const ORIGINAL_ENV = { ...process.env };

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it("defaults to anthropic when LLM_PROVIDER is unset", () => {
    delete process.env.LLM_PROVIDER;
    expect(activeProvider()).toBe(anthropicProvider);
  });

  it('resolves LLM_PROVIDER="ollama-cloud" to the hosted ollamaProvider', () => {
    process.env.LLM_PROVIDER = "ollama-cloud";
    expect(activeProvider()).toBe(ollamaProvider);
  });

  it('resolves LLM_PROVIDER="ollama" to the self-hosted ollamaSelfHostedProvider', () => {
    process.env.LLM_PROVIDER = "ollama";
    expect(activeProvider()).toBe(ollamaSelfHostedProvider);
  });

  it('resolves LLM_PROVIDER="groq" to the groqProvider', () => {
    process.env.LLM_PROVIDER = "groq";
    expect(activeProvider()).toBe(groqProvider);
  });

  it("throws LlmConfigError naming all four valid providers for an unrecognized key", () => {
    process.env.LLM_PROVIDER = "bogus";
    expect(() => activeProvider()).toThrow(LlmConfigError);
    expect(() => activeProvider()).toThrow(/"anthropic"/);
    expect(() => activeProvider()).toThrow(/"ollama-cloud"/);
    expect(() => activeProvider()).toThrow(/"ollama"/);
    expect(() => activeProvider()).toThrow(/"groq"/);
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
