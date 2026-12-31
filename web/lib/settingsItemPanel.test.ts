import { FIXED_SETTINGS_ITEMS } from "@crimsoncowlabs/el-dorado-settings-catalogue";
import { describe, expect, it } from "vitest";
import { channelTestValues, draftAfterSave, panelStatus, savesDraft, settingsItemSettings, settingsItemUpdate } from "./settingsItemPanel";
import type { SettingView } from "./settingsForm";

// Each Settings item's panel saves on its own (#85): which Settings an item's panel shows, what
// its Save sends, and the one status line under Save.

const plain = (name: string, value: string | null, extra: Partial<SettingView> = {}): SettingView =>
  ({ name, tier: "setup", source: "default", editable: true, secret: false, value, ...extra }) as SettingView;
const secret = (name: string, set = false, extra: Partial<SettingView> = {}): SettingView =>
  ({ name, tier: "setup", source: set ? "stored" : "default", editable: true, secret: true, set, last4: set ? "1234" : null, ...extra }) as SettingView;

const settings: SettingView[] = [
  plain("LLM_PROVIDER", "anthropic"),
  secret("ANTHROPIC_API_KEY", true),
  secret("GROQ_API_KEY"),
  plain("LLM_MODEL", "claude-x"),
  secret("FINNHUB_API_KEY"),
  plain("FALLBACK_LLM_PROVIDER", null, { tier: "advanced" }),
  plain("OLLAMA_MODEL", null, { tier: "advanced" }),
  plain("TRADING_ENABLED", "true", { tier: "advanced" }),
  plain("SHARED_AI", "false", { tier: "advanced" }),
  secret("BARGO_API_KEY", false, { tier: "advanced" }),
  secret("ELDORADO_LICENSE_KEY", true, { tier: "plugins" }),
  plain("SIGN_UP_MODE", "closed", { tier: "advanced" }),
];
const names = (list: SettingView[]) => list.map((s) => s.name);

describe("savesDraft", () => {
  it("is true for the items whose Settings save with PUT /api/settings, and no other", () => {
    for (const id of ["llm-provider", "llm-advanced", "trading-switch", "finnhub", "license-key", "shared-ai", "bargo"]) {
      expect(savesDraft(id), id).toBe(true);
    }
    for (const id of ["passkeys", "password", "sessions", "api-tokens", "users", "sign-up", "market-data-order", "brokers/tt", "plugins/tt"]) {
      expect(savesDraft(id), id).toBe(false);
    }
  });
});

describe("settingsItemSettings", () => {
  it("shows the LLM Provider, the chosen provider's key and the model, following the draft's provider", () => {
    expect(names(settingsItemSettings("llm-provider", settings, {}))).toEqual(["LLM_PROVIDER", "ANTHROPIC_API_KEY", "LLM_MODEL"]);
    expect(names(settingsItemSettings("llm-provider", settings, { LLM_PROVIDER: "groq" }))).toEqual([
      "LLM_PROVIDER",
      "GROQ_API_KEY",
      "LLM_MODEL",
    ]);
    expect(names(settingsItemSettings("llm-provider", settings, { LLM_PROVIDER: "none" }))).toEqual(["LLM_PROVIDER"]);
  });

  it("gives every other item only its own Settings, those the server reports", () => {
    expect(names(settingsItemSettings("llm-advanced", settings, {}))).toEqual(["FALLBACK_LLM_PROVIDER", "OLLAMA_MODEL"]);
    expect(names(settingsItemSettings("trading-switch", settings, {}))).toEqual(["TRADING_ENABLED"]);
    expect(names(settingsItemSettings("finnhub", settings, {}))).toEqual(["FINNHUB_API_KEY"]);
    expect(names(settingsItemSettings("shared-ai", settings, {}))).toEqual(["SHARED_AI"]);
    expect(names(settingsItemSettings("bargo", settings, {}))).toEqual(["BARGO_API_KEY"]);
    expect(names(settingsItemSettings("license-key", settings, {}))).toEqual(["ELDORADO_LICENSE_KEY"]);
    expect(settingsItemSettings("passkeys", settings, {})).toEqual([]);
  });

  it("keeps a Setting set by environment, to show it disabled", () => {
    const env = settings.map((s) => (s.name === "SHARED_AI" ? { ...s, source: "env" as const, editable: false } : s));
    expect(settingsItemSettings("shared-ai", env, {})[0]).toMatchObject({ name: "SHARED_AI", editable: false });
  });
});

describe("settingsItemUpdate", () => {
  it("sends only the item's own changes, never another item's edits", () => {
    const draft = { OLLAMA_MODEL: "llama3", FINNHUB_API_KEY: "fh-key", TRADING_ENABLED: "false", SIGN_UP_MODE: "open" };
    expect(settingsItemUpdate("llm-advanced", settings, draft)).toEqual({ OLLAMA_MODEL: "llama3" });
    expect(settingsItemUpdate("finnhub", settings, draft)).toEqual({ FINNHUB_API_KEY: "fh-key" });
    expect(settingsItemUpdate("trading-switch", settings, draft)).toEqual({ TRADING_ENABLED: "false" });
    expect(settingsItemUpdate("license-key", settings, { ...draft, ELDORADO_LICENSE_KEY: null })).toEqual({ ELDORADO_LICENSE_KEY: null });
    expect(settingsItemUpdate("passkeys", settings, draft)).toEqual({});
  });

  it("sends nothing while nothing differs from what's saved", () => {
    expect(settingsItemUpdate("trading-switch", settings, { TRADING_ENABLED: "true" })).toEqual({});
    expect(settingsItemUpdate("bargo", settings, { BARGO_API_KEY: "" })).toEqual({});
  });

  it("sends the LLM Provider's switch with the model it empties, not a hidden provider's key", () => {
    expect(settingsItemUpdate("llm-provider", settings, { LLM_PROVIDER: "groq", LLM_MODEL: "", ANTHROPIC_API_KEY: "sk-new" })).toEqual({
      LLM_PROVIDER: "groq",
      LLM_MODEL: null,
    });
  });

  it("never sends a Setting set by environment", () => {
    const env = settings.map((s) => (s.name === "BARGO_API_KEY" ? { ...s, source: "env" as const, editable: false } : s));
    expect(settingsItemUpdate("bargo", env, { BARGO_API_KEY: "new" })).toEqual({});
  });
});

describe("draftAfterSave", () => {
  it("drops the edits a save sent, and keeps one made while it was saving", () => {
    const sent = { OLLAMA_MODEL: "llama3", OLLAMA_VISION_MODEL: "llava" };
    const now = { OLLAMA_MODEL: "llama3", OLLAMA_VISION_MODEL: "llava:13b", GROQ_VISION_MODEL: "qwen" };
    expect(draftAfterSave(now, sent)).toEqual({ OLLAMA_VISION_MODEL: "llava:13b", GROQ_VISION_MODEL: "qwen" });
    expect(draftAfterSave(sent, sent)).toEqual({});
  });
});

describe("panelStatus", () => {
  const none = { saveError: null, saved: false, test: null };

  it("is the hint while there's nothing to report", () => {
    expect(panelStatus(none)).toEqual({ kind: "hint", text: "Changes apply to the next request." });
  });

  it("shows a failed save's error first", () => {
    expect(
      panelStatus({ saveError: new Error("bad value"), saved: true, test: { ok: false, reason: "bad-key", message: "Refused." } })
    ).toEqual({ kind: "error", text: "bad value" });
  });

  it("says Saved after a save, until the next edit resets it", () => {
    expect(panelStatus({ ...none, saved: true, test: { ok: false, reason: "bad-key", message: "Refused." } })).toEqual({
      kind: "saved",
      text: "Saved",
    });
  });

  it("then warns about a failed Test connection", () => {
    expect(panelStatus({ ...none, test: { ok: false, reason: "bad-key", message: "The key was refused." } })).toMatchObject({
      kind: "warning",
    });
  });

  it("reports a Test connection that worked", () => {
    expect(panelStatus({ ...none, test: { ok: true, model: "claude-x", message: "Connected to Anthropic." } })).toEqual({
      kind: "ok",
      text: "Connected to Anthropic.",
    });
  });
});

describe("channelTestValues (#165)", () => {
  const channels: SettingView[] = [
    plain("NTFY_TOPIC_URL", "https://ntfy.sh/saved", { tier: "advanced" }),
    secret("NTFY_ACCESS_TOKEN", true, { tier: "advanced" }),
    secret("TELEGRAM_BOT_TOKEN", true, { tier: "advanced" }),
    plain("TELEGRAM_CHAT_ID", "42", { tier: "advanced", source: "env", editable: false }),
  ];

  it("sends only the channel's edited Settings, so the rest are the saved ones", () => {
    expect(channelTestValues("ntfy", channels, {})).toEqual({});
    expect(channelTestValues("ntfy", channels, { NTFY_TOPIC_URL: " https://ntfy.sh/new ", TELEGRAM_CHAT_ID: "7" })).toEqual({
      NTFY_TOPIC_URL: "https://ntfy.sh/new",
    });
  });

  it("sends a cleared Setting as none, never an untouched secret or one set by environment", () => {
    expect(channelTestValues("ntfy", channels, { NTFY_TOPIC_URL: "", NTFY_ACCESS_TOKEN: null })).toEqual({
      NTFY_TOPIC_URL: null,
      NTFY_ACCESS_TOKEN: null,
    });
    expect(channelTestValues("telegram", channels, { TELEGRAM_BOT_TOKEN: "", TELEGRAM_CHAT_ID: "9" })).toEqual({});
  });

  it("puts a channel's test answer in the status line, over the hint", () => {
    expect(panelStatus({ saveError: null, saved: false, test: null, channelTest: { ok: true, message: "Sent." } })).toEqual({ kind: "ok", text: "Sent." });
    expect(panelStatus({ saveError: null, saved: false, test: null, channelTest: { ok: false, message: "No." } })).toEqual({ kind: "warning", text: "No." });
  });
});

// #219: a panel shows only Settings its item holds in the settings catalogue, so what the
// catalogue says an item holds (and which are secret) is what its panel saves.
describe("settingsItemSettings and the settings catalogue", () => {
  it("shows on each item's panel only Settings the catalogue puts in that item", () => {
    const every = FIXED_SETTINGS_ITEMS.flatMap((i) => i.settings.flatMap((s) => (s.kind === "core" ? [s] : [])));
    const all = every.map((s) => (s.secret ? secret(s.name, true) : plain(s.name, "x")));
    for (const item of FIXED_SETTINGS_ITEMS) {
      if (!savesDraft(item.id)) continue;
      const held = item.settings.flatMap((s) => (s.kind === "core" ? [s.name] : []));
      for (const provider of ["anthropic", "ollama-cloud", "ollama", "groq", "openai-codex", "none"]) {
        const shownNames = settingsItemSettings(item.id, all, { LLM_PROVIDER: provider }).map((s) => s.name);
        expect(shownNames.filter((n) => !held.includes(n)), `${item.id} with ${provider}`).toEqual([]);
      }
    }
  });
});
