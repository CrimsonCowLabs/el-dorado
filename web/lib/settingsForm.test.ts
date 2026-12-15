import { describe, expect, it } from "vitest";
import {
  advancedSettings,
  aiAdvancedSettings,
  brokersSettings,
  buildSettingsUpdate,
  LICENSE_KEY_SETTING,
  licenseKeySetting,
  describeSetting,
  editDraft,
  settingsFieldsFor,
  type SettingView,
} from "./settingsForm";

const plain = (name: string, value: string | null, source: SettingView["source"] = "stored"): SettingView => ({
  name,
  tier: "setup",
  source,
  editable: source !== "env",
  secret: false,
  value,
});
const advanced = (name: string, value: string | null, source: SettingView["source"] = "stored"): SettingView => ({
  ...plain(name, value, source),
  tier: "advanced",
});
const secret = (name: string, last4: string | null, source: SettingView["source"] = "stored"): SettingView => ({
  name,
  tier: "setup",
  source,
  editable: source !== "env",
  secret: true,
  set: source !== "default",
  last4,
});

describe("settingsFieldsFor", () => {
  it("shows each LLM Provider's own key or base URL, then the model, then the Finnhub key", () => {
    expect(settingsFieldsFor("anthropic")).toEqual(["LLM_PROVIDER", "ANTHROPIC_API_KEY", "LLM_MODEL", "FINNHUB_API_KEY"]);
    expect(settingsFieldsFor("ollama-cloud")).toEqual(["LLM_PROVIDER", "OLLAMA_API_KEY", "LLM_MODEL", "FINNHUB_API_KEY"]);
    expect(settingsFieldsFor("ollama")).toEqual(["LLM_PROVIDER", "OLLAMA_BASE_URL", "LLM_MODEL", "FINNHUB_API_KEY"]);
    expect(settingsFieldsFor("groq")).toEqual(["LLM_PROVIDER", "GROQ_API_KEY", "LLM_MODEL", "FINNHUB_API_KEY"]);
  });

  it("shows no AI fields when no LLM Provider is chosen", () => {
    expect(settingsFieldsFor("none")).toEqual(["LLM_PROVIDER", "FINNHUB_API_KEY"]);
  });
});

describe("buildSettingsUpdate", () => {
  const settings = [
    plain("LLM_PROVIDER", "anthropic", "default"),
    plain("LLM_MODEL", "old-model"),
    secret("GROQ_API_KEY", null, "default"),
    secret("FINNHUB_API_KEY", "9876"),
    secret("ANTHROPIC_API_KEY", "a1B2", "env"),
  ];

  it("sends only what changed", () => {
    expect(buildSettingsUpdate(settings, { LLM_PROVIDER: "anthropic", LLM_MODEL: "old-model" })).toEqual({});
    expect(
      buildSettingsUpdate(settings, { LLM_PROVIDER: "groq", GROQ_API_KEY: "gsk_new", LLM_MODEL: " new-model " })
    ).toEqual({ LLM_PROVIDER: "groq", GROQ_API_KEY: "gsk_new", LLM_MODEL: "new-model" });
  });

  it("clears a plain value emptied by the user", () => {
    expect(buildSettingsUpdate(settings, { LLM_MODEL: "" })).toEqual({ LLM_MODEL: null });
  });

  it("leaves a secret alone when its field is left blank, and clears it only on request", () => {
    expect(buildSettingsUpdate(settings, { FINNHUB_API_KEY: "" })).toEqual({});
    expect(buildSettingsUpdate(settings, { FINNHUB_API_KEY: null })).toEqual({ FINNHUB_API_KEY: null });
  });

  it("doesn't save edits to a field the chosen provider hides", () => {
    expect(buildSettingsUpdate(settings, { LLM_PROVIDER: "groq", GROQ_API_KEY: "gsk_new" })).toHaveProperty("GROQ_API_KEY");
    expect(buildSettingsUpdate(settings, { LLM_PROVIDER: "anthropic", GROQ_API_KEY: "gsk_new" })).toEqual({});
  });

  it("never sends a Setting set by environment", () => {
    expect(buildSettingsUpdate(settings, { ANTHROPIC_API_KEY: "sk-other" })).toEqual({});
  });

  it("saves Advanced Settings whichever provider is chosen, and clears one set back to empty", () => {
    const withAdvanced = [
      ...settings,
      advanced("FALLBACK_LLM_PROVIDER", "ollama"),
      advanced("OLLAMA_VISION_MODEL", null, "default"),
      advanced("GROQ_VISION_MODEL", "env-vision", "env"),
    ];
    expect(
      buildSettingsUpdate(withAdvanced, {
        LLM_PROVIDER: "anthropic",
        FALLBACK_LLM_PROVIDER: "",
        OLLAMA_VISION_MODEL: " llama3.2-vision ",
        GROQ_VISION_MODEL: "other",
      })
    ).toEqual({ FALLBACK_LLM_PROVIDER: null, OLLAMA_VISION_MODEL: "llama3.2-vision" });
    expect(buildSettingsUpdate(withAdvanced, { LLM_PROVIDER: "none", FALLBACK_LLM_PROVIDER: "groq" })).toEqual({
      LLM_PROVIDER: "none",
      FALLBACK_LLM_PROVIDER: "groq",
    });
  });
});

describe("the License Key (eodgooch/OpenTerminal#179)", () => {
  const licenseKey = (source: SettingView["source"], last4: string | null = "K9pQ"): SettingView => ({
    ...secret(LICENSE_KEY_SETTING, last4, source),
    tier: "plugins",
  });
  const settings = [plain("LLM_PROVIDER", "anthropic", "default"), secret("ANTHROPIC_API_KEY", null, "default")];

  it("is saved, replaced or cleared whichever LLM Provider is chosen", () => {
    const unset = [...settings, licenseKey("default", null)];
    expect(buildSettingsUpdate(unset, { [LICENSE_KEY_SETTING]: " ot_live_key " })).toEqual({ [LICENSE_KEY_SETTING]: "ot_live_key" });
    expect(buildSettingsUpdate(unset, { LLM_PROVIDER: "none", [LICENSE_KEY_SETTING]: "ot_live_key" })).toEqual({
      LLM_PROVIDER: "none",
      [LICENSE_KEY_SETTING]: "ot_live_key",
    });
    const stored = [...settings, licenseKey("stored")];
    expect(buildSettingsUpdate(stored, { [LICENSE_KEY_SETTING]: "" })).toEqual({});
    expect(buildSettingsUpdate(stored, { [LICENSE_KEY_SETTING]: null })).toEqual({ [LICENSE_KEY_SETTING]: null });
  });

  it("is never sent when set by environment", () => {
    expect(buildSettingsUpdate([...settings, licenseKey("env")], { [LICENSE_KEY_SETTING]: "other" })).toEqual({});
  });

  it("is found among the Settings, and is neither a setup nor an Advanced field", () => {
    const all = [...settings, licenseKey("stored")];
    expect(licenseKeySetting(all)).toMatchObject({ name: LICENSE_KEY_SETTING, last4: "K9pQ" });
    expect(licenseKeySetting(settings)).toBeUndefined();
    expect(advancedSettings(all).map((s) => s.name)).not.toContain(LICENSE_KEY_SETTING);
    for (const provider of ["anthropic", "ollama-cloud", "ollama", "groq", "none"]) {
      expect(settingsFieldsFor(provider)).not.toContain(LICENSE_KEY_SETTING);
    }
  });
});

describe("advancedSettings", () => {
  it("lists the advanced-tier Settings in the section's order, and nothing from the setup tier", () => {
    const settings: SettingView[] = [
      plain("LLM_PROVIDER", "anthropic"),
      advanced("ANTHROPIC_BASE_URL", null),
      advanced("GROQ_VISION_MODEL", null),
      advanced("OLLAMA_VISION_MODEL", null),
      advanced("OLLAMA_MODEL", null),
      { ...secret("BARGO_API_KEY", null, "default"), tier: "advanced" },
      advanced("FALLBACK_LLM_PROVIDER", null),
      advanced("SHARED_AI", "false"),
    ];
    expect(advancedSettings(settings).map((s) => s.name)).toEqual(["SHARED_AI", "BARGO_API_KEY"]);
  });

  it("leaves the User's own LLM Provider's to Settings › AI, in its order (#69)", () => {
    const settings: SettingView[] = [
      advanced("ANTHROPIC_BASE_URL", null),
      advanced("SHARED_AI", "false"),
      advanced("GROQ_VISION_MODEL", null),
      advanced("OLLAMA_VISION_MODEL", null),
      advanced("OLLAMA_MODEL", null),
      advanced("FALLBACK_LLM_PROVIDER", null),
    ];
    expect(aiAdvancedSettings(settings).map((s) => s.name)).toEqual([
      "FALLBACK_LLM_PROVIDER",
      "OLLAMA_MODEL",
      "OLLAMA_VISION_MODEL",
      "GROQ_VISION_MODEL",
      "ANTHROPIC_BASE_URL",
    ]);
    expect(advancedSettings(settings).map((s) => s.name)).toEqual(["SHARED_AI"]);
  });

  it("saves an edit to one of Settings › AI's advanced Settings (#69)", () => {
    const settings: SettingView[] = [plain("LLM_PROVIDER", "anthropic"), advanced("ANTHROPIC_BASE_URL", null)];
    expect(buildSettingsUpdate(settings, { ANTHROPIC_BASE_URL: "https://gw.example" })).toEqual({
      ANTHROPIC_BASE_URL: "https://gw.example",
    });
  });

  it("leaves out the Trading Switch, which is the User's own and in Settings › Brokers (#64)", () => {
    const settings: SettingView[] = [advanced("BARGO_API_KEY", null), advanced("TRADING_ENABLED", "true")];
    expect(advancedSettings(settings).map((s) => s.name)).toEqual(["BARGO_API_KEY"]);
    expect(brokersSettings(settings).map((s) => s.name)).toEqual(["TRADING_ENABLED"]);
  });

  it("leaves out Sign-up mode, which Settings › Users shows (#67)", () => {
    const settings: SettingView[] = [advanced("BARGO_API_KEY", null), advanced("SIGN_UP_MODE", "closed")];
    expect(advancedSettings(settings).map((s) => s.name)).toEqual(["BARGO_API_KEY"]);
  });
});

describe("brokersSettings (#64)", () => {
  it("is empty when the server reports no Trading Switch", () => {
    expect(brokersSettings([plain("LLM_PROVIDER", "anthropic")])).toEqual([]);
  });

  it("has its Trading Switch saved whichever provider is chosen", () => {
    const settings = [plain("LLM_PROVIDER", "none"), advanced("TRADING_ENABLED", "true")];
    expect(buildSettingsUpdate(settings, { TRADING_ENABLED: "false" })).toEqual({ TRADING_ENABLED: "false" });
  });
});

describe("editDraft", () => {
  const settings = [plain("LLM_PROVIDER", "anthropic"), plain("LLM_MODEL", "claude-model")];

  it("empties the model when the provider changes, so the new provider isn't sent the old one's model", () => {
    const draft = editDraft(settings, {}, "LLM_PROVIDER", "groq");
    expect(draft).toEqual({ LLM_PROVIDER: "groq", LLM_MODEL: "" });
    expect(buildSettingsUpdate(settings, draft)).toEqual({ LLM_PROVIDER: "groq", LLM_MODEL: null });
  });

  it("keeps a model the user typed, and the saved one when switching back", () => {
    expect(editDraft(settings, { LLM_MODEL: "typed" }, "LLM_PROVIDER", "groq")).toEqual({ LLM_PROVIDER: "groq", LLM_MODEL: "typed" });
    const back = editDraft(settings, editDraft(settings, {}, "LLM_PROVIDER", "groq"), "LLM_PROVIDER", "anthropic");
    expect(buildSettingsUpdate(settings, back)).toEqual({});
  });

  it("leaves a model set by environment alone", () => {
    const envModel = [plain("LLM_PROVIDER", "anthropic"), plain("LLM_MODEL", "env-model", "env")];
    expect(editDraft(envModel, {}, "LLM_PROVIDER", "groq")).toEqual({ LLM_PROVIDER: "groq" });
  });
});

describe("describeSetting", () => {
  it("says a Setting is set by environment, with a secret's last 4 characters", () => {
    expect(describeSetting(secret("ANTHROPIC_API_KEY", "a1B2", "env"))).toBe("set by environment · ••••a1B2");
    expect(describeSetting(plain("LLM_PROVIDER", "groq", "env"))).toBe("set by environment");
  });

  it("describes a stored or missing secret without its value", () => {
    expect(describeSetting(secret("FINNHUB_API_KEY", "9876"))).toBe("saved · ••••9876");
    expect(describeSetting(secret("FINNHUB_API_KEY", null))).toBe("saved");
    expect(describeSetting(secret("GROQ_API_KEY", null, "default"))).toBe("not set");
  });
});
