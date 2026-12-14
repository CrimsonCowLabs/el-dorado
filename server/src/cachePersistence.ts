import Database from "better-sqlite3";
import type { CachePersistence, PersistedEntry } from "./cache.js";

// SQLite backing store for cache.ts, so last-known market data survives a
// server restart (a restart otherwise empties the stale fallback right when
// providers are most likely to be throttling the burst of refetches).
//
// Lives in its own file (data/cache.db), not terminal.db: cache churn never
// touches user data, and deleting the file is always a safe cache reset.
//
// Writes are buffered and flushed in one transaction every flushIntervalMs.
// Hot keys (1s quotes, a 1500-row market scan every 3s) are written to disk at
// most once per minPersistIntervalMs: surviving a restart only needs a recent
// value, not every tick. close() flushes everything regardless.

export type SqliteCachePersistence = CachePersistence & {
  flush(): void;
  close(): void;
};

type Options = {
  flushIntervalMs?: number;
  minPersistIntervalMs?: number;
  /** Rows not rewritten within this window are pruned on open. */
  maxAgeMs?: number;
  /** Newest rows kept on open; older ones beyond this are pruned. */
  maxRows?: number;
};

// JSON can't carry Maps (finra-shortvol-day caches one), so tag them.
function serialize(value: unknown): string {
  return JSON.stringify(value, (_k, v) => (v instanceof Map ? { __cacheMap: [...v.entries()] } : v));
}
function deserialize(text: string): unknown {
  return JSON.parse(text, (_k, v) => (v && typeof v === "object" && Array.isArray(v.__cacheMap) ? new Map(v.__cacheMap) : v));
}

export function openSqliteCachePersistence(file: string, opts: Options = {}): SqliteCachePersistence {
  const flushIntervalMs = opts.flushIntervalMs ?? 2_000;
  const minPersistIntervalMs = opts.minPersistIntervalMs ?? 60_000;
  const maxAgeMs = opts.maxAgeMs ?? 7 * 86_400_000;
  const maxRows = opts.maxRows ?? 10_000;

  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL"); // a cache can lose its last write on power loss
  db.exec(`CREATE TABLE IF NOT EXISTS cache_entries (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    expires INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`);
  db.prepare("DELETE FROM cache_entries WHERE updated_at < ?").run(Date.now() - maxAgeMs);
  db.prepare(
    "DELETE FROM cache_entries WHERE key NOT IN (SELECT key FROM cache_entries ORDER BY updated_at DESC LIMIT ?)"
  ).run(maxRows);

  const selectStmt = db.prepare("SELECT value, expires FROM cache_entries WHERE key = ?");
  const upsertStmt = db.prepare(
    `INSERT INTO cache_entries (key, value, expires, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires = excluded.expires, updated_at = excluded.updated_at`
  );

  // substr/length rather than LIKE, so a `%` or `_` in the prefix is matched literally.
  const deletePrefixStmt = db.prepare("DELETE FROM cache_entries WHERE substr(key, 1, length(@prefix)) = @prefix");

  const pending = new Map<string, PersistedEntry>();
  const lastPersisted = new Map<string, number>();

  const writeBatch = db.transaction((force: boolean) => {
    const now = Date.now();
    for (const [key, entry] of pending) {
      const last = lastPersisted.get(key);
      if (!force && last !== undefined && now - last < minPersistIntervalMs) continue;
      pending.delete(key);
      let text: string;
      try {
        text = serialize(entry.value);
      } catch {
        continue; // unserializable (e.g. circular): just don't persist it
      }
      upsertStmt.run(key, text, entry.expires, now);
      lastPersisted.delete(key);
      lastPersisted.set(key, now);
    }
    while (lastPersisted.size > maxRows) lastPersisted.delete(lastPersisted.keys().next().value!);
  });

  function flushNow(force: boolean): void {
    if (pending.size === 0) return;
    try {
      writeBatch(force);
    } catch (err) {
      console.error("[cache] persist flush failed:", err instanceof Error ? err.message : err);
    }
  }

  const timer = setInterval(() => flushNow(false), flushIntervalMs);
  timer.unref();
  let closed = false;

  return {
    load(key) {
      const buffered = pending.get(key);
      if (buffered) return buffered;
      const row = selectStmt.get(key) as { value: string; expires: number } | undefined;
      if (!row) return undefined;
      try {
        return { value: deserialize(row.value), expires: row.expires };
      } catch {
        return undefined;
      }
    },
    save(key, entry) {
      if (closed) return;
      pending.set(key, entry);
    },
    deletePrefix(prefix) {
      if (closed) return;
      for (const key of [...pending.keys()]) if (key.startsWith(prefix)) pending.delete(key);
      for (const key of [...lastPersisted.keys()]) if (key.startsWith(prefix)) lastPersisted.delete(key);
      // Synchronous, unlike save: a purge is rare, and it must be on disk before the caller
      // goes on, or a restart in the flush window would bring the purged rows back.
      deletePrefixStmt.run({ prefix });
    },
    flush: () => flushNow(false),
    close() {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      flushNow(true);
      db.close();
    },
  };
}
