import { describe, expect, it } from "vitest";
import { buildConnectionTestRequest, canTestConnection, connectionSaveWarning } from "./connectionTest";
import type { SettingView } from "./settingsForm";

const plain = (name: string, value: string | null, source: SettingView["source"] = "stored"): SettingView => ({
  name,
  tier: "setup",
  source,
  editable: source !== "env",
  secret: false,
  value,
});
const secret = (name: string, source: SettingView["source"] = "stored"): SettingView => ({
  name,
  tier: "setup",
  source,
  editable: source !== "env",
  secret: true,
  set: source !== "default",
  last4: source === "default" ? null : "WXYZ",
});

const settings: SettingView[] = [
  plain("LLM_PROVIDER", "anthropic"),
  plain("LLM_MODEL", "claude-x"),
  secret("ANTHROPIC_API_KEY"),
  secret("OLLAMA_API_KEY", "default"),
  plain("OLLAMA_BASE_URL", "http://saved:11434"),
  secret("GROQ_API_KEY", "default"),
  secret("FINNHUB_API_KEY"),
];

describe("buildConnectionTestRequest", () => {
  it("sends only the chosen provider when nothing is edited, so the server tests what's saved", () => {
    expect(buildConnectionTestRequest(settings, {})).toEqual({ LLM_PROVIDER: "anthropic" });
  });

  it("sends a typed key and model for the chosen provider, trimmed", () => {
    expect(
      buildConnectionTestRequest(settings, { LLM_PROVIDER: "groq", GROQ_API_KEY: " gsk_new ", LLM_MODEL: "llama" })
    ).toEqual({ LLM_PROVIDER: "groq", GROQ_API_KEY: "gsk_new", LLM_MODEL: "llama" });
  });

  it("leaves out a secret left blank, so the saved one is used and never has to reach the browser", () => {
    expect(buildConnectionTestRequest(settings, { ANTHROPIC_API_KEY: "" })).toEqual({ LLM_PROVIDER: "anthropic" });
  });

  it("sends null for a secret the draft clears", () => {
    expect(buildConnectionTestRequest(settings, { ANTHROPIC_API_KEY: null })).toEqual({
      LLM_PROVIDER: "anthropic",
      ANTHROPIC_API_KEY: null,
    });
  });

  it("sends an emptied model or base URL as empty, meaning none", () => {
    expect(buildConnectionTestRequest(settings, { LLM_PROVIDER: "ollama", OLLAMA_BASE_URL: "", LLM_MODEL: "" })).toEqual({
      LLM_PROVIDER: "ollama",
      OLLAMA_BASE_URL: "",
      LLM_MODEL: "",
    });
  });

  it("ignores edits to fields the chosen provider doesn't use", () => {
    expect(buildConnectionTestRequest(settings, { GROQ_API_KEY: "gsk", FINNHUB_API_KEY: "f" })).toEqual({
      LLM_PROVIDER: "anthropic",
    });
  });

  it("sends the Advanced Settings the chosen provider's test reads: Anthropic's base URL, Ollama's model", () => {
    const withAdvanced: SettingView[] = [
      ...settings,
      { ...plain("ANTHROPIC_BASE_URL", null), tier: "advanced" },
      { ...plain("OLLAMA_MODEL", "saved-ollama-model"), tier: "advanced" },
    ];
    const draft = { ANTHROPIC_BASE_URL: " https://proxy.example.test ", OLLAMA_MODEL: "" };
    expect(buildConnectionTestRequest(withAdvanced, draft)).toEqual({
      LLM_PROVIDER: "anthropic",
      ANTHROPIC_BASE_URL: "https://proxy.example.test",
    });
    for (const provider of ["ollama", "ollama-cloud"]) {
      expect(buildConnectionTestRequest(withAdvanced, { ...draft, LLM_PROVIDER: provider })).toEqual({
        LLM_PROVIDER: provider,
        OLLAMA_MODEL: "",
      });
    }
  });

  it("leaves out a field set by environment, which the server reads itself", () => {
    const envModel = settings.map((s) => (s.name === "LLM_MODEL" ? plain("LLM_MODEL", "env-model", "env") : s));
    expect(buildConnectionTestRequest(envModel, { LLM_MODEL: "typed" })).toEqual({ LLM_PROVIDER: "anthropic" });
  });
});

describe("canTestConnection", () => {
  it("is true for each LLM Provider and false for none or an unknown one", () => {
    for (const p of ["anthropic", "ollama-cloud", "ollama", "groq", "openai-codex"]) expect(canTestConnection(p), p).toBe(true);
    expect(canTestConnection("none")).toBe(false);
    expect(canTestConnection("openai")).toBe(false);
  });
});

describe("connectionSaveWarning", () => {
  it("warns, without blocking, only after a failed test", () => {
    expect(connectionSaveWarning(null)).toBeNull();
    expect(connectionSaveWarning({ ok: true, model: "m", message: "Connected" })).toBeNull();
    expect(connectionSaveWarning({ ok: false, reason: "bad-key", message: "rejected" })).toMatch(/can still save/i);
  });
});
