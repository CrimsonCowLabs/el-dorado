// The Users who sign in to the web app (ADR-0021; ADR-0016 set the rules for the one Owner
// Account they replaced, #17, and see users.ts for the tables): a User's username and password,
// and the Web Sessions a sign-in opens, each belonging to its User. Both live in terminal.db beside the User's other data. Only the first
// User, an Admin, can be made so far, at /setup. The password is kept only as a salted scrypt
// hash, and a session only as a SHA-256 of its id, so a copy of the database neither reveals the
// password nor signs anyone in.
//
// A passkey (#18) is a second way to verify a User; it opens a session with the same
// createSession(), so nothing here assumes the password was what signed in.
import Database from "better-sqlite3";
import { createHash, randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";
import { FIRST_ADMIN_ID, migrateToUsers, type User, type UserRole } from "./users.js";

/** Thrown by create() when a User already exists: the Setup Wizard makes only the first one. */
export class FirstUserExistsError extends Error {
  constructor() {
    super("El Dorado already has its first User. Sign in instead.");
    this.name = "FirstUserExistsError";
  }
}

export interface WebSession {
  /** The opaque random id the session cookie holds. Only returned when the session opens. */
  id: string;
  expiresAt: string;
}

/** A live Web Session: when it expires and whose it is. */
export interface SessionCheck {
  expiresAt: string;
  user: User;
}

export interface UserStore {
  /** Whether any User exists, so /setup is done. */
  exists(): boolean;
  /** The User, or undefined when there is no such User. Never the password. */
  user(id: number): User | undefined;
  /** The first Admin (ADR-0021), or undefined before /setup: whom reset-password resets. */
  firstAdmin(): User | undefined;
  /** Creates the first User, an Admin. Throws FirstUserExistsError when one already exists. */
  create(username: string, password: string): Promise<User>;
  /** The User with this username (compared case-insensitively) and password, or null. */
  verify(username: string, password: string): Promise<User | null>;
  /** Replaces the User's password (and username, when given) and ends every one of their Web
   * Sessions. */
  setPassword(userId: number, password: string, username?: string): Promise<void>;
  /** A User's own password change from Settings (#19): replaces the password and ends every
   * one of their Web Sessions except `currentSessionId`, which stays signed in. The caller
   * checks who asked. */
  changePassword(userId: number, password: string, currentSessionId: string): Promise<void>;
  createSession(userId: number): WebSession;
  /** The session's expiry and User, or null when the id is unknown, ended or expired. */
  checkSession(id: string): SessionCheck | null;
  endSession(id: string): void;
  /** Ends every other Web Session of this session's User (#19); how many were ended. */
  endOtherSessions(currentSessionId: string): number;
}

export const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 1024;
const MAX_USERNAME_LENGTH = 64;

/** Why a new username and password can't be used, or null when they can. The username is
 * trimmed before it is stored (see normalizeUsername). */
export function credentialsProblem(username: unknown, password: unknown): string | null {
  if (typeof username !== "string" || typeof password !== "string") return "Enter a username and a password.";
  const name = normalizeUsername(username);
  if (!name) return "Enter a username.";
  if (name.length > MAX_USERNAME_LENGTH) return `Use a username of at most ${MAX_USERNAME_LENGTH} characters.`;
  if (/[\u0000-\u001f\u007f]/.test(name)) return "Use a username without control characters.";
  return passwordProblem(password);
}

/** Why a new password can't be used, or null when it can. */
export function passwordProblem(password: unknown): string | null {
  if (typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH) {
    return `Use a password of at least ${MIN_PASSWORD_LENGTH} characters.`;
  }
  if (password.length > MAX_PASSWORD_LENGTH) return `Use a password of at most ${MAX_PASSWORD_LENGTH} characters.`;
  return null;
}

export function normalizeUsername(username: string): string {
  return username.trim();
}

export const DEFAULT_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** scrypt's N. 2^15 with r=8 is OWASP's minimum recommendation and takes ~50-100 ms. */
const DEFAULT_SCRYPT_COST = 2 ** 15;
const SCRYPT_BLOCK_SIZE = 8;
const SCRYPT_PARALLELIZATION = 1;
const KEY_LENGTH = 64;

function scryptAsync(password: string, salt: Buffer, keylen: number, options: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keylen, options, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

function scryptOptions(N: number, r: number, p: number): ScryptOptions {
  // Node refuses N=2^15, r=8 under its default 32 MiB maxmem, which this needs exactly.
  return { N, r, p, maxmem: 256 * N * r };
}

/** `scrypt$N$r$p$salt$hash`, base64url: the parameters travel with the hash, so the cost can
 * be raised later without breaking a stored one. */
export async function hashPassword(password: string, cost = DEFAULT_SCRYPT_COST): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(
    password,
    salt,
    KEY_LENGTH,
    scryptOptions(cost, SCRYPT_BLOCK_SIZE, SCRYPT_PARALLELIZATION)
  );
  return ["scrypt", cost, SCRYPT_BLOCK_SIZE, SCRYPT_PARALLELIZATION, salt.toString("base64url"), key.toString("base64url")].join("$");
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, n, r, p, salt, hash] = stored.split("$");
  if (scheme !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "base64url");
  const actual = await scryptAsync(
    password,
    Buffer.from(salt, "base64url"),
    expected.length,
    scryptOptions(Number(n), Number(r), Number(p))
  );
  return timingSafeEqual(actual, expected);
}

function hashSessionId(id: string): string {
  return createHash("sha256").update(id).digest("hex");
}

export function openUserStore(
  db: Database.Database,
  {
    now = Date.now,
    sessionTtlMs = DEFAULT_SESSION_TTL_MS,
    scryptCost = DEFAULT_SCRYPT_COST,
  }: { now?: () => number; sessionTtlMs?: number; scryptCost?: number } = {}
): UserStore {
  migrateToUsers(db);

  const USER_COLUMNS = "id, username, role";
  const countUsers = db.prepare("SELECT COUNT(*) AS n FROM users");
  const getUser = db.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE id = ?`);
  const getFirstAdmin = db.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE role = 'admin' ORDER BY id LIMIT 1`);
  const getByUsername = db.prepare(`SELECT ${USER_COLUMNS}, password_hash FROM users WHERE username = ?`);
  const insertFirstUser = db.prepare(
    "INSERT INTO users (id, username, password_hash, role, created_at, password_changed_at) VALUES (?, ?, ?, 'admin', ?, ?)"
  );
  const updatePassword = db.prepare("UPDATE users SET username = ?, password_hash = ?, password_changed_at = ? WHERE id = ?");
  const insertSession = db.prepare("INSERT INTO web_sessions (id_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)");
  const getSession = db.prepare(
    "SELECT s.expires_at, u.id, u.username, u.role FROM web_sessions s JOIN users u ON u.id = s.user_id WHERE s.id_hash = ?"
  );
  const deleteSession = db.prepare("DELETE FROM web_sessions WHERE id_hash = ?");
  const deleteUserSessions = db.prepare("DELETE FROM web_sessions WHERE user_id = ?");
  const deleteUserSessionsBut = db.prepare("DELETE FROM web_sessions WHERE user_id = ? AND id_hash <> ?");
  const deleteExpired = db.prepare("DELETE FROM web_sessions WHERE expires_at <= ?");

  type UserRow = { id: number; username: string; role: UserRole };
  const toUser = (row: UserRow): User => ({ id: row.id, username: row.username, role: row.role });
  const user = (id: number) => {
    const row = getUser.get(id) as UserRow | undefined;
    return row && toUser(row);
  };
  const exists = () => (countUsers.get() as { n: number }).n > 0;
  const isoNow = () => new Date(now()).toISOString();

  // Hashed when no User has the username, so a wrong username takes as long to refuse as a
  // wrong password and the response time doesn't tell which was wrong.
  let decoyHash: Promise<string> | null = null;

  return {
    exists,
    user,
    firstAdmin() {
      const row = getFirstAdmin.get() as UserRow | undefined;
      return row && toUser(row);
    },

    async create(username, password) {
      if (exists()) throw new FirstUserExistsError();
      const hash = await hashPassword(password, scryptCost);
      const at = isoNow();
      try {
        insertFirstUser.run(FIRST_ADMIN_ID, normalizeUsername(username), hash, at, at);
      } catch (err) {
        // Two creates racing past the check above: the fixed id lets only one in.
        if (exists()) throw new FirstUserExistsError();
        throw err;
      }
      return user(FIRST_ADMIN_ID)!;
    },

    async verify(username, password) {
      const row = getByUsername.get(normalizeUsername(username)) as
        | (UserRow & { password_hash: string })
        | undefined;
      if (!row) {
        decoyHash ??= hashPassword("decoy", scryptCost);
        await verifyPassword(password, await decoyHash);
        return null;
      }
      return (await verifyPassword(password, row.password_hash)) ? toUser(row) : null;
    },

    async setPassword(userId, password, username) {
      const current = user(userId);
      if (!current) throw new Error("There is no such User.");
      const hash = await hashPassword(password, scryptCost);
      db.transaction(() => {
        updatePassword.run(username === undefined ? current.username : normalizeUsername(username), hash, isoNow(), userId);
        deleteUserSessions.run(userId);
      })();
    },

    async changePassword(userId, password, currentSessionId) {
      const current = user(userId);
      if (!current) throw new Error("There is no such User.");
      const hash = await hashPassword(password, scryptCost);
      db.transaction(() => {
        updatePassword.run(current.username, hash, isoNow(), userId);
        deleteUserSessionsBut.run(userId, hashSessionId(currentSessionId));
      })();
    },

    endOtherSessions(currentSessionId) {
      const row = getSession.get(hashSessionId(currentSessionId)) as { id: number } | undefined;
      return row ? deleteUserSessionsBut.run(row.id, hashSessionId(currentSessionId)).changes : 0;
    },

    createSession(userId) {
      deleteExpired.run(isoNow());
      const id = randomBytes(32).toString("base64url");
      const expiresAt = new Date(now() + sessionTtlMs).toISOString();
      insertSession.run(hashSessionId(id), userId, isoNow(), expiresAt);
      return { id, expiresAt };
    },

    checkSession(id) {
      if (!id) return null;
      const row = getSession.get(hashSessionId(id)) as (UserRow & { expires_at: string }) | undefined;
      if (!row) return null;
      if (Date.parse(row.expires_at) <= now()) {
        deleteSession.run(hashSessionId(id));
        return null;
      }
      return { expiresAt: row.expires_at, user: toUser(row) };
    },

    endSession(id) {
      deleteSession.run(hashSessionId(id));
    },
  };
}
