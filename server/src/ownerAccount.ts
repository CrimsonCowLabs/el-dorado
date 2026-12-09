// The Owner Account (#17, ADR-0016): the one username and password that sign in to the web
// app, and the Web Sessions a sign-in opens. Both live in terminal.db beside the user's other
// data. The password is kept only as a salted scrypt hash, and a session only as a SHA-256 of
// its id, so a copy of the database neither reveals the password nor signs anyone in.
//
// A passkey (#18) is a second way to verify the owner; it opens a session with the same
// createSession(), so nothing here assumes the password was what signed in.
import Database from "better-sqlite3";
import { createHash, randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";

export const OWNER_ACCOUNT_TABLES_SQL = `
CREATE TABLE IF NOT EXISTS owner_account (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  username TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  password_changed_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS web_sessions (
  id_hash TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
`;

/** Thrown by create() when the Owner Account already exists: there is never a second one. */
export class OwnerAccountExistsError extends Error {
  constructor() {
    super("El Dorado already has its account. Sign in instead.");
    this.name = "OwnerAccountExistsError";
  }
}

export interface WebSession {
  /** The opaque random id the session cookie holds. Only returned when the session opens. */
  id: string;
  expiresAt: string;
}

export interface OwnerAccountStore {
  exists(): boolean;
  /** The Owner Account's username, or undefined before it exists. Never the password. */
  username(): string | undefined;
  /** Creates the Owner Account. Throws OwnerAccountExistsError when one already exists. */
  create(username: string, password: string): Promise<void>;
  /** True only for the Owner Account's username and password. */
  verify(username: string, password: string): Promise<boolean>;
  /** Replaces the password (and the username, when given) and ends every Web Session. */
  setPassword(password: string, username?: string): Promise<void>;
  /** The owner's own password change from Settings (#19): replaces the password and ends every
   * Web Session except `currentSessionId`, which stays signed in. The caller checks who asked. */
  changePassword(password: string, currentSessionId: string): Promise<void>;
  createSession(): WebSession;
  /** The session's expiry, or null when the id is unknown, ended or expired. */
  checkSession(id: string): { expiresAt: string } | null;
  endSession(id: string): void;
  /** Ends every Web Session except this one (#19); how many were ended. */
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

export function openOwnerAccountStore(
  db: Database.Database,
  {
    now = Date.now,
    sessionTtlMs = DEFAULT_SESSION_TTL_MS,
    scryptCost = DEFAULT_SCRYPT_COST,
  }: { now?: () => number; sessionTtlMs?: number; scryptCost?: number } = {}
): OwnerAccountStore {
  db.exec(OWNER_ACCOUNT_TABLES_SQL);

  const getAccount = db.prepare("SELECT username, password_hash FROM owner_account WHERE id = 1");
  const insertAccount = db.prepare(
    "INSERT INTO owner_account (id, username, password_hash, created_at, password_changed_at) VALUES (1, ?, ?, ?, ?)"
  );
  const updatePassword = db.prepare(
    "UPDATE owner_account SET username = ?, password_hash = ?, password_changed_at = ? WHERE id = 1"
  );
  const insertSession = db.prepare("INSERT INTO web_sessions (id_hash, created_at, expires_at) VALUES (?, ?, ?)");
  const getSession = db.prepare("SELECT expires_at FROM web_sessions WHERE id_hash = ?");
  const deleteSession = db.prepare("DELETE FROM web_sessions WHERE id_hash = ?");
  const deleteAllSessions = db.prepare("DELETE FROM web_sessions");
  const deleteOtherSessions = db.prepare("DELETE FROM web_sessions WHERE id_hash <> ?");
  const deleteExpired = db.prepare("DELETE FROM web_sessions WHERE expires_at <= ?");

  type AccountRow = { username: string; password_hash: string };
  const account = () => getAccount.get() as AccountRow | undefined;
  const isoNow = () => new Date(now()).toISOString();

  // Hashed when no account exists or the username is wrong, so a wrong username takes as long
  // to refuse as a wrong password and the response time doesn't tell which was wrong.
  let decoyHash: Promise<string> | null = null;

  return {
    exists: () => account() !== undefined,
    username: () => account()?.username,

    async create(username, password) {
      if (account()) throw new OwnerAccountExistsError();
      const hash = await hashPassword(password, scryptCost);
      const at = isoNow();
      try {
        insertAccount.run(normalizeUsername(username), hash, at, at);
      } catch (err) {
        // Two creates racing past the check above: the id = 1 key lets only one in.
        if (account()) throw new OwnerAccountExistsError();
        throw err;
      }
    },

    async verify(username, password) {
      const row = account();
      if (!row || row.username !== normalizeUsername(username)) {
        decoyHash ??= hashPassword("decoy", scryptCost);
        await verifyPassword(password, await decoyHash);
        return false;
      }
      return verifyPassword(password, row.password_hash);
    },

    async setPassword(password, username) {
      const row = account();
      if (!row) throw new Error("There is no account yet.");
      const hash = await hashPassword(password, scryptCost);
      db.transaction(() => {
        updatePassword.run(username === undefined ? row.username : normalizeUsername(username), hash, isoNow());
        deleteAllSessions.run();
      })();
    },

    async changePassword(password, currentSessionId) {
      const row = account();
      if (!row) throw new Error("There is no account yet.");
      const hash = await hashPassword(password, scryptCost);
      db.transaction(() => {
        updatePassword.run(row.username, hash, isoNow());
        deleteOtherSessions.run(hashSessionId(currentSessionId));
      })();
    },

    endOtherSessions(currentSessionId) {
      return deleteOtherSessions.run(hashSessionId(currentSessionId)).changes;
    },

    createSession() {
      deleteExpired.run(isoNow());
      const id = randomBytes(32).toString("base64url");
      const expiresAt = new Date(now() + sessionTtlMs).toISOString();
      insertSession.run(hashSessionId(id), isoNow(), expiresAt);
      return { id, expiresAt };
    },

    checkSession(id) {
      if (!id) return null;
      const row = getSession.get(hashSessionId(id)) as { expires_at: string } | undefined;
      if (!row) return null;
      if (Date.parse(row.expires_at) <= now()) {
        deleteSession.run(hashSessionId(id));
        return null;
      }
      return { expiresAt: row.expires_at };
    },

    endSession(id) {
      deleteSession.run(hashSessionId(id));
    },
  };
}
