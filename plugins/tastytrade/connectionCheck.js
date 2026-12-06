// @ts-check
// The tastytrade plugin's connection check (Plugin API 1.2.0 registerConnectionCheck, #204):
// what Settings › Plugins shows under the plugin, and what its Check button runs.
//
// For each environment with credentials set, it mints an access token, reads the customer and
// its accounts and, for production only (the market data always comes from there, ADR-0011),
// asks for an API quote token, whose DXLink URL and level say whether quotes are real-time or
// delayed. Every failure is a TastytradeError with a readable reason.
import { fetchQuoteToken } from "./quoteToken.js";
import { TastytradeError } from "./tastytradeApi.js";

/** @typedef {import("./tastytradeApi.js").TastytradeApi} TastytradeApi */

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
  await api.get("/customers/me");
  const list = await api.get("/customers/me/accounts");
  const n = Array.isArray(list?.items) ? list.items.length : 0;
  if (!quotes) return `connected, ${accounts(n)}.`;
  const token = await fetchQuoteToken(api);
  const feed = token.delayed ? "quotes are delayed" : "quotes stream in real time";
  return `connected, ${accounts(n)}; ${feed} (DXLink level "${token.level}").`;
}

/**
 * @param {{ production: TastytradeApi; sandbox: TastytradeApi }} apis
 * @returns {Promise<import("@openterminal/plugin-api").PluginConnectionCheckResult>}
 */
export async function checkConnection({ production, sandbox }) {
  if (!production.configured() && !sandbox.configured()) {
    return {
      ok: false,
      message: "Set a client secret and refresh token for production (for quotes) or the sandbox in Settings › Plugins.",
    };
  }
  let ok = true;
  /** @type {string[]} */
  const lines = [];
  for (const [label, api, quotes] of /** @type {const} */ ([
    ["Production", production, true],
    ["Sandbox", sandbox, false],
  ])) {
    if (!api.configured()) {
      lines.push(`${label}: not set up${quotes ? ", so no quotes" : ""}.`);
      continue;
    }
    try {
      lines.push(`${label}: ${await checkOne(api, quotes)}`);
    } catch (err) {
      ok = false;
      lines.push(`${label}: ${reason(err)}`);
    }
  }
  return { ok, message: lines.join(" ") };
}
