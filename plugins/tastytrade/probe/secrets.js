// @ts-check
// Keeping secrets out of everything the check script writes or prints (#35): the client secret,
// the refresh token, every access token and every DXLink quote token. Each is cut out wherever
// it appears, and any field whose name says it holds a token or secret is blanked whatever its
// value, so one the script never saw (a token in an unexpected answer) is still dropped.

const REDACTED = "[redacted]";
/** Field names that hold a credential or a token, as tastytrade and DXLink name them. */
const SECRET_KEY = /token|secret|authorization|password/i;
/** Real secrets and tokens are long; cutting a short string would break ordinary words apart. */
const MIN_SECRET_LENGTH = 8;

/**
 * @typedef {object} SecretKeeper
 * @property {(value: unknown) => void} add Remembers a secret to cut out from now on.
 * @property {(text: string) => string} text `text` with every known secret cut out.
 * @property {<T>(value: T) => T} value A deep copy of `value` with every known secret cut out
 *   and every token- or secret-named field blanked.
 */

/**
 * @param {{ clientSecret?: string; refreshToken?: string }} [credentials]
 * @returns {SecretKeeper}
 */
export function createSecretKeeper(credentials = {}) {
  /** @type {Set<string>} */
  const secrets = new Set();

  /** @param {unknown} value */
  function add(value) {
    if (typeof value !== "string") return;
    const secret = value.replace(/^Bearer\s+/i, "").trim();
    if (secret.length >= MIN_SECRET_LENGTH) secrets.add(secret);
  }

  /** @param {string} input */
  function text(input) {
    let out = input;
    // Longest first, so a secret containing another is cut whole.
    for (const secret of [...secrets].sort((a, b) => b.length - a.length)) out = out.split(secret).join(REDACTED);
    return out;
  }

  /** @param {unknown} value @returns {any} */
  function walk(value) {
    if (typeof value === "string") return text(value);
    if (Array.isArray(value)) return value.map(walk);
    if (value !== null && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value).map(([key, v]) => [text(key), SECRET_KEY.test(key) && v !== null && v !== undefined && typeof v !== "object" ? REDACTED : walk(v)])
      );
    }
    return value;
  }

  add(credentials.clientSecret);
  add(credentials.refreshToken);
  return { add, text, value: (value) => walk(value) };
}

/** An error's message, for the run's JSON. @param {unknown} err */
export const errorText = (err) => (err instanceof Error ? err.message : String(err));

/**
 * The run's requests, briefly (`requests`) and in full with tastytrade's answers (`http`).
 * @param {Exchange[]} exchanges
 */
export const exchangeLog = (exchanges) => ({ requests: exchanges.map(({ method, path }) => ({ method, path })), http: exchanges });

/**
 * One request the script sent and what came back, for the run's JSON. Request bodies aren't
 * kept (the token call's holds the client secret and refresh token).
 * @typedef {{ method: string; path: string; status: number | null; body?: unknown; error?: string }} Exchange
 */

/**
 * A fetch that keeps every exchange in `exchanges` and remembers every token it sees (an
 * Authorization header sent, an `access_token` or quote `token` answered) in `secrets`.
 * @param {import("../tastytradeApi.js").FetchLike} fetch
 * @param {Exchange[]} exchanges
 * @param {SecretKeeper} secrets
 * @returns {import("../tastytradeApi.js").FetchLike}
 */
export function recordingFetch(fetch, exchanges, secrets) {
  return async (url, init) => {
    secrets.add(init.headers?.Authorization);
    const parsed = new URL(url);
    /** @type {Exchange} */
    const exchange = { method: init.method, path: `${parsed.pathname}${parsed.search}`, status: null };
    exchanges.push(exchange);
    let response;
    try {
      response = await fetch(url, init);
    } catch (err) {
      exchange.error = err instanceof Error ? err.message : String(err);
      throw err;
    }
    exchange.status = response.status;
    const text = await response.clone().text().catch(() => "");
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
    secrets.add(body?.access_token);
    secrets.add(body?.data?.token);
    exchange.body = body;
    return response;
  };
}
