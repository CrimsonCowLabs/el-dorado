// @ts-check
// Where the check script's credentials come from (#114): the first Admin's tastytrade Plugin
// Settings, the same User whose production pair the tastytrade Market Data Source signs in with
// (`getSetting(key, { server: true })`). Each resolves as the server resolves a per-user Plugin
// Setting for the first Admin (server/src/config.ts, resolveUserPluginSetting): the env var
// ELDORADO_PLUGIN_TASTYTRADE_<KEY> if it is set and not empty, else the value stored for user id
// 1 under `plugin.tastytrade.<key>` in `user_settings`, in DATA_DIR/terminal.db. The database is
// opened read-only, and only if an env var leaves something to read.
import Database from "better-sqlite3";
import { join, resolve } from "node:path";
import { errorText } from "./secrets.js";

const PLUGIN_ID = "tastytrade";
/** The first Admin's user id, as server/src/users.ts fixes it (FIRST_ADMIN_ID). */
const FIRST_ADMIN_ID = 1;

/** The Plugin Settings each mode signs in with, and their labels in Settings › tastytrade. */
const SETTINGS = {
  "market-data": {
    clientSecret: { key: "production_client_secret", label: "Production client secret" },
    refreshToken: { key: "production_refresh_token", label: "Production refresh token" },
  },
  "sandbox-orders": {
    clientSecret: { key: "sandbox_client_secret", label: "Sandbox client secret" },
    refreshToken: { key: "sandbox_refresh_token", label: "Sandbox refresh token" },
  },
};
/** @typedef {keyof typeof SETTINGS} Mode */

/** Every credential of either mode: all of them are read, to be kept out of the output. */
const ALL_KEYS = Object.values(SETTINGS).flatMap((pair) => [pair.clientSecret.key, pair.refreshToken.key]);

/** As server/src/config.ts names it (pluginSettingEnvVar). @param {string} key */
const envVar = (key) => `ELDORADO_PLUGIN_${PLUGIN_ID}_${key}`.toUpperCase().replace(/[^A-Z0-9]/g, "_");

/**
 * DATA_DIR as server/src/db.ts resolves it: the env var if set and not empty, else `data` at the
 * repo root. `npm start` and `npm run dev` run the server in `server/`, so a relative DATA_DIR is
 * taken from there, wherever the script was started.
 * @param {string} root
 * @param {NodeJS.ProcessEnv} env
 */
const dataDir = (root, env) => (env.DATA_DIR ? resolve(root, "server", env.DATA_DIR) : join(root, "data"));

/**
 * The first Admin's credentials for `mode`, and every tastytrade credential value read (the other
 * mode's too), all to be cut out of the output. Throws a one-line message naming each missing
 * Setting of the mode's pair.
 * @param {Mode} mode
 * @param {{ root: string; env: NodeJS.ProcessEnv }} where
 */
export function readCredentials(mode, { root, env }) {
  /** @type {Map<string, string>} */
  const values = new Map();
  for (const key of ALL_KEYS) {
    const value = env[envVar(key)];
    if (value) values.set(key, value);
  }
  const { clientSecret, refreshToken } = SETTINGS[mode];
  const unread = ALL_KEYS.filter((key) => !values.has(key));
  // Only the mode's own pair needs terminal.db; the other mode's values are read if it is there.
  const required = unread.includes(clientSecret.key) || unread.includes(refreshToken.key);
  if (unread.length > 0) for (const [key, value] of readStored(join(dataDir(root, env), "terminal.db"), unread, required)) values.set(key, value);

  const missing = [clientSecret, refreshToken].filter(({ key }) => !values.get(key));
  if (missing.length > 0) {
    const names = missing.map(({ key, label }) => `${label} (${key})`).join(" and ");
    throw new Error(`${mode} needs the first Admin's ${names}: save ${missing.length === 1 ? "it" : "them"} in Settings › tastytrade.`);
  }
  return {
    credentials: { clientSecret: /** @type {string} */ (values.get(clientSecret.key)), refreshToken: /** @type {string} */ (values.get(refreshToken.key)) },
    allValues: [...values.values()],
  };
}

/**
 * The first Admin's stored values of `keys`, from terminal.db opened read-only. Unless
 * `required`, a terminal.db that won't open holds none.
 * @param {string} file
 * @param {string[]} keys
 * @param {boolean} required
 * @returns {Array<[string, string]>}
 */
function readStored(file, keys, required) {
  let db;
  try {
    db = new Database(file, { readonly: true, fileMustExist: true });
  } catch (err) {
    if (!required) return [];
    throw new Error(`Couldn't open ${file} read-only (${errorText(err)}): set DATA_DIR to the server's, and save the credentials in Settings › tastytrade.`);
  }
  try {
    let get;
    try {
      get = db.prepare("SELECT value FROM user_settings WHERE user_id = ? AND name = ?").pluck();
    } catch (err) {
      if (!required) return [];
      throw new Error(`Couldn't read Plugin Settings from ${file} (${errorText(err)}): start El Dorado once to bring it up to date.`);
    }
    return keys.flatMap((key) => {
      const value = get.get(FIRST_ADMIN_ID, `plugin.${PLUGIN_ID}.${key}`);
      return typeof value === "string" && value !== "" ? [[key, value]] : [];
    });
  } finally {
    db.close();
  }
}
