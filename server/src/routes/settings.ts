// The Settings HTTP API (ADR-0010, eodgooch/OpenTerminal#171): read and update the Settings the UI may change.
//
//   GET /api/settings  -> { settings: SettingView[] }
//   PUT /api/settings  { NAME: "value" | "" | null, ... } -> { settings: SettingView[] }
//   POST /api/settings/test-connection  { LLM_PROVIDER?, LLM_MODEL?, <provider key/base URL>? }
//        -> ConnectionTestResult (see llm/connectionTest.ts and parseConnectionTest below)
//
// Every tier is served here (ADR-0010, "What the UI can change"): the setup tier (the main
// section and the Setup Wizard), the advanced tier (Settings › Advanced, eodgooch/OpenTerminal#173) and the plugins
// tier, whose one core Setting is the License Key shown on the Plugins page (eodgooch/OpenTerminal#179). Each
// Setting reports its tier, and the UI picks the section that shows it by that tier (the Setup
// Wizard shows only the setup tier's fields). Switching a Plugin on or off and a Plugin's own
// Settings have their own API (routes/pluginSettings.ts, eodgooch/OpenTerminal#176/eodgooch/OpenTerminal#177), because they're named
// after the Plugin rather than being one of the fixed core Settings. Env-only settings are
// not Settings at all, so they can never appear or be written.
//
// Secrets are write-only: a read reports whether one is set, its last 4 characters and its
// source, never the value. A PUT replaces only the Settings it names; "" or null clears a
// stored value. Every change is validated before any is saved, so a bad request saves nothing.
// A Setting whose source is env can't be written, because a stored value would never apply.
// The Trading Switch (TRADING_ENABLED) is each User's own (ADR-0021, #63): it is read and written
// as the current User's, and its env var, when set, is every User's. So is the LLM Provider (#69),
// whose env vars are the first Admin's alone: Test connection tests the User's own. So are a
// Price Alert's delivery channels (#165), ntfy and Telegram, tested at /api/alerts/channels.
//
// Every other Setting is the server's, so only an Admin reads or writes it (ADR-0021, #64): a
// User who isn't an Admin is served only their own (per-User) Settings, and a PUT from them naming
// one of the server's is refused with 403 and saves nothing.
//
//   GET /api/settings/llm-checks  -> LlmOnLoadChecks: the User's LLM Provider and Fallback Provider,
//        each checked with Test connection's probe when the Settings board loads (#88), or the
//        answer kept from a check in the last 5 minutes (see llm/onLoadCheck.ts). A PUT that saves
//        one of their LLM Settings forgets it.
//
//   GET /api/settings/ai  -> AiAvailability: whether the User's AI assistant can answer, and
//        with whose LLM Provider (their own, or the server's through Shared AI, #69)
import express, { Router, type Express, type Request } from "express";
import { ADMIN_ONLY_ERROR, currentUser, isAdmin, requireApiKey } from "../auth.js";
import {
  isMaxUsersValue,
  isPerUser,
  sharedAi,
  isSettingName,
  listSettings,
  resolveSetting,
  SETTINGS,
  SIGN_UP_MODES,
  setStoredSetting,
  type SettingDefinition,
  type SettingName,
  type SettingSource,
  type SettingTier,
} from "../config.js";
import { aiSourceFor, type AiSource, FALLBACK_LLM_PROVIDER_CHOICES, LLM_PROVIDER_CHOICES } from "../llm/index.js";
import { FIRST_ADMIN_ID } from "../users.js";
import {
  CONNECTION_CHECKS,
  TESTABLE_PROVIDERS,
  testLlmConnection,
  type ConnectionTestValues,
} from "../llm/connectionTest.js";
import { forgetLlmOnLoadChecks, llmOnLoadChecks } from "../llm/onLoadCheck.js";
import { isNtfyTopicUrl, isTelegramBotToken, isTelegramChatId } from "../priceAlerts/delivery.js";

/** The tiers this API reads and writes. */
const SERVED_TIERS: readonly SettingTier[] = ["setup", "advanced", "plugins"];

/** A secret shorter than this shows no characters at all, so last4 never gives most of it away. */
const MIN_SECRET_LENGTH_FOR_LAST4 = 8;

interface SettingViewBase {
  name: SettingName;
  tier: SettingTier;
  source: SettingSource;
  /** False when the source is env: the UI shows "set by environment" and won't edit it. */
  editable: boolean;
}

export type SettingView =
  | (SettingViewBase & { secret: false; value: string | null })
  | (SettingViewBase & { secret: true; set: boolean; last4: string | null });

/** A value check that accepts only one of `choices`. */
const oneOf =
  (name: SettingName, choices: readonly string[]) =>
  (value: string): string | null =>
    choices.includes(value) ? null : `${name} must be one of ${choices.map((c) => `"${c}"`).join(", ")}.`;

/** Per-Setting value checks beyond "is a string". Returns an error message, or null. */
const VALIDATORS: Partial<Record<SettingName, (value: string) => string | null>> = {
  LLM_PROVIDER: oneOf("LLM_PROVIDER", LLM_PROVIDER_CHOICES),
  FALLBACK_LLM_PROVIDER: oneOf("FALLBACK_LLM_PROVIDER", FALLBACK_LLM_PROVIDER_CHOICES),
  TRADING_ENABLED: oneOf("TRADING_ENABLED", ["true", "false"]),
  SIGN_UP_MODE: oneOf("SIGN_UP_MODE", SIGN_UP_MODES),
  SHARED_AI: oneOf("SHARED_AI", ["true", "false"]),
  MAX_USERS: (value) => (isMaxUsersValue(value) ? null : "MAX_USERS must be a whole number above 0, or empty for no maximum."),
  // A Price Alert's delivery channels (#165).
  NTFY_TOPIC_URL: (value) => (isNtfyTopicUrl(value) ? null : "NTFY_TOPIC_URL must be a topic's http(s) URL, such as https://ntfy.sh/my-alerts."),
  TELEGRAM_BOT_TOKEN: (value) => (isTelegramBotToken(value) ? null : "TELEGRAM_BOT_TOKEN must be a bot token from @BotFather, such as 123456:ABC-…"),
  TELEGRAM_CHAT_ID: (value) => (isTelegramChatId(value) ? null : "TELEGRAM_CHAT_ID must be a chat's number or a channel's @name."),
};

/** What a read shows of a secret (ADR-0010): whether it is set and, for one long enough, its
 * last 4 characters, never the value. Plugin Settings of type secret (eodgooch/OpenTerminal#177) use it too. */
export function secretView(value: string | undefined): { set: boolean; last4: string | null } {
  const last4 = value && value.length >= MIN_SECRET_LENGTH_FOR_LAST4 ? value.slice(-4) : null;
  return { set: Boolean(value), last4 };
}

function isServed(name: SettingName): boolean {
  const definition: SettingDefinition = SETTINGS[name];
  return SERVED_TIERS.includes(definition.tier);
}

/** Whether the request's User may read and write `name`: an Admin every Setting, anyone else
 * only their own (per-User) ones. */
function mayUse(req: Request, name: SettingName): boolean {
  return mayChange(actorOf(req), name);
}

/** Who saves Settings: the User, and whether they are an Admin. */
export type SettingsActor = { id: number; admin: boolean };

const actorOf = (req: Request): SettingsActor => ({ id: currentUser(req).id, admin: isAdmin(req) });

function mayChange(actor: SettingsActor, name: SettingName): boolean {
  return isPerUser(name) || actor.admin;
}

/** Every served Setting the request's User may see, as they have it: a per-User one (the
 * Trading Switch) is their own. */
function listSettingViews(req: Request): SettingView[] {
  return listSettings(currentUser(req).id)
    .filter((s) => SERVED_TIERS.includes(s.tier) && mayUse(req, s.name))
    .map(({ name, tier, source, value, secret }) => {
      const base = { name, tier, source, editable: source !== "env" };
      if (!secret) return { ...base, secret: false, value: value ?? null };
      return { ...base, secret: true, ...secretView(value) };
    });
}

export type SettingChange = { name: SettingName; value: string };

/** Validates a PUT body into the changes to save, or an HTTP error: 403 when it names one of the
 * server's Settings and the User isn't an Admin. Never echoes a value. The Settings board's PUT
 * and a confirmed SET_SETTING Pending Action (#222) both save through it and saveSettingChanges,
 * so they validate, refuse an env-set value and have the same side effects alike. */
export function parseSettingChanges(body: unknown, actor: SettingsActor): { changes: SettingChange[] } | { status: number; error: string } {
  const userId = actor.id;
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { status: 400, error: "Expected an object of Setting names to string values (or null to clear)." };
  }
  const changes: SettingChange[] = [];
  for (const [name, raw] of Object.entries(body)) {
    if (!isSettingName(name) || !isServed(name)) {
      return { status: 400, error: `${name} can't be changed here.` };
    }
    if (!mayChange(actor, name)) return { status: 403, error: ADMIN_ONLY_ERROR };
    if (raw !== null && typeof raw !== "string") {
      return { status: 400, error: `${name} must be a string, or null to clear it.` };
    }
    if (resolveSetting(name, userId).source === "env") {
      return { status: 409, error: `${name} is set by environment, so it can't be changed here.` };
    }
    const value = (raw ?? "").trim();
    const invalid = value === "" ? null : VALIDATORS[name]?.(value);
    if (invalid) return { status: 400, error: invalid };
    changes.push({ name, value });
  }
  return { changes };
}

const settingsRouter = Router();

settingsRouter.get("/", (req, res) => {
  res.json({ settings: listSettingViews(req) });
});

/** Whether a User's AI assistant can answer, and with whose LLM Provider (#69): `own`, `shared`
 * (the server's, through Shared AI), or null for neither, when the AI widget asks them to set one
 * up. For Settings › AI: `sharedAi` is whether Shared AI is on, and `ownIsServers` whether their
 * own LLM Provider is the server's, as the first Admin's is. */
export type AiAvailability = {
  available: boolean;
  source: AiSource["source"] | null;
  sharedAi: boolean;
  ownIsServers: boolean;
};

settingsRouter.get("/ai", (req, res) => {
  const userId = currentUser(req).id;
  const source = aiSourceFor(userId)?.source ?? null;
  const body: AiAvailability = {
    available: source !== null,
    source,
    sharedAi: sharedAi(),
    ownIsServers: userId === FIRST_ADMIN_ID,
  };
  res.json(body);
});

/** Saves changes parseSettingChanges accepted, as `userId`'s where a Setting is per-User. */
export function saveSettingChanges(changes: readonly SettingChange[], userId: number): void {
  for (const { name, value } of changes) setStoredSetting(name, value, userId);
  // Saving an LLM Provider row forgets its on-load answer, so the board's next load checks again (#88).
  if (changes.some(({ name }) => LLM_SETTING_NAMES.has(name))) forgetLlmOnLoadChecks(userId);
}

settingsRouter.put("/", (req, res) => {
  const parsed = parseSettingChanges(req.body, actorOf(req));
  if ("error" in parsed) return res.status(parsed.status).json({ error: parsed.error });
  saveSettingChanges(parsed.changes, currentUser(req).id);
  res.json({ settings: listSettingViews(req) });
});

// The on-load check of the User's own LLM Provider and Fallback Provider (#88). Always 200: a
// failed check is an answer, not an error.
settingsRouter.get("/llm-checks", async (req, res, next) => {
  try {
    res.json(await llmOnLoadChecks(currentUser(req).id));
  } catch (err) {
    next(err);
  }
});

/** The Settings a Test connection body may name: the provider, the model, and each LLM
 * Provider's key, base URL and model override (OLLAMA_MODEL). */
const TEST_CONNECTION_NAMES: ReadonlySet<string> = new Set<string>([
  "LLM_PROVIDER",
  "LLM_MODEL",
  ...Object.values(CONNECTION_CHECKS).flatMap((c) => Object.values(c.settings)),
]);

/** The Settings an LLM Provider row saves, which an on-load check reads (#88). */
const LLM_SETTING_NAMES: ReadonlySet<string> = new Set<string>([
  ...TEST_CONNECTION_NAMES,
  "FALLBACK_LLM_PROVIDER",
  "OLLAMA_VISION_MODEL",
  "GROQ_VISION_MODEL",
]);

/**
 * Turns a Test connection body into the values to test, or an HTTP error. The body has the
 * same shape as a PUT: a string is the unsaved value ("" means none), null means none (the
 * draft clears it), and a name left out falls back to the Setting's current value. That
 * last rule lets the browser test a saved key it can never read. A Setting set by
 * environment always uses the env value, since that is what would apply. Never echoes a value.
 */
function parseConnectionTest(
  body: unknown,
  userId: number
): { values: ConnectionTestValues } | { status: number; error: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { status: 400, error: "Expected an object of Setting names to string values (or null)." };
  }
  const sent = body as Record<string, unknown>;
  for (const [name, raw] of Object.entries(sent)) {
    if (!TEST_CONNECTION_NAMES.has(name)) return { status: 400, error: `${name} isn't used to test a connection.` };
    if (raw !== null && typeof raw !== "string") {
      return { status: 400, error: `${name} must be a string, or null.` };
    }
  }
  const valueOf = (name: SettingName): string | undefined => {
    const resolved = resolveSetting(name, userId);
    if (resolved.source === "env" || !(name in sent)) return resolved.value;
    return (sent[name] as string | null)?.trim() || undefined;
  };
  const provider = valueOf("LLM_PROVIDER") ?? "";
  if (!TESTABLE_PROVIDERS.includes(provider)) {
    return {
      status: 400,
      error: `LLM_PROVIDER must be one of ${TESTABLE_PROVIDERS.map((p) => `"${p}"`).join(", ")} to test a connection.`,
    };
  }
  const connection = CONNECTION_CHECKS[provider].settings;
  return {
    values: {
      userId,
      provider,
      model: valueOf("LLM_MODEL"),
      apiKey: connection.apiKey && valueOf(connection.apiKey),
      baseUrl: connection.baseUrl && valueOf(connection.baseUrl),
      modelOverride: connection.modelOverride && valueOf(connection.modelOverride),
    },
  };
}

// Test connection (ADR-0010, eodgooch/OpenTerminal#172): always 200 with { ok, ... } once the body is valid, since
// a failed test is a warning the UI shows, not an error. Nothing is saved. Any User tests their own
// LLM Provider (#69).
settingsRouter.post("/test-connection", async (req, res, next) => {
  const parsed = parseConnectionTest(req.body, currentUser(req).id);
  if ("error" in parsed) return res.status(parsed.status).json({ error: parsed.error });
  try {
    res.json(await testLlmConnection(parsed.values));
  } catch (err) {
    next(err);
  }
});

/** Mounts the Settings API at /api/settings behind the X-Api-Key check (ADR-0010, "Who can
 * change Settings"). Like mountPluginRoutes, the check lives here rather than at the call
 * site, so the tests exercise the same wiring index.ts uses. It brings its own JSON body
 * parser so it doesn't depend on being mounted after index.ts's blanket one. */
export function mountSettingsRoutes(app: Express): void {
  app.use("/api/settings", requireApiKey, express.json(), settingsRouter);
}
