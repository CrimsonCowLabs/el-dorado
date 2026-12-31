// The Settings form logic (ADR-0010, eodgooch/OpenTerminal#171), kept free of React so the Settings page (#51)
// and the Setup Wizard (eodgooch/OpenTerminal#174), share one definition of which fields show and what a save
// sends. Mirrors the server's GET/PUT /api/settings (server/src/routes/settings.ts).

import { APP_LABELS } from "@crimsoncowlabs/el-dorado-settings-catalogue/help";

export type SettingSource = "env" | "stored" | "default";

interface SettingViewBase {
  name: string;
  tier: "setup" | "advanced" | "plugins";
  source: SettingSource;
  /** False when the source is env: shown as "set by environment" and not editable. */
  editable: boolean;
}

/** One Setting as the server reports it. A secret never carries its value. */
export type SettingView =
  | (SettingViewBase & { secret: false; value: string | null })
  | (SettingViewBase & { secret: true; set: boolean; last4: string | null });

export type SettingsResponse = { settings: SettingView[] };

/** The react-query key GET /api/settings is cached under, shared by the Settings page and
 * the Setup Wizard so a value saved in one shows in the other. */
export const SETTINGS_QUERY_KEY = ["settings"];

/** Unsaved edits by Setting name. For a secret, a string replaces it ("" leaves it alone)
 * and null clears it; for a plain Setting, the string is the new value ("" clears it). */
export type SettingsDraft = Record<string, string | null | undefined>;

/** What PUT /api/settings takes: a value to store, or null to clear the stored one. */
export type SettingsUpdate = Record<string, string | null>;

export type LlmProviderChoice = {
  id: string;
  label: string;
  /** The Setting holding this provider's key or base URL, if it needs one. */
  connectionSetting?: string;
  /** Advanced Settings this provider's Test connection also reads (see connectionTest.ts). */
  advancedConnectionSettings?: string[];
  /** Signs in to an account (a Provider Sign-in, ADR-0014) instead of taking a key or base
   * URL: the form shows a Sign in button where the key would be. */
  signIn?: boolean;
};

/** The Active Provider choices, in the order the select lists them. */
export const LLM_PROVIDER_CHOICES: LlmProviderChoice[] = [
  {
    id: "anthropic",
    label: "Anthropic",
    connectionSetting: "ANTHROPIC_API_KEY",
    advancedConnectionSettings: ["ANTHROPIC_BASE_URL"],
  },
  {
    id: "ollama-cloud",
    label: "Ollama Cloud",
    connectionSetting: "OLLAMA_API_KEY",
    advancedConnectionSettings: ["OLLAMA_MODEL"],
  },
  {
    id: "ollama",
    label: "Ollama (self-hosted)",
    connectionSetting: "OLLAMA_BASE_URL",
    advancedConnectionSettings: ["OLLAMA_MODEL"],
  },
  { id: "groq", label: "Groq", connectionSetting: "GROQ_API_KEY" },
  { id: "openai-codex", label: "OpenAI Codex (sign in with ChatGPT)", signIn: true },
  { id: "none", label: "None (AI off)" },
];

/** Whether `provider` signs in to an account rather than taking a key (see LlmProviderChoice). */
export function signsIn(provider: string): boolean {
  return LLM_PROVIDER_CHOICES.some((c) => c.id === provider && c.signIn === true);
}

/** The Fallback Provider choices: no fallback, or any LLM Provider (not "AI off"). */
export const FALLBACK_LLM_PROVIDER_CHOICES: Array<{ id: string; label: string }> = [
  { id: "", label: "None (no fallback)" },
  ...LLM_PROVIDER_CHOICES.filter((c) => c.id !== "none").map(({ id, label }) => ({ id, label })),
];

export type SettingFieldMeta = {
  label: string;
  placeholder?: string;
  hint?: string;
  /** An `https:` page about the field, linked as Learn more in its ⓘ popover (a Plugin
   * Setting's `helpUrl`, Plugin API 2.4.0, #41). Only with SettingField's `helpPopover`. */
  helpUrl?: string;
  /** Shown as a select of these values, instead of a text input. */
  choices?: Array<{ id: string; label: string }>;
};

/** How each field is shown (label, placeholder, hint, choices), by Setting name. */
export const SETTING_FIELDS: Record<string, SettingFieldMeta> = {
  LLM_PROVIDER: { label: APP_LABELS.LLM_PROVIDER, choices: LLM_PROVIDER_CHOICES },
  ANTHROPIC_API_KEY: { label: "Anthropic API key", placeholder: "sk-ant-…" },
  OLLAMA_API_KEY: { label: "Ollama Cloud API key" },
  OLLAMA_BASE_URL: { label: "Ollama base URL", placeholder: "http://localhost:11434" },
  GROQ_API_KEY: { label: "Groq API key", placeholder: "gsk_…" },
  LLM_MODEL: { label: APP_LABELS.LLM_MODEL, hint: "Leave blank for the provider's default model." },
  FINNHUB_API_KEY: { label: "Finnhub API key", hint: "Optional. Adds Finnhub quotes and news." },
  // ADR-0010's second tier, never shown by the Setup Wizard: the LLM Provider's under Settings ›
  // AI's Advanced fields (#69), then the server's under Settings › Advanced.
  FALLBACK_LLM_PROVIDER: {
    label: APP_LABELS.FALLBACK_PROVIDER,
    choices: FALLBACK_LLM_PROVIDER_CHOICES,
    hint: "Retries a chat request here when the Active Provider rate-limits it (HTTP 429).",
  },
  OLLAMA_MODEL: {
    label: "Ollama model",
    hint: "Used by Ollama Cloud and self-hosted Ollama ahead of the Model field, including as the Fallback Provider.",
  },
  OLLAMA_VISION_MODEL: {
    label: "Ollama Vision Model",
    hint: "Ollama's model for a chat turn with an image. Blank uses the Ollama model, then the Model field.",
  },
  GROQ_VISION_MODEL: {
    label: "Groq Vision Model",
    hint: "Groq's model for a chat turn with an image. Blank means Groq declines images.",
  },
  ANTHROPIC_BASE_URL: {
    label: "Anthropic base URL",
    placeholder: "https://api.anthropic.com",
    hint: "For a proxy or gateway in front of Anthropic's API. Blank uses Anthropic's own.",
  },
  SHARED_AI: {
    label: "Shared AI",
    choices: [
      { id: "false", label: "Off: each User brings their own LLM Provider" },
      { id: "true", label: "On: Users without one use the server's" },
    ],
    hint: "The server's LLM Provider is the first Admin's, set in their Settings › AI. When on, its usage counts against that key or plan.",
  },
  BARGO_API_KEY: {
    label: "Bargo API key",
    hint: "Optional. Raises Bargo's rate limit for congressional trades; they load without it.",
  },
  TRADING_ENABLED: {
    label: "Trading Switch",
    choices: [
      { id: "true", label: APP_LABELS.TRADING_SWITCH_ON },
      { id: "false", label: APP_LABELS.TRADING_SWITCH_OFF },
    ],
    hint: "Off blocks every order to every Broker, from the order ticket or anywhere else. Market data and accounts still load.",
  },
  // A Price Alert's delivery channels (#165): each User's own ntfy topic and Telegram bot.
  NTFY_TOPIC_URL: {
    label: "ntfy topic URL",
    placeholder: "https://ntfy.sh/my-alerts",
    hint: "Your ntfy topic, on ntfy.sh or your own ntfy server. Anyone who knows a public topic's name can read it, so pick a hard one to guess.",
  },
  NTFY_ACCESS_TOKEN: { label: "ntfy access token", placeholder: "tk_…", hint: "Optional. For a topic that needs signing in." },
  TELEGRAM_BOT_TOKEN: {
    label: "Telegram bot token",
    placeholder: "123456:ABC-…",
    hint: "From @BotFather, for a bot of your own. Send it a message first, so it may write to you.",
  },
  TELEGRAM_CHAT_ID: {
    label: "Telegram chat ID",
    placeholder: "123456789",
    hint: "Your chat with the bot, or a group's or channel's (@name), which the bot has to be in.",
  },
  // The Plugins page (ADR-0010's plugins tier, eodgooch/OpenTerminal#179). Never shown by the Setup Wizard.
  ELDORADO_LICENSE_KEY: {
    label: "License Key",
    hint: "One key for every paid plugin on your account; buying another plugin doesn't change it. Free features never need it.",
  },
};

/** The License Key (ADR-0010, "The License Key becomes a UI setting, one per account"): the
 * one core Setting in the plugins tier, shown on the Plugins page and saved with PUT
 * /api/settings like the rest. There is no per-plugin key. */
export const LICENSE_KEY_SETTING = "ELDORADO_LICENSE_KEY";

/** The License Key as the server reports it, if it does. */
export function licenseKeySetting(settings: SettingView[]): SettingView | undefined {
  return settings.find((s) => s.name === LICENSE_KEY_SETTING);
}

/** Settings › AI's advanced fields, in order (#69): the advanced-tier Settings of the User's own
 * LLM Provider, shown under the AI assistant's. Never part of the Setup Wizard. */
export const AI_ADVANCED_FIELDS = [
  "FALLBACK_LLM_PROVIDER",
  "OLLAMA_MODEL",
  "OLLAMA_VISION_MODEL",
  "GROQ_VISION_MODEL",
  "ANTHROPIC_BASE_URL",
];

/** Settings › Advanced's fields, in order: the server's advanced-tier Settings (Shared AI, #69,
 * and the Bargo key). Kept apart from settingsFieldsFor, which is all the Setup Wizard shows. */
export const ADVANCED_FIELDS = ["SHARED_AI", "BARGO_API_KEY"];

/** Settings › Brokers' fields (#64): the User's own Trading Switch, which is in the advanced tier
 * but is personal (ADR-0021), so it isn't in Settings › Advanced, which holds the server's. */
export const BROKERS_FIELDS = ["TRADING_ENABLED"];

/** The Alert delivery item's fields (#165): the User's own ntfy topic and Telegram bot, in the
 * advanced tier but personal, so not in Settings › Advanced. */
export const ALERT_DELIVERY_FIELDS = ["NTFY_TOPIC_URL", "NTFY_ACCESS_TOKEN", "TELEGRAM_BOT_TOKEN", "TELEGRAM_CHAT_ID"];

/** Settings › Users' (#67): Sign-up mode and the maximum number of Users (#71), which that page
 * shows rather than Settings › Advanced. */
export const USERS_FIELDS = ["SIGN_UP_MODE", "MAX_USERS"];

/** The Advanced Settings the server reports, in ADVANCED_FIELDS order (any it adds later go
 * last), less Settings › AI's, Settings › Brokers' and Settings › Users' own. */
export function advancedSettings(settings: SettingView[]): SettingView[] {
  const rank = (name: string) => {
    const i = ADVANCED_FIELDS.indexOf(name);
    return i === -1 ? ADVANCED_FIELDS.length : i;
  };
  const elsewhere = [...AI_ADVANCED_FIELDS, ...BROKERS_FIELDS, ...USERS_FIELDS, ...ALERT_DELIVERY_FIELDS];
  return settings
    .filter((s) => s.tier === "advanced" && !elsewhere.includes(s.name))
    .sort((a, b) => rank(a.name) - rank(b.name));
}

/** Settings › AI's advanced Settings the server reports, in AI_ADVANCED_FIELDS order (#69). */
export function aiAdvancedSettings(settings: SettingView[]): SettingView[] {
  return AI_ADVANCED_FIELDS.flatMap((name) => settings.filter((s) => s.name === name));
}

/** Settings › Brokers' Settings the server reports, in BROKERS_FIELDS order. */
export function brokersSettings(settings: SettingView[]): SettingView[] {
  return BROKERS_FIELDS.flatMap((name) => settings.filter((s) => s.name === name));
}

/** The fields shown, in order, when `provider` is the chosen Active Provider. */
export function settingsFieldsFor(provider: string): string[] {
  if (provider === "none") return ["LLM_PROVIDER", "FINNHUB_API_KEY"];
  const choice = LLM_PROVIDER_CHOICES.find((c) => c.id === provider);
  const connection = choice?.connectionSetting ? [choice.connectionSetting] : [];
  return ["LLM_PROVIDER", ...connection, "LLM_MODEL", "FINNHUB_API_KEY"];
}

/** The Active Provider as the form shows it: the draft's choice, else the saved one. */
export function chosenProvider(settings: SettingView[], draft: SettingsDraft): string {
  if (draft.LLM_PROVIDER) return draft.LLM_PROVIDER;
  const saved = settings.find((s) => s.name === "LLM_PROVIDER");
  // The server always reports LLM_PROVIDER with its default, so this fallback is only for
  // a response missing it.
  return (saved && !saved.secret && saved.value) || "anthropic";
}

/** The draft after one field changes. Choosing another provider empties a saved model the
 * user hasn't retyped, so the new provider isn't sent the old one's model id; switching
 * back to the saved provider restores it. A model set by environment is left alone. */
export function editDraft(
  settings: SettingView[],
  draft: SettingsDraft,
  name: string,
  value: string | null | undefined
): SettingsDraft {
  const next = { ...draft, [name]: value };
  if (name !== "LLM_PROVIDER") return next;
  const saved = settings.find((s) => s.name === "LLM_PROVIDER");
  const model = settings.find((s) => s.name === "LLM_MODEL");
  if (!model || !model.editable || model.secret || !model.value) return next;
  const userTypedModel = draft.LLM_MODEL !== undefined && draft.LLM_MODEL !== "";
  if (userTypedModel) return next;
  const backToSaved = saved && !saved.secret && value === saved.value;
  if (backToSaved) {
    delete next.LLM_MODEL;
    return next;
  }
  return { ...next, LLM_MODEL: "" };
}

/** The changes a save sends: only editable Settings shown for the chosen provider, or in
 * Settings › AI's or Settings › Advanced's Advanced fields, Settings › Brokers or the License Key on the Plugins page (shown whichever
 * provider is chosen), whose draft differs from what's stored. An edit to a field the provider
 * hides isn't saved. */
export function buildSettingsUpdate(settings: SettingView[], draft: SettingsDraft): SettingsUpdate {
  const update: SettingsUpdate = {};
  const shown = new Set([
    ...settingsFieldsFor(chosenProvider(settings, draft)),
    ...advancedSettings(settings).map((s) => s.name),
    ...AI_ADVANCED_FIELDS,
    ...BROKERS_FIELDS,
    ...ALERT_DELIVERY_FIELDS,
    LICENSE_KEY_SETTING,
  ]);
  for (const setting of settings) {
    if (!setting.editable || !shown.has(setting.name) || !(setting.name in draft)) continue;
    const edit = draft[setting.name];
    if (edit === undefined) continue;
    if (setting.secret) {
      if (edit === null) {
        if (setting.set) update[setting.name] = null;
      } else if (edit.trim() !== "") {
        update[setting.name] = edit.trim();
      }
      continue;
    }
    const next = (edit ?? "").trim();
    if (next === (setting.value ?? "")) continue;
    update[setting.name] = next === "" ? null : next;
  }
  return update;
}

/** One line on where a Setting's value comes from. Never shows a secret's value. */
export function describeSetting(setting: SettingView): string {
  const masked = setting.secret && setting.last4 ? ` · ••••${setting.last4}` : "";
  if (setting.source === "env") return `set by environment${masked}`;
  if (setting.secret) return setting.set ? `saved${masked}` : "not set";
  return setting.source === "stored" ? "saved" : "default";
}
