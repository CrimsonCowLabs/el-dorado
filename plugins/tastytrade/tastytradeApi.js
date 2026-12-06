// @ts-check
// tastytrade's REST API for one Order Environment (ADR-0011, #204): the OAuth refresh-token
// exchange, authenticated GETs, and (for orders, #207) authenticated POST, PUT and DELETE. Runs only on the API server, so the client secret, the
// refresh token and every access token stay here and never reach the browser.
//
// Facts relied on (docs/research/tastytrade-api.md):
// - POST /oauth/token with a JSON body { grant_type: "refresh_token", refresh_token,
//   client_secret } answers { access_token, expires_in }; an access token lasts 15 minutes,
//   and refreshing doesn't rotate the refresh token.
// - Every request, the OAuth call included, must send `User-Agent: <product>/<version>`, or
//   tastytrade answers a bare nginx 401 page.
// - Errors carry `{ error: { code, message } }`; OAuth errors may instead use the OAuth2
//   `error`/`error_description` shape, so both are read. A refused order (HTTP 422) lists each
//   reason in `error.errors[]`, each with its own `message`.

/** What every request sends as its User-Agent: this plugin, at its package.json version. */
export const USER_AGENT = "openterminal-tastytrade/0.1.0";

/** tastytrade's REST hosts. Credentials from one don't work against the other. */
export const BASE_URLS = /** @type {const} */ ({
  production: "https://api.tastyworks.com",
  sandbox: "https://api.cert.tastyworks.com",
});

/** How long before an access token expires that it is refreshed. */
const REFRESH_EARLY_MS = 60_000;
/** Used when the token answer has no `expires_in`: tastytrade's documented 15 minutes. */
const DEFAULT_TOKEN_LIFETIME_S = 900;
/** Per request; a connection check makes at most two in a row, inside the core's 15 seconds. */
const DEFAULT_TIMEOUT_MS = 6_000;

/**
 * Why a call to tastytrade failed, each with a readable message (never containing a secret):
 * - `missing-credentials`: the client secret or refresh token isn't set;
 * - `bad-credentials`: tastytrade rejected them (or they belong to the other environment);
 * - `two-factor`: the login hasn't turned on two-factor authentication;
 * - `no-customer`: the login has no customer record (it never finished opening an account);
 * - `forbidden`: the grant's scopes don't cover the call;
 * - `user-agent`: tastytrade turned the User-Agent away;
 * - `rate-limited`, `unreachable`, `failed`.
 * @typedef {"missing-credentials" | "bad-credentials" | "two-factor" | "no-customer" | "forbidden" | "user-agent" | "rate-limited" | "unreachable" | "failed"} TastytradeFailureReason
 */

export class TastytradeError extends Error {
  /**
   * @param {TastytradeFailureReason} reason
   * @param {string} message
   * @param {{ status?: number; code?: string }} [details]
   */
  constructor(reason, message, details = {}) {
    super(message);
    this.name = "TastytradeError";
    this.reason = reason;
    this.status = details.status;
    this.code = details.code;
  }
}

/** @typedef {"production" | "sandbox"} TastytradeEnvironment */
/** @typedef {{ headers?: Record<string, string> }} RequestOptions Extra headers, such as `Accept-Version`. */
/** @typedef {{ clientSecret?: string; refreshToken?: string }} TastytradeCredentials */
/** @typedef {(url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<Response>} FetchLike */

/**
 * @typedef {object} TastytradeApi
 * @property {TastytradeEnvironment} environment
 * @property {() => boolean} configured Whether both the client secret and refresh token are set.
 * @property {(path: string, options?: RequestOptions) => Promise<any>} get An authenticated GET;
 *   resolves to the answer's `data`.
 * @property {(path: string, options?: RequestOptions) => Promise<{ data: any; pagination: any }>} getPage
 *   An authenticated GET of one page of a paged list; resolves to the answer's `data` and `pagination`.
 * @property {(method: "POST" | "PUT" | "DELETE", path: string, options?: RequestOptions & { body?: unknown }) => Promise<any>} send
 *   An authenticated POST, PUT or DELETE, with `body` sent as JSON; resolves to the answer's `data`.
 * @property {() => Promise<string>} accessToken A currently valid access token, minted again a
 *   minute before the last one's 15 minutes run out: what the account streamer sends.
 */

/** The text of a refusal: tastytrade's message, then each listed reason's. @param {any} error */
function refusalText(error) {
  if (typeof error !== "object" || error === null) return "";
  const parts = [error.message, ...(Array.isArray(error.errors) ? error.errors.map((/** @type {any} */ e) => e?.message) : [])];
  return parts.filter((m) => typeof m === "string" && m.trim() !== "").map((m) => m.trim().replace(/\.$/, "")).join(": ");
}

/** @param {string} text */
function parseBody(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * Classifies a failed answer. `onTokenCall` is set for POST /oauth/token, where a 4xx means the
 * credentials were refused.
 * @param {number} status
 * @param {string} text
 * @param {boolean} onTokenCall
 * @returns {TastytradeError}
 */
function failure(status, text, onTokenCall) {
  const body = parseBody(text);
  const error = body?.error;
  const code = String((typeof error === "object" ? error?.code : error) ?? body?.error_code ?? "");
  const message = String((typeof error === "object" ? error?.message : undefined) ?? body?.error_description ?? body?.message ?? "");
  const details = { status, code: code || undefined };
  const said = `${code} ${message}`;
  if (status === 429) return new TastytradeError("rate-limited", "tastytrade is rate limiting these requests; try again in a minute.", details);
  if (/two[\s_-]?factor|\b2fa\b|\botp\b/i.test(said)) {
    return new TastytradeError(
      "two-factor",
      "tastytrade wants two-factor authentication on this login: turn it on under My Profile › Security on my.tastytrade.com, then create a new grant.",
      details
    );
  }
  if (/customer_not_found|customer not found/i.test(said)) {
    return new TastytradeError(
      "no-customer",
      "This tastytrade login has no customer record: finish opening a tastytrade account, then try again.",
      details
    );
  }
  if (status === 401 && body === undefined && /<html/i.test(text)) {
    return new TastytradeError("user-agent", "tastytrade turned away the request's User-Agent header.", details);
  }
  if (onTokenCall && status >= 400 && status < 500) {
    return new TastytradeError(
      "bad-credentials",
      `tastytrade rejected the client secret or refresh token${code ? ` (${code})` : ""}. Check they belong to this environment's OAuth app and that its grant hasn't been deleted.`,
      details
    );
  }
  if (status === 401) return new TastytradeError("bad-credentials", "tastytrade didn't accept the access token.", details);
  if (status === 403) {
    return new TastytradeError(
      "forbidden",
      "tastytrade refused the request: the grant needs the read scope for this (and the trade scope for orders).",
      details
    );
  }
  // A refused order (or a bad request) says why: pass that on, it's what the user needs to see.
  const refusal = status === 400 || status === 404 || status === 422 ? refusalText(error) : "";
  if (refusal) return new TastytradeError("failed", `tastytrade refused it: ${refusal}.`, details);
  return new TastytradeError("failed", `tastytrade answered HTTP ${status}${code ? ` (${code})` : ""}.`, details);
}

/**
 * A REST client for one environment. `credentials` is read on every token refresh, so a
 * change in Settings applies at once (and drops a token minted with the old ones).
 *
 * @param {{
 *   environment: TastytradeEnvironment;
 *   credentials: () => TastytradeCredentials;
 *   fetch: FetchLike;
 *   now?: () => number;
 *   timeoutMs?: number;
 * }} options
 * @returns {TastytradeApi}
 */
export function createTastytradeApi({ environment, credentials, fetch, now = Date.now, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const baseUrl = BASE_URLS[environment];
  /** @type {{ token: string; expiresAt: number; key: string } | null} */
  let cached = null;
  /** @type {{ key: string; promise: Promise<string> } | null} */
  let refreshing = null;

  /**
   * @param {string} path
   * @param {{ method: string; headers?: Record<string, string>; body?: string }} init
   * @param {boolean} onTokenCall
   */
  async function call(path, init, onTokenCall) {
    let response;
    try {
      response = await fetch(`${baseUrl}${path}`, {
        method: init.method,
        headers: { "User-Agent": USER_AGENT, Accept: "application/json", ...init.headers },
        ...(init.body !== undefined ? { body: init.body } : {}),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new TastytradeError("unreachable", `Couldn't reach tastytrade (${err instanceof Error ? err.message : String(err)}).`);
    }
    const text = await response.text();
    if (!response.ok) throw failure(response.status, text, onTokenCall);
    const body = parseBody(text);
    if (body === undefined) throw new TastytradeError("failed", "tastytrade answered with something that isn't JSON.");
    return body;
  }

  function currentCredentials() {
    const { clientSecret, refreshToken } = credentials();
    if (!clientSecret || !refreshToken) {
      throw new TastytradeError(
        "missing-credentials",
        `Set the ${environment} client secret and refresh token in Settings › Plugins.`
      );
    }
    return { clientSecret, refreshToken, key: `${clientSecret}\u0000${refreshToken}` };
  }

  /** @param {{ clientSecret: string; refreshToken: string; key: string }} creds */
  async function mintToken(creds) {
    const body = await call(
      "/oauth/token",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ grant_type: "refresh_token", refresh_token: creds.refreshToken, client_secret: creds.clientSecret }),
      },
      true
    );
    if (typeof body.access_token !== "string" || !body.access_token) {
      throw new TastytradeError("failed", "tastytrade's token answer had no access token.");
    }
    const lifetime = Number(body.expires_in) > 0 ? Number(body.expires_in) : DEFAULT_TOKEN_LIFETIME_S;
    cached = { token: body.access_token, expiresAt: now() + lifetime * 1000, key: creds.key };
    return body.access_token;
  }

  async function accessToken() {
    const creds = currentCredentials();
    if (cached && cached.key === creds.key && now() < cached.expiresAt - REFRESH_EARLY_MS) return cached.token;
    if (refreshing && refreshing.key === creds.key) return refreshing.promise;
    const promise = mintToken(creds).finally(() => {
      if (refreshing?.promise === promise) refreshing = null;
    });
    refreshing = { key: creds.key, promise };
    return promise;
  }

  /**
   * An authenticated call. A 401 means tastytrade didn't act on it, so it is safe to resend
   * once with a new token, even for an order.
   * @param {string} method
   * @param {string} path
   * @param {RequestOptions & { body?: unknown }} [options]
   */
  async function authed(method, path, { headers = {}, body } = {}) {
    const json = body === undefined ? undefined : JSON.stringify(body);
    for (let attempt = 0; ; attempt++) {
      const token = await accessToken();
      try {
        return await call(
          path,
          {
            method,
            headers: { ...headers, ...(json !== undefined ? { "Content-Type": "application/json" } : {}), Authorization: `Bearer ${token}` },
            ...(json !== undefined ? { body: json } : {}),
          },
          false
        );
      } catch (err) {
        // A token tastytrade no longer takes (revoked, or the clock drifted): mint one more.
        if (attempt === 0 && err instanceof TastytradeError && err.status === 401 && err.reason === "bad-credentials") {
          if (cached?.token === token) cached = null;
          continue;
        }
        throw err;
      }
    }
  }

  return {
    environment,
    configured: () => {
      const { clientSecret, refreshToken } = credentials();
      return Boolean(clientSecret && refreshToken);
    },
    get: async (path, options) => (await authed("GET", path, options)).data,
    getPage: async (path, options) => {
      const body = await authed("GET", path, options);
      return { data: body.data, pagination: body.pagination };
    },
    send: async (method, path, options) => (await authed(method, path, options)).data,
    accessToken,
  };
}
