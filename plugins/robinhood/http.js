// @ts-check
// Every request the Robinhood Plugin makes (#124), and why one failed. It reaches Robinhood only
// over HTTPS, on robinhood.com, and never the private API on api.robinhood.com: only the OAuth
// paths there, which Robinhood's own sign-in names as its token endpoint (ADR-0026).

/** @typedef {typeof globalThis.fetch} Fetch */

/**
 * Why a call to Robinhood failed:
 * - `signed-out`: the User has no Robinhood sign-in;
 * - `refused`: Robinhood refused their sign-in, so they must sign in again;
 * - `unreachable`: no answer, or a server error;
 * - `rate-limited`: a 429, with `retryAfterMs` when Robinhood said how long;
 * - `tool`: the MCP tool itself answered with an error;
 * - `not-sent`: El Dorado itself refused an order or a cancel, so it never sent it (#130);
 * - `failed`: anything else.
 * @typedef {"signed-out" | "refused" | "unreachable" | "rate-limited" | "tool" | "not-sent" | "failed"} RobinhoodFailure
 */

/** A failed call to Robinhood. Its message is for the User, and never holds a token. */
export class RobinhoodError extends Error {
  /** @param {RobinhoodFailure} reason @param {string} message @param {{ retryAfterMs?: number }} [detail] */
  constructor(reason, message, { retryAfterMs } = {}) {
    super(message);
    this.name = "RobinhoodError";
    this.reason = reason;
    this.retryAfterMs = retryAfterMs;
  }
}

/** How long a request may take, its answer's body included. */
const TIMEOUT_MS = 10_000;
/** How many redirects within one origin are followed. */
const MAX_REDIRECTS = 3;

/** Throws unless `url` is one the Plugin may call or send the browser to. @param {string | URL} url */
export function robinhoodUrl(url) {
  const parsed = URL.canParse(String(url)) ? new URL(url) : null;
  const ours = parsed?.protocol === "https:" && (parsed.hostname === "robinhood.com" || parsed.hostname.endsWith(".robinhood.com"));
  if (!parsed || !ours) throw new RobinhoodError("failed", "Robinhood named an address that isn't Robinhood's, so El Dorado didn't use it.");
  if (parsed.hostname === "api.robinhood.com" && !/^\/oauth2?\//.test(parsed.pathname)) {
    throw new RobinhoodError("failed", "Robinhood named an address on its private API, which El Dorado never calls.");
  }
  return parsed;
}

/** Retry-After in ms: seconds, or an HTTP date. @param {string | null} value */
function retryAfterMs(value) {
  if (!value) return undefined;
  const ms = Number.isFinite(Number(value)) ? Number(value) * 1000 : Date.parse(value) - Date.now();
  return Number.isFinite(ms) ? Math.max(0, ms) : undefined;
}

/**
 * Sends one request and answers its response, whatever its status except a 429 or a 5xx, which
 * throw. A redirect is followed only within the same origin, so a token never goes elsewhere.
 * @param {Fetch} fetch
 * @param {string | URL} url
 * @param {RequestInit} [init]
 * @param {number} [timeoutMs]
 * @returns {Promise<Response>}
 */
export async function send(fetch, url, init = {}, timeoutMs = TIMEOUT_MS) {
  let target = robinhoodUrl(url);
  const signal = AbortSignal.timeout(timeoutMs);
  for (let hop = 0; ; hop++) {
    /** @type {Response} */
    let res;
    try {
      res = await fetch(target.href, { ...init, redirect: "manual", signal });
    } catch {
      // The cause can quote the request, so it isn't repeated.
      throw new RobinhoodError("unreachable", "Robinhood can't be reached.");
    }
    if (res.status === 429) {
      throw new RobinhoodError("rate-limited", "Robinhood is asking El Dorado to slow down. Try again in a minute.", {
        retryAfterMs: retryAfterMs(res.headers.get("retry-after")),
      });
    }
    if (res.status >= 500) throw new RobinhoodError("unreachable", `Robinhood isn't answering (HTTP ${res.status}).`);
    const location = res.headers.get("location");
    const keepsMethod = res.status === 307 || res.status === 308 || ((init.method ?? "GET") === "GET" && res.status >= 300 && res.status < 400);
    if (!location || !keepsMethod) return res;
    const next = URL.canParse(location, target.href) ? robinhoodUrl(new URL(location, target)) : null;
    if (!next || next.origin !== target.origin || hop >= MAX_REDIRECTS) {
      throw new RobinhoodError("failed", "Robinhood redirected El Dorado somewhere it doesn't follow.");
    }
    target = next;
  }
}

/** A response's body as a JSON object, or null when it isn't one. @param {Response} res @returns {Promise<any>} */
export async function jsonOf(res) {
  try {
    const body = JSON.parse(await res.text());
    return body && typeof body === "object" ? body : null;
  } catch {
    return null;
  }
}
