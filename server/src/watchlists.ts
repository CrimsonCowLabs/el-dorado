// Watchlists (#196): a User's named lists of symbols, as many as they like, kept here in
// terminal.db beside their Workspace so every device they sign in to shows the same ones and no
// other User sees them (ADR-0021). The User puts them in an order of their own; the Watchlist
// widget picks one, and its Workspace entry remembers which.
//
// A User always has at least one. Their first, "Watchlist", is made the first time they need
// one: from the watchlist their Workspace held before #196, in its order (moved over once, for
// every saved Workspace, when the store opens, so the server's own work sees it before the User
// signs in again), or from the default symbols when there is none. Their last can't be deleted,
// so the move never runs twice for a User. The Workspace's saved JSON is left as it was: a
// server rolled back to before #196 still finds its watchlist there, and the next save drops it.
//
// Other server work reads a User's Watchlists through `list`, `get` and `symbols` (a Watchlist
// alert's symbols, #201, as they are at each check), and every User's symbols through
// `everySymbol` (the Daily Valuation job's Price Bars).
import type Database from "better-sqlite3";
import { USER_ID_COLUMN_DDL } from "./users.js";

export interface Watchlist {
  id: number;
  name: string;
  symbols: string[];
}

/** The name of a User's first Watchlist. */
export const FIRST_WATCHLIST_NAME = "Watchlist";
/** The symbols a User's first Watchlist holds when they had no watchlist before. */
export const DEFAULT_WATCHLIST_SYMBOLS = ["AAPL", "MSFT", "NVDA", "TSLA", "AMZN", "GOOGL", "META", "SPY"];
/** The most Watchlists a User keeps, the most symbols on one, and a name's longest length. */
export const WATCHLISTS_PER_USER = 100;
export const SYMBOLS_PER_WATCHLIST = 1000;
export const WATCHLIST_NAME_MAX_LENGTH = 64;

/** Why a change was refused: a name or symbol that isn't one, a name another of the User's lists
 * has, no list of the User's by that id, one too many lists, or deleting their last. */
export type WatchlistRefusal = "invalid" | "taken" | "missing" | "full" | "last";

export interface WatchlistStore {
  /** The User's Watchlists in their order, never none: their first is made when they have none. */
  list(userId: number): Watchlist[];
  /** One of the User's Watchlists by its id, or null when they have none by it. */
  get(userId: number, id: number): Watchlist | null;
  /** Every symbol on any of the User's Watchlists, each once, in list order. */
  symbols(userId: number): string[];
  /** Every symbol on any User's Watchlist, each once, for the server's own work, never shown to a User. */
  everySymbol(): string[];
  /** A new Watchlist, after the User's others. */
  create(userId: number, name: string, symbols?: string[]): Watchlist | WatchlistRefusal;
  /** Renames a Watchlist or replaces its symbols. The latest change wins. */
  update(userId: number, id: number, change: { name?: string; symbols?: string[] }): Watchlist | WatchlistRefusal;
  /** Puts the User's Watchlists in this order; false, changing nothing, unless it names each of theirs once. */
  reorder(userId: number, ids: number[]): boolean;
  /** Deletes a Watchlist, but never the User's last. */
  remove(userId: number, id: number): "removed" | Extract<WatchlistRefusal, "missing" | "last">;
}

// The web app's symbols (web/lib/symbol.ts): AAPL, BRK-B, ^GSPC, EURUSD=X, M&M.NS.
const SYMBOL_RE = /^(?=.*[A-Z0-9])[A-Z0-9.\-^=&]{1,20}$/;

/** A symbol as kept: trimmed and upper-cased, or null when it isn't one. */
function symbolOf(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const symbol = value.trim().toUpperCase();
  return SYMBOL_RE.test(symbol) ? symbol : null;
}

/** The symbols as kept, each once in its first place, or null when any isn't a symbol. */
function symbolsOf(values: unknown): string[] | null {
  if (!Array.isArray(values) || values.length > SYMBOLS_PER_WATCHLIST) return null;
  const symbols = values.map(symbolOf);
  if (symbols.some((s) => s === null)) return null;
  return [...new Set(symbols as string[])];
}

/** A name as kept, trimmed, or null when it is empty or too long. */
function nameOf(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.trim();
  return name.length > 0 && name.length <= WATCHLIST_NAME_MAX_LENGTH ? name : null;
}

const WATCHLISTS_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS watchlists (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ${USER_ID_COLUMN_DDL},
  name TEXT NOT NULL,
  position INTEGER NOT NULL,
  symbols TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS watchlists_by_user ON watchlists (user_id, position);
`;

/** The symbols a User's first Watchlist starts with: their Workspace's watchlist from before
 * #196, leaving out anything that isn't a symbol, or the defaults when it has none. */
const hasWorkspaceTable = (db: Database.Database) =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'workspace'").get() !== undefined;

function firstSymbols(db: Database.Database, userId: number): string[] {
  const row = hasWorkspaceTable(db) ? (db.prepare("SELECT data FROM workspace WHERE user_id = ?").get(userId) as { data: string } | undefined) : undefined;
  let saved: unknown;
  try {
    saved = row ? (JSON.parse(row.data) as { watchlist?: unknown }).watchlist : undefined;
  } catch {
    saved = undefined;
  }
  if (!Array.isArray(saved)) return [...DEFAULT_WATCHLIST_SYMBOLS];
  return [...new Set(saved.map(symbolOf).filter((s): s is string => s !== null))];
}

/** Opens the Watchlists kept in `db`, making their table on first use and moving every saved
 * Workspace's watchlist over to its User's first Watchlist, once. */
export function openWatchlistStore(db: Database.Database, now: () => number = Date.now): WatchlistStore {
  db.exec(WATCHLISTS_TABLE_SQL);
  const select = db.prepare("SELECT id, name, symbols FROM watchlists WHERE user_id = ? ORDER BY position, id");
  const selectOne = db.prepare("SELECT id, name, symbols FROM watchlists WHERE user_id = ? AND id = ?");
  const everyRow = db.prepare("SELECT symbols FROM watchlists ORDER BY user_id, position, id");
  const count = db.prepare("SELECT COUNT(*) AS n FROM watchlists WHERE user_id = ?");
  const sameName = db.prepare("SELECT id FROM watchlists WHERE user_id = ? AND lower(name) = lower(?) AND id IS NOT ?");
  const insert = db.prepare(
    `INSERT INTO watchlists (user_id, name, position, symbols, updated_at)
     VALUES (?, ?, (SELECT COALESCE(MAX(position), -1) + 1 FROM watchlists WHERE user_id = ?), ?, ?)`
  );
  const setName = db.prepare("UPDATE watchlists SET name = ?, updated_at = ? WHERE user_id = ? AND id = ?");
  const setSymbols = db.prepare("UPDATE watchlists SET symbols = ?, updated_at = ? WHERE user_id = ? AND id = ?");
  const setPosition = db.prepare("UPDATE watchlists SET position = ? WHERE user_id = ? AND id = ?");
  const del = db.prepare("DELETE FROM watchlists WHERE user_id = ? AND id = ?");

  type Row = { id: number; name: string; symbols: string };
  const watchlistOf = (row: Row): Watchlist => ({ id: row.id, name: row.name, symbols: JSON.parse(row.symbols) as string[] });
  const stamp = () => new Date(now()).toISOString();

  /** Makes the User's first Watchlist when they have none. */
  const ensureFirst = db.transaction((userId: number) => {
    if ((count.get(userId) as { n: number }).n > 0) return;
    insert.run(userId, FIRST_WATCHLIST_NAME, userId, JSON.stringify(firstSymbols(db, userId)), stamp());
  });

  if (hasWorkspaceTable(db)) {
    for (const { user_id } of db.prepare("SELECT user_id FROM workspace ORDER BY user_id").all() as { user_id: number }[]) {
      ensureFirst(user_id);
    }
  }

  const list = (userId: number): Watchlist[] => {
    ensureFirst(userId);
    return (select.all(userId) as Row[]).map(watchlistOf);
  };
  const get = (userId: number, id: number) => {
    const row = selectOne.get(userId, id) as Row | undefined;
    return row ? watchlistOf(row) : null;
  };
  const unique = (symbols: string[]) => [...new Set(symbols)];

  return {
    list,
    get,
    symbols: (userId) => unique(list(userId).flatMap((w) => w.symbols)),
    everySymbol: () => unique((everyRow.all() as { symbols: string }[]).flatMap((row) => JSON.parse(row.symbols) as string[])),
    create: db.transaction((userId: number, rawName: string, rawSymbols: unknown = []): Watchlist | WatchlistRefusal => {
      ensureFirst(userId);
      const name = nameOf(rawName);
      const symbols = symbolsOf(rawSymbols);
      if (name === null || symbols === null) return "invalid";
      if (sameName.get(userId, name, null)) return "taken";
      if ((count.get(userId) as { n: number }).n >= WATCHLISTS_PER_USER) return "full";
      const { lastInsertRowid } = insert.run(userId, name, userId, JSON.stringify(symbols), stamp());
      return get(userId, Number(lastInsertRowid))!;
    }),
    update: db.transaction((userId: number, id: number, change: { name?: unknown; symbols?: unknown }): Watchlist | WatchlistRefusal => {
      if (!get(userId, id)) return "missing";
      const name = change.name === undefined ? undefined : nameOf(change.name);
      const symbols = change.symbols === undefined ? undefined : symbolsOf(change.symbols);
      if (name === null || symbols === null) return "invalid";
      if (name !== undefined && sameName.get(userId, name, id)) return "taken";
      if (name !== undefined) setName.run(name, stamp(), userId, id);
      if (symbols !== undefined) setSymbols.run(JSON.stringify(symbols), stamp(), userId, id);
      return get(userId, id)!;
    }),
    reorder: db.transaction((userId: number, ids: number[]): boolean => {
      const theirs = (select.all(userId) as Row[]).map((r) => r.id);
      const named = new Set(ids);
      if (ids.length !== theirs.length || named.size !== ids.length || !theirs.every((id) => named.has(id))) return false;
      ids.forEach((id, position) => setPosition.run(position, userId, id));
      return true;
    }),
    remove: db.transaction((userId: number, id: number): "removed" | "missing" | "last" => {
      if (!get(userId, id)) return "missing";
      if ((count.get(userId) as { n: number }).n <= 1) return "last";
      del.run(userId, id);
      return "removed";
    }),
  };
}
