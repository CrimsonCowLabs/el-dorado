// Users (ADR-0021, #60): the people who sign in to the web app, some of them Admins. The
// `users` table replaces the Owner Account's `owner_account` (ADR-0016); passkeys and Web
// Sessions belong to a User; and every table of personal data carries the `user_id` of the
// User it belongs to.
//
// This module holds the schema and the upgrade from an Owner Account. The sign-in itself is
// ownerAccount.ts and passkeys.ts, which call migrateToUsers() on the database they are given,
// as db.ts does at start-up, so whichever runs first upgrades it and the rest find it done.
//
// Stage 1 of 3: `user_id` is filled with the first Admin by default (USER_ID_COLUMN), so code
// that doesn't name a User yet writes rows that are the first Admin's. Stage 2 scopes every
// query by it, and stage 3 drops the default.
import type Database from "better-sqlite3";

export type UserRole = "admin" | "user";

/** A User as the API sees one: never the password or its hash. */
export interface User {
  id: number;
  username: string;
  role: UserRole;
}

/**
 * The first Admin's id: the upgraded Owner Account, or the first User made at /setup, which is
 * always given this id. Every owned table's `user_id` defaults to it, and a call with `API_KEY`
 * and no Web Session acts as it (auth.ts).
 */
export const FIRST_ADMIN_ID = 1;

/**
 * The `user_id` column of a table of personal data (ADR-0021). Not a foreign key yet: rows are
 * written before the first User exists (the "Main" Portfolio db.ts makes on a fresh database),
 * and ADD COLUMN can't add a REFERENCES column with a default while foreign keys are on.
 */
export const USER_ID_COLUMN_DDL = `user_id INTEGER NOT NULL DEFAULT ${FIRST_ADMIN_ID}`;

/** Adds `user_id` to a table of personal data that lacks it; every existing row becomes the
 * first Admin's. A no-op once it is there. */
export function addUserIdColumn(db: Database.Database, table: string): void {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!columns.some((c) => c.name === "user_id")) db.exec(`ALTER TABLE ${table} ADD COLUMN ${USER_ID_COLUMN_DDL}`);
}

// Usernames are unique compared case-insensitively (ADR-0021). `disabled` is for an Admin
// disabling a User, which isn't built yet: nothing sets it. `passkey_user_handle` is the WebAuthn
// user id every one of the User's passkeys is registered under, made with the first.
const USERS_TABLE_SQL = (name: string) => `
CREATE TABLE IF NOT EXISTS ${name} (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL COLLATE NOCASE UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin','user')),
  disabled INTEGER NOT NULL DEFAULT 0 CHECK (disabled IN (0,1)),
  created_at TEXT NOT NULL,
  password_changed_at TEXT NOT NULL,
  passkey_user_handle TEXT UNIQUE
)`;

const WEB_SESSIONS_TABLE_SQL = (name: string) => `
CREATE TABLE IF NOT EXISTS ${name} (
  id_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
)`;

// Only public-key credentials: a passkey's private key never leaves the User's device.
const PASSKEYS_TABLE_SQL = (name: string) => `
CREATE TABLE IF NOT EXISTS ${name} (
  credential_id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  public_key BLOB NOT NULL,
  counter INTEGER NOT NULL,
  transports TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  name TEXT NOT NULL DEFAULT ''
)`;

const tableExists = (db: Database.Database, name: string) =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined;

const columnsOf = (db: Database.Database, table: string) =>
  new Set((db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name));

/**
 * Makes the Users tables, upgrading a database from before them (ADR-0021): the Owner Account
 * becomes the first User and an Admin (FIRST_ADMIN_ID) with its username, password hash and
 * dates unchanged, its passkeys (and their WebAuthn user handle) and Web Sessions become that
 * User's, and `owner_account`, `owner_passkeys` and `owner_passkey_user` are dropped. Sessions or
 * passkeys with no Owner Account to belong to are dropped with them. Runs as one transaction with
 * foreign keys off, the way db.ts rebuilds a table, and is a no-op once done.
 */
export function migrateToUsers(db: Database.Database): void {
  const hasOwnerAccount = tableExists(db, "owner_account");
  const hasOldSessions = tableExists(db, "web_sessions") && !columnsOf(db, "web_sessions").has("user_id");
  const hasOldPasskeys = tableExists(db, "owner_passkeys");
  const hasOldUserHandle = tableExists(db, "owner_passkey_user");

  if (!hasOwnerAccount && !hasOldSessions && !hasOldPasskeys && !hasOldUserHandle) {
    db.exec(`${USERS_TABLE_SQL("users")}; ${WEB_SESSIONS_TABLE_SQL("web_sessions")}; ${PASSKEYS_TABLE_SQL("passkeys")};`);
    return;
  }

  const foreignKeys = db.pragma("foreign_keys", { simple: true }) as number;
  db.pragma("foreign_keys = OFF");
  try {
    db.transaction(() => {
      db.exec(USERS_TABLE_SQL("users"));
      // An owner is moved only into an empty users table, so a half-done upgrade can't make two.
      const noUsers = (db.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number }).n === 0;
      if (hasOwnerAccount && noUsers) {
        const handle = hasOldUserHandle ? "(SELECT user_handle FROM owner_passkey_user WHERE id = 1)" : "NULL";
        db.prepare(
          `INSERT INTO users (id, username, password_hash, role, created_at, password_changed_at, passkey_user_handle)
           SELECT ?, username, password_hash, 'admin', created_at, password_changed_at, ${handle} FROM owner_account WHERE id = 1`
        ).run(FIRST_ADMIN_ID);
      }
      // Rows are kept only when the User they now belong to exists.
      const owner = `(SELECT id FROM users WHERE id = ${FIRST_ADMIN_ID})`;

      if (hasOldSessions) {
        db.exec(`
          ${WEB_SESSIONS_TABLE_SQL("web_sessions_with_user")};
          INSERT INTO web_sessions_with_user (id_hash, user_id, created_at, expires_at)
            SELECT id_hash, ${owner}, created_at, expires_at FROM web_sessions WHERE ${owner} IS NOT NULL;
          DROP TABLE web_sessions;
          ALTER TABLE web_sessions_with_user RENAME TO web_sessions;
        `);
      } else {
        db.exec(WEB_SESSIONS_TABLE_SQL("web_sessions"));
      }

      db.exec(PASSKEYS_TABLE_SQL("passkeys"));
      if (hasOldPasskeys) {
        // Passkeys from before #19 have no name; openPasskeys names them.
        const name = columnsOf(db, "owner_passkeys").has("name") ? "name" : "''";
        db.exec(`
          INSERT INTO passkeys (credential_id, user_id, public_key, counter, transports, created_at, last_used_at, name)
            SELECT credential_id, ${owner}, public_key, counter, transports, created_at, last_used_at, ${name}
            FROM owner_passkeys WHERE ${owner} IS NOT NULL ORDER BY created_at, rowid;
          DROP TABLE owner_passkeys;
        `);
      }

      if (hasOldUserHandle) db.exec("DROP TABLE owner_passkey_user");
      if (hasOwnerAccount) db.exec("DROP TABLE owner_account");

      const broken = db.pragma("foreign_key_check") as unknown[];
      if (broken.length > 0) throw new Error(`the Users migration broke ${broken.length} foreign key(s)`);
    })();
  } finally {
    if (foreignKeys) db.pragma("foreign_keys = ON");
  }
}
