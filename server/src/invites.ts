// Invites (ADR-0021, #70): with Sign-up mode Invite, an Admin makes single-use invite links in
// Settings › Users, each valid for 7 days, and whoever opens one chooses a username and password
// and becomes a User who isn't an Admin. The link's token is 32 random bytes, shown once when the
// invite is made and kept only as a SHA-256, as an API Token is, so a copy of the database can't be
// used to sign up. An Admin can revoke an invite, which deletes it; an expired or used one stays
// listed, with who used it, until an Admin removes it.
import type Database from "better-sqlite3";
import { createHash, randomBytes } from "node:crypto";
import { migrateToUsers } from "./users.js";

/** How long an invite can be used for: 7 days from when it is made. */
export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** Where an invite stands, as Settings › Users lists it. */
export type InviteListStatus = "pending" | "used" | "expired";

/** What a token is worth to someone opening the link: `unknown` for one never made, or revoked. */
export type InviteTokenStatus = "valid" | "used" | "expired" | "unknown";

/** An invite as Settings › Users lists one: never its token or the hash. */
export interface Invite {
  id: number;
  /** The Admin who made it, or null once they are deleted. */
  createdBy: string | null;
  createdAt: string;
  expiresAt: string;
  status: InviteListStatus;
  /** The User it made, once used (null once they are deleted). */
  usedBy: string | null;
}

/** Thrown by use() when the invite can't make a User: used, expired, revoked or never made. */
export class InviteUnusableError extends Error {
  constructor(readonly status: Exclude<InviteTokenStatus, "valid">) {
    super(inviteRefusal(status));
    this.name = "InviteUnusableError";
  }
}

/** What someone who opened an invite link that can't be used is told. */
export function inviteRefusal(status: Exclude<InviteTokenStatus, "valid">): string {
  switch (status) {
    case "used":
      return "This invite has already been used. Ask an Admin for a new one.";
    case "expired":
      return "This invite has expired. Ask an Admin for a new one.";
    case "unknown":
      return "This invite link isn't valid: it may have been revoked. Ask an Admin for a new one.";
  }
}

export interface InviteStore {
  /** An Admin makes an invite. `token` goes in the link and is never available again. */
  create(createdBy: number): { invite: Invite; token: string };
  /** Every invite, newest first. */
  list(): Invite[];
  /** Revokes (deletes) an invite; false when there is no such invite. A User it made stays. */
  revoke(id: number): boolean;
  /** Whether the token can make a User now. */
  status(token: string): InviteTokenStatus;
  /**
   * Spends the invite on the User it just made. Run it in the transaction that adds them
   * (UserStore.signUp), so a refusal undoes the sign-up. Throws InviteUnusableError when the
   * invite is used, expired or unknown.
   */
  use(token: string, userId: number): void;
}

const INVITES_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS invites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash TEXT NOT NULL UNIQUE,
  created_by INTEGER,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  used_by INTEGER
)`;

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function openInviteStore(db: Database.Database, { now = Date.now }: { now?: () => number } = {}): InviteStore {
  migrateToUsers(db);
  db.exec(INVITES_TABLE_SQL);

  const insert = db.prepare("INSERT INTO invites (token_hash, created_by, created_at, expires_at) VALUES (?, ?, ?, ?)");
  // The Admin and the User are looked up by id, not kept by name: a deleted one shows as null.
  const LIST_SQL = `SELECT i.id, i.created_at, i.expires_at, i.used_at, c.username AS created_by, u.username AS used_by
    FROM invites i LEFT JOIN users c ON c.id = i.created_by LEFT JOIN users u ON u.id = i.used_by`;
  const getOne = db.prepare(`${LIST_SQL} WHERE i.id = ?`);
  const listAll = db.prepare(`${LIST_SQL} ORDER BY i.id DESC`);
  const deleteOne = db.prepare("DELETE FROM invites WHERE id = ?");
  const getByHash = db.prepare("SELECT expires_at, used_at FROM invites WHERE token_hash = ?");
  const markUsed = db.prepare("UPDATE invites SET used_at = ?, used_by = ? WHERE token_hash = ? AND used_at IS NULL");

  type Row = { id: number; created_at: string; expires_at: string; used_at: string | null; created_by: string | null; used_by: string | null };
  const expired = (expiresAt: string) => Date.parse(expiresAt) <= now();
  const toInvite = (row: Row): Invite => ({
    id: row.id,
    createdBy: row.created_by,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    status: row.used_at !== null ? "used" : expired(row.expires_at) ? "expired" : "pending",
    usedBy: row.used_by,
  });
  const status = (token: string): InviteTokenStatus => {
    if (!token) return "unknown";
    const row = getByHash.get(hashToken(token)) as { expires_at: string; used_at: string | null } | undefined;
    if (!row) return "unknown";
    if (row.used_at !== null) return "used";
    return expired(row.expires_at) ? "expired" : "valid";
  };

  return {
    create(createdBy) {
      const token = randomBytes(32).toString("base64url");
      const createdAt = new Date(now()).toISOString();
      const expiresAt = new Date(now() + INVITE_TTL_MS).toISOString();
      const id = Number(insert.run(hashToken(token), createdBy, createdAt, expiresAt).lastInsertRowid);
      return { invite: toInvite(getOne.get(id) as Row), token };
    },

    list() {
      return (listAll.all() as Row[]).map(toInvite);
    },

    revoke(id) {
      return deleteOne.run(id).changes > 0;
    },

    status,

    use(token, userId) {
      const current = status(token);
      if (current !== "valid") throw new InviteUnusableError(current);
      // In the caller's transaction, so nothing can spend it between the check and this.
      if (markUsed.run(new Date(now()).toISOString(), userId, hashToken(token)).changes === 0) {
        throw new InviteUnusableError("used");
      }
    },
  };
}
