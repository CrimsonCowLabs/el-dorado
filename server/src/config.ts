import type Database from "better-sqlite3";

// The config module (ADR-0010, "Settings live in `terminal.db`, and env vars win").
//
// A Setting resolves, on every call and never cached, in this order:
//   1. env:     the env var of the same name, if it is set and not empty;
//   2. stored:  the value saved in the `settings` table in DATA_DIR/terminal.db;
//   3. default: the built-in default below, or none.
// Where the value came from is its Setting Source.
//
// Only the UI-editable Settings (ADR-0010's first two tiers) live here. Env-only
// settings (DATA_DIR, API_HOST, API_KEY, WEB_ORIGIN, TRUST_PROXY, tuning knobs,
// contact strings) aren't here: they read process.env, mostly through env.ts, and
// an empty value counts as unset there too.
//
// Defaults that depend on which LLM Provider is asking (each provider's own default
// model, Ollama Cloud's hosted base URL) stay in that provider's file; only defaults
// that hold for the whole app belong in SETTINGS.

export type SettingSource = "env" | "stored" | "default";

/** Where the UI offers a Setting (ADR-0010, "What the UI can change"): `setup` is the
 * Setup Wizard and the main Settings section, `advanced` is Settings › Advanced, and
 * `plugins` is the Plugins page. Env-only settings aren't Settings, so have no tier. */
export type SettingTier = "setup" | "advanced" | "plugins";

export interface SettingDefinition {
  tier: SettingTier;
  /** The built-in default, used when neither env nor a stored value is set. */
  default?: string;
  /** API keys and the License Key: write-only through the API (ADR-0010). */
  secret?: boolean;
}

/** Every UI-editable Setting, by name. The name is also its env var. */
export const SETTINGS = {
  LLM_PROVIDER: { tier: "setup", default: "anthropic" },
  LLM_MODEL: { tier: "setup" },
  ANTHROPIC_API_KEY: { tier: "setup", secret: true },
  ANTHROPIC_BASE_URL: { tier: "advanced" },
  OLLAMA_API_KEY: { tier: "setup", secret: true },
  OLLAMA_BASE_URL: { tier: "setup" },
  OLLAMA_MODEL: { tier: "advanced" },
  OLLAMA_VISION_MODEL: { tier: "advanced" },
  GROQ_API_KEY: { tier: "setup", secret: true },
  GROQ_VISION_MODEL: { tier: "advanced" },
  FALLBACK_LLM_PROVIDER: { tier: "advanced" },
  FINNHUB_API_KEY: { tier: "setup", secret: true },
  BARGO_API_KEY: { tier: "advanced", secret: true },
  ELDORADO_LICENSE_KEY: { tier: "plugins", secret: true },
  // The Trading Switch (ADR-0011, eodgooch/OpenTerminal#199): "false" blocks every order from every source. Read on
  // every order through tradingEnabled() in orders.ts.
  TRADING_ENABLED: { tier: "advanced", default: "true" },
} as const satisfies Record<string, SettingDefinition>;

export type SettingName = keyof typeof SETTINGS;

export interface ResolvedSetting {
  name: SettingName;
  /** Undefined when nothing is set and there is no default. */
  value: string | undefined;
  source: SettingSource;
}

/** Where stored Setting values are kept. The app's store is the `settings` table in
 * terminal.db (see openSettingsStore); none is attached in unit tests that don't need one. */
export interface SettingsStore {
  get(name: string): string | undefined;
  set(name: string, value: string): void;
  delete(name: string): void;
}

/** The `settings` table, created by db.ts with the rest of terminal.db's schema. */
export const SETTINGS_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS settings (
  name TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

/** A SettingsStore over the `settings` table of an open terminal.db. */
export function openSettingsStore(db: Database.Database): SettingsStore {
  const getStmt = db.prepare("SELECT value FROM settings WHERE name = ?");
  const setStmt = db.prepare(
    "INSERT INTO settings (name, value) VALUES (?, ?) " +
      "ON CONFLICT(name) DO UPDATE SET value = excluded.value, updated_at = datetime('now')"
  );
  const deleteStmt = db.prepare("DELETE FROM settings WHERE name = ?");
  return {
    get: (name) => (getStmt.get(name) as { value: string } | undefined)?.value,
    set: (name, value) => void setStmt.run(name, value),
    delete: (name) => void deleteStmt.run(name),
  };
}

let store: SettingsStore | null = null;

/** Attaches the store stored values are read from and written to (index.ts does this at
 * startup). With none attached, Settings resolve from env and defaults only. */
export function setSettingsStore(next: SettingsStore | null): void {
  store = next;
}

/** Resolves one Setting (env > stored > default) and reports its Setting Source. */
export function resolveSetting(name: SettingName): ResolvedSetting {
  const env = process.env[name];
  if (env) return { name, value: env, source: "env" };
  const stored = store?.get(name);
  if (stored) return { name, value: stored, source: "stored" };
  const definition: SettingDefinition = SETTINGS[name];
  return { name, value: definition.default, source: "default" };
}

/** A Setting's value type: always a string when it has a default, else possibly undefined. */
export type SettingValue<N extends SettingName> = (typeof SETTINGS)[N] extends { default: string }
  ? string
  : string | undefined;

/** The resolved value of one Setting, or undefined when it has none. */
export function getSetting<N extends SettingName>(name: N): SettingValue<N> {
  return resolveSetting(name).value as SettingValue<N>;
}

/** Every UI-editable Setting, resolved, with whether it is a secret and its tier. */
export function listSettings(): Array<ResolvedSetting & { secret: boolean; tier: SettingTier }> {
  return (Object.keys(SETTINGS) as SettingName[]).map((name) => {
    const definition: SettingDefinition = SETTINGS[name];
    return { ...resolveSetting(name), secret: definition.secret ?? false, tier: definition.tier };
  });
}

/** Whether a name is one of the UI-editable Settings. */
export function isSettingName(name: string): name is SettingName {
  return Object.prototype.hasOwnProperty.call(SETTINGS, name);
}

/** Saves a stored value. An empty value clears it. It takes effect on the next read,
 * unless an env var of the same name is set, which always wins. */
export function setStoredSetting(name: SettingName, value: string): void {
  if (value === "") return clearStoredSetting(name);
  requireStore(name).set(name, value);
}

/** Removes a stored value, so the Setting falls back to env or its default. */
export function clearStoredSetting(name: SettingName): void {
  requireStore(name).delete(name);
}

function requireStore(name: SettingName): SettingsStore {
  if (!store) throw new Error(`Can't change Setting ${name}: no Settings store is attached.`);
  return store;
}

// Plugin Settings (ADR-0010, "Plugins: compiled in, switched on or off at runtime"). Unlike
// the fixed SETTINGS above, their names depend on which Plugins are installed, so they get
// their own small API rather than widening SettingName. Each is stored as
// `plugin.<id>.<key>` in the same `settings` table (the dot keeps it apart from both the
// env-var-style Setting names and the Markers), and resolves in the same order as a core
// Setting: the env var ELDORADO_PLUGIN_<ID>_<KEY>, then the stored value, then the
// default. The one every Plugin has is `enabled` (eodgooch/OpenTerminal#176); Plugin Settings a Plugin declares
// itself (eodgooch/OpenTerminal#177) use the same naming.

/** Where a Plugin Setting is stored: `plugin.<id>.<key>`. */
export function pluginSettingName(pluginId: string, key: string): string {
  return `plugin.${pluginId}.${key}`;
}

/** The env var that overrides a Plugin Setting: ELDORADO_PLUGIN_<ID>_<KEY>, upper-cased,
 * with every character that isn't a letter or digit as `_`. */
export function pluginSettingEnvVar(pluginId: string, key: string): string {
  return `ELDORADO_PLUGIN_${pluginId}_${key}`.toUpperCase().replace(/[^A-Z0-9]/g, "_");
}

export interface ResolvedPluginEnabled {
  enabled: boolean;
  /** `default` is the plugins config entry's own `enabled` (true for a plain name). */
  source: SettingSource;
}

const YES = new Set(["true", "1", "yes", "on"]);
const NO = new Set(["false", "0", "no", "off"]);

/** A yes/no value, or undefined for anything else (which then doesn't count as set). */
function parseFlag(value: string | undefined): boolean | undefined {
  const v = value?.trim().toLowerCase();
  if (v === undefined) return undefined;
  if (YES.has(v)) return true;
  if (NO.has(v)) return false;
  return undefined;
}

/**
 * Whether a Plugin is switched on: ELDORADO_PLUGIN_<ID>_ENABLED, else the stored
 * `plugin.<id>.enabled`, else `enabledByDefault` from its plugins config entry. Read on every
 * call and never cached, so the server can gate each request on it with no restart.
 */
export function resolvePluginEnabled(pluginId: string, enabledByDefault: boolean): ResolvedPluginEnabled {
  const env = parseFlag(process.env[pluginSettingEnvVar(pluginId, "enabled")]);
  if (env !== undefined) return { enabled: env, source: "env" };
  const stored = parseFlag(store?.get(pluginSettingName(pluginId, "enabled")));
  if (stored !== undefined) return { enabled: stored, source: "stored" };
  return { enabled: enabledByDefault, source: "default" };
}

/** Stores whether a Plugin is switched on. It applies to the next request, unless its env
 * var is set, which always wins. */
export function setPluginEnabled(pluginId: string, enabled: boolean): void {
  const name = pluginSettingName(pluginId, "enabled");
  if (!store) throw new Error(`Can't change ${name}: no Settings store is attached.`);
  store.set(name, String(enabled));
}

export interface ResolvedPluginSetting {
  /** Undefined when nothing is set and there is no default. */
  value: string | undefined;
  source: SettingSource;
}

/**
 * Resolves one of a Plugin's own Settings (Plugin API 1.1.0, eodgooch/OpenTerminal#177): its env var
 * ELDORADO_PLUGIN_<ID>_<KEY>, else the stored `plugin.<id>.<key>`, else `fallback`.
 * `accept` turns a raw env or stored value into the value to use, or undefined when it isn't
 * a valid one (a select value that isn't an option, say), which then doesn't count as set.
 * Read on every call and never cached.
 */
export function resolvePluginSetting(
  pluginId: string,
  key: string,
  accept: (raw: string) => string | undefined,
  fallback: string | undefined
): ResolvedPluginSetting {
  const raw = process.env[pluginSettingEnvVar(pluginId, key)];
  const env = raw ? accept(raw) : undefined;
  if (env !== undefined) return { value: env, source: "env" };
  const storedRaw = store?.get(pluginSettingName(pluginId, key));
  const stored = storedRaw ? accept(storedRaw) : undefined;
  if (stored !== undefined) return { value: stored, source: "stored" };
  return { value: fallback, source: "default" };
}

/** Stores one of a Plugin's own Settings; "" clears the stored value. It applies from the
 * next read, unless its env var is set, which always wins. */
export function setStoredPluginSetting(pluginId: string, key: string, value: string): void {
  const name = pluginSettingName(pluginId, key);
  if (!store) throw new Error(`Can't change ${name}: no Settings store is attached.`);
  if (value === "") store.delete(name);
  else store.set(name, value);
}

// The order of Market Data Sources (ADR-0011, eodgooch/OpenTerminal#195): for each data kind, the Plugin ids whose
// sources the user put first on the Plugins page, stored as a JSON array under
// `marketData.<kind>.order` in the same `settings` table. It is stored only (no env var), and
// with none stored the `plugins` config order applies. Read on every call and never cached.

/** Where a data kind's Market Data Source order is stored: `marketData.<kind>.order`. */
export function marketDataSourceOrderName(kind: string): string {
  return `marketData.${kind}.order`;
}

/** A data kind's stored Market Data Source order (Plugin ids, first choice first), or
 * undefined when none is stored or the stored value isn't a list of ids. */
export function getMarketDataSourceOrder(kind: string): string[] | undefined {
  const raw = store?.get(marketDataSourceOrderName(kind));
  if (!raw) return undefined;
  try {
    const ids: unknown = JSON.parse(raw);
    return Array.isArray(ids) && ids.every((id) => typeof id === "string") ? ids : undefined;
  } catch {
    return undefined;
  }
}

/** Stores a data kind's Market Data Source order; null clears it, so the `plugins` config
 * order applies again. It applies to the next request. */
export function setMarketDataSourceOrder(kind: string, ids: readonly string[] | null): void {
  const name = marketDataSourceOrderName(kind);
  if (!store) throw new Error(`Can't change ${name}: no Settings store is attached.`);
  if (ids === null) store.delete(name);
  else store.set(name, JSON.stringify(ids));
}

// Trade Grants (ADR-0011, eodgooch/OpenTerminal#203): whether the user lets a Plugin that declared it trades place,
// replace and cancel orders through the core, stored as `plugin.<id>.tradeGrant` ("true" or
// "false") in the same `settings` table. Off unless stored as on: there is deliberately no env
// var and no default from the plugins config, so only the user, on the Plugins page, grants
// one. The capital G keeps it apart from a Plugin's own Settings, whose keys are lower-case.
// Read on every call and never cached, so a revoked grant stops the Plugin's very next call.

/** Where a Plugin's Trade Grant is stored: `plugin.<id>.tradeGrant`. */
export function tradeGrantName(pluginId: string): string {
  return pluginSettingName(pluginId, "tradeGrant");
}

/** Whether the user has given a Plugin a Trade Grant. Anything but a stored yes is no. */
export function getTradeGrant(pluginId: string): boolean {
  return parseFlag(store?.get(tradeGrantName(pluginId))) === true;
}

/** Grants or revokes a Plugin's Trade Grant. It applies to the Plugin's next call. */
export function setTradeGrant(pluginId: string, granted: boolean): void {
  const name = tradeGrantName(pluginId);
  if (!store) throw new Error(`Can't change ${name}: no Settings store is attached.`);
  store.set(name, String(granted));
}

/** A yes/no value as "true" or "false", or undefined for anything else. */
export function normalizeFlag(value: string): string | undefined {
  const flag = parseFlag(value);
  return flag === undefined ? undefined : String(flag);
}

// Markers (ADR-0010, "The Setup Wizard and how a first run is detected"): one-time,
// server-side timestamps such as `setup.completedAt`, which records that the Setup Wizard
// was finished or skipped. They share the `settings` table with stored Settings, but they
// aren't Settings: no env var overrides them, the Settings API never lists or writes them,
// and their dotted names can't collide with a Setting's (env-var-style) name. They live on
// the server, not in localStorage, so a new browser doesn't start onboarding again.
// `tour.completedAt` records that the Tour was finished or dismissed (eodgooch/OpenTerminal#175).

/** Every Marker, by name. */
export const MARKERS = ["setup.completedAt", "tour.completedAt"] as const;

export type MarkerName = (typeof MARKERS)[number];

/** Whether a name is one of the Markers. */
export function isMarkerName(name: string): name is MarkerName {
  return (MARKERS as readonly string[]).includes(name);
}

/** When a Marker was set (an ISO 8601 time), or undefined if it never was. */
export function getMarker(name: MarkerName): string | undefined {
  return store?.get(name) || undefined;
}

/** Sets a Marker to `at` (now by default) and returns the stored ISO 8601 time. */
export function setMarker(name: MarkerName, at: Date = new Date()): string {
  if (!store) throw new Error(`Can't set ${name}: no Settings store is attached.`);
  const value = at.toISOString();
  store.set(name, value);
  return value;
}

// Provider Sign-ins (ADR-0014, eodgooch/OpenTerminal#237): the credentials an LLM Provider holds when the user signs
// in to an account instead of pasting an API key (today only `openai-codex`). Each is stored as
// one JSON value under `providerSignIn.<provider>` in the same `settings` table. Like a Marker,
// it isn't a Setting: no env var overrides it (its tokens renew themselves, so a fixed env value
// would go stale), and the Settings API never lists or writes it. Its shape belongs to
// llm/providerSignIn.ts, which is the only reader and writer.

/** Where an LLM Provider's Provider Sign-in is stored: `providerSignIn.<provider>`. */
export function providerSignInName(provider: string): string {
  return `providerSignIn.${provider}`;
}

/** The stored Provider Sign-in of an LLM Provider, as its raw JSON, or undefined. */
export function getStoredProviderSignIn(provider: string): string | undefined {
  return store?.get(providerSignInName(provider)) || undefined;
}

/** Stores an LLM Provider's Provider Sign-in, replacing any it had. */
export function setStoredProviderSignIn(provider: string, json: string): void {
  const name = providerSignInName(provider);
  if (!store) throw new Error(`Can't change ${name}: no Settings store is attached.`);
  store.set(name, json);
}

/** Deletes an LLM Provider's Provider Sign-in. */
export function deleteStoredProviderSignIn(provider: string): void {
  const name = providerSignInName(provider);
  if (!store) throw new Error(`Can't change ${name}: no Settings store is attached.`);
  store.delete(name);
}
