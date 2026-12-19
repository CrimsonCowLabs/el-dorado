#!/usr/bin/env node
// @ts-check
// The Robinhood check script (#121): `node plugins/robinhood/probe/cli.js <mode>`, from the repo
// root or anywhere else. Read-only, against Robinhood's Agentic Trading MCP server only
// (https://agent.robinhood.com/mcp/trading), never the private api.robinhood.com endpoints.
//
//   sign-in          sign in through the browser and keep the refresh token
//   check            refresh (or sign in), then record tools/list and the read-only calls
//   redirect-matrix  register one client per candidate redirect URI and record which Robinhood takes
//   redact [file]    write the redacted shapes of the latest check record (or `file`)
//
// Everything it writes is under `data/probe/robinhood/` (gitignored): the token file
// `oauth.json` (mode 0600), the allowlist the maintainer writes, and one record per run. The
// guard (probe/guard.js) can't be turned off: no option, environment variable or setting reaches
// it. How to run it: docs/research/robinhood-mcp.md, "The check script".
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
import { CLIENT_NAME } from "../oauth.js";
import { authorize, createTokenStore, DEFAULT_CALLBACK_PORT, redirectMatrix, refreshOnlyProvider } from "./oauth.js";
import { createPacer, pacedRecordingFetch } from "./pacing.js";
import { redactRecord } from "./redact.js";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const MODES = ["sign-in", "check", "redirect-matrix", "redact"];

const USAGE = `Usage: node plugins/robinhood/probe/cli.js <mode>
  sign-in [--port N]                       sign in through the browser (callback on localhost:N, ${DEFAULT_CALLBACK_PORT} by default)
  check [--port N]                         refresh or sign in, then record tools/list and the read-only calls
  redirect-matrix [--port N] [--lan-host HOST] [--public-url https://DOMAIN]
                                           register a client per candidate redirect URI and record which are accepted
  redact [record.json]                     write the redacted shapes of the latest check record`;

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
  } = deps;

  const mode = args[0];
  const parsed = parseOptions(args.slice(1), mode === "redirect-matrix" ? ["port", "lan-host", "public-url"] : mode === "redact" ? [] : ["port"]);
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
    const guarded = guard.guardFetch(pacedRecordingFetch(fetch, { pacer, now, exchanges, rateLimits }));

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
