import Database from "better-sqlite3";

// The durable Price Bar store (ADR-0009). It lives in its own file,
// DATA_DIR/price-bars.db, next to cache.db and apart from terminal.db: bars
// are market data, so deleting the file is always a safe reset (the next
// request refetches), and it must never share a reset or a write lock with
// user data.
//
// The store only knows bars. The price-history service owns which Chart
// Window maps to which Bar Interval, the provider fallback, and freshness.

export type BarInterval = "1m" | "5m" | "15m" | "1h" | "1d" | "1wk" | "1mo";

/** One OHLCV bar; `time` is the bar's start in UTC epoch seconds. Same shape as `Candle`. */
export type PriceBar = { time: number; open: number; high: number; low: number; close: number; volume: number };

export interface PriceBarStore {
  /** Stored bars for one symbol and interval with from <= time < to, oldest first; [] if none. */
  getBars(symbol: string, interval: BarInterval, from: number, to: number): PriceBar[];
  /** Insert or replace bars by (symbol, interval, time), all in one transaction.
   * Replacing is what lets today's still-forming bar be rewritten. */
  upsertBars(symbol: string, interval: BarInterval, bars: PriceBar[]): void;
  /** Replace every stored bar with from <= time < to by `bars`, in one
   * transaction: a stored bar in the range that `bars` lacks is deleted.
   * An intraday refresh uses this so the provider's answer for the range it
   * covered is the whole truth (a provider's off-grid live point, or bars at
   * another provider's alignment, don't linger). `bars` outside the range
   * are ignored. */
  replaceBars(symbol: string, interval: BarInterval, from: number, to: number, bars: PriceBar[]): void;
  /** Delete this symbol's bars at this interval with time < `before`;
   * returns how many were deleted. Intraday series are pruned with this. */
  deleteBarsBefore(symbol: string, interval: BarInterval, before: number): number;
  /** Time of the newest stored bar for this symbol and interval, or null if none. */
  latestBarTime(symbol: string, interval: BarInterval): number | null;
  /** When this symbol's series at this interval was last fetched from upstream
   * (epoch milliseconds), or null if never. Unlike latestBarTime this still
   * moves on weekends and holidays, when a fetch brings no new bar. */
  fetchedAt(symbol: string, interval: BarInterval): number | null;
  /** Record that this symbol's series at this interval was fetched at `atMs` (epoch ms). */
  recordFetch(symbol: string, interval: BarInterval, atMs: number): void;
  /** The earliest time (UTC epoch seconds) from which this symbol's stored
   * series at this interval is known to be complete: the start of the last
   * full fetch, 0 after a full-history backfill. Null if never recorded. A
   * symbol may have no bars that old (it listed later); this records what
   * was asked for, not the oldest bar, so a backfill is never repeated. */
  coveredFrom(symbol: string, interval: BarInterval): number | null;
  /** Record that this symbol's series at this interval is complete from `from`
   * (UTC epoch seconds), replacing any earlier record. */
  recordCoveredFrom(symbol: string, interval: BarInterval, from: number): void;
  close(): void;
}

/** Opens (creating if needed) the store at `file`; pass ":memory:" for a throwaway store. */
export function openPriceBarStore(file: string): PriceBarStore {
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL"); // market data: losing the last write on power loss just means a refetch
  db.exec(`
    CREATE TABLE IF NOT EXISTS price_bars (
      symbol TEXT NOT NULL,
      interval TEXT NOT NULL,
      time INTEGER NOT NULL,
      open REAL NOT NULL,
      high REAL NOT NULL,
      low REAL NOT NULL,
      close REAL NOT NULL,
      volume REAL NOT NULL,
      PRIMARY KEY (symbol, interval, time)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS series_fetches (
      symbol TEXT NOT NULL,
      interval TEXT NOT NULL,
      fetched_at INTEGER NOT NULL,
      PRIMARY KEY (symbol, interval)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS series_coverage (
      symbol TEXT NOT NULL,
      interval TEXT NOT NULL,
      covered_from INTEGER NOT NULL,
      PRIMARY KEY (symbol, interval)
    ) WITHOUT ROWID;
  `);

  const selectBars = db.prepare(
    `SELECT time, open, high, low, close, volume FROM price_bars
     WHERE symbol = ? AND interval = ? AND time >= ? AND time < ? ORDER BY time`
  );
  const upsertBar = db.prepare(
    `INSERT INTO price_bars (symbol, interval, time, open, high, low, close, volume)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(symbol, interval, time) DO UPDATE SET
       open = excluded.open, high = excluded.high, low = excluded.low,
       close = excluded.close, volume = excluded.volume`
  );
  const selectLatest = db.prepare("SELECT MAX(time) AS t FROM price_bars WHERE symbol = ? AND interval = ?");
  const selectFetchedAt = db.prepare("SELECT fetched_at FROM series_fetches WHERE symbol = ? AND interval = ?");
  const upsertFetchedAt = db.prepare(
    `INSERT INTO series_fetches (symbol, interval, fetched_at) VALUES (?, ?, ?)
     ON CONFLICT(symbol, interval) DO UPDATE SET fetched_at = excluded.fetched_at`
  );

  const selectCoveredFrom = db.prepare("SELECT covered_from FROM series_coverage WHERE symbol = ? AND interval = ?");
  const upsertCoveredFrom = db.prepare(
    `INSERT INTO series_coverage (symbol, interval, covered_from) VALUES (?, ?, ?)
     ON CONFLICT(symbol, interval) DO UPDATE SET covered_from = excluded.covered_from`
  );

  const key = (symbol: string) => symbol.toUpperCase();

  const deleteRange = db.prepare("DELETE FROM price_bars WHERE symbol = ? AND interval = ? AND time >= ? AND time < ?");
  const deleteBefore = db.prepare("DELETE FROM price_bars WHERE symbol = ? AND interval = ? AND time < ?");

  const writeBars = (symbol: string, interval: BarInterval, bars: PriceBar[]) => {
    for (const b of bars) upsertBar.run(symbol, interval, b.time, b.open, b.high, b.low, b.close, b.volume ?? 0);
  };
  const upsertAll = db.transaction(writeBars);
  const replaceRange = db.transaction(
    (symbol: string, interval: BarInterval, from: number, to: number, bars: PriceBar[]) => {
      deleteRange.run(symbol, interval, from, to);
      writeBars(symbol, interval, bars.filter((b) => b.time >= from && b.time < to));
    }
  );

  return {
    getBars(symbol, interval, from, to) {
      return selectBars.all(key(symbol), interval, from, to) as PriceBar[];
    },
    upsertBars(symbol, interval, bars) {
      if (bars.length > 0) upsertAll(key(symbol), interval, bars);
    },
    replaceBars(symbol, interval, from, to, bars) {
      replaceRange(key(symbol), interval, from, to, bars);
    },
    deleteBarsBefore(symbol, interval, before) {
      return deleteBefore.run(key(symbol), interval, before).changes;
    },
    latestBarTime(symbol, interval) {
      const row = selectLatest.get(key(symbol), interval) as { t: number | null } | undefined;
      return row?.t ?? null;
    },
    fetchedAt(symbol, interval) {
      const row = selectFetchedAt.get(key(symbol), interval) as { fetched_at: number } | undefined;
      return row?.fetched_at ?? null;
    },
    recordFetch(symbol, interval, atMs) {
      upsertFetchedAt.run(key(symbol), interval, Math.round(atMs));
    },
    coveredFrom(symbol, interval) {
      const row = selectCoveredFrom.get(key(symbol), interval) as { covered_from: number } | undefined;
      return row?.covered_from ?? null;
    },
    recordCoveredFrom(symbol, interval, from) {
      upsertCoveredFrom.run(key(symbol), interval, Math.floor(from));
    },
    close() {
      if (db.open) db.close();
    },
  };
}
