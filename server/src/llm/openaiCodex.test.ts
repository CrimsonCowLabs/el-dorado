import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openSettingsStore, SETTINGS_TABLE_SQL, setSettingsStore, setStoredSetting } from "../config.js";
import { activeProvider, fallbackProvider, FALLBACK_LLM_PROVIDER_CHOICES, isAiAvailable, LLM_PROVIDER_CHOICES } from "./index.js";
import { markProviderSignInExpired, saveProviderSignIn } from "./providerSignIn.js";

// The openai-codex LLM Provider (ADR-0014, #237): chosen like any other, with a Provider
// Sign-in for its credentials.

let sqlite: Database.Database;
const ORIGINAL_ENV = { ...process.env };

beforeEach(() => {
  delete process.env.LLM_PROVIDER;
  delete process.env.FALLBACK_LLM_PROVIDER;
  sqlite = new Database(":memory:");
  sqlite.exec(SETTINGS_TABLE_SQL);
  setSettingsStore(openSettingsStore(sqlite));
  setStoredSetting("LLM_PROVIDER", "openai-codex");
});

afterEach(() => {
  setSettingsStore(null);
  sqlite.close();
  process.env = { ...ORIGINAL_ENV };
});

const signIn = () =>
  saveProviderSignIn("openai-codex", { accessToken: "a", refreshToken: "r", idToken: "h.e30.s", accountId: "acct" });

describe("openai-codex LLM Provider", () => {
  it("is an LLM_PROVIDER choice", () => {
    expect(LLM_PROVIDER_CHOICES).toContain("openai-codex");
    expect(activeProvider().name).toBe("openai-codex");
  });

  it("isn't a Fallback Provider choice until it can chat (#238, #241)", () => {
    expect(FALLBACK_LLM_PROVIDER_CHOICES).not.toContain("openai-codex");
    process.env.FALLBACK_LLM_PROVIDER = "openai-codex";
    expect(() => fallbackProvider()).toThrow(/Unrecognized FALLBACK_LLM_PROVIDER/);
  });

  it("has credentials only while signed in and not expired", () => {
    expect(isAiAvailable()).toBe(false);
    expect(activeProvider().missingCredentialHint()).toMatch(/sign in with ChatGPT/);
    signIn();
    expect(isAiAvailable()).toBe(true);
    markProviderSignInExpired("openai-codex");
    expect(isAiAvailable()).toBe(false);
    expect(activeProvider().missingCredentialHint()).toMatch(/expired/);
  });
});
