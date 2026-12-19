// @ts-check
// The Robinhood Plugin's connection check (Plugin API 1.2.0 registerConnectionCheck, #124): one
// read-only call, `get_accounts`, with the User's own sign-in. It says how many accounts that
// reaches and whether one is the MCP account, the only one El Dorado can trade from, never an
// account's number, and what is known of how fresh the quotes are (#127), as tastytrade's check
// does. Every failure is one plain reason: signed out, refused or unreachable.
import { RobinhoodError } from "./http.js";
import { QUOTE_FRESHNESS } from "./quotes.js";

/** Answers before the core's own 15-second limit, so the User sees a reason and not a timeout. */
const DEADLINE_MS = 13_000;

/** @param {unknown} err */
export function reasonOf(err) {
  return err instanceof RobinhoodError ? err.message : "Something went wrong while asking Robinhood.";
}

/**
 * @param {import("./client.js").RobinhoodCaller} robinhood
 * @returns {Promise<import("@crimsoncowlabs/el-dorado-plugin-api").PluginConnectionCheckResult>}
 */
export async function checkConnection(robinhood) {
  // The User is asking to try a refused sign-in again.
  robinhood.tryAgain();
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  try {
    const late = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new RobinhoodError("unreachable", "Robinhood didn't answer in time.")), DEADLINE_MS);
    });
    const data = await Promise.race([robinhood.callTool("get_accounts"), late]);
    const accounts = Array.isArray(data?.accounts) ? data.accounts.filter(Boolean) : [];
    const n = `${accounts.length} account${accounts.length === 1 ? "" : "s"}`;
    const trades = accounts.some((/** @type {any} */ a) => a.agentic_allowed === true);
    const connected = trades
      ? `Connected: ${n}, one of them the MCP account El Dorado can trade from.`
      : `Connected: ${n}, but no MCP account, so El Dorado can't trade. Robinhood offers to open one when you sign in.`;
    return { ok: true, message: `${connected} ${QUOTE_FRESHNESS}` };
  } catch (err) {
    return { ok: false, message: reasonOf(err) };
  } finally {
    clearTimeout(timer);
  }
}
