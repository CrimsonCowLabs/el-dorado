// API Tokens (ADR-0021, #68): a User's own credentials for calling the API from a script, made in
// Settings › Profile. Each has a name, is shown once when it is made and kept only as a SHA-256
// (a token is 32 random bytes, so a fast hash is enough, as for a Web Session), is read-only or
// full, may expire after 30, 90 or 365 days, records when it was last used, and can be revoked.
// A token acts as its User (auth.ts); a disabled User's tokens end with their Web Sessions, and a
// deleted User's go with them (userStore.ts). The table is made by migrateToUsers (users.ts).
import type Database from "better-sqlite3";
import { createHash, randomBytes } from "node:crypto";
import { migrateToUsers, type UserRole } from "./users.js";

/** What a token may do: `read` only reads (GET), `full` does what its User can in the web app,
 * except manage their own sign-in (password, passkeys and API Tokens). */
export type ApiTokenScope = "read" | "full";

export const API_TOKEN_SCOPES: readonly ApiTokenScope[] = ["read", "full"];

/** How long a new token lasts, in days, or null for one that never expires. */
export const API_TOKEN_EXPIRY_DAYS: readonly (number | null)[] = [null, 30, 90, 365];

/** Every token starts with this, so one is easy to recognise in a script or a leaked file. */
export const API_TOKEN_PREFIX = "eldo_";

const MAX_NAME_LENGTH = 64;

/** A token as Settings › Profile lists one: never the token or its hash. */
export interface ApiToken {
  id: number;
  name: string;
  scope: ApiTokenScope;
  createdAt: string;
  /** When it stops working, or null when it never expires. */
  expiresAt: string | null;
  /** When it was last used to call the API, or null when it never has been. */
  lastUsedAt: string | null;
}

/** A token that works: whose it is and what it may do. */
export interface ApiTokenCheck {
  userId: number;
  role: UserRole;
  scope: ApiTokenScope;
  /** Its User was given a temporary password (#67) and must choose their own first. */
  mustChangePassword: boolean;
}

export interface NewApiToken {
  name: string;
  scope: ApiTokenScope;
  /** One of API_TOKEN_EXPIRY_DAYS. */
  expiresInDays: number | null;
}

export interface ApiTokenStore {
  /** Makes a token for the User. `value` is the token itself, which is never available again. */
  create(userId: number, token: NewApiToken): { token: ApiToken; value: string };
  /** The User's tokens, newest first, expired ones included until they are revoked. */
  list(userId: number): ApiToken[];
  /** Revokes one of the User's tokens; false when they have no such token. */
  revoke(userId: number, id: number): boolean;
  /**
   * The token's User and scope, or null when it is unknown, revoked or expired, or its User is
   * disabled. Records that it was used.
   */
  check(value: string): ApiTokenCheck | null;
}

/** Why a new token can't be made as asked, or null when it can. */
export function newApiTokenProblem(input: { name?: unknown; scope?: unknown; expiresInDays?: unknown }): string | null {
  const { name, scope, expiresInDays } = input;
  if (typeof name !== "string" || !name.trim()) return "Name the token, so you know which script it is for.";
  if (name.trim().length > MAX_NAME_LENGTH) return `Use a name of at most ${MAX_NAME_LENGTH} characters.`;
  if (/[\u0000-\u001f\u007f]/.test(name)) return "Use a name without control characters.";
  if (!API_TOKEN_SCOPES.includes(scope as ApiTokenScope)) return 'scope must be "read" or "full".';
  if (!API_TOKEN_EXPIRY_DAYS.includes(expiresInDays as number | null)) return "expiresInDays must be null (never), 30, 90 or 365.";
  return null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function hashToken(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function openApiTokenStore(db: Database.Database, { now = Date.now }: { now?: () => number } = {}): ApiTokenStore {
  migrateToUsers(db);

  const insert = db.prepare(
    "INSERT INTO api_tokens (user_id, name, token_hash, scope, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)"
  );
  const COLUMNS = "id, name, scope, created_at, expires_at, last_used_at";
  const getOne = db.prepare(`SELECT ${COLUMNS} FROM api_tokens WHERE id = ?`);
  const listForUser = db.prepare(`SELECT ${COLUMNS} FROM api_tokens WHERE user_id = ? ORDER BY id DESC`);
  const deleteOne = db.prepare("DELETE FROM api_tokens WHERE id = ? AND user_id = ?");
  // A disabled User's tokens were deleted when they were disabled; the join refuses any left anyway.
  const getByHash = db.prepare(
    `SELECT t.id, t.scope, t.expires_at, u.id AS user_id, u.role, u.must_change_password
     FROM api_tokens t JOIN users u ON u.id = t.user_id WHERE t.token_hash = ? AND u.disabled = 0`
  );
  const touch = db.prepare("UPDATE api_tokens SET last_used_at = ? WHERE id = ?");

  type Row = { id: number; name: string; scope: ApiTokenScope; created_at: string; expires_at: string | null; last_used_at: string | null };
  const toToken = (row: Row): ApiToken => ({
    id: row.id,
    name: row.name,
    scope: row.scope,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    lastUsedAt: row.last_used_at,
  });

  return {
    create(userId, { name, scope, expiresInDays }) {
      const value = API_TOKEN_PREFIX + randomBytes(32).toString("base64url");
      const createdAt = new Date(now()).toISOString();
      const expiresAt = expiresInDays === null ? null : new Date(now() + expiresInDays * DAY_MS).toISOString();
      const id = Number(insert.run(userId, name.trim(), hashToken(value), scope, createdAt, expiresAt).lastInsertRowid);
      return { token: toToken(getOne.get(id) as Row), value };
    },

    list(userId) {
      return (listForUser.all(userId) as Row[]).map(toToken);
    },

    revoke(userId, id) {
      return deleteOne.run(id, userId).changes > 0;
    },

    check(value) {
      if (!value) return null;
      const row = getByHash.get(hashToken(value)) as
        | { id: number; scope: ApiTokenScope; expires_at: string | null; user_id: number; role: UserRole; must_change_password: number }
        | undefined;
      if (!row) return null;
      if (row.expires_at !== null && Date.parse(row.expires_at) <= now()) return null;
      touch.run(new Date(now()).toISOString(), row.id);
      return { userId: row.user_id, role: row.role, scope: row.scope, mustChangePassword: row.must_change_password === 1 };
    },
  };
}
