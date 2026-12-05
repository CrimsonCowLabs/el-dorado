import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  clearStoredSetting,
  getSetting,
  listSettings,
  openSettingsStore,
  resolveSetting,
  SETTINGS_TABLE_SQL,
  setSettingsStore,
  setStoredSetting,
} from "./config.js";

// Each test gets a fresh in-memory terminal.db-shaped store, and starts with the
// env vars it touches unset, so precedence is decided only by what the test sets.
const TOUCHED = ["LLM_PROVIDER", "LLM_MODEL", "GROQ_API_KEY", "FINNHUB_API_KEY"] as const;
let saved: Record<string, string | undefined>;
let sqlite: Database.Database;

beforeEach(() => {
  saved = Object.fromEntries(TOUCHED.map((n) => [n, process.env[n]]));
  for (const n of TOUCHED) delete process.env[n];
  sqlite = new Database(":memory:");
  sqlite.exec(SETTINGS_TABLE_SQL);
  setSettingsStore(openSettingsStore(sqlite));
});

afterEach(() => {
  setSettingsStore(null);
  sqlite.close();
  for (const n of TOUCHED) {
    if (saved[n] === undefined) delete process.env[n];
    else process.env[n] = saved[n];
  }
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
        "OPENTERMINAL_LICENSE_KEY",
        "ANTHROPIC_BASE_URL",
        "OLLAMA_VISION_MODEL",
        "FALLBACK_LLM_PROVIDER",
      ])
    );
  });
});
