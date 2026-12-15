// The Workspace (ADR-0017, #43): the Owner Account's widgets, grid layout, watchlist and active
// symbol. There is one, not one per browser or device, kept in terminal.db as a single row of its
// own table (its key is fixed at 1), so it survives a new browser, a cleared browser or another
// address. The browser's localStorage only caches it.
//
// It is neither a Setting nor a Marker: no env var overrides it, and it changes freely. The
// server checks only its basic shape; what a widget or layout item holds is the web app's
// business, so a widget type no Plugin registers any more is kept as it is.
//
// Its version counts up from 1 in whichever terminal.db the server has, so the row also carries
// an identity, a random value made once when the row is first created (#47). A browser remembers
// the identity with the version it last matched, and so tells a replaced, restored or fresh
// terminal.db from the one it synced with, whatever its version.
import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { addUserIdColumn } from "./users.js";

export const WORKSPACE_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS workspace (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  data TEXT NOT NULL,
  version INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  identity TEXT
);
`;

/** The largest Workspace a save may send, as its JSON body. A real one is a few KB. */
export const WORKSPACE_MAX_BYTES = 256 * 1024;

export interface Workspace {
  activeSymbol: string;
  widgets: Record<string, unknown>[];
  layout: Record<string, unknown>[];
  watchlist: string[];
}

/** The stored Workspace, or `workspace: null` at version 0 before anything was saved. Its
 * `identity` is this terminal.db's, made with its first save (null until then); a version means
 * something only together with it. */
export interface StoredWorkspace {
  workspace: Workspace | null;
  version: number;
  updatedAt: string | null;
  identity: string | null;
}

export interface WorkspaceStore {
  get(): StoredWorkspace;
  /** Replaces the Workspace and bumps its version. The latest save wins. */
  put(workspace: Workspace): StoredWorkspace;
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
  return null;
}

/** Only the Workspace's own fields, so nothing else sent along is stored. */
function workspaceOf(value: Workspace): Workspace {
  const { activeSymbol, widgets, layout, watchlist } = value;
  return { activeSymbol, widgets, layout, watchlist };
}

export function openWorkspaceStore(
  db: Database.Database,
  { now = Date.now }: { now?: () => number } = {}
): WorkspaceStore {
  db.exec(WORKSPACE_TABLE_SQL);
  // A table from before #47 has no identity column, and its row (if any) gets one here, once. The
  // column may be null, in a new table too: a server rolled back to before #47 still saves a row
  // without one, and that row gets one when this server starts again.
  const columns = db.prepare("PRAGMA table_info(workspace)").all() as { name: string }[];
  if (!columns.some((c) => c.name === "identity")) db.exec("ALTER TABLE workspace ADD COLUMN identity TEXT");
  db.prepare("UPDATE workspace SET identity = ? WHERE identity IS NULL").run(randomUUID());
  // The Workspace is a User's (ADR-0021, #60): the one row is the first Admin's until #63 gives
  // each User their own.
  addUserIdColumn(db, "workspace");

  const select = db.prepare("SELECT data, version, updated_at, identity FROM workspace WHERE id = 1");
  const upsert = db.prepare(
    `INSERT INTO workspace (id, data, version, updated_at, identity) VALUES (1, ?, 1, ?, ?)
     ON CONFLICT (id) DO UPDATE SET data = excluded.data, version = workspace.version + 1, updated_at = excluded.updated_at`
  );

  type Row = { data: string; version: number; updated_at: string; identity: string };
  const get = (): StoredWorkspace => {
    const row = select.get() as Row | undefined;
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
    put(workspace) {
      // The identity is made only when this save creates the row; a later save keeps the row's.
      upsert.run(JSON.stringify(workspaceOf(workspace)), new Date(now()).toISOString(), randomUUID());
      return get();
    },
  };
}
