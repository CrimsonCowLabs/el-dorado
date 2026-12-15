import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  clearStoredSetting,
  getMarker,
  getSetting,
  getTradeGrant,
  isMarkerName,
  listSettings,
  memorySettingsStore,
  moveUsersOwnSettings,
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
  setTradeGrant,
  usersGrantingTrade,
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
    const all = listSettings(1);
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
    expect(getMarker(1, "setup.completedAt")).toBeUndefined();
    const at = setMarker(1, "setup.completedAt", new Date("2026-01-02T03:04:05.000Z"));
    expect(at).toBe("2026-01-02T03:04:05.000Z");
    expect(getMarker(1, "setup.completedAt")).toBe("2026-01-02T03:04:05.000Z");
  });

  it("persist in the store, so they survive the process", () => {
    setMarker(1, "setup.completedAt");
    setSettingsStore(openSettingsStore(sqlite));
    expect(getMarker(1, "setup.completedAt")).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("are never Settings, so the UI can't list or edit them", () => {
    setMarker(1, "setup.completedAt");
    expect(listSettings(1).map((s) => s.name)).not.toContain("setup.completedAt");
    expect(Object.keys(SETTINGS)).not.toContain("setup.completedAt");
  });

  it("aren't read from env", () => {
    process.env["setup.completedAt"] = "2020-01-01T00:00:00.000Z";
    expect(getMarker(1, "setup.completedAt")).toBeUndefined();
  });

  it("know their own names", () => {
    expect(isMarkerName("setup.completedAt")).toBe(true);
    expect(isMarkerName("LLM_PROVIDER")).toBe(false);
    expect(isMarkerName("toString")).toBe(false);
  });

  it("can't be set without a store", () => {
    setSettingsStore(null);
    expect(getMarker(1, "setup.completedAt")).toBeUndefined();
    expect(() => setMarker(1, "setup.completedAt")).toThrow(/no Settings store/);
  });
});

// ADR-0021, #63: the Markers, the Trading Switch and the Trade Grants are each User's own.
describe("each User's own values", () => {
  it("keeps one User's Markers from another's", () => {
    setMarker(1, "tour.completedAt", new Date("2026-01-02T03:04:05.000Z"));
    expect(getMarker(2, "tour.completedAt")).toBeUndefined();
    setMarker(2, "tour.completedAt", new Date("2026-02-02T03:04:05.000Z"));
    expect(getMarker(1, "tour.completedAt")).toBe("2026-01-02T03:04:05.000Z");
  });

  it("keeps one User's Trading Switch from another's, but its env var is every User's", () => {
    setStoredSetting("TRADING_ENABLED", "false", 2);
    expect(getSetting("TRADING_ENABLED", 2)).toBe("false");
    expect(resolveSetting("TRADING_ENABLED", 1)).toMatchObject({ value: "true", source: "default" });
    expect(listSettings(2).find((s) => s.name === "TRADING_ENABLED")).toMatchObject({ value: "false", source: "stored" });
    process.env.TRADING_ENABLED = "false";
    expect(resolveSetting("TRADING_ENABLED", 1)).toMatchObject({ value: "false", source: "env" });
    clearStoredSetting("TRADING_ENABLED", 2);
    delete process.env.TRADING_ENABLED;
    expect(getSetting("TRADING_ENABLED", 2)).toBe("true");
  });

  it("can't read or write the Trading Switch without naming the User", () => {
    expect(() => getSetting("TRADING_ENABLED")).toThrow(/each User's own/);
    expect(() => setStoredSetting("TRADING_ENABLED", "false")).toThrow(/each User's own/);
  });

  it("keeps one User's Trade Grant from another's, and knows who has given one", () => {
    setTradeGrant(2, "trade-bot", true);
    setTradeGrant(3, "trade-bot", false);
    expect(getTradeGrant(2, "trade-bot")).toBe(true);
    expect(getTradeGrant(1, "trade-bot")).toBe(false);
    expect(usersGrantingTrade("trade-bot")).toEqual([2]);
    expect(usersGrantingTrade("other-bot")).toEqual([]);
  });

  it("are copied from the shared settings to the first Admin's on upgrade, and nothing else is", () => {
    const insert = sqlite.prepare("INSERT INTO settings (name, value) VALUES (?, ?)");
    insert.run("setup.completedAt", "2026-01-01T00:00:00.000Z");
    insert.run("tour.completedAt", "2026-01-02T00:00:00.000Z");
    insert.run("TRADING_ENABLED", "false");
    insert.run("plugin.trade-bot.tradeGrant", "true");
    insert.run("plugin.trade-bot.enabled", "true");
    insert.run("plugin.trade-bot.tradegrant", "lower-case: a Plugin's own Setting");
    insert.run("LLM_MODEL", "m");
    moveUsersOwnSettings(sqlite);
    moveUsersOwnSettings(sqlite);
    expect(getMarker(1, "setup.completedAt")).toBe("2026-01-01T00:00:00.000Z");
    expect(getMarker(1, "tour.completedAt")).toBe("2026-01-02T00:00:00.000Z");
    expect(getSetting("TRADING_ENABLED", 1)).toBe("false");
    expect(getTradeGrant(1, "trade-bot")).toBe(true);
    expect(getMarker(2, "setup.completedAt")).toBeUndefined();
    expect(getSetting("LLM_MODEL")).toBe("m");
    expect(
      (sqlite.prepare("SELECT name FROM user_settings ORDER BY name").all() as { name: string }[]).map((r) => r.name)
    ).toEqual(["TRADING_ENABLED", "plugin.trade-bot.tradeGrant", "setup.completedAt", "tour.completedAt"]);
  });

  it("are copied only once: one the first Admin clears later isn't brought back, and a rolled-back server still reads the old rows", () => {
    sqlite.prepare("INSERT INTO settings (name, value) VALUES ('TRADING_ENABLED', 'false')").run();
    moveUsersOwnSettings(sqlite);
    clearStoredSetting("TRADING_ENABLED", 1);
    moveUsersOwnSettings(sqlite);
    expect(getSetting("TRADING_ENABLED", 1)).toBe("true");
    // What a server from before #63 reads: the server-wide row, as it was.
    expect(sqlite.prepare("SELECT value FROM settings WHERE name = 'TRADING_ENABLED'").get()).toEqual({ value: "false" });
  });

  it("are the same in the in-memory store tests use", () => {
    setSettingsStore(memorySettingsStore());
    setTradeGrant(4, "trade-bot", true);
    setTradeGrant(12, "trade-bot", true);
    setTradeGrant(5, "other-bot", true);
    setMarker(4, "tour.completedAt");
    expect(usersGrantingTrade("trade-bot")).toEqual([4, 12]);
    expect(getMarker(5, "tour.completedAt")).toBeUndefined();
  });
});

// ADR-0010, "Plugins: compiled in, switched on or off at runtime" (eodgooch/OpenTerminal#176).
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

  // ADR-0015: a clean break to El Dorado names, with no fallback to the old ones.
  it("ignores the old OPENTERMINAL_PLUGIN_<ID>_ENABLED", () => {
    process.env.OPENTERMINAL_PLUGIN_MY_PLUGIN_ENABLED = "false";
    expect(resolvePluginEnabled("my-plugin", true)).toEqual({ enabled: true, source: "default" });
  });

  it("ignores an env value that isn't a yes or no", () => {
    process.env.ELDORADO_PLUGIN_EXAMPLE_ENABLED = "maybe";
    expect(resolvePluginEnabled("example", true)).toEqual({ enabled: true, source: "default" });
  });

  it("names a Plugin Setting's store key and env var the way Plugin Settings will (eodgooch/OpenTerminal#177)", () => {
    expect(pluginSettingName("my-plugin", "enabled")).toBe("plugin.my-plugin.enabled");
    expect(pluginSettingEnvVar("my-plugin", "apiRegion")).toBe("ELDORADO_PLUGIN_MY_PLUGIN_APIREGION");
  });

  it("can't be changed without a Settings store", () => {
    setSettingsStore(null);
    expect(() => setPluginEnabled("example", false)).toThrow(/no Settings store/);
    expect(resolvePluginEnabled("example", true)).toEqual({ enabled: true, source: "default" });
  });
});
