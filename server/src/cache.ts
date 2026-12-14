type Entry = { value: unknown; expires: number };

// Optional durable backing store (see cachePersistence.ts), so last-known
// values survive a server restart. Memory stays the source of truth while the
// process runs; the backend is consulted only on a memory miss. Never
// configured in tests unless a test attaches one.
export type PersistedEntry = Entry;
export interface CachePersistence {
  load(key: string): PersistedEntry | undefined;
  /** May buffer: a cache write must never wait on disk. */
  save(key: string, entry: PersistedEntry): void;
  /** Deletes every persisted row whose key starts with `prefix`, buffered writes included,
   * so a purge (cacheDeletePrefix) can't be undone by the next memory miss hydrating the
   * purged value back from disk (#39). */
  deletePrefix(prefix: string): void;
}
let persistence: CachePersistence | null = null;

export function setCachePersistence(p: CachePersistence | null): void {
  persistence = p;
}

// A failing disk must degrade to "no persistence", never fail a request.
function persistLoad(key: string): PersistedEntry | undefined {
  if (!persistence) return undefined;
  try {
    return persistence.load(key);
  } catch {
    return undefined;
  }
}
function persistSave(key: string, entry: PersistedEntry): void {
  if (!persistence) return;
  try {
    persistence.save(key, entry);
  } catch {
    // best effort
  }
}

// Prefixes whose persisted rows a purge failed to delete (the disk threw): those keys are
// never hydrated again in this process, so the purge still holds. Values cached under them
// afterwards live in memory as usual; only the restart-survival of these keys is lost.
const unhydratablePrefixes = new Set<string>();

function persistDeletePrefix(prefix: string): void {
  if (!persistence) return;
  try {
    persistence.deletePrefix(prefix);
  } catch {
    unhydratablePrefixes.add(prefix);
  }
}

/** On a memory miss, pull the key's last persisted value into memory: into the
 * fresh store if its TTL hasn't run out, and into the stale store either way. */
function hydrate(key: string): Entry | undefined {
  for (const prefix of unhydratablePrefixes) if (key.startsWith(prefix)) return undefined;
  const row = persistLoad(key);
  if (!row) return undefined;
  staleSetMemory(key, row.value);
  if (Date.now() > row.expires) return undefined;
  store.set(key, row);
  evictLru(store, MAX_STORE_ENTRIES);
  return row;
}

// Caps the number of distinct keys each cache can hold. Keys are derived from
// caller-controlled input (symbols, search queries, etc.), so without a cap a
// remote caller could grow these maps without bound.
const MAX_STORE_ENTRIES = 1000;
const MAX_STALE_ENTRIES = 1000;

// Evicts the least-recently-used entry (Map iteration order = insertion order,
// and both `set` below re-insert on touch) until `map` is back under `max`.
function evictLru<V>(map: Map<string, V>, max: number): void {
  while (map.size > max) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    map.delete(oldestKey);
  }
}

const store = new Map<string, Entry>();

export function cacheGet<T>(key: string): T | undefined {
  const e = store.get(key) ?? (staleStore.has(key) ? undefined : hydrate(key));
  if (!e) return undefined;
  if (Date.now() > e.expires) {
    store.delete(key);
    return undefined;
  }
  // Re-insert to mark as most-recently-used.
  store.delete(key);
  store.set(key, e);
  return e.value as T;
}

export function cacheSet(key: string, value: unknown, ttlMs: number): void {
  const entry = { value, expires: Date.now() + ttlMs };
  store.delete(key);
  store.set(key, entry);
  evictLru(store, MAX_STORE_ENTRIES);
  persistSave(key, entry);
}

// Stale entries are kept around so provider outages can fall back to last-known data.
// Bounded and LRU-evicted for the same reason as `store` above.
const staleStore = new Map<string, unknown>();

function staleSetMemory(key: string, value: unknown): void {
  staleStore.delete(key);
  staleStore.set(key, value);
  evictLru(staleStore, MAX_STALE_ENTRIES);
}

/** Records a last-known value with no fresh lifetime. */
export function staleSet(key: string, value: unknown): void {
  staleSetMemory(key, value);
  persistSave(key, { value, expires: 0 });
}

export function staleGet<T>(key: string): T | undefined {
  if (!staleStore.has(key) && !hydrateStale(key)) return undefined;
  const value = staleStore.get(key) as T;
  staleStore.delete(key);
  staleStore.set(key, value);
  return value;
}

function hydrateStale(key: string): boolean {
  if (store.has(key)) return false; // memory already authoritative for this key
  return hydrate(key) !== undefined || staleStore.has(key);
}

// Concurrent misses for one key share a single loader call, so N open charts
// (or overlapping widgets) polling the same symbol cost one upstream fetch.
const inflight = new Map<string, Promise<unknown>>();

// After a loader fails with no stale value to fall back on, the failure is
// remembered for FAILURE_BACKOFF_MS: callers in that window get the same
// error without re-running the whole provider fallback chain. Without this,
// every client poll for a symbol the providers won't serve re-hits every
// provider, which is the traffic that keeps them throttling us.
export const FAILURE_BACKOFF_MS = 15_000;
const failures = new Map<string, { err: unknown; until: number }>();

export async function cached<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
  const hit = cacheGet<T>(key);
  if (hit !== undefined) return hit;
  const pending = inflight.get(key);
  if (pending) return pending as Promise<T>;
  const failed = failures.get(key);
  if (failed) {
    if (Date.now() < failed.until) throw failed.err;
    failures.delete(key);
  }
  const p = (async () => {
    try {
      const value = await fn();
      cacheSet(key, value, ttlMs);
      staleSetMemory(key, value);
      return value;
    } catch (err) {
      const stale = staleGet<T>(key);
      if (stale !== undefined) {
        // Hold the last-known value as "fresh" through the backoff window so
        // polls don't re-run the failing provider chain every TTL tick.
        cacheSet(key, stale, Math.max(ttlMs, FAILURE_BACKOFF_MS));
        return stale;
      }
      failures.set(key, { err, until: Date.now() + FAILURE_BACKOFF_MS });
      evictLru(failures, MAX_STORE_ENTRIES);
      throw err;
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, p);
  return p;
}

/**
 * Evicts every entry whose key starts with `prefix`: the fresh tier, the stale tier and the
 * persisted copy (#39). Used by the plugin hosted-API client (ADR-0008, eodgooch/OpenTerminal#146) to purge a whole
 * plugin's cache on a 401/403, and after a write, without tracking which paths it has cached:
 * every key it writes shares one `license-proxy:<pluginId>:` prefix, so one call here clears
 * all of them. The persisted copy matters: production persists every key (data/cache.db), and
 * a purge that left it would let the next memory miss hydrate the purged value straight back,
 * serving a lapsed key's premium data until its TTL ran out.
 */
export function cacheDeletePrefix(prefix: string): void {
  for (const key of [...store.keys()]) {
    if (key.startsWith(prefix)) store.delete(key);
  }
  for (const key of [...staleStore.keys()]) {
    if (key.startsWith(prefix)) staleStore.delete(key);
  }
  persistDeletePrefix(prefix);
}

export function cacheStore(key: string, value: unknown, ttlMs: number): void {
  cacheSet(key, value, ttlMs);
  staleSetMemory(key, value);
}

