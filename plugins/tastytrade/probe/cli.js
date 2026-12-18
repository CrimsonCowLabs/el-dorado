#!/usr/bin/env node
// @ts-check
// The tastytrade check script (#35): `node plugins/tastytrade/probe/cli.js <mode>`, from the
// repo root or anywhere else.
//
//   market-data     production, read-only: the REST market data and session, DXLink Candles, and
//                   Trade/TradeETH for SPY (#4). Never an orders path.
//   sandbox-orders  the sandbox only: #5's steps 1–5 (#38).
//
// It takes no options: no argument, environment variable or setting changes a host or a guard.
// Credentials are the first Admin's tastytrade Plugin Settings, read as the server reads them
// (probe/credentials.js): an ELDORADO_PLUGIN_TASTYTRADE_* env var, else DATA_DIR/terminal.db,
// opened read-only. Each run writes one JSON record to `data/probe/<mode>/<UTC time>.json`
// (gitignored), with every secret and token cut out, as is everything it prints. How to set it up and schedule it:
// docs/research/tastytrade-api.md, "The check script".
import { readdirSync, readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { applyEnvFile } from "../../../scripts/load-env.mjs";
import { readCredentials } from "./credentials.js";
import { runMarketData } from "./marketData.js";
import { runSandboxOrders } from "./sandboxOrders.js";
import { createSecretKeeper, errorText } from "./secrets.js";
import { runTime } from "./time.js";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const MODES = /** @type {const} */ (["market-data", "sandbox-orders"]);
/** @typedef {typeof MODES[number]} Mode */

const USAGE = `Usage: node plugins/tastytrade/probe/cli.js <${MODES.join(" | ")}>
It takes no options. Credentials are the first Admin's, saved in Settings › tastytrade.`;

/**
 * The orders earlier sandbox-orders runs placed, from their records.
 * @param {string} dir
 */
function previousOrderIds(dir) {
  /** @type {Set<string>} */
  const ids = new Set();
  let names = [];
  try {
    names = readdirSync(dir).filter((name) => name.endsWith(".json")).sort();
  } catch {
    return [];
  }
  for (const name of names) {
    try {
      const record = JSON.parse(readFileSync(join(dir, name), "utf8"));
      for (const id of record?.placedOrderIds ?? []) if (typeof id === "string") ids.add(id);
    } catch {
      // A record that doesn't parse names no orders.
    }
  }
  return [...ids];
}

/** `2026-12-15T03:00:00.000Z` as `20261215T030000Z`. @param {Date} now */
const fileStamp = (now) => `${now.toISOString().replace(/[-:]/g, "").slice(0, 15)}Z`;

/**
 * Writes `text` to `<stamp>.json` in `dir`, or `<stamp>-2.json` and so on if a record of that
 * second is there already: a record is never overwritten, and a run's record is never lost.
 * @param {string} dir
 * @param {string} stamp
 * @param {string} text
 */
function writeNewRecord(dir, stamp, text) {
  for (let n = 1; ; n++) {
    const file = join(dir, `${stamp}${n === 1 ? "" : `-${n}`}.json`);
    try {
      writeFileSync(file, text, { flag: "wx" });
      return file;
    } catch (err) {
      if (/** @type {NodeJS.ErrnoException} */ (err).code !== "EEXIST") throw err;
    }
  }
}

/**
 * @param {string[]} args
 * @param {{
 *   root?: string;
 *   env?: NodeJS.ProcessEnv;
 *   fetch?: import("../tastytradeApi.js").FetchLike;
 *   WebSocket?: import("../dxlink.js").SocketClass;
 *   now?: () => Date;
 *   stdout?: (line: string) => void;
 *   stderr?: (line: string) => void;
 *   tradeWaitMs?: number;
 *   candleWaitMs?: number;
 * }} [deps] What a test replaces; the command line passes none.
 * @returns {Promise<number>} the exit code
 */
export async function main(args, deps = {}) {
  const {
    root = REPO_ROOT,
    env: shellEnv = process.env,
    fetch = globalThis.fetch,
    WebSocket = /** @type {any} */ (globalThis).WebSocket,
    now = () => new Date(),
    stdout = (line) => console.log(line),
    stderr = (line) => console.error(line),
    tradeWaitMs,
    candleWaitMs,
  } = deps;

  if (args.length !== 1 || !(/** @type {readonly string[]} */ (MODES).includes(args[0]))) {
    stderr(USAGE);
    return 2;
  }
  const mode = /** @type {Mode} */ (args[0]);
  let secrets = createSecretKeeper();
  const log = (/** @type {string} */ line) => stderr(secrets.text(line));

  try {
    // The environment `npm start` gives the server: the shell's, then the repo root's .env.
    const env = { ...shellEnv };
    applyEnvFile(join(root, ".env"), env);
    const { credentials, allValues } = readCredentials(mode, { root, env });
    secrets = createSecretKeeper(credentials);
    for (const value of allValues) secrets.add(value);
    const startedAt = now();
    const dir = join(root, "data", "probe", mode);
    const result =
      mode === "market-data"
        ? await runMarketData({ fetch, WebSocket, credentials, secrets, log, now, tradeWaitMs, candleWaitMs })
        : await runSandboxOrders({ fetch, credentials, secrets, now, previousOrderIds: previousOrderIds(dir) });
    const record = secrets.value({ mode, ranAt: runTime(startedAt), finishedAt: now().toISOString(), ...result });
    mkdirSync(dir, { recursive: true });
    const file = writeNewRecord(dir, fileStamp(startedAt), `${JSON.stringify(record, null, 2)}\n`);
    stdout(`Wrote ${relative(root, file)}`);
    return 0;
  } catch (err) {
    log(`tastytrade check script (${mode}) failed: ${errorText(err)}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
