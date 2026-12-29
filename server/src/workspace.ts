// The Workspace (ADR-0017, #43): a User's widgets, grid layout, watchlist and active symbol.
// Each User has one (ADR-0021, #63), not one per browser or device, kept in terminal.db as a row
// of its own table, so it survives a new browser, a cleared browser or another address. The
// browser's localStorage only caches it. No User reads or saves another's.
//
// It is neither a Setting nor a Marker: no env var overrides it, and it changes freely. The
// server checks only its basic shape; what a widget or layout item holds is the web app's
// business, so a widget type no Plugin registers any more is kept as it is.
//
// Its version counts up from 1 in whichever terminal.db the server has, so the row also carries
// an identity, a random value made once when the row is first created (#47). A browser remembers
// the identity with the version it last matched, and so tells a replaced, restored or fresh
// terminal.db from the one it synced with, whatever its version. Each User's row has its own
// version and identity.
import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { addUserIdColumn, requireUserId, USER_ID_COLUMN_DDL } from "./users.js";

// One row per User. Its key, `id`, is the User's id, and `user_id` says so again, as on every
// table of personal data: a server rolled back to before #63 still reads and saves the row whose
// id is 1, the first Admin's, which was the one Workspace it knew.
const workspaceTableSql = (name: string) => `
CREATE TABLE IF NOT EXISTS ${name} (
  id INTEGER PRIMARY KEY,
  data TEXT NOT NULL,
  version INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  identity TEXT,
  ${USER_ID_COLUMN_DDL} CHECK (user_id = id)
);
`;

/** The largest Workspace a save may send, as its JSON body. A real one is a few KB. */
export const WORKSPACE_MAX_BYTES = 256 * 1024;

export interface Workspace {
  activeSymbol: string;
  widgets: Record<string, unknown>[];
  layout: Record<string, unknown>[];
  watchlist: string[];
  /** Each link group's symbol and what its charts share (#167), the web app's business like a
   * widget's own state; absent while the User has set none. */
  linkGroups?: Record<string, unknown>;
}

/** A User's stored Workspace, or `workspace: null` at version 0 before they saved one. Its
 * `identity` is made with its first save in this terminal.db (null until then); a version means
 * something only together with it. */
export interface StoredWorkspace {
  workspace: Workspace | null;
  version: number;
  updatedAt: string | null;
  identity: string | null;
}

export interface WorkspaceStore {
  /** The User's Workspace. */
  get(userId: number): StoredWorkspace;
  /** Replaces the User's Workspace and bumps its version. The latest save wins. */
  put(userId: number, workspace: Workspace): StoredWorkspace;
  /** Every symbol on any User's watchlist, each once, for the server's own work (the Daily
   * Valuation job's Price Bars), never shown to a User. */
  watchlistSymbols(): string[];
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Why a value isn't a Workspace, or null when it is one. Only the basic shape is checked. */
export function workspaceProblem(value: unknown): string | null {
  if (!isObject(value)) return "A Workspace is an object.";
  if (typeof value.activeSymbol !== "string") return "A Workspace has an activeSymbol string.";
  for (const list of ["widgets", "layout"] as const) {
    const items = value[list];
    if (!Array.isArray(items) || !items.every(isObject)) return `A Workspace's ${list} is an array of objects.`;
  }
  const { watchlist } = value;
  if (!Array.isArray(watchlist) || !watchlist.every((s) => typeof s === "string")) {
    return "A Workspace's watchlist is an array of symbols.";
  }
  if (value.linkGroups !== undefined && !isObject(value.linkGroups)) return "A Workspace's linkGroups is an object.";
  return null;
}

/** Only the Workspace's own fields, so nothing else sent along is stored. */
function workspaceOf(value: Workspace): Workspace {
  const { activeSymbol, widgets, layout, watchlist, linkGroups } = value;
  return { activeSymbol, widgets, layout, watchlist, ...(linkGroups !== undefined && { linkGroups }) };
}

/**
 * Brings an older `workspace` table up to one row per User. Before #47 it had no identity
 * column, and before #63 its one row was fixed at id 1 (and, from #60, the first Admin's); that
 * table is rebuilt with its row kept as the first Admin's. Since #66 its user_id has no default.
 * A no-op on a fresh or upgraded one.
 */
function upgradeWorkspaceTable(db: Database.Database): void {
  db.exec(workspaceTableSql("workspace"));
  const columns = db.prepare("PRAGMA table_info(workspace)").all() as { name: string }[];
  if (!columns.some((c) => c.name === "identity")) db.exec("ALTER TABLE workspace ADD COLUMN identity TEXT");
  addUserIdColumn(db, "workspace");
  const { sql } = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'workspace'").get() as { sql: string };
  if (sql.includes("CHECK (id = 1)")) {
    db.transaction(() => {
      db.exec("DROP TABLE IF EXISTS workspace_before_users");
      db.exec("ALTER TABLE workspace RENAME TO workspace_before_users");
      db.exec(workspaceTableSql("workspace"));
      db.exec(
        `INSERT INTO workspace (id, data, version, updated_at, identity, user_id)
         SELECT user_id, data, version, updated_at, identity, user_id FROM workspace_before_users`
      );
      db.exec("DROP TABLE workspace_before_users");
    })();
  }
  // A table from #63 on, but before #66, has user_id with a default, which is dropped.
  requireUserId(db, "workspace");
}

export function openWorkspaceStore(
  db: Database.Database,
  { now = Date.now }: { now?: () => number } = {}
): WorkspaceStore {
  upgradeWorkspaceTable(db);
  // A row saved before #47 has no identity and gets one here, once, each its own. The column may
  // be null, in a new table too: a server rolled back to before #47 still saves a row without
  // one, and that row gets one when this server starts again.
  const unnamed = db.prepare("SELECT id FROM workspace WHERE identity IS NULL").all() as { id: number }[];
  const name = db.prepare("UPDATE workspace SET identity = ? WHERE id = ?");
  for (const { id } of unnamed) name.run(randomUUID(), id);

  const select = db.prepare("SELECT data, version, updated_at, identity FROM workspace WHERE user_id = ?");
  const upsert = db.prepare(
    `INSERT INTO workspace (id, user_id, data, version, updated_at, identity) VALUES (?, ?, ?, 1, ?, ?)
     ON CONFLICT (id) DO UPDATE SET data = excluded.data, version = workspace.version + 1, updated_at = excluded.updated_at`
  );
  const everyWatchlist = db.prepare("SELECT data FROM workspace ORDER BY id");

  type Row = { data: string; version: number; updated_at: string; identity: string };
  const get = (userId: number): StoredWorkspace => {
    const row = select.get(userId) as Row | undefined;
    if (!row) return { workspace: null, version: 0, updatedAt: null, identity: null };
    return {
      workspace: JSON.parse(row.data) as Workspace,
      version: row.version,
      updatedAt: row.updated_at,
      identity: row.identity,
    };
  };

  return {
    get,
    put(userId, workspace) {
      // The identity is made only when this save creates the User's row; a later save keeps it.
      upsert.run(userId, userId, JSON.stringify(workspaceOf(workspace)), new Date(now()).toISOString(), randomUUID());
      return get(userId);
    },
    watchlistSymbols() {
      const symbols = (everyWatchlist.all() as { data: string }[]).flatMap((row) => (JSON.parse(row.data) as Workspace).watchlist);
      return [...new Set(symbols)];
    },
  };
}
