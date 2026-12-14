// @ts-check
// The check script's guards (#35). Each mode hands the tastytrade REST client a fetch wrapped
// here, so every request the mode makes (the token call included) passes one check before it
// is sent. Nothing can turn a guard off: no argument, environment variable or setting reaches
// this file.
//
// - market-data runs on production and only reads: it may send GETs to production's host and
//   the one POST /oauth/token, and never a request whose path holds `/orders`.
// - sandbox-orders places orders, so it may talk to the sandbox host and nothing else.

/** The sandbox REST host, written out here rather than read from anywhere. */
export const SANDBOX_BASE_URL = "https://api.cert.tastyworks.com";
/** Production's REST host: the only one market-data mode talks to. */
export const PRODUCTION_BASE_URL = "https://api.tastyworks.com";

/** A request a guard refused. It is never sent. */
export class ProbeGuardError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "ProbeGuardError";
  }
}

/**
 * The plugin's fetch, plus `redirect`, which the guards set to "error".
 * @typedef {(url: string, init: Parameters<import("../tastytradeApi.js").FetchLike>[1] & { redirect?: "error" }) => Promise<Response>} FetchLike
 */

/** @param {string | URL} url */
function parse(url) {
  try {
    return new URL(String(url));
  } catch {
    throw new ProbeGuardError(`Refused a request to a URL that doesn't parse.`);
  }
}

/** The path as the server would read it: decoded, lower case. @param {URL} url */
function decodedPath(url) {
  let path = url.pathname;
  try {
    path = decodeURIComponent(path);
  } catch {
    // A malformed escape stays as written; the raw check below still applies.
  }
  return path.toLowerCase();
}

/**
 * Whether a URL names an orders path in any spelling: `/orders`, `/complex-orders`, upper case,
 * or percent-escaped. @param {string | URL} raw @param {URL} url
 */
function ordersPath(raw, url) {
  return decodedPath(url).includes("orders") || String(raw).toLowerCase().includes("/orders");
}

/**
 * market-data mode's fetch: production's host only, GETs only (and POST /oauth/token for the
 * access token), and never a path holding `orders`.
 * @param {FetchLike} fetch
 * @returns {import("../tastytradeApi.js").FetchLike}
 */
export function guardMarketDataFetch(fetch) {
  return async (raw, init) => {
    const url = parse(raw);
    if (url.origin !== PRODUCTION_BASE_URL) throw new ProbeGuardError(`market-data mode talks only to ${PRODUCTION_BASE_URL}; refused ${url.origin}.`);
    if (ordersPath(raw, url)) throw new ProbeGuardError(`market-data mode never requests an orders path; refused ${url.pathname}.`);
    const method = (init.method ?? "GET").toUpperCase();
    const tokenCall = method === "POST" && url.pathname === "/oauth/token";
    if (method !== "GET" && !tokenCall) throw new ProbeGuardError(`market-data mode only reads; refused ${method} ${url.pathname}.`);
    // A redirect would send a request this guard never saw.
    return fetch(raw, { ...init, redirect: "error" });
  };
}

/**
 * Refuses to start sandbox-orders mode unless `baseUrl` is the sandbox host written above.
 * @param {string} baseUrl
 */
export function assertSandboxBaseUrl(baseUrl) {
  if (baseUrl !== SANDBOX_BASE_URL) {
    throw new ProbeGuardError(`sandbox-orders mode runs only against ${SANDBOX_BASE_URL}; refused to start against ${baseUrl || "(none)"}.`);
  }
}

/**
 * sandbox-orders mode's fetch: the sandbox host only.
 * @param {FetchLike} fetch
 * @returns {import("../tastytradeApi.js").FetchLike}
 */
export function guardSandboxFetch(fetch) {
  return async (raw, init) => {
    const url = parse(raw);
    if (url.origin !== SANDBOX_BASE_URL) throw new ProbeGuardError(`sandbox-orders mode talks only to ${SANDBOX_BASE_URL}; refused ${url.origin}.`);
    // A redirect would send a request this guard never saw.
    return fetch(raw, { ...init, redirect: "error" });
  };
}
