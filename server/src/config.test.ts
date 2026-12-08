import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  clearStoredSetting,
  getMarker,
  getSetting,
  isMarkerName,
  listSettings,
  openSettingsStore,
  pluginSettingEnvVar,
  pluginSettingName,
  resolvePluginEnabled,
  setPluginEnabled,
  resolveSetting,
  SETTINGS_TABLE_SQL,
  setSettingsStore,
  SETTINGS,
  setMarker,
  setStoredSetting,
} from "./config.js";

// Each test gets a fresh in-memory terminal.db-shaped store, and starts with every
// Setting's env var unset, so precedence is decided only by what the test sets.
const ORIGINAL_ENV = { ...process.env };
let sqlite: Database.Database;

beforeEach(() => {
  for (const name of Object.keys(SETTINGS)) delete process.env[name];
  sqlite = new Database(":memory:");
  sqlite.exec(SETTINGS_TABLE_SQL);
  setSettingsStore(openSettingsStore(sqlite));
});

afterEach(() => {
  setSettingsStore(null);
  sqlite.close();
  process.env = { ...ORIGINAL_ENV };
});

describe("Setting resolution: env > stored > default", () => {
  it("uses the default, with source 'default', when nothing is set", () => {
    expect(resolveSetting("LLM_PROVIDER")).toEqual({ name: "LLM_PROVIDER", value: "anthropic", source: "default" });
  });

  it("has no value, with source 'default', when nothing is set and there is no default", () => {
    expect(resolveSetting("LLM_MODEL")).toEqual({ name: "LLM_MODEL", value: undefined, source: "default" });
    expect(getSetting("LLM_MODEL")).toBeUndefined();
  });

  it("a stored value wins over the default", () => {
    setStoredSetting("LLM_PROVIDER", "groq");
    expect(resolveSetting("LLM_PROVIDER")).toEqual({ name: "LLM_PROVIDER", value: "groq", source: "stored" });
    expect(getSetting("LLM_PROVIDER")).toBe("groq");
  });

  it("an env value wins over a stored one", () => {
    setStoredSetting("LLM_MODEL", "stored-model");
    process.env.LLM_MODEL = "env-model";
    expect(resolveSetting("LLM_MODEL")).toEqual({ name: "LLM_MODEL", value: "env-model", source: "env" });
  });

  it("an empty env var counts as unset", () => {
    process.env.LLM_PROVIDER = "";
    expect(resolveSetting("LLM_PROVIDER").source).toBe("default");
    setStoredSetting("LLM_PROVIDER", "ollama");
    expect(resolveSetting("LLM_PROVIDER")).toEqual({ name: "LLM_PROVIDER", value: "ollama", source: "stored" });
  });

  it("is read on every call, so a value stored later applies at once", () => {
    expect(getSetting("GROQ_API_KEY")).toBeUndefined();
    setStoredSetting("GROQ_API_KEY", "gsk_1");
    expect(getSetting("GROQ_API_KEY")).toBe("gsk_1");
    setStoredSetting("GROQ_API_KEY", "gsk_2");
    expect(getSetting("GROQ_API_KEY")).toBe("gsk_2");
  });

  it("clearing a stored value falls back to the default", () => {
    setStoredSetting("LLM_PROVIDER", "groq");
    clearStoredSetting("LLM_PROVIDER");
    expect(resolveSetting("LLM_PROVIDER").source).toBe("default");
  });

  it("storing an empty value clears it", () => {
    setStoredSetting("FINNHUB_API_KEY", "abc");
    setStoredSetting("FINNHUB_API_KEY", "");
    expect(resolveSetting("FINNHUB_API_KEY")).toEqual({ name: "FINNHUB_API_KEY", value: undefined, source: "default" });
  });

  it("stored values persist in the store, not in the process", () => {
    setStoredSetting("LLM_MODEL", "m1");
    setSettingsStore(openSettingsStore(sqlite));
    expect(resolveSetting("LLM_MODEL")).toEqual({ name: "LLM_MODEL", value: "m1", source: "stored" });
  });
});

describe("without a Settings store (env only)", () => {
  beforeEach(() => setSettingsStore(null));

  it("resolves env, then default", () => {
    expect(resolveSetting("LLM_PROVIDER").value).toBe("anthropic");
    process.env.LLM_PROVIDER = "groq";
    expect(resolveSetting("LLM_PROVIDER")).toEqual({ name: "LLM_PROVIDER", value: "groq", source: "env" });
  });

  it("refuses to store a value", () => {
    expect(() => setStoredSetting("LLM_MODEL", "x")).toThrow(/no Settings store/);
  });
});

describe("listSettings", () => {
  it("resolves every UI-editable Setting with its source, and marks secrets", () => {
    process.env.GROQ_API_KEY = "gsk";
    setStoredSetting("LLM_MODEL", "m");
    const all = listSettings();
    const byName = Object.fromEntries(all.map((s) => [s.name, s]));
    expect(byName.GROQ_API_KEY).toMatchObject({ value: "gsk", source: "env", secret: true });
    expect(byName.LLM_MODEL).toMatchObject({ value: "m", source: "stored", secret: false });
    expect(byName.LLM_PROVIDER).toMatchObject({ value: "anthropic", source: "default" });
    expect(all.map((s) => s.name)).toEqual(
      expect.arrayContaining([
        "ELDORADO_LICENSE_KEY",
        "ANTHROPIC_BASE_URL",
        "OLLAMA_VISION_MODEL",
        "FALLBACK_LLM_PROVIDER",
      ])
    );
  });
});

describe("Markers", () => {
  it("are absent until set, then hold when they were set", () => {
    expect(getMarker("setup.completedAt")).toBeUndefined();
    const at = setMarker("setup.completedAt", new Date("2026-01-02T03:04:05.000Z"));
    expect(at).toBe("2026-01-02T03:04:05.000Z");
    expect(getMarker("setup.completedAt")).toBe("2026-01-02T03:04:05.000Z");
  });

  it("persist in the store, so they survive the process", () => {
    setMarker("setup.completedAt");
    setSettingsStore(openSettingsStore(sqlite));
    expect(getMarker("setup.completedAt")).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("are never Settings, so the UI can't list or edit them", () => {
    setMarker("setup.completedAt");
    expect(listSettings().map((s) => s.name)).not.toContain("setup.completedAt");
    expect(Object.keys(SETTINGS)).not.toContain("setup.completedAt");
  });

  it("aren't read from env", () => {
    process.env["setup.completedAt"] = "2020-01-01T00:00:00.000Z";
    expect(getMarker("setup.completedAt")).toBeUndefined();
  });

  it("know their own names", () => {
    expect(isMarkerName("setup.completedAt")).toBe(true);
    expect(isMarkerName("LLM_PROVIDER")).toBe(false);
    expect(isMarkerName("toString")).toBe(false);
  });

  it("can't be set without a store", () => {
    setSettingsStore(null);
    expect(getMarker("setup.completedAt")).toBeUndefined();
    expect(() => setMarker("setup.completedAt")).toThrow(/no Settings store/);
  });
});

// ADR-0010, "Plugins: compiled in, switched on or off at runtime" (#176).
describe("plugin enabled Setting (plugin.<id>.enabled)", () => {
  it("follows the plugins config default when nothing is stored", () => {
    expect(resolvePluginEnabled("example", true)).toEqual({ enabled: true, source: "default" });
    expect(resolvePluginEnabled("example", false)).toEqual({ enabled: false, source: "default" });
  });

  it("a stored value overrides the config default, either way", () => {
    setPluginEnabled("example", false);
    expect(resolvePluginEnabled("example", true)).toEqual({ enabled: false, source: "stored" });
    setPluginEnabled("example", true);
    expect(resolvePluginEnabled("example", false)).toEqual({ enabled: true, source: "stored" });
  });

  it("is stored under plugin.<id>.enabled, beside the core Settings", () => {
    setPluginEnabled("example", false);
    expect(sqlite.prepare("SELECT value FROM settings WHERE name = ?").get("plugin.example.enabled")).toEqual({ value: "false" });
  });

  it("is per plugin", () => {
    setPluginEnabled("one", false);
    expect(resolvePluginEnabled("two", true)).toEqual({ enabled: true, source: "default" });
  });

  it("ELDORADO_PLUGIN_<ID>_ENABLED wins over a stored value, like any Setting's env var", () => {
    setPluginEnabled("my-plugin", true);
    process.env.ELDORADO_PLUGIN_MY_PLUGIN_ENABLED = "false";
    expect(resolvePluginEnabled("my-plugin", true)).toEqual({ enabled: false, source: "env" });
    process.env.ELDORADO_PLUGIN_MY_PLUGIN_ENABLED = "1";
    expect(resolvePluginEnabled("my-plugin", false)).toEqual({ enabled: true, source: "env" });
  });

  it("ignores the old OPENTERMINAL_PLUGIN_<ID>_ENABLED name (ADR-0015, no fallback)", () => {
    process.env.OPENTERMINAL_PLUGIN_MY_PLUGIN_ENABLED = "false";
    try {
      expect(resolvePluginEnabled("my-plugin", true)).toEqual({ enabled: true, source: "default" });
    } finally {
      delete process.env.OPENTERMINAL_PLUGIN_MY_PLUGIN_ENABLED;
    }
  });

  it("ignores an env value that isn't a yes or no", () => {
    process.env.ELDORADO_PLUGIN_EXAMPLE_ENABLED = "maybe";
    expect(resolvePluginEnabled("example", true)).toEqual({ enabled: true, source: "default" });
  });

  it("names a Plugin Setting's store key and env var the way Plugin Settings will (#177)", () => {
    expect(pluginSettingName("my-plugin", "enabled")).toBe("plugin.my-plugin.enabled");
    expect(pluginSettingEnvVar("my-plugin", "apiRegion")).toBe("ELDORADO_PLUGIN_MY_PLUGIN_APIREGION");
  });

  it("can't be changed without a Settings store", () => {
    setSettingsStore(null);
    expect(() => setPluginEnabled("example", false)).toThrow(/no Settings store/);
    expect(resolvePluginEnabled("example", true)).toEqual({ enabled: true, source: "default" });
  });
});
