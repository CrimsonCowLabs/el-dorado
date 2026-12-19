#!/usr/bin/env node
// @ts-check
// The Robinhood check script (#121): `node plugins/robinhood/probe/cli.js <mode>`, from the repo
// root or anywhere else. Against Robinhood's Agentic Trading MCP server only
// (https://agent.robinhood.com/mcp/trading), never the private api.robinhood.com endpoints.
// Read-only, but for `order` with its flag, which is the maintainer's to run, never an agent's.
//
//   sign-in          sign in through the browser and keep the refresh token
//   check            refresh (or sign in), then record tools/list and the read-only calls
//   redirect-matrix  register one client per candidate redirect URI and record which Robinhood takes
//   redact [file]    write the redacted shapes of the latest check record (or `file`)
//   order            with --place-real-order only: buy 1 share (with --option, 1 option contract)
//                    far below the market, then cancel it
//
// Everything it writes is under `data/probe/robinhood/` (gitignored): the token file
// `oauth.json` (mode 0600), the allowlist the maintainer writes, and one record per run. The
// guard (probe/guard.js) can't be turned off: no option, environment variable or setting reaches
// it. `order` has a guard of its own (probe/orderGuard.js), which lets one such order through. How to run it: docs/research/robinhood-mcp.md, "The check script".
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, isAbsolute, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { etClock, formatEtMinutes, marketSession } from "@crimsoncowlabs/el-dorado-market-calendar";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { runCheck } from "./checks.js";
import { suggestAllowlist } from "./discover.js";
import { createGuard, isOrderTool, MCP_URL } from "./guard.js";
import { runOrderCheck } from "./orderCheck.js";
import { createOrderGuard, MAX_LIMIT_PRICE, MAX_OPTION_COST } from "./orderGuard.js";
import { CLIENT_NAME } from "../oauth.js";
import { authorize, createTokenStore, DEFAULT_CALLBACK_PORT, redirectMatrix, refreshOnlyProvider } from "./oauth.js";
import { createPacer, pacedRecordingFetch } from "./pacing.js";
import { redactRecord } from "./redact.js";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const MODES = ["sign-in", "check", "redirect-matrix", "redact", "order"];
/** Without it, `order` does nothing. Spelled out, so nobody types it by accident. */
const ORDER_FLAG = "--place-real-order";
/** With ORDER_FLAG: the order is for one option contract, not one share. */
const OPTION_FLAG = "--option";
/** A cheap stock that trades all day, as do its options. */
const ORDER_SYMBOL = "F";

const USAGE = `Usage: node plugins/robinhood/probe/cli.js <mode>
  sign-in [--port N]                       sign in through the browser (callback on localhost:N, ${DEFAULT_CALLBACK_PORT} by default)
  check [--port N]                         refresh or sign in, then record tools/list and the read-only calls
  redirect-matrix [--port N] [--lan-host HOST] [--public-url https://DOMAIN]
                                           register a client per candidate redirect URI and record which are accepted
  redact [record.json]                     write the redacted shapes of the latest check record
  order ${ORDER_FLAG} [--symbol F] [--port N]
                                           REAL ORDER: buy 1 share at 30% below the market (at most $${MAX_LIMIT_PRICE}) in your MCP account, and cancel it at once
  order ${ORDER_FLAG} ${OPTION_FLAG} [--symbol F] [--port N]
                                           REAL ORDER: buy 1 option contract at the smallest price there is (at most $${MAX_OPTION_COST} in all) in your MCP account, and cancel it at once`;

/** `2026-12-15T03:00:00.000Z` as `20261215T030000Z`. @param {Date} now */
const fileStamp = (now) => `${now.toISOString().replace(/[-:]/g, "").slice(0, 15)}Z`;

/** When a run happened: UTC, ET and the Market Session then. @param {Date} now */
function runTime(now) {
  const { date, minutes } = etClock(now);
  return { utc: now.toISOString(), et: `${date} ${formatEtMinutes(minutes)}`, marketSession: marketSession(now) };
}

/**
 * Writes a new record to `dir` (never overwriting one), mode 0600: records hold account data.
 * @param {string} dir @param {string} stamp @param {unknown} value
 */
function writeNewRecord(dir, stamp, value) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (let n = 1; ; n++) {
    const file = join(dir, `${stamp}${n === 1 ? "" : `-${n}`}.json`);
    try {
      writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx", mode: 0o600 });
      chmodSync(file, 0o600);
      return file;
    } catch (err) {
      if (/** @type {NodeJS.ErrnoException} */ (err).code !== "EEXIST") throw err;
    }
  }
}

/**
 * Splits `--name value` options from positional arguments; only the names in `allowed`.
 * @param {string[]} args @param {string[]} allowed
 */
function parseOptions(args, allowed) {
  /** @type {Record<string, string>} */
  const options = {};
  /** @type {string[]} */
  const positional = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith("--")) {
      const name = arg.slice(2);
      if (!allowed.includes(name) || i + 1 >= args.length) return null;
      options[name] = args[++i];
    } else positional.push(arg);
  }
  return { options, positional };
}

/** The allowlist the maintainer wrote, or null if there is none. @param {string} file */
function readAllowlist(file) {
  if (!existsSync(file)) return null;
  const parsed = JSON.parse(readFileSync(file, "utf8"));
  const tools = Array.isArray(parsed) ? parsed : parsed?.tools;
  if (!Array.isArray(tools) || tools.some((t) => typeof t !== "string")) throw new Error(`${file} must hold {"tools": ["tool_name", ...]}.`);
  return tools;
}

/** Opens `url` in the desktop's browser; printing it is enough where there is none. @param {string} url */
function openInBrowser(url) {
  const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open";
  try {
    const child = spawn(command, [url], { detached: true, stdio: "ignore" });
    child.on("error", () => {});
    child.unref();
  } catch {
    // The URL is printed too.
  }
}

/** Calls `stop` on Ctrl-C and its like, in place of ending the process; returns how to undo that. @param {() => void} stop */
function catchSignals(stop) {
  const signals = /** @type {const} */ (["SIGINT", "SIGTERM", "SIGHUP"]);
  for (const signal of signals) process.on(signal, stop);
  return () => {
    for (const signal of signals) process.off(signal, stop);
  };
}

/**
 * @param {string[]} args
 * @param {{
 *   root?: string;
 *   fetch?: typeof globalThis.fetch;
 *   now?: () => Date;
 *   sleep?: (ms: number) => Promise<void>;
 *   openBrowser?: (url: string) => void | Promise<void>;
 *   stdout?: (line: string) => void;
 *   stderr?: (line: string) => void;
 *   signInWaitMs?: number;
 *   onSignals?: (stop: () => void) => () => void;
 * }} [deps] What a test replaces; the command line passes none.
 * @returns {Promise<number>} the exit code
 */
export async function main(args, deps = {}) {
  const {
    root = REPO_ROOT,
    fetch = globalThis.fetch,
    now = () => new Date(),
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    openBrowser = openInBrowser,
    stdout = (line) => console.log(line),
    stderr = (line) => console.error(line),
    signInWaitMs,
    onSignals = catchSignals,
  } = deps;

  const mode = args[0];
  const rest = args.slice(1);
  let option = false;
  if (mode === "order") {
    const flag = rest.indexOf(ORDER_FLAG);
    if (flag < 0) {
      stderr(`order places a REAL order in your MCP account, and does nothing without ${ORDER_FLAG}.\n${USAGE}`);
      return 2;
    }
    rest.splice(flag, 1);
    const optionFlag = rest.indexOf(OPTION_FLAG);
    option = optionFlag >= 0;
    if (option) rest.splice(optionFlag, 1);
  }
  const parsed = parseOptions(rest, mode === "order" ? ["port", "symbol"] : mode === "redirect-matrix" ? ["port", "lan-host", "public-url"] : mode === "redact" ? [] : ["port"]);
  const port = Number(parsed?.options.port ?? DEFAULT_CALLBACK_PORT);
  if (!MODES.includes(mode) || !parsed || (mode !== "redact" && parsed.positional.length > 0) || parsed.positional.length > 1 || !Number.isInteger(port) || port < 0 || port > 65535) {
    stderr(USAGE);
    return 2;
  }
  if (parsed.options["public-url"] && !/^https:\/\/[^/]+/.test(parsed.options["public-url"])) {
    stderr("--public-url must be an https:// URL.");
    return 2;
  }

  const dataDir = join(root, "data", "probe", "robinhood");
  const store = createTokenStore(join(dataDir, "oauth.json"), now);
  const allowlistFile = join(dataDir, "allowlist.json");
  const startedAt = now();

  try {
    if (mode === "redact") {
      const checkDir = join(dataDir, "check");
      const given = parsed.positional[0];
      const latest = existsSync(checkDir) ? readdirSync(checkDir).filter((n) => n.endsWith(".json")).sort().pop() : undefined;
      const file = given ? (isAbsolute(given) ? given : join(process.cwd(), given)) : latest && join(checkDir, latest);
      if (!file || !existsSync(file)) throw new Error(given ? `No record at ${given}.` : "No check record yet: run `check` first.");
      const out = writeNewRecord(join(dataDir, "redacted"), fileStamp(startedAt), redactRecord(JSON.parse(readFileSync(file, "utf8")), relative(root, file)));
      stdout(`Wrote ${relative(root, out)}`);
      return 0;
    }

    const pacer = createPacer({ now, sleep });
    /** @type {import("./pacing.js").Exchange[]} */
    const exchanges = [];
    const rateLimits = { status429: /** @type {import("./pacing.js").Exchange[]} */ ([]), headers: /** @type {any[]} */ ([]) };
    const allowlist = mode === "check" ? readAllowlist(allowlistFile) : null;
    const guard = createGuard(allowlist ?? []);
    const orderGuard = mode === "order" ? createOrderGuard(option ? "option" : "stock") : null;
    const guarded = (orderGuard ?? guard).guardFetch(pacedRecordingFetch(fetch, { pacer, now, exchanges, rateLimits }));

    if (mode === "redirect-matrix") {
      const lanHost = parsed.options["lan-host"] ?? `${hostname()}.local`;
      const publicUrl = parsed.options["public-url"]?.replace(/\/+$/, "");
      const candidates = [
        { label: "localhost", redirectUri: `http://localhost:${port}/callback` },
        { label: "127.0.0.1", redirectUri: `http://127.0.0.1:${port}/callback` },
        { label: `--lan-host ${lanHost}`, redirectUri: `http://${lanHost}:${port}/callback` },
        ...(publicUrl ? [{ label: "public https domain", redirectUri: `${publicUrl}/callback` }] : []),
      ];
      const matrix = await redirectMatrix({ fetch: guarded, candidates });
      const record = { mode, ranAt: runTime(startedAt), finishedAt: now().toISOString(), ...matrix, ...(publicUrl ? {} : { publicDomain: "not tried: pass --public-url https://your.domain" }), rateLimits, http: exchanges };
      const file = writeNewRecord(join(dataDir, mode), fileStamp(startedAt), record);
      stdout(`Wrote ${relative(root, file)}`);
      return 0;
    }

    const signedIn = await authorize({ store, fetch: guarded, port, openBrowser, log: stderr, force: mode === "sign-in", waitMs: signInWaitMs });
    if (mode === "sign-in") {
      stdout(`Signed in; the refresh token is in ${relative(root, store.file)} (mode 0600).`);
      return 0;
    }

    const client = new Client({ name: CLIENT_NAME, version: "0.1.0" });
    const transport = new StreamableHTTPClientTransport(new URL(MCP_URL), { authProvider: refreshOnlyProvider(store), fetch: guarded });
    await client.connect(transport);
    try {
      if (orderGuard) {
        let stop = false;
        const release = onSignals(() => {
          stop = true;
          stderr("Stopping: first making sure no order is left. Please wait.");
        });
        /** @type {unknown[]} */
        const steps = [];
        let ok = false;
        try {
          ok = await runOrderCheck({ client, guard: orderGuard, symbol: parsed.options.symbol ?? ORDER_SYMBOL, option, sleep, now, log: stdout, stopped: () => stop, steps });
          return ok ? 0 : 1;
        } finally {
          release();
          const file = writeNewRecord(join(dataDir, mode), fileStamp(startedAt), { mode, ranAt: runTime(startedAt), finishedAt: now().toISOString(), ok, steps, rateLimits, http: exchanges });
          stdout(`Wrote ${relative(root, file)}`);
        }
      }
      const result = await runCheck({ client, guard, now, log: stderr });
      const record = {
        mode,
        ranAt: runTime(startedAt),
        finishedAt: now().toISOString(),
        auth: signedIn,
        server: { version: client.getServerVersion(), capabilities: client.getServerCapabilities(), instructions: client.getInstructions() },
        allowlist: allowlist ? { file: relative(root, allowlistFile), tools: allowlist } : null,
        ...result,
        rateLimits,
        http: exchanges,
      };
      const file = writeNewRecord(join(dataDir, mode), fileStamp(startedAt), record);
      stdout(`Wrote ${relative(root, file)}`);
      if (!allowlist) {
        const suggestion = suggestAllowlist(result.tools, isOrderTool);
        const suggested = join(dataDir, "allowlist.suggested.json");
        writeFileSync(suggested, `${JSON.stringify(suggestion, null, 2)}\n`);
        stdout(
          `No allowlist yet, so no tool was called. Review ${relative(root, suggested)} against tools/list in the record, save the tools you allow as ${relative(root, allowlistFile)}, and run check again.`
        );
      }
      return 0;
    } finally {
      await client.close().catch(() => {});
    }
  } catch (err) {
    stderr(`Robinhood check script (${mode}) failed: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
