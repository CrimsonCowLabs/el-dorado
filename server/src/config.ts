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
// contact strings) keep reading process.env directly.
//
// Defaults that depend on which LLM Provider is asking (each provider's own default
// model, Ollama Cloud's hosted base URL) stay in that provider's file; only defaults
// that hold for the whole app belong in SETTINGS.

export type SettingSource = "env" | "stored" | "default";

export interface SettingDefinition {
  /** The built-in default, used when neither env nor a stored value is set. */
  default?: string;
  /** API keys and the License Key: write-only through the API (ADR-0010). */
  secret?: boolean;
}

/** Every UI-editable Setting, by name. The name is also its env var. */
export const SETTINGS = {
  LLM_PROVIDER: { default: "anthropic" },
  LLM_MODEL: {},
  ANTHROPIC_API_KEY: { secret: true },
  ANTHROPIC_BASE_URL: {},
  OLLAMA_API_KEY: { secret: true },
  OLLAMA_BASE_URL: {},
  OLLAMA_MODEL: {},
  OLLAMA_VISION_MODEL: {},
  GROQ_API_KEY: { secret: true },
  GROQ_VISION_MODEL: {},
  FALLBACK_LLM_PROVIDER: {},
  FINNHUB_API_KEY: { secret: true },
  OPENTERMINAL_LICENSE_KEY: { secret: true },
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

/** Every UI-editable Setting, resolved, with whether it is a secret. */
export function listSettings(): Array<ResolvedSetting & { secret: boolean }> {
  return (Object.keys(SETTINGS) as SettingName[]).map((name) => {
    const definition: SettingDefinition = SETTINGS[name];
    return { ...resolveSetting(name), secret: definition.secret ?? false };
  });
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
