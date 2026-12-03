---
status: accepted
---

# Price Bars live in their own SQLite file behind a narrow store interface, not in DuckDB

Epic #156 makes **Price Bars** durable: the price-history service (`server/src/priceHistory.ts`, #157) will serve a Chart Window as a slice of stored bars instead of refetching a provider series every time the user switches windows (#158 is the first slice). That needs a storage engine for roughly 600 universe symbols × full daily history (about 6M rows), plus intraday Bar Intervals for a few symbols. The candidates were **SQLite**, which the server already uses through better-sqlite3 for `terminal.db` and `cache.db`, and **DuckDB**, a columnar engine built for analytics. We chose SQLite, in a new file of its own, behind a small synchronous store interface. The workload is dominated by one-symbol chart reads and small appends, and SQLite is 10–1000× faster at those. DuckDB only wins the cross-universe scans, and those can be served well enough from SQLite by reading per symbol. DuckDB would also add about 97 MB of native library to the image and about 6× the memory.

## Benchmark

The script is `server/scripts/bench-price-bars.mjs`; its header explains how to re-run it, including how to add DuckDB from a throwaway folder (DuckDB is not a dependency of this repo). It writes the same seeded synthetic data to each engine: 600 symbols × 10,000 daily bars, plus 20 symbols with 5m (60 sessions), 15m (60 sessions) and 1h (500 sessions) bars, for 6,194,800 rows. Both engines get the same table: `price_bars(symbol, interval, time, open, high, low, close, volume)` with primary key `(symbol, interval, time)`; in SQLite it is `WITHOUT ROWID`, in WAL mode with `synchronous = NORMAL`, the same as `cache.db`. Each engine runs in its own child process.

Run on 2026-12-03: Node v22.23.1, Linux 7.0.0-43-generic, 12th Gen Intel i7-1260P (16 threads), 15 GiB RAM, NVMe SSD. better-sqlite3 13.0.3 (SQLite), @duckdb/node-api 2.0.1-r.1 (DuckDB). Times are p50 / p95.

| Operation | SQLite | DuckDB |
|---|---|---|
| Bulk load 6.19M rows | 12.3 s | 10.6 s |
| File size after load / after the run below | 410 / 410 MB | 588 / 967 MB |
| Peak RSS of the benchmark process | 147 MB | 874 MB |
| Chart read: one symbol, 1d, last 365 days (365 rows) ×2000 | 0.104 / 0.125 ms | 1.41 / 2.41 ms |
| Chart read: one symbol, 1d, full history (9,999 rows) ×300 | 2.93 / 4.83 ms | 4.95 / 6.78 ms |
| Chart read: one symbol, 5m, last session (78 rows) ×2000 | 0.023 / 0.028 ms | 1.14 / 1.92 ms |
| Latest stored bar time ×2000 | 0.002 / 0.005 ms | 0.99 / 1.32 ms |
| Upsert 3 bars in one transaction (rewrite today's bar, add two) ×1000 | 0.011 / 0.014 ms | 21.97 / 24.74 ms |
| Scan: last 20 closes for every symbol, one SQL window query | 386 / 390 ms | 22.0 / 39.2 ms |
| Scan: same, as 600 per-symbol `ORDER BY time DESC LIMIT 20` reads | 6.4 / 8.3 ms | — |
| Scan: close above 200-day SMA, one SQL window query | 402 / 407 ms | 13.0 / 13.9 ms |
| Scan: same, as 600 per-symbol 200-close reads plus a JS average | 27.8 / 28.4 ms | — |
| Scan: min/max/avg/sum over all ~6M daily rows, grouped by symbol | 733 / 741 ms | 16.2 / 18.2 ms |

How to read it:

- **Chart reads and appends, the primary workload, favour SQLite by a wide margin.** A 1Y slice is about 0.1 ms in SQLite and 1.4 ms in DuckDB. An upsert of a few bars is 0.01 ms against 22 ms, because each small DuckDB commit pays for its write-ahead log and its primary-key index.
- **DuckDB wins the cross-universe scans, as expected, by 18–45× when both engines run the same SQL.** But the screener-style scans don't need to be one SQL query: reading the last N bars for each of the 600 symbols through the primary key takes SQLite 6–28 ms, which is as fast as DuckDB or faster. Only a scan over *all* of history (the last row) has no per-symbol shortcut, and there SQLite takes about 0.7 s.
- **DuckDB's file grew from 588 MB to 967 MB** over 1,000 small upserts and a checkpoint. Frequent small writes are the pattern this store will see all day.

## Constraints weighed

- **Image size and native dependencies.** better-sqlite3 is already in the production image (its linux-x64 binary is 2.2 MB; the installed package is 27 MB because it ships prebuilds for every platform and the SQLite source). `@duckdb/node-api` would add about 97 MB unpacked on linux-x64 (`libduckdb.so` 96.5 MB, plus a 0.5 MB addon and 1.9 MB of JS), measured with `du` after `npm install` in a throwaway folder. It ships one prebuilt package per platform, so `node:22-slim` (glibc) is covered.
- **Synchronous vs asynchronous API.** better-sqlite3 is synchronous, like `db.ts` and `cachePersistence.ts`. `@duckdb/node-api` is promise-only. `getHistory` is already async, so DuckDB wouldn't break the service, but every store call and test would become async for no benefit to this workload. A synchronous call blocks the event loop. That's fine at 0.1–5 ms per chart read, but it is why a full-history scan (about 0.7 s) must not run in the request path on SQLite. See the switch triggers below.
- **File locking.** SQLite in WAL mode allows one writer and many readers, including readers in other processes (the `sqlite3` CLI, a second dev server during a `tsx watch` restart). DuckDB takes an exclusive lock on its file for any read-write process, so a second process can't even open it to read.
- **Safe reset.** Both engines keep the whole store in one file plus a WAL. A file of its own makes deleting it a cache reset, just as deleting `cache.db` is today.
- **Where the bars live.** They get a file of their own, `DATA_DIR/price-bars.db`, not `terminal.db` or `cache.db`. `terminal.db` holds user data (Transactions, Memory Entries, the Audit Log) that must never be reset with market data, and bulk loads shouldn't hold its write lock. `cache.db` is a JSON key-value store that prunes itself to 10,000 rows and 7 days on open, which would evict whole bar series.

## Considered options

- **DuckDB as the store.** Rejected for the numbers and constraints above: it is slower on the hot path, larger, async-only, exclusively locked, and its file bloats under small writes. Its one advantage is analytics the app doesn't run yet.
- **SQLite for the store, with DuckDB attached read-only for analytics** (DuckDB's `sqlite` extension can query a SQLite file in place). This keeps the write path on SQLite and adds columnar scans only if they're needed. It isn't needed today, so it is the first thing to try if a switch trigger fires, not something to build now.
- **Bars in `terminal.db` or `cache.db`.** Rejected; see "Where the bars live".

## The store interface

The price-history service owns the Chart Window → Bar Interval mapping, the provider fallback, and freshness. The store only knows bars. It is synchronous and works in UTC epoch seconds, the same `time` unit the existing `Candle` type uses:

```ts
type BarInterval = "5m" | "15m" | "1h" | "1d" | "1wk" | "1mo";
type PriceBar = { time: number; open: number; high: number; low: number; close: number; volume: number }; // = Candle

interface PriceBarStore {
  /** Stored bars for one symbol and interval with from <= time < to, oldest first; [] if none. */
  getBars(symbol: string, interval: BarInterval, from: number, to: number): PriceBar[];
  /** Insert or replace bars by (symbol, interval, time), all in one transaction.
   * Replacing is what lets today's still-forming bar be rewritten. */
  upsertBars(symbol: string, interval: BarInterval, bars: PriceBar[]): void;
  /** Time of the newest stored bar for this symbol and interval, or null if none. */
  latestBarTime(symbol: string, interval: BarInterval): number | null;
  close(): void;
}
```

`getHistory(symbol, window)` maps the window to a Bar Interval and a start time, calls `getBars`, and falls through to the providers on a miss or when the stored series is stale. It saves what it fetched with `upsertBars`. Incremental refresh later asks `latestBarTime` and fetches only bars after it. Symbols are stored upper-cased, the same way `getHistory` normalizes them today. Deleting `price-bars.db` must always leave a valid, empty store.

## Consequences

- #158 adds `price-bars.db` and a better-sqlite3 implementation of `PriceBarStore`, opened next to `cache.db` in `server/src/index.ts`. No new dependency.
- Whole-history, cross-universe queries are slow on SQLite (about 0.7 s for 6M rows) and block the event loop while they run. Screeners should read the last N bars per symbol, which is fast. Anything that really needs all of history should run off the request path, for example in the scheduler.
- #158's freshness rule ("stored series older than the history TTL") depends on when the series was *fetched*, which `latestBarTime` can't tell on weekends and holidays. If #158 needs it, it adds a fetched-at record per (symbol, interval) to the same file, rather than widening `getBars`.
- **Amendment (#158).** It did need it. The interface gained two methods, backed by a `series_fetches(symbol, interval, fetched_at)` table in `price-bars.db`: `fetchedAt(symbol, interval): number | null` and `recordFetch(symbol, interval, atMs)`, both in epoch **milliseconds** (a wall-clock fetch time, not a bar time). The service records a fetch only after a successful, non-empty save. It also keys every 1d bar to UTC midnight of its date before saving, because providers stamp daily bars at different times of day (Yahoo uses the session open), and a series refetched from a different provider would otherwise store one trading day twice. The implementation is `server/src/priceBarStore.ts`.
- **Amendment (#159).** The store interface is unchanged; the freshness rule now drives an *incremental* refresh. When a stored daily series is stale, the service asks the provider chain for daily bars from `CORRECTION_DAYS` (7 calendar days, about five sessions) before `latestBarTime`, so late corrections to recent bars replace the stored ones. Only when nothing is stored, or the newest stored bar is older than a full fetch reaches (400 days), does it fetch the whole series. Equity sources take either a Chart Window or a daily range (`{ dailyFrom }`): Nasdaq (from/to dates), Yahoo (`period1`/`period2`) and Finnhub (`from`/`to`) request exactly that range; Stooq can only return its full series, so it is fetched whole and only the bars in the range are kept. Once the market has opened, if the provider that answered had no bar for today (Nasdaq is end-of-day), today's bar is fetched from Yahoo, then Finnhub, and upserted as a real bar, rewritten on each refresh until the final bar replaces it. The quote-built "synthetic" bar is only a last resort, used when neither of those could answer; if one answered without a bar for today (a market holiday), no today bar is stored. A failed incremental refresh logs, records no fetch, and serves the stored bars; only a failed full fetch is an error.
- **Amendment (#160).** 5Y and MAX are served from the same stored 1d series, aggregated on read into weekly (5Y) and monthly (MAX) bars; aggregated bars are not stored. A week starts on Monday and a month on the 1st, and each aggregated bar is keyed to UTC midnight of that first calendar day even if it didn't trade (the convention Yahoo's weekly and monthly bars use). Open is the first open, high the max, low the min, close the last close, volume the sum; the current partial week or month is included, so it shows the latest daily bar. 5Y starts at the Monday of the week five calendar years back; MAX is everything stored. MAX needs full depth, so the interface gained two more methods, backed by a `series_coverage(symbol, interval, covered_from)` table: `coveredFrom(symbol, interval): number | null` and `recordCoveredFrom(symbol, interval, from)`, in UTC epoch **seconds**. `coveredFrom` is the time from which the stored series is known to be complete, which is the *requested* start of the last full fetch, not the oldest stored bar. The depth rule: a 400-day full fetch records its start; so does a full fetch after a gap (stored bars older than 400 days), which overwrites a deeper record because the old bars are no longer contiguous; an incremental refresh leaves the record alone. When 5Y or MAX finds `coveredFrom` null or later than its start, the service backfills full history once (a daily range from 0: Nasdaq returns back to about 1990, Yahoo to the listing, Stooq its whole series) and records 0. A symbol that listed recently has no older bars to find, but its record is 0 all the same, so it is never backfilled again. A failed backfill records nothing and serves the stored bars if there are any; with none stored it is an error. A backfill asked for while a shallower refresh of the same symbol is in flight runs after it.
- **Amendment (#161).** The intraday Chart Windows have stored series of their own. 1D and 5D read the `5m` series: 1D is the latest session and 5D the latest five, aggregated on read into `15m` bars (15m bars are not stored). 1M reads the `1h` series from one calendar month back. Before #161, 1M was in fact daily: Nasdaq answered it first with about 25 daily bars, and only a Nasdaq failure gave Yahoo's 1h bars. A session is a run of bars without a gap of 4 hours or more, so no exchange's hours or time zone need to be known. A 15m bar starts on a clock quarter in UTC; ET is a whole number of hours off UTC, so these are also ET's quarters and where Yahoo's own 5D 15m bars start (09:30, 09:45 ET, ...). Same OHLCV rule as #160. 5m bars are keyed to the 5-minute grid, so the extra live point Yahoo adds (stamped at the last trade) folds into the bar it falls in; 1h bars keep the provider's times (Yahoo stamps them on the half hour, from 09:30 ET).
  - **The range seam.** An equity source can also be asked for an intraday range, `{ interval: "5m" | "1h", from, to? }` (UTC epoch seconds, `to` open-ended through now). Yahoo asks `period1`/`period2` with `interval=5m|1h` (it keeps 5m for about 60 days and 1h for about 730, both well past what's needed). Finnhub asks `resolution=5|60` with `from`/`to`. Yahoo also appends its live point when it falls outside the period, so only bars inside the range are kept. Plans follow #158–#160, per (symbol, interval), using the same `fetchedAt` and `coveredFrom` records: a full fetch from the window's start (1D: 4 calendar days back; 5D: 10; 1M: a calendar month) when nothing is stored, the series isn't known complete, or its newest bar predates the start; a series complete only from later than the start (1D stored, 5D asked) fetches just the missing older part `[start, coveredFrom)` if it is fresh, or one fetch from the start if it is stale; otherwise a stale series is refetched from 6 bars before its newest one. The fetched range *replaces* the stored bars in it (one transaction), so a forming bar, Yahoo's live point or bars at another provider's alignment don't linger. An empty answer replaces nothing. One fetch per series is in flight at a time: one that already reaches back far enough is shared, a deeper one runs after it.
  - **No daily bars in an intraday interval.** This is enforced in two ways. Only Yahoo, then Finnhub, are ever asked for an intraday interval. Nasdaq and Stooq are not asked, and their live adapters refuse an intraday range. And an answer whose bars are all at least 12 hours apart (spaced like a daily series) counts as that source failing, so the next one is tried and nothing is stored. Without a store, 1D/5D/1M are likewise asked only of Yahoo and Finnhub, with the same check.
  - **Freshness.** 5m keeps the 5 s TTL that 1D/5D had (the chart polls them every 8 s), so a poll during the session asks only for about the last half hour; 1h keeps 1M's 20 s. A failed refresh with bars stored logs, records no fetch, and serves the stored bars; with nothing stored it is an error.
  - **Pruning.** After each save, bars older than the earliest start of any window reading that interval are deleted: 5m before 5D's start (10 days), 1h before 1M's (a calendar month). `coveredFrom` is raised to that cutoff if it was older. So each intraday series holds at most about 10 days of 5m bars (about 600) or a month of 1h bars (about 150) per symbol.
  - **Interface.** The store gained two methods: `replaceBars(symbol, interval, from, to, bars)`, which deletes the stored bars with `from <= time < to` and writes `bars` in one transaction, and `deleteBarsBefore(symbol, interval, before)`, which returns how many bars it deleted.
- **What would trigger a switch.** Revisit this ADR if a cross-universe analytic over full history (or over more than a few hundred bars per symbol) becomes a user-facing, request-path feature with a latency budget that per-symbol reads can't meet, or if the universe or history grows by about 10× so that per-symbol loops stop being fast. The first step is then DuckDB attached read-only to `price-bars.db` for those queries, keeping writes on SQLite. Moving the store wholesale is the second step, and it touches only the `PriceBarStore` implementation.
