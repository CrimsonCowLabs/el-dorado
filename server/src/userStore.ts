// The Users who sign in to the web app (ADR-0021; ADR-0016 set the rules for the one Owner
// Account they replaced, #17, and see users.ts for the tables): a User's username and password,
// and the Web Sessions a sign-in opens, each belonging to its User. Both live in terminal.db beside
// the User's other data. The first User, an Admin, is made at /setup; an Admin adds, disables,
// deletes, promotes and demotes the rest from Settings › Users (#67), and the server's Admins never
// run out (lastAdminProblem). The password is kept only as a salted scrypt hash, and a session only
// as a SHA-256 of its id, so a copy of the database neither reveals the password nor signs anyone in.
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

/** Thrown by add() when another User has the username, compared case-insensitively. */
export class UsernameTakenError extends Error {
  constructor() {
    super("Another User has that username.");
    this.name = "UsernameTakenError";
  }
}

/** Thrown when a change would leave the server without an Admin it needs (lastAdminProblem). */
export class AdminRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AdminRequiredError";
  }
}

/** Thrown when the User to change doesn't exist. */
export class NoSuchUserError extends Error {
  constructor() {
    super("There is no such User.");
    this.name = "NoSuchUserError";
  }
}

/** A User as Settings › Users lists one (#67): never the password or its hash. */
export interface UserAccount extends User {
  /** An Admin disabled them: they can't sign in, and their Web Sessions ended. */
  disabled: boolean;
  /** They were given a temporary password, and must choose their own at their next sign-in. */
  mustChangePassword: boolean;
  createdAt: string;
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
  /** The User signed in with a temporary password an Admin gave them (#67), and must choose their
   * own before doing anything else. */
  mustChangePassword: boolean;
}

export interface UserStore {
  /** Whether any User exists, so /setup is done. */
  exists(): boolean;
  /** The User, or undefined when there is no such User. Never the password. */
  user(id: number): User | undefined;
  /** The first Admin (ADR-0021), or undefined before /setup: whom reset-password resets by default. */
  firstAdmin(): User | undefined;
  /** The User with this username, compared case-insensitively, or undefined. */
  byUsername(username: string): User | undefined;
  /** Creates the first User, an Admin. Throws FirstUserExistsError when one already exists. */
  create(username: string, password: string): Promise<User>;
  /** Every User, oldest first, for Settings › Users (#67). */
  list(): UserAccount[];
  /** How many Users there are, disabled ones too: what Open sign-up's maximum counts (#71). */
  count(): number;
  /** Whether an Admin disabled the User (#67), so they can't sign in. */
  isDisabled(userId: number): boolean;
  /**
   * An Admin adds a User (#67) with a temporary password they must change at their first sign-in.
   * `alsoDo` runs in the same transaction, with the new User, to give them what every User starts
   * with. Throws UsernameTakenError when another User has the username.
   */
  add(username: string, password: string, role: UserRole, alsoDo?: (user: User) => void): Promise<User>;
  /**
   * Someone gets an account of their own, with the username and password they chose (Sign-up mode,
   * ADR-0021: Invite, #70, and Open, #71): a User who isn't an Admin and has no temporary password. `alsoDo` runs
   * in the same transaction, as add's does, and whatever it throws undoes the sign-up, as when the
   * invite it uses turns out to be spent. Throws UsernameTakenError when another User has the username.
   */
  signUp(username: string, password: string, alsoDo?: (user: User) => void): Promise<User>;
  /** Makes the User an Admin or not. Throws NoSuchUserError, or AdminRequiredError (lastAdminProblem). */
  setRole(userId: number, role: UserRole): void;
  /** Disables the User, ending every one of their Web Sessions and API Tokens (#68), or enables them
   * again. Throws as setRole. */
  setDisabled(userId: number, disabled: boolean): void;
  /** An Admin's reset (#67): gives the User a temporary password they must change at their next
   * sign-in, and ends every one of their Web Sessions. Their passkeys are left alone. */
  setTemporaryPassword(userId: number, password: string): Promise<void>;
  /**
   * Deletes the User, with their passkeys, Web Sessions and API Tokens; `alsoDo` runs in the same transaction,
   * to delete the rest of their data. Throws as setRole.
   */
  remove(userId: number, alsoDo?: (userId: number) => void): void;
  /** The User with this username (compared case-insensitively) and password, or null. */
  verify(username: string, password: string): Promise<User | null>;
  /** Replaces the User's password and ends every one of their Web Sessions: `reset-password` on
   * the server. It isn't a temporary password. */
  setPassword(userId: number, password: string): Promise<void>;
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

/**
 * Why `userId` can't be demoted, disabled or deleted, or null when it can (ADR-0021, #67). The last
 * Admin can't be, or the server would have no one to run it. Nor can the first Admin: a call with
 * `API_KEY` alone acts as them (auth.ts), and the server's own uses of a per-user Plugin Setting,
 * the market data every User shares, read theirs (plugins/loader.ts), so they must always be there
 * and an Admin.
 */
export function lastAdminProblem(admins: number[], userId: number): string | null {
  if (!admins.includes(userId)) return null;
  if (admins.length === 1) return "The last Admin can't be demoted, disabled or deleted. Make another User an Admin first.";
  if (userId === FIRST_ADMIN_ID) {
    return "The first Admin can't be demoted, disabled or deleted: the server acts as them for the API key and its shared market data.";
  }
  return null;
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
  const updatePassword = db.prepare(
    "UPDATE users SET username = ?, password_hash = ?, password_changed_at = ?, must_change_password = 0 WHERE id = ?"
  );
  const ACCOUNT_COLUMNS = `${USER_COLUMNS}, disabled, must_change_password, created_at`;
  const listAccounts = db.prepare(`SELECT ${ACCOUNT_COLUMNS} FROM users ORDER BY id`);
  const getDisabled = db.prepare("SELECT disabled FROM users WHERE id = ?");
  const enabledAdmins = db.prepare("SELECT id FROM users WHERE role = 'admin' AND disabled = 0 ORDER BY id");
  const insertUser = db.prepare(
    "INSERT INTO users (username, password_hash, role, created_at, password_changed_at, must_change_password) VALUES (?, ?, ?, ?, ?, ?)"
  );
  const updateRole = db.prepare("UPDATE users SET role = ? WHERE id = ?");
  const updateDisabled = db.prepare("UPDATE users SET disabled = ? WHERE id = ?");
  const updateTemporaryPassword = db.prepare(
    "UPDATE users SET password_hash = ?, password_changed_at = ?, must_change_password = 1 WHERE id = ?"
  );
  const deleteUser = db.prepare("DELETE FROM users WHERE id = ?");
  const insertSession = db.prepare("INSERT INTO web_sessions (id_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)");
  // A disabled User's sessions were ended when they were disabled; the join refuses any left anyway.
  const getSession = db.prepare(
    `SELECT s.expires_at, u.id, u.username, u.role, u.must_change_password
     FROM web_sessions s JOIN users u ON u.id = s.user_id WHERE s.id_hash = ? AND u.disabled = 0`
  );
  const deleteSession = db.prepare("DELETE FROM web_sessions WHERE id_hash = ?");
  const deleteUserSessions = db.prepare("DELETE FROM web_sessions WHERE user_id = ?");
  const deleteUserSessionsBut = db.prepare("DELETE FROM web_sessions WHERE user_id = ? AND id_hash <> ?");
  const deleteExpired = db.prepare("DELETE FROM web_sessions WHERE expires_at <= ?");
  const deletePasskeys = db.prepare("DELETE FROM passkeys WHERE user_id = ?");
  const deleteApiTokens = db.prepare("DELETE FROM api_tokens WHERE user_id = ?");

  type UserRow = { id: number; username: string; role: UserRole };
  type AccountRow = UserRow & { disabled: number; must_change_password: number; created_at: string };
  const toUser = (row: UserRow): User => ({ id: row.id, username: row.username, role: row.role });
  const toAccount = (row: AccountRow): UserAccount => ({
    ...toUser(row),
    disabled: row.disabled === 1,
    mustChangePassword: row.must_change_password === 1,
    createdAt: row.created_at,
  });
  /** Refuses, inside the caller's transaction, to take `userId` out of the Admins the server needs. */
  const assertNotNeededAdmin = (userId: number) => {
    if (!user(userId)) throw new NoSuchUserError();
    const problem = lastAdminProblem(
      (enabledAdmins.all() as Array<{ id: number }>).map((row) => row.id),
      userId
    );
    if (problem) throw new AdminRequiredError(problem);
  };
  const isUniqueViolation = (err: unknown) =>
    err instanceof Error && (err as { code?: string }).code === "SQLITE_CONSTRAINT_UNIQUE";
  const user = (id: number) => {
    const row = getUser.get(id) as UserRow | undefined;
    return row && toUser(row);
  };
  const exists = () => (countUsers.get() as { n: number }).n > 0;
  const isoNow = () => new Date(now()).toISOString();

  /** Adds a User with `alsoDo` in the same transaction; `temporary` when an Admin chose the password. */
  const insertNewUser = async (
    username: string,
    password: string,
    role: UserRole,
    temporary: boolean,
    alsoDo?: (user: User) => void
  ): Promise<User> => {
    const hash = await hashPassword(password, scryptCost);
    const at = isoNow();
    try {
      return db.transaction(() => {
        const id = Number(insertUser.run(normalizeUsername(username), hash, role, at, at, temporary ? 1 : 0).lastInsertRowid);
        const added = user(id)!;
        alsoDo?.(added);
        return added;
      })();
    } catch (err) {
      if (isUniqueViolation(err)) throw new UsernameTakenError();
      throw err;
    }
  };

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

    list() {
      return (listAccounts.all() as AccountRow[]).map(toAccount);
    },

    count() {
      return (countUsers.get() as { n: number }).n;
    },

    isDisabled(userId) {
      return (getDisabled.get(userId) as { disabled: number } | undefined)?.disabled === 1;
    },

    add(username, password, role, alsoDo) {
      return insertNewUser(username, password, role, true, alsoDo);
    },

    signUp(username, password, alsoDo) {
      return insertNewUser(username, password, "user", false, alsoDo);
    },

    setRole(userId, role) {
      db.transaction(() => {
        if (role !== "admin") assertNotNeededAdmin(userId);
        else if (!user(userId)) throw new NoSuchUserError();
        updateRole.run(role, userId);
      })();
    },

    setDisabled(userId, disabled) {
      db.transaction(() => {
        if (disabled) assertNotNeededAdmin(userId);
        else if (!user(userId)) throw new NoSuchUserError();
        updateDisabled.run(disabled ? 1 : 0, userId);
        if (disabled) {
          deleteUserSessions.run(userId);
          deleteApiTokens.run(userId);
        }
      })();
    },

    async setTemporaryPassword(userId, password) {
      if (!user(userId)) throw new NoSuchUserError();
      const hash = await hashPassword(password, scryptCost);
      db.transaction(() => {
        if (updateTemporaryPassword.run(hash, isoNow(), userId).changes === 0) throw new NoSuchUserError();
        deleteUserSessions.run(userId);
      })();
    },

    remove(userId, alsoDo) {
      db.transaction(() => {
        assertNotNeededAdmin(userId);
        alsoDo?.(userId);
        // Their passkeys, Web Sessions and API Tokens go with them (ON DELETE CASCADE); deleted
        // here too, so they go even on a connection with foreign keys off.
        deleteUserSessions.run(userId);
        deletePasskeys.run(userId);
        deleteApiTokens.run(userId);
        deleteUser.run(userId);
      })();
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

    byUsername(username) {
      const row = getByUsername.get(normalizeUsername(username)) as UserRow | undefined;
      return row && toUser(row);
    },

    async setPassword(userId, password) {
      const current = user(userId);
      if (!current) throw new NoSuchUserError();
      const hash = await hashPassword(password, scryptCost);
      db.transaction(() => {
        updatePassword.run(current.username, hash, isoNow(), userId);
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
      const row = getSession.get(hashSessionId(id)) as (UserRow & { expires_at: string; must_change_password: number }) | undefined;
      if (!row) return null;
      if (Date.parse(row.expires_at) <= now()) {
        deleteSession.run(hashSessionId(id));
        return null;
      }
      return { expiresAt: row.expires_at, user: toUser(row), mustChangePassword: row.must_change_password === 1 };
    },

    endSession(id) {
      deleteSession.run(hashSessionId(id));
    },
  };
}
