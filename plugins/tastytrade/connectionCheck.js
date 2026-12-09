// @ts-check
// The tastytrade plugin's connection check (Plugin API 1.2.0 registerConnectionCheck, #204):
// what the Plugins page shows under the plugin, and what its Check button runs.
//
// For each environment with credentials set, it clears the token lock (#20), mints an access
// token, reads the customer and its accounts and, for production only (the market data always
// comes from there, ADR-0011), asks for an API quote token, whose DXLink URL and level say
// whether quotes are real-time or delayed. Every failure is a TastytradeError with a readable reason.
import { fetchQuoteToken } from "./quoteToken.js";
import { TastytradeError } from "./tastytradeApi.js";

/** @typedef {import("./tastytradeApi.js").TastytradeApi} TastytradeApi */

/**
 * The check's reads don't back off (#21): its waits (about 15s in all) would outlast the core's
 * 15 seconds, and the user would see a timeout instead of what tastytrade said. Pressing Check
 * again is the retry.
 */
const AT_ONCE = { backoff: false };

/** @param {unknown} err */
function reason(err) {
  return err instanceof TastytradeError ? err.message : `Something went wrong: ${err instanceof Error ? err.message : String(err)}`;
}

/** @param {number} n */
function accounts(n) {
  return `${n} account${n === 1 ? "" : "s"}`;
}

/**
 * @param {TastytradeApi} api
 * @param {boolean} quotes
 * @returns {Promise<string>}
 */
async function checkOne(api, quotes) {
  // Pressing Check is the user asking to try their credentials again: one token call, and a
  // failure locks the client again (#20).
  api.clearTokenLock();
  // At once, sharing one access token, so a slow tastytrade still answers within the core's 15s.
  const settled = await Promise.allSettled([
    api.get("/customers/me", AT_ONCE),
    api.get("/customers/me/accounts", AT_ONCE),
    quotes ? fetchQuoteToken(api, AT_ONCE) : undefined,
  ]);
  const failures = settled.flatMap((r) => (r.status === "rejected" ? [r.reason] : []));
  // The most telling reason first: "no customer record" over a 404 or a bare HTTP status.
  /** @param {string} reason */
  const failedWith = (reason) => failures.find((e) => e instanceof TastytradeError && e.reason === reason);
  if (failures.length > 0) {
    throw failedWith("no-customer") ?? failures.find((e) => e instanceof TastytradeError && e.reason !== "failed") ?? failures[0];
  }
  const [, list, token] = settled.map((r) => (r.status === "fulfilled" ? r.value : undefined));
  const n = Array.isArray(list?.items) ? list.items.length : 0;
  if (!token) return `connected, ${accounts(n)}.`;
  const feed = token.delayed ? "quotes are delayed" : "quotes stream in real time";
  return `connected, ${accounts(n)}; ${feed} (DXLink level "${token.level}").`;
}

/**
 * @param {{ production: TastytradeApi; sandbox: TastytradeApi }} apis
 * @returns {Promise<import("@crimsoncowlabs/el-dorado-plugin-api").PluginConnectionCheckResult>}
 */
export async function checkConnection({ production, sandbox }) {
  if (!production.configured() && !sandbox.configured()) {
    return {
      ok: false,
      message: "Set a client secret and refresh token for production (for quotes) or the sandbox on the Plugins page.",
    };
  }
  const results = await Promise.all(
    /** @type {const} */ ([
      ["Production", production, true],
      ["Sandbox", sandbox, false],
    ]).map(async ([label, api, quotes]) => {
      if (!api.configured()) return { ok: true, line: `${label}: not set up${quotes ? ", so no quotes" : ""}.` };
      try {
        return { ok: true, line: `${label}: ${await checkOne(api, quotes)}` };
      } catch (err) {
        return { ok: false, line: `${label}: ${reason(err)}` };
      }
    })
  );
  return { ok: results.every((r) => r.ok), message: results.map((r) => r.line).join(" ") };
}
