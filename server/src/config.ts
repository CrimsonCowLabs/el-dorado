import type Database from "better-sqlite3";
import { FIRST_ADMIN_ID } from "./users.js";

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
  /** Each User's own (ADR-0021, #63): every User stores their own value, read and written by
   * naming them. Its env var, when set, still wins for every User, unless `firstAdminEnv`. */
  perUser?: boolean;
  /** For a per-User Setting: its env var is the first Admin's value only, as a per-user Plugin
   * Setting's is (#65), so one person's credentials in the environment never become every
   * User's. The LLM Provider's Settings are (#69). */
  firstAdminEnv?: boolean;
}

/** Every UI-editable Setting, by name. The name is also its env var. */
export const SETTINGS = {
  // The LLM Provider (ADR-0021, #69): each User's own, read and written by naming them. Their env
  // vars are the first Admin's, whose LLM Provider is the server's: the one Shared AI lends.
  LLM_PROVIDER: { tier: "setup", default: "anthropic", perUser: true, firstAdminEnv: true },
  LLM_MODEL: { tier: "setup", perUser: true, firstAdminEnv: true },
  ANTHROPIC_API_KEY: { tier: "setup", secret: true, perUser: true, firstAdminEnv: true },
  ANTHROPIC_BASE_URL: { tier: "advanced", perUser: true, firstAdminEnv: true },
  OLLAMA_API_KEY: { tier: "setup", secret: true, perUser: true, firstAdminEnv: true },
  OLLAMA_BASE_URL: { tier: "setup", perUser: true, firstAdminEnv: true },
  OLLAMA_MODEL: { tier: "advanced", perUser: true, firstAdminEnv: true },
  OLLAMA_VISION_MODEL: { tier: "advanced", perUser: true, firstAdminEnv: true },
  GROQ_API_KEY: { tier: "setup", secret: true, perUser: true, firstAdminEnv: true },
  GROQ_VISION_MODEL: { tier: "advanced", perUser: true, firstAdminEnv: true },
  FALLBACK_LLM_PROVIDER: { tier: "advanced", perUser: true, firstAdminEnv: true },
  // Shared AI (ADR-0021, #69): "true" lets a User without an LLM Provider of their own use the
  // server's, the first Admin's. Off by default, so no one spends the server's tokens unasked.
  // Read through sharedAi().
  SHARED_AI: { tier: "advanced", default: "false" },
  FINNHUB_API_KEY: { tier: "setup", secret: true },
  BARGO_API_KEY: { tier: "advanced", secret: true },
  ELDORADO_LICENSE_KEY: { tier: "plugins", secret: true },
  // The Trading Switch (ADR-0011, eodgooch/OpenTerminal#199): each User has their own (ADR-0021, #63),
  // and "false" blocks every order on their Portfolios, from every source. Read on every order
  // through tradingEnabled() in orders.ts. The env var, when set, is every User's.
  TRADING_ENABLED: { tier: "advanced", default: "true", perUser: true },
  // A Price Alert's delivery channels (#165, ADR-0028): each User's own ntfy topic and Telegram
  // bot, which their alerts are sent to besides the app. Their env vars are the first Admin's.
  NTFY_TOPIC_URL: { tier: "advanced", perUser: true, firstAdminEnv: true },
  NTFY_ACCESS_TOKEN: { tier: "advanced", secret: true, perUser: true, firstAdminEnv: true },
  TELEGRAM_BOT_TOKEN: { tier: "advanced", secret: true, perUser: true, firstAdminEnv: true },
  TELEGRAM_CHAT_ID: { tier: "advanced", perUser: true, firstAdminEnv: true },
  // Sign-up mode (ADR-0021, #67): who can get an account. "closed", where an Admin adds every User
  // from Settings › Users, "invite" (#70), where an Admin's invite links let people sign up too, or
  // "open" (#71), where anyone at the sign-in page can. Read through signUpMode().
  SIGN_UP_MODE: { tier: "advanced", default: "closed" },
  // The most Users Open sign-up (#71) makes room for, counting every User; unset, no maximum. An
  // Admin can still add Users beyond it. Read through maxUsers().
  MAX_USERS: { tier: "advanced" },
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
  /** The same for one User's own values (ADR-0021, #63): their Markers, Trade Grants and
   * Trading Switch, which no other User sees. */
  getForUser(userId: number, name: string): string | undefined;
  setForUser(userId: number, name: string, value: string): void;
  deleteForUser(userId: number, name: string): void;
  /** Every User who has a value stored under `name`, with it, by User id. */
  usersWith(name: string): Array<{ userId: number; value: string }>;
  /** Runs `fn` as one change: whatever it throws undoes every write it made (#90). */
  transaction<T>(fn: () => T): T;
}

/** The `settings` table, created by db.ts with the rest of terminal.db's schema, and beside it
 * `user_settings`, where each User's own values are kept under their id (ADR-0021, #63). */
export const SETTINGS_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS settings (
  name TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS user_settings (
  user_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, name)
);
`;

/** A SettingsStore over the `settings` and `user_settings` tables of an open terminal.db. */
export function openSettingsStore(db: Database.Database): SettingsStore {
  const getStmt = db.prepare("SELECT value FROM settings WHERE name = ?");
  const setStmt = db.prepare(
    "INSERT INTO settings (name, value) VALUES (?, ?) " +
      "ON CONFLICT(name) DO UPDATE SET value = excluded.value, updated_at = datetime('now')"
  );
  const deleteStmt = db.prepare("DELETE FROM settings WHERE name = ?");
  const getUserStmt = db.prepare("SELECT value FROM user_settings WHERE user_id = ? AND name = ?");
  const setUserStmt = db.prepare(
    "INSERT INTO user_settings (user_id, name, value) VALUES (?, ?, ?) " +
      "ON CONFLICT(user_id, name) DO UPDATE SET value = excluded.value, updated_at = datetime('now')"
  );
  const deleteUserStmt = db.prepare("DELETE FROM user_settings WHERE user_id = ? AND name = ?");
  const usersWithStmt = db.prepare("SELECT user_id AS userId, value FROM user_settings WHERE name = ? ORDER BY user_id");
  return {
    get: (name) => (getStmt.get(name) as { value: string } | undefined)?.value,
    set: (name, value) => void setStmt.run(name, value),
    delete: (name) => void deleteStmt.run(name),
    getForUser: (userId, name) => (getUserStmt.get(userId, name) as { value: string } | undefined)?.value,
    setForUser: (userId, name, value) => void setUserStmt.run(userId, name, value),
    deleteForUser: (userId, name) => void deleteUserStmt.run(userId, name),
    usersWith: (name) => usersWithStmt.all(name) as Array<{ userId: number; value: string }>,
    transaction: (fn) => db.transaction(fn)(),
  };
}

/** A SettingsStore over `values`, for tests that need no terminal.db: a server-wide value is kept
 * under its name, and a User's own under `<userId>:<name>`. */
export function memorySettingsStore(values: Map<string, string> = new Map()): SettingsStore {
  const own = (userId: number, name: string) => `${userId}:${name}`;
  return {
    get: (name) => values.get(name),
    set: (name, value) => void values.set(name, value),
    delete: (name) => void values.delete(name),
    getForUser: (userId, name) => values.get(own(userId, name)),
    setForUser: (userId, name, value) => void values.set(own(userId, name), value),
    deleteForUser: (userId, name) => void values.delete(own(userId, name)),
    usersWith: (name) =>
      [...values]
        .map(([key, value]) => ({ match: /^(\d+):(.*)$/s.exec(key), value }))
        .filter(({ match }) => match?.[2] === name)
        .map(({ match, value }) => ({ userId: Number(match![1]), value }))
        .sort((a, b) => a.userId - b.userId),
    transaction: (fn) => {
      const before = new Map(values);
      try {
        return fn();
      } catch (error) {
        values.clear();
        for (const [key, value] of before) values.set(key, value);
        throw error;
      }
    },
  };
}

/** Recorded in `settings` once moveUsersOwnSettings has run, so it runs only once. */
const USERS_OWN_SETTINGS_MOVED = "migration.usersOwnSettings";

/**
 * Gives the first Admin, the upgraded Owner Account they belonged to, a copy of what was stored
 * server-wide before each User had their own (#63): the Markers, the Trading Switch and every
 * Trade Grant. db.ts runs it at start-up, and it copies only once, so a value the first Admin later
 * clears isn't brought back. The server-wide rows stay where they were, unread, so a server rolled
 * back to before #63 still finds them, with the Trading Switch as it was rather than back on.
 */
export function moveUsersOwnSettings(db: Database.Database): void {
  // The LLM Provider's Settings became each User's later, and moveLlmProviderToFirstAdmin copies them.
  const perUser = perUserSettingNames().filter((name) => !llmProviderSettingNames().includes(name));
  const names = [...MARKERS, ...perUser].map((name) => `'${name}'`).join(", ");
  const owned = `name IN (${names}) OR name GLOB 'plugin.*.${TRADE_GRANT_KEY}'`;
  db.transaction(() => {
    if (db.prepare("SELECT 1 FROM settings WHERE name = ?").get(USERS_OWN_SETTINGS_MOVED)) return;
    db.prepare(
      `INSERT OR IGNORE INTO user_settings (user_id, name, value, updated_at)
       SELECT ?, name, value, updated_at FROM settings WHERE ${owned}`
    ).run(FIRST_ADMIN_ID);
    db.prepare("INSERT INTO settings (name, value) VALUES (?, ?)").run(USERS_OWN_SETTINGS_MOVED, new Date().toISOString());
  })();
}

/** Recorded in `settings` once moveLlmProviderToFirstAdmin has run, so it runs only once. */
const LLM_PROVIDER_MOVED = "migration.usersOwnLlmProvider";

/**
 * Gives the first Admin, the upgraded Owner Account, a copy of the LLM Provider stored
 * server-wide before each User had their own (#69): every LLM Provider Setting and Provider
 * Sign-in. db.ts runs it at start-up, and it copies only once and never over a value they
 * already have. As with moveUsersOwnSettings, the server-wide rows stay where they were, unread,
 * for a server rolled back to before #69.
 */
export function moveLlmProviderToFirstAdmin(db: Database.Database): void {
  const names = llmProviderSettingNames().map((name) => `'${name}'`).join(", ");
  const owned = `name IN (${names}) OR name GLOB '${providerSignInName("*")}'`;
  db.transaction(() => {
    if (db.prepare("SELECT 1 FROM settings WHERE name = ?").get(LLM_PROVIDER_MOVED)) return;
    db.prepare(
      `INSERT OR IGNORE INTO user_settings (user_id, name, value, updated_at)
       SELECT ?, name, value, updated_at FROM settings WHERE ${owned}`
    ).run(FIRST_ADMIN_ID);
    db.prepare("INSERT INTO settings (name, value) VALUES (?, ?)").run(LLM_PROVIDER_MOVED, new Date().toISOString());
  })();
}

/** The LLM Provider's Settings (#69): the per-User ones whose env var is the first Admin's. */
function llmProviderSettingNames(): SettingName[] {
  return (Object.keys(SETTINGS) as SettingName[]).filter((name) => {
    const definition: SettingDefinition = SETTINGS[name];
    return definition.firstAdminEnv === true;
  });
}

let store: SettingsStore | null = null;

/** Attaches the store stored values are read from and written to (index.ts does this at
 * startup). With none attached, Settings resolve from env and defaults only. */
export function setSettingsStore(next: SettingsStore | null): void {
  store = next;
}

/** Runs `fn` as one change in the attached store, so a write that fails undoes the ones before
 * it (#90); with no store attached, just runs it. */
export function inSettingsTransaction<T>(fn: () => T): T {
  return store ? store.transaction(fn) : fn();
}

/** Whether a Setting is each User's own, so it is read and written by naming the User. */
export function isPerUser(name: SettingName): boolean {
  const definition: SettingDefinition = SETTINGS[name];
  return definition.perUser === true;
}

function perUserSettingNames(): SettingName[] {
  return (Object.keys(SETTINGS) as SettingName[]).filter(isPerUser);
}

/** The User a per-User Setting is read or written for. Naming none is a mistake in the caller. */
function ownerOf(name: SettingName, userId: number | undefined): number {
  if (userId === undefined) throw new Error(`${name} is each User's own: name the User whose it is.`);
  return userId;
}

/** Resolves one Setting (env > stored > default) and reports its Setting Source. A per-User
 * Setting's stored value is `userId`'s, and it can't be resolved without one. */
export function resolveSetting(name: SettingName, userId?: number): ResolvedSetting {
  const definition: SettingDefinition = SETTINGS[name];
  const envApplies = !definition.firstAdminEnv || ownerOf(name, userId) === FIRST_ADMIN_ID;
  const env = process.env[name];
  if (env && envApplies) return { name, value: env, source: "env" };
  const stored = isPerUser(name) ? store?.getForUser(ownerOf(name, userId), name) : store?.get(name);
  if (stored) return { name, value: stored, source: "stored" };
  return { name, value: definition.default, source: "default" };
}

/** A Setting's value type: always a string when it has a default, else possibly undefined. */
export type SettingValue<N extends SettingName> = (typeof SETTINGS)[N] extends { default: string }
  ? string
  : string | undefined;

/** The resolved value of one Setting, or undefined when it has none. */
export function getSetting<N extends SettingName>(name: N, userId?: number): SettingValue<N> {
  return resolveSetting(name, userId).value as SettingValue<N>;
}

/** The Sign-up modes this server offers (ADR-0021): Closed (#67), Invite (#70) and Open (#71). */
export const SIGN_UP_MODES = ["closed", "invite", "open"] as const;
export type SignUpMode = (typeof SIGN_UP_MODES)[number];

/** Who can get an account (ADR-0021). A value this server doesn't offer, as from env, is Closed. */
export function signUpMode(): SignUpMode {
  const value = getSetting("SIGN_UP_MODE");
  return (SIGN_UP_MODES as readonly string[]).includes(value) ? (value as SignUpMode) : "closed";
}

/** The most Users Open sign-up makes room for (#71), or null for no maximum. A value that isn't a
 * whole number above 0, as from env, is no maximum. */
export function maxUsers(): number | null {
  const value = getSetting("MAX_USERS");
  return value !== undefined && isMaxUsersValue(value) ? Number(value) : null;
}

/** Whether a MAX_USERS value is one maxUsers() reads: a whole number from 1 to 999,999,999. */
export function isMaxUsersValue(value: string): boolean {
  return /^[1-9]\d{0,8}$/.test(value);
}

/** Whether Shared AI is on (ADR-0021, #69): a User without an LLM Provider of their own may use
 * the server's. Anything but a yes is off. */
export function sharedAi(): boolean {
  return parseFlag(getSetting("SHARED_AI")) === true;
}

/** Every UI-editable Setting, resolved as `userId` has it, with whether it is a secret and its tier. */
export function listSettings(userId: number): Array<ResolvedSetting & { secret: boolean; tier: SettingTier }> {
  return (Object.keys(SETTINGS) as SettingName[]).map((name) => {
    const definition: SettingDefinition = SETTINGS[name];
    return { ...resolveSetting(name, userId), secret: definition.secret ?? false, tier: definition.tier };
  });
}

/** Whether a name is one of the UI-editable Settings. */
export function isSettingName(name: string): name is SettingName {
  return Object.prototype.hasOwnProperty.call(SETTINGS, name);
}

/** Saves a stored value, `userId`'s own for a per-User Setting. An empty value clears it. It
 * takes effect on the next read, unless an env var of the same name is set, which always wins. */
export function setStoredSetting(name: SettingName, value: string, userId?: number): void {
  if (value === "") return clearStoredSetting(name, userId);
  if (isPerUser(name)) requireStore(name).setForUser(ownerOf(name, userId), name, value);
  else requireStore(name).set(name, value);
}

/** Removes a stored value (`userId`'s, for a per-User Setting), so the Setting falls back to env
 * or its default. */
export function clearStoredSetting(name: SettingName, userId?: number): void {
  if (isPerUser(name)) requireStore(name).deleteForUser(ownerOf(name, userId), name);
  else requireStore(name).delete(name);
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

// Per-user Plugin Settings (Plugin API 2.6.0, ADR-0021, #65): a Setting a Plugin declares
// `perUser`, such as a Broker's credentials, is each User's own, stored as `plugin.<id>.<key>`
// among that User's values in `user_settings`. Its env var is the first Admin's value only: one
// person's credentials in the environment must never become every User's.

/**
 * Resolves one of a Plugin's per-user Settings as `userId` has it: for the first Admin, its env
 * var, then their stored value; for anyone else, their stored value; then `fallback`. With no
 * User, `fallback`. `accept` is as for resolvePluginSetting.
 */
export function resolveUserPluginSetting(
  pluginId: string,
  key: string,
  accept: (raw: string) => string | undefined,
  fallback: string | undefined,
  userId: number | undefined
): ResolvedPluginSetting {
  if (userId === FIRST_ADMIN_ID) {
    const raw = process.env[pluginSettingEnvVar(pluginId, key)];
    const env = raw ? accept(raw) : undefined;
    if (env !== undefined) return { value: env, source: "env" };
  }
  const storedRaw = userId === undefined ? undefined : store?.getForUser(userId, pluginSettingName(pluginId, key));
  const stored = storedRaw ? accept(storedRaw) : undefined;
  if (stored !== undefined) return { value: stored, source: "stored" };
  return { value: fallback, source: "default" };
}

/** Stores `userId`'s own value of one of a Plugin's per-user Settings; "" clears it. */
export function setStoredUserPluginSetting(userId: number, pluginId: string, key: string, value: string): void {
  const name = pluginSettingName(pluginId, key);
  if (!store) throw new Error(`Can't change ${name}: no Settings store is attached.`);
  if (value === "") store.deleteForUser(userId, name);
  else store.setForUser(userId, name, value);
}

/**
 * Gives the first Admin, the upgraded Owner Account, a copy of a Plugin Setting's server-wide
 * stored value once the Plugin declares it per-user (#65): the credentials the owner saved
 * before there were Users stay theirs. It copies once per Setting (guarded by a
 * `migration.perUser.plugin.<id>.<key>` row), so a value the first Admin later clears isn't
 * brought back, and never over a value they already have. As with moveUsersOwnSettings, the
 * server-wide row stays where it was, unread, for a server rolled back to before #65.
 */
export function movePluginSettingToFirstAdmin(pluginId: string, key: string): void {
  if (!store) return;
  const name = pluginSettingName(pluginId, key);
  const guard = `migration.perUser.${name}`;
  if (store.get(guard)) return;
  const value = store.get(name);
  if (value && store.getForUser(FIRST_ADMIN_ID, name) === undefined) store.setForUser(FIRST_ADMIN_ID, name, value);
  store.set(guard, new Date().toISOString());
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

// Trade Grants (ADR-0011, eodgooch/OpenTerminal#203): whether a User lets a Plugin that declared it trades place,
// replace and cancel orders through the core on their own Portfolios, stored as
// `plugin.<id>.tradeGrant` ("true" or "false") among that User's values in `user_settings`
// (ADR-0021, #63): each User gives or revokes their own, and one User's grant lets the Plugin
// trade only that User's Portfolios. Off unless stored as on: there is deliberately no env var
// and no default from the plugins config, so only the User, on the Plugins page, grants one. The
// capital G keeps it apart from a Plugin's own Settings, whose keys are lower-case. Read on every
// call and never cached, so a revoked grant stops the Plugin's very next call.

const TRADE_GRANT_KEY = "tradeGrant";

/** Where a Plugin's Trade Grant is stored: `plugin.<id>.tradeGrant`. */
export function tradeGrantName(pluginId: string): string {
  return pluginSettingName(pluginId, TRADE_GRANT_KEY);
}

/** Whether the User has given a Plugin a Trade Grant. Anything but a stored yes is no. */
export function getTradeGrant(userId: number, pluginId: string): boolean {
  return parseFlag(store?.getForUser(userId, tradeGrantName(pluginId))) === true;
}

/** Gives or revokes the User's Trade Grant to a Plugin. It applies to the Plugin's next call. */
export function setTradeGrant(userId: number, pluginId: string, granted: boolean): void {
  const name = tradeGrantName(pluginId);
  if (!store) throw new Error(`Can't change ${name}: no Settings store is attached.`);
  store.setForUser(userId, name, String(granted));
}

/** The Users who have given a Plugin a Trade Grant, by id, lowest first. */
export function usersGrantingTrade(pluginId: string): number[] {
  return (store?.usersWith(tradeGrantName(pluginId)) ?? []).filter((u) => parseFlag(u.value) === true).map((u) => u.userId);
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
// Each User has their own (ADR-0021, #63), kept among their values in `user_settings`, so each
// User gets their own Setup Wizard and Tour.

/** Every Marker, by name. */
export const MARKERS = ["setup.completedAt", "tour.completedAt"] as const;

export type MarkerName = (typeof MARKERS)[number];

/** Whether a name is one of the Markers. */
export function isMarkerName(name: string): name is MarkerName {
  return (MARKERS as readonly string[]).includes(name);
}

/** When the User's Marker was set (an ISO 8601 time), or undefined if it never was. */
export function getMarker(userId: number, name: MarkerName): string | undefined {
  return store?.getForUser(userId, name) || undefined;
}

/** Sets the User's Marker to `at` (now by default) and returns the stored ISO 8601 time. */
export function setMarker(userId: number, name: MarkerName, at: Date = new Date()): string {
  if (!store) throw new Error(`Can't set ${name}: no Settings store is attached.`);
  const value = at.toISOString();
  store.setForUser(userId, name, value);
  return value;
}

// Provider Sign-ins (ADR-0014, eodgooch/OpenTerminal#237): the credentials an LLM Provider holds when the user signs
// in to an account instead of pasting an API key (today only `openai-codex`). Each is stored as
// one JSON value under `providerSignIn.<provider>` among its User's values in `user_settings`:
// like the rest of the LLM Provider, each User has their own (ADR-0021, #69). Like a Marker, it
// isn't a Setting: no env var overrides it (its tokens renew themselves, so a fixed env value
// would go stale), and the Settings API never lists or writes it. Its shape belongs to
// llm/providerSignIn.ts, which is the only reader and writer.

/** Where an LLM Provider's Provider Sign-in is stored: `providerSignIn.<provider>`. */
export function providerSignInName(provider: string): string {
  return `providerSignIn.${provider}`;
}

/** The User's stored Provider Sign-in for an LLM Provider, as its raw JSON, or undefined. */
export function getStoredProviderSignIn(userId: number, provider: string): string | undefined {
  return store?.getForUser(userId, providerSignInName(provider)) || undefined;
}

/** Stores the User's Provider Sign-in for an LLM Provider, replacing any they had. */
export function setStoredProviderSignIn(userId: number, provider: string, json: string): void {
  const name = providerSignInName(provider);
  if (!store) throw new Error(`Can't change ${name}: no Settings store is attached.`);
  store.setForUser(userId, name, json);
}

/** Deletes the User's Provider Sign-in for an LLM Provider. */
export function deleteStoredProviderSignIn(userId: number, provider: string): void {
  const name = providerSignInName(provider);
  if (!store) throw new Error(`Can't change ${name}: no Settings store is attached.`);
  store.deleteForUser(userId, name);
}
