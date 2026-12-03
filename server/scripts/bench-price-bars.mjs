#!/usr/bin/env node
// Price Bar storage benchmark: SQLite (better-sqlite3) vs DuckDB (@duckdb/node-api).
// Backs ADR-0009 (docs/adr/0009-price-bars-live-in-their-own-sqlite-file-behind-a-narrow-store-interface.md); see that
// ADR for the recorded numbers and how to read them.
//
// Usage (from the repo root, after `npm install`):
//
//   node server/scripts/bench-price-bars.mjs [--engine sqlite|duckdb|all] [--symbols 600] [--days 10000]
//
// DuckDB is deliberately not a dependency of this repo. To include it, install it into a
// throwaway folder and point DUCKDB_DIR at that folder:
//
//   mkdir -p /tmp/duck && (cd /tmp/duck && npm init -y && npm install @duckdb/node-api)
//   DUCKDB_DIR=/tmp/duck node server/scripts/bench-price-bars.mjs
//
// Without DUCKDB_DIR (or with --engine sqlite) only SQLite runs. Each engine runs in its
// own child process so peak RSS is measured per engine. Data is synthetic and seeded,
// so every run writes the same rows. Database files go in a temp dir that is removed
// afterwards.
//
// This file is plain .mjs outside server/src, so `tsc` (npm run build -w server) neither
// type-checks it nor emits it into dist.

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, statSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir, cpus, totalmem, platform, release } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";

// ---- args ----

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const ENGINE = arg("engine", "all");
const SYMBOLS = Number(arg("symbols", "600"));
const DAYS = Number(arg("days", "10000")); // ~40 years of trading days per symbol
const INTRADAY_SYMBOLS = Number(arg("intraday-symbols", "20"));
const CHILD = process.argv.includes("--child");

// ---- synthetic data ----

const DAY = 86_400;
// Daily bars end at this UTC midnight and step back one calendar day per bar (weekends
// aren't skipped: the row count and access pattern matter here, not the calendar).
const LAST_DAY = Math.floor(Date.UTC(2026, 10, 30) / 1000);

function mulberry32(seed) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const INTRADAY = [
  ["5m", 300, 60 * 78],
  ["15m", 900, 60 * 26],
  ["1h", 3600, 500 * 7],
];

const symbolName = (i) => `S${String(i).padStart(4, "0")}`;

/** Calls emit(symbol, interval, time, o, h, l, c, v) for every row, in key order. */
function generate(emit) {
  const rand = mulberry32(42);
  const walk = (symbol, interval, start, step, n) => {
    let price = 10 + rand() * 490;
    for (let k = 0; k < n; k++) {
      const open = price;
      const close = Math.max(0.5, open * (1 + (rand() - 0.5) * 0.04));
      const high = Math.max(open, close) * (1 + rand() * 0.01);
      const low = Math.min(open, close) * (1 - rand() * 0.01);
      emit(symbol, interval, start + k * step, open, high, low, close, Math.floor(rand() * 5_000_000));
      price = close;
    }
  };
  for (let s = 0; s < SYMBOLS; s++) walk(symbolName(s), "1d", LAST_DAY - (DAYS - 1) * DAY, DAY, DAYS);
  // Intraday for a small set: 60 sessions of 5m and 15m, ~500 sessions of 1h (6.5h
  // sessions), laid end to end so each series ends at LAST_DAY.
  for (let s = 0; s < INTRADAY_SYMBOLS; s++) {
    const sym = symbolName(s);
    for (const [interval, step, n] of INTRADAY) walk(sym, interval, LAST_DAY - n * step, step, n);
  }
}

// ---- timing helpers ----

async function timeMany(n, fn) {
  const samples = [];
  let rows;
  for (let i = 0; i < n; i++) {
    const t0 = performance.now();
    const out = await fn(i);
    samples.push(performance.now() - t0);
    if (Array.isArray(out)) rows = out.length;
  }
  samples.sort((a, b) => a - b);
  const pct = (p) => samples[Math.min(samples.length - 1, Math.floor(p * samples.length))];
  return { n, rows, p50: pct(0.5), p95: pct(0.95), mean: samples.reduce((a, b) => a + b, 0) / n };
}

function dirSize(dir) {
  return readdirSync(dir).reduce((sum, f) => sum + statSync(join(dir, f)).size, 0);
}

// ---- the workload, written once against a tiny engine adapter ----
//
// Each adapter exposes: load(), slice(symbol, interval, from, to), latest(symbol, interval),
// upsert(rows), and scans. The adapters mirror the storage interface ADR-0009 defines.

const SCANS = {
  // Last 20 daily closes for every symbol (screener input).
  lastNCloses: `
    SELECT symbol, time, close FROM (
      SELECT symbol, time, close,
             ROW_NUMBER() OVER (PARTITION BY symbol ORDER BY time DESC) AS rn
      FROM price_bars WHERE interval = '1d' AND time >= ?
    ) WHERE rn <= 20`,
  // Symbols whose latest close is above their 200-day simple moving average.
  aboveSma200: `
    WITH recent AS (
      SELECT symbol, time, close,
             ROW_NUMBER() OVER (PARTITION BY symbol ORDER BY time DESC) AS rn
      FROM price_bars WHERE interval = '1d' AND time >= ?
    )
    SELECT symbol FROM recent WHERE rn <= 200
    GROUP BY symbol
    HAVING MAX(CASE WHEN rn = 1 THEN close END) > AVG(close)`,
  // Full-history aggregate over all ~6M daily rows (range and volume per symbol).
  fullHistoryAgg: `
    SELECT symbol, MIN(low) AS lo, MAX(high) AS hi, AVG(close) AS avg_close, SUM(volume) AS vol
    FROM price_bars WHERE interval = '1d' GROUP BY symbol`,
};
// Bound the window-function scans to the last ~400 calendar days so both engines can
// use the time predicate; the full-history aggregate deliberately reads everything.
const SCAN_FROM = LAST_DAY - 400 * DAY;

async function runWorkload(engine, db, dir) {
  const results = { engine };
  const rand = mulberry32(7);
  const pick = () => symbolName(Math.floor(rand() * SYMBOLS));
  const pickIntraday = () => symbolName(Math.floor(rand() * INTRADAY_SYMBOLS));

  const t0 = performance.now();
  const rows = await db.load();
  results.loadRows = rows;
  results.loadSeconds = (performance.now() - t0) / 1000;
  results.fileMB = dirSize(dir) / 1e6;

  // Chart reads: one symbol's slice per request.
  results.read1Y = await timeMany(2000, () => db.slice(pick(), "1d", LAST_DAY - 365 * DAY, LAST_DAY));
  results.readMAX = await timeMany(300, () => db.slice(pick(), "1d", 0, LAST_DAY));
  // The last session of 5m bars (78 rows), as a 1D chart would ask for.
  results.read1D5m = await timeMany(2000, () => db.slice(pickIntraday(), "5m", LAST_DAY - 78 * 300, LAST_DAY));
  results.latest = await timeMany(2000, () => db.latest(pick(), "1d"));

  // Small appends: rewrite the latest bar (today's bar moving) plus add two new bars.
  let nextDay = LAST_DAY;
  results.upsert3 = await timeMany(1000, () => {
    const sym = pick();
    nextDay += DAY;
    const bar = (t) => [sym, "1d", t, 100, 101, 99, 100.5, 1000];
    return db.upsert([bar(LAST_DAY), bar(nextDay), bar(nextDay + DAY)]);
  });

  // Cross-universe scans (where a columnar engine should win).
  for (const [name, sql] of Object.entries(SCANS)) {
    const params = sql.includes("?") ? [SCAN_FROM] : [];
    await db.scan(sql, params); // warm-up
    results[name] = await timeMany(5, () => db.scan(sql, params));
  }
  // How the app would do lastNCloses with only per-symbol reads (no window function).
  if (db.lastNClosesPerSymbol) {
    results.lastNClosesPerSymbolLoop = await timeMany(5, () => db.lastNClosesPerSymbol(SYMBOLS, 20));
    // The same screener as aboveSma200, from 200 per-symbol closes and a JS average.
    results.aboveSma200PerSymbolLoop = await timeMany(5, () =>
      db.lastNClosesPerSymbol(SYMBOLS, 200).filter((bars) => {
        const avg = bars.reduce((sum, b) => sum + b.close, 0) / bars.length;
        return bars[0].close > avg;
      })
    );
  }

  await db.close();
  results.fileMBAfter = dirSize(dir) / 1e6;
  results.peakRssMB = process.resourceUsage().maxRSS / 1024;
  return results;
}

// ---- SQLite adapter ----

async function sqliteAdapter(dir) {
  const require = createRequire(join(fileURLToPath(import.meta.url), "../../package.json"));
  const Database = require("better-sqlite3");
  const db = new Database(join(dir, "price-bars.db"));
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  db.exec(`CREATE TABLE price_bars (
    symbol TEXT NOT NULL, interval TEXT NOT NULL, time INTEGER NOT NULL,
    open REAL NOT NULL, high REAL NOT NULL, low REAL NOT NULL, close REAL NOT NULL, volume REAL NOT NULL,
    PRIMARY KEY (symbol, interval, time)
  ) WITHOUT ROWID`);
  const insert = db.prepare("INSERT INTO price_bars VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
  const upsert = db.prepare(`INSERT INTO price_bars VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(symbol, interval, time) DO UPDATE SET open = excluded.open, high = excluded.high,
    low = excluded.low, close = excluded.close, volume = excluded.volume`);
  const sliceStmt = db.prepare(
    "SELECT time, open, high, low, close, volume FROM price_bars WHERE symbol = ? AND interval = ? AND time >= ? AND time < ? ORDER BY time"
  );
  const latestStmt = db.prepare("SELECT MAX(time) AS t FROM price_bars WHERE symbol = ? AND interval = ?");
  const lastN = db.prepare(
    "SELECT time, close FROM price_bars WHERE symbol = ? AND interval = '1d' ORDER BY time DESC LIMIT ?"
  );
  const upsertMany = db.transaction((rows) => {
    for (const r of rows) upsert.run(...r);
  });
  return {
    async load() {
      let n = 0;
      let batch = [];
      const flush = db.transaction((rows) => {
        for (const r of rows) insert.run(...r);
      });
      generate((...r) => {
        batch.push(r);
        n++;
        if (batch.length === 50_000) {
          flush(batch);
          batch = [];
        }
      });
      flush(batch);
      db.pragma("wal_checkpoint(TRUNCATE)");
      return n;
    },
    slice: (s, i, from, to) => sliceStmt.all(s, i, from, to),
    latest: (s, i) => latestStmt.get(s, i).t,
    upsert: (rows) => upsertMany(rows),
    scan: (sql, params) => db.prepare(sql).all(...params),
    lastNClosesPerSymbol(symbols, n) {
      const out = [];
      for (let s = 0; s < symbols; s++) out.push(lastN.all(symbolName(s), n));
      return out;
    },
    close() {
      db.pragma("wal_checkpoint(TRUNCATE)");
      db.close();
    },
  };
}

// ---- DuckDB adapter ----

async function duckdbAdapter(dir) {
  const require = createRequire(join(process.env.DUCKDB_DIR, "noop.js"));
  const { DuckDBInstance } = await import(pathToFileURL(require.resolve("@duckdb/node-api")).href);
  const instance = await DuckDBInstance.create(join(dir, "price-bars.duckdb"));
  const conn = await instance.connect();
  await conn.run(`CREATE TABLE price_bars (
    symbol VARCHAR NOT NULL, interval VARCHAR NOT NULL, time BIGINT NOT NULL,
    open DOUBLE NOT NULL, high DOUBLE NOT NULL, low DOUBLE NOT NULL, close DOUBLE NOT NULL, volume DOUBLE NOT NULL,
    PRIMARY KEY (symbol, interval, time)
  )`);
  const sliceStmt = await conn.prepare(
    "SELECT time, open, high, low, close, volume FROM price_bars WHERE symbol = $1 AND interval = $2 AND time >= $3 AND time < $4 ORDER BY time"
  );
  const latestStmt = await conn.prepare("SELECT MAX(time) AS t FROM price_bars WHERE symbol = $1 AND interval = $2");
  const upsertSql = `INSERT INTO price_bars VALUES ${Array(3).fill("(?, ?, ?, ?, ?, ?, ?, ?)").join(", ")}
    ON CONFLICT (symbol, interval, time) DO UPDATE SET open = excluded.open, high = excluded.high,
    low = excluded.low, close = excluded.close, volume = excluded.volume`;
  const bigint = (v) => BigInt(v);
  const read = async (stmt, values) => {
    stmt.bind(values);
    return (await stmt.runAndReadAll()).getRowObjects();
  };
  return {
    async load() {
      const appender = await conn.createAppender("price_bars");
      let n = 0;
      generate((symbol, interval, time, o, h, l, c, v) => {
        appender.appendVarchar(symbol);
        appender.appendVarchar(interval);
        appender.appendBigInt(bigint(time));
        appender.appendDouble(o);
        appender.appendDouble(h);
        appender.appendDouble(l);
        appender.appendDouble(c);
        appender.appendDouble(v);
        appender.endRow();
        n++;
      });
      appender.closeSync();
      await conn.run("CHECKPOINT");
      return n;
    },
    slice: (s, i, from, to) => read(sliceStmt, [s, i, bigint(from), bigint(to)]),
    latest: async (s, i) => (await read(latestStmt, [s, i]))[0].t,
    async upsert(rows) {
      await conn.run(upsertSql, rows.flat().map((v, k) => (k % 8 === 2 ? bigint(v) : v)));
    },
    scan: async (sql, params) =>
      (await conn.runAndReadAll(sql.replace("?", "$1"), params.map(bigint))).getRowObjects(),
    async close() {
      await conn.run("CHECKPOINT");
      conn.closeSync();
      instance.closeSync();
    },
  };
}

// ---- driver ----

function fmt(r) {
  const ms = (x) => `${x.p50.toFixed(3)} / ${x.p95.toFixed(3)} ms`;
  const lines = [
    `### ${r.engine}`,
    `load: ${r.loadRows.toLocaleString()} rows in ${r.loadSeconds.toFixed(1)} s; file ${r.fileMB.toFixed(0)} MB after load, ${r.fileMBAfter.toFixed(0)} MB at close; peak RSS ${r.peakRssMB.toFixed(0)} MB`,
    "operation (p50 / p95):",
  ];
  for (const k of ["read1Y", "readMAX", "read1D5m", "latest", "upsert3", ...Object.keys(SCANS), "lastNClosesPerSymbolLoop", "aboveSma200PerSymbolLoop"]) {
    if (r[k]) lines.push(`  ${k.padEnd(26)} ${ms(r[k])}  (n=${r[k].n}${r[k].rows !== undefined ? `, ${r[k].rows} rows` : ""})`);
  }
  return lines.join("\n");
}

async function child(engine) {
  const dir = mkdtempSync(join(tmpdir(), `price-bars-${engine}-`));
  try {
    const db = engine === "sqlite" ? await sqliteAdapter(dir) : await duckdbAdapter(dir);
    const r = await runWorkload(engine, db, dir);
    process.stdout.write(JSON.stringify(r));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function main() {
  const engines = ENGINE === "all" ? ["sqlite", "duckdb"] : [ENGINE];
  console.log(
    `Node ${process.version}, ${platform()} ${release()}, ${cpus()[0].model} x${cpus().length}, ${(totalmem() / 2 ** 30).toFixed(0)} GiB RAM`
  );
  console.log(`${SYMBOLS} symbols x ${DAYS} daily bars + ${INTRADAY_SYMBOLS} intraday symbols (5m, 15m, 1h)\n`);
  for (const engine of engines) {
    if (engine === "duckdb" && !process.env.DUCKDB_DIR) {
      console.log("### duckdb\nskipped: set DUCKDB_DIR to a folder with @duckdb/node-api installed (see header)\n");
      continue;
    }
    const passthrough = process.argv.slice(2).filter((a, i, all) => a !== "--engine" && all[i - 1] !== "--engine");
    const out = spawnSync(process.execPath, [fileURLToPath(import.meta.url), "--child", "--engine", engine, ...passthrough], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
      maxBuffer: 1 << 24,
    });
    if (out.status !== 0) {
      console.log(`### ${engine}\nfailed (exit ${out.status})\n`);
      process.exitCode = 1;
      continue;
    }
    console.log(fmt(JSON.parse(out.stdout)) + "\n");
  }
}

if (CHILD) await child(ENGINE);
else main();
