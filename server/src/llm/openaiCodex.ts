// The `openai-codex` LLM Provider (ADR-0014): "OpenAI Codex (sign in with ChatGPT)". Its
// credentials are a Provider Sign-in (providerSignIn.ts), made by the device-code sign-in in
// openaiCodexAuth.ts, not an API key Setting.
//
// So far (#237) it can be chosen and signed in to. Chat on the Codex backend is #238: until
// then chat() fails with a message that says so.
import { hasUsableProviderSignIn, readProviderSignIn } from "./providerSignIn.js";
import { LlmConfigError, type LlmChatResponse, type LlmProvider } from "./types.js";

export const openaiCodexProvider: LlmProvider = {
  name: "openai-codex",

  hasCredentials(): boolean {
    return hasUsableProviderSignIn("openai-codex");
  },

  missingCredentialHint(): string {
    return readProviderSignIn("openai-codex")?.expired
      ? "the ChatGPT sign-in for OpenAI Codex has expired. Sign in again in Settings."
      : "sign in with ChatGPT for OpenAI Codex in Settings.";
  },

  async chat(): Promise<LlmChatResponse> {
    throw new LlmConfigError("chat with OpenAI Codex isn't available in this version yet. Choose another LLM Provider.");
  },

  isAuthError(): boolean {
    return false;
  },
};
