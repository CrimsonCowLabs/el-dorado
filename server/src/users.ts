// Users (ADR-0021, #60): the people who sign in to the web app, some of them Admins. The
// `users` table replaced the Owner Account's `owner_account` (ADR-0016); passkeys and Web
// Sessions belong to a User; and every table of personal data carries the `user_id` of the
// User it belongs to.
//
// This module holds the schema and the upgrade from before Users. The sign-in itself is
// userStore.ts and passkeys.ts, which call migrateToUsers() on the database they are given,
// as db.ts does at start-up, so whichever runs first upgrades it and the rest find it done.
//
// `user_id` is required, with no default (#66): every row of personal data is written naming its
// User. A table from before that gains it with the first Admin's id on every existing row
// (addUserIdColumn) and is then rebuilt without the default (requireUserId).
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
 * always given this id. A call with `API_KEY` and no Web Session acts as it (auth.ts).
 */
export const FIRST_ADMIN_ID = 1;

/**
 * The `user_id` column of a table of personal data (ADR-0021): required, with no default (#66).
 * Not a foreign key: a call with `API_KEY` alone acts as the first Admin, and so writes rows that
 * are theirs, before /setup has made them (and db.ts makes the "Main" Portfolio for them on a
 * fresh database).
 */
export const USER_ID_COLUMN_DDL = "user_id INTEGER NOT NULL";

/** How addUserIdColumn adds the column to a table from before Users: ADD COLUMN can't add a NOT
 * NULL column without a default, so it has one until requireUserId drops it. */
const ADDED_USER_ID_COLUMN_DDL = `user_id INTEGER NOT NULL DEFAULT ${FIRST_ADMIN_ID}`;

/** Adds `user_id` to a table of personal data that lacks it; every existing row becomes the
 * first Admin's. A no-op once it is there. requireUserId then drops the default it is added with. */
export function addUserIdColumn(db: Database.Database, table: string): void {
  if (!columnsOf(db, table).has("user_id")) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ADDED_USER_ID_COLUMN_DDL}`);
}

/**
 * Drops the default from a table's `user_id` (#66), which addUserIdColumn added it with (and
 * which a table made between #60 and #66 was created with), so a row written without naming its
 * User is refused. SQLite can't change a column's default in place, so the table is rebuilt the
 * way db.ts rebuilds one: foreign keys off, a copy under a temporary name made from the table's
 * own CREATE TABLE with only the default taken out, every row copied with its id, the old table
 * dropped and the copy renamed, its indexes and triggers made again, all in one transaction, then
 * the foreign keys checked and switched back on. A no-op on a table without the default.
 */
export function requireUserId(db: Database.Database, table: string): void {
  const sql = tableSql(db, table);
  if (!sql?.includes(ADDED_USER_ID_COLUMN_DDL)) return;
  const temporary = `${table}_user_id_required`;
  const createTemporary = sql
    .replace(/^CREATE TABLE\s+(?:"[^"]+"|'[^']+'|`[^`]+`|\[[^\]]+\]|\S+?)\s*\(/i, `CREATE TABLE ${temporary} (`)
    .replace(ADDED_USER_ID_COLUMN_DDL, USER_ID_COLUMN_DDL);
  if (!createTemporary.startsWith(`CREATE TABLE ${temporary} (`)) throw new Error(`can't read ${table}'s CREATE TABLE`);
  // Its indexes and triggers go with the old table, so they are made again on the new one.
  const companions = (
    db.prepare("SELECT sql FROM sqlite_master WHERE tbl_name = ? AND type IN ('index','trigger') AND sql IS NOT NULL").all(table) as Array<{
      sql: string;
    }>
  ).map((row) => row.sql);
  const columns = [...columnsOf(db, table)].map((c) => `"${c}"`).join(", ");
  // DROP TABLE forgets an AUTOINCREMENT table's high-water mark, and the copy would set it to the
  // highest id still there, so an id of a deleted row could be handed out again: it is put back.
  const sequence = tableExists(db, "sqlite_sequence")
    ? (db.prepare("SELECT seq FROM sqlite_sequence WHERE name = ?").get(table) as { seq: number } | undefined)?.seq
    : undefined;

  const foreignKeys = db.pragma("foreign_keys", { simple: true }) as number;
  db.pragma("foreign_keys = OFF");
  try {
    db.transaction(() => {
      db.exec(createTemporary);
      db.exec(`INSERT INTO ${temporary} (${columns}) SELECT ${columns} FROM ${table}`);
      db.exec(`DROP TABLE ${table}`);
      db.exec(`ALTER TABLE ${temporary} RENAME TO ${table}`);
      for (const companion of companions) db.exec(companion);
      if (sequence !== undefined) {
        db.prepare("DELETE FROM sqlite_sequence WHERE name = ?").run(table);
        db.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)").run(table, sequence);
      }
      const broken = db.pragma("foreign_key_check") as unknown[];
      if (broken.length > 0) throw new Error(`requiring ${table}.user_id broke ${broken.length} foreign key(s)`);
    })();
  } finally {
    if (foreignKeys) db.pragma("foreign_keys = ON");
  }
}

// Usernames are unique compared case-insensitively (ADR-0021). An Admin disables a User from
// Settings › Users (#67), who then can't sign in. `must_change_password` is set by an Admin who
// gives a User a temporary password, when adding them or resetting theirs (#67), and cleared when
// the User sets their own. `passkey_user_handle` is the WebAuthn user id every one of the User's
// passkeys is registered under, made with the first. It is added to a users table from before #67
// by migrateToUsers.
const MUST_CHANGE_PASSWORD_DDL = "must_change_password INTEGER NOT NULL DEFAULT 0 CHECK (must_change_password IN (0,1))";

const USERS_TABLE_SQL = (name: string) => `
CREATE TABLE IF NOT EXISTS ${name} (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL COLLATE NOCASE UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin','user')),
  disabled INTEGER NOT NULL DEFAULT 0 CHECK (disabled IN (0,1)),
  created_at TEXT NOT NULL,
  password_changed_at TEXT NOT NULL,
  passkey_user_handle TEXT UNIQUE,
  ${MUST_CHANGE_PASSWORD_DDL}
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

// A User's API Tokens (ADR-0021, #68): only a SHA-256 of each token, which is shown once when it
// is made. `scope` is 'read' (GET only) or 'full'; `expires_at` is null for a token that never
// expires. Like passkeys, they go with their User (ON DELETE CASCADE, and UserStore.remove), and
// UserStore.setDisabled ends them.
const API_TOKENS_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS api_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  scope TEXT NOT NULL CHECK (scope IN ('read','full')),
  created_at TEXT NOT NULL,
  expires_at TEXT,
  last_used_at TEXT
);
CREATE INDEX IF NOT EXISTS api_tokens_user ON api_tokens (user_id)`;

const tableExists = (db: Database.Database, name: string) =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined;

const columnsOf = (db: Database.Database, table: string) =>
  new Set((db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name));

const tableSql = (db: Database.Database, table: string) =>
  (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as { sql: string } | undefined)?.sql;

/**
 * Makes the Users tables, upgrading a database from before them (ADR-0021): the Owner Account
 * becomes the first User and an Admin (FIRST_ADMIN_ID) with its username, password hash and
 * dates unchanged, its passkeys (and their WebAuthn user handle) and Web Sessions become that
 * User's, and `owner_account`, `owner_passkeys` and `owner_passkey_user` are dropped. Sessions or
 * passkeys with no Owner Account to belong to are dropped with them. Runs as one transaction with
 * foreign keys off, the way db.ts rebuilds a table, and is a no-op once done. Also makes the
 * tables added since: API Tokens (#68).
 */
export function migrateToUsers(db: Database.Database): void {
  const hasOwnerAccount = tableExists(db, "owner_account");
  const hasOldSessions = tableExists(db, "web_sessions") && !columnsOf(db, "web_sessions").has("user_id");
  const hasOldPasskeys = tableExists(db, "owner_passkeys");
  const hasOldUserHandle = tableExists(db, "owner_passkey_user");

  if (!hasOwnerAccount && !hasOldSessions && !hasOldPasskeys && !hasOldUserHandle) {
    db.exec(`${USERS_TABLE_SQL("users")}; ${WEB_SESSIONS_TABLE_SQL("web_sessions")}; ${PASSKEYS_TABLE_SQL("passkeys")};`);
    addMustChangePassword(db);
    db.exec(API_TOKENS_TABLE_SQL);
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

      addMustChangePassword(db);
      db.exec(API_TOKENS_TABLE_SQL);

      const broken = db.pragma("foreign_key_check") as unknown[];
      if (broken.length > 0) throw new Error(`the Users migration broke ${broken.length} foreign key(s)`);
    })();
  } finally {
    if (foreignKeys) db.pragma("foreign_keys = ON");
  }
}

/** A users table from before #67 gains `must_change_password`, off for every User. */
function addMustChangePassword(db: Database.Database): void {
  if (!columnsOf(db, "users").has("must_change_password")) db.exec(`ALTER TABLE users ADD COLUMN ${MUST_CHANGE_PASSWORD_DDL}`);
}
