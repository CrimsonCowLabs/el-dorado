// @ts-check
// Pacing and the HTTP log for the Robinhood check script (#121). Robinhood publishes no rate
// limits, so the script sends about one request a second, never a burst, and records every 429
// and every rate-limit header it is sent. After a 429 it waits as long as Retry-After asks
// (capped), then carries on; it never retries the refused request.

/** The gap between two requests' starts. */
export const PACE_MS = 1000;
/** The longest a Retry-After is honoured before the next request. */
const MAX_RETRY_AFTER_MS = 60_000;
/** Headers that say something about rate limits. */
const RATE_LIMIT_HEADER = /rate-?limit|retry-after|throttl|quota/i;
/** Field names whose values are credentials, never written to a record. */
const SECRET_KEY = /token|secret|authorization|password|code_verifier|^code$/i;

/**
 * One request the script sent and what came back. Request bodies and headers aren't kept (the
 * token calls carry the refresh token and code verifier); an answer's body is kept only when it
 * is an error or a client registration, with token-named fields blanked.
 * @typedef {{
 *   at: string;
 *   method: string;
 *   url: string;
 *   rpc?: string[];
 *   status: number | null;
 *   rateLimitHeaders?: Record<string, string>;
 *   body?: unknown;
 *   error?: string;
 * }} Exchange
 */

/**
 * @param {{ now: () => Date; sleep: (ms: number) => Promise<void>; intervalMs?: number }} clock
 */
export function createPacer({ now, sleep, intervalMs = PACE_MS }) {
  /** When the next request may start, in ms since the epoch. */
  let nextAt = -Infinity;
  return {
    /** Waits for the next request's turn. */
    async turn() {
      const wait = nextAt - now().getTime();
      if (wait > 0) await sleep(wait);
      nextAt = now().getTime() + intervalMs;
    },
    /** Holds the next request back `ms` from now (after a 429). @param {number} ms */
    holdFor(ms) {
      nextAt = Math.max(nextAt, now().getTime() + Math.min(Math.max(ms, 0), MAX_RETRY_AFTER_MS));
    },
  };
}

/** Retry-After in ms: seconds, or an HTTP date. @param {string | null} value @param {Date} now */
export function retryAfterMs(value, now) {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return seconds * 1000;
  const at = Date.parse(value);
  return Number.isFinite(at) ? at - now.getTime() : null;
}

/** `value` with every token- or secret-named field blanked. @param {unknown} value @returns {unknown} */
export function blankSecrets(value) {
  if (Array.isArray(value)) return value.map(blankSecrets);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, SECRET_KEY.test(k) && v !== null && typeof v !== "object" ? "[redacted]" : blankSecrets(v)]));
  }
  return value;
}

/** A URL for the log, with its query's secrets blanked. @param {URL} url */
function loggedUrl(url) {
  const copy = new URL(url);
  for (const key of [...copy.searchParams.keys()]) if (SECRET_KEY.test(key)) copy.searchParams.set(key, "[redacted]");
  return copy.toString();
}

/** The JSON-RPC methods (and tool names) in a request body. @param {unknown} body */
function rpcOf(body) {
  if (typeof body !== "string") return undefined;
  try {
    const parsed = JSON.parse(body);
    return (Array.isArray(parsed) ? parsed : [parsed])
      .filter((m) => m && typeof m.method === "string")
      .map((m) => (m.method === "tools/call" ? `tools/call ${m.params?.name}` : m.method));
  } catch {
    return undefined;
  }
}

/**
 * A fetch that waits its turn, logs every exchange in `exchanges`, and records each 429 and
 * rate-limit header in `rateLimits`.
 * @param {typeof globalThis.fetch} fetch
 * @param {{
 *   pacer: ReturnType<typeof createPacer>;
 *   now: () => Date;
 *   exchanges: Exchange[];
 *   rateLimits: { status429: Exchange[]; headers: { at: string; url: string; headers: Record<string, string> }[] };
 * }} options
 * @returns {typeof globalThis.fetch}
 */
export function pacedRecordingFetch(fetch, { pacer, now, exchanges, rateLimits }) {
  return async (input, init = {}) => {
    await pacer.turn();
    const url = new URL(input instanceof Request ? input.url : String(input));
    /** @type {Exchange} */
    const exchange = { at: now().toISOString(), method: (init.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase(), url: loggedUrl(url), status: null };
    const rpc = rpcOf(init.body);
    if (rpc?.length) exchange.rpc = rpc;
    exchanges.push(exchange);
    let response;
    try {
      response = await fetch(input, init);
    } catch (err) {
      exchange.error = err instanceof Error ? err.message : String(err);
      throw err;
    }
    exchange.status = response.status;
    /** @type {Record<string, string>} */
    const headers = {};
    response.headers.forEach((value, name) => {
      if (RATE_LIMIT_HEADER.test(name)) headers[name] = value;
    });
    if (Object.keys(headers).length > 0) {
      exchange.rateLimitHeaders = headers;
      rateLimits.headers.push({ at: exchange.at, url: exchange.url, headers });
    }
    const registration = exchange.method === "POST" && /regist/i.test(url.pathname);
    if (response.status >= 400 || registration) {
      const text = await response.clone().text().catch(() => "");
      try {
        exchange.body = blankSecrets(JSON.parse(text));
      } catch {
        exchange.body = text.slice(0, 2000);
      }
    }
    if (response.status === 429) {
      rateLimits.status429.push(exchange);
      pacer.holdFor(retryAfterMs(response.headers.get("retry-after"), now()) ?? 10 * PACE_MS);
    }
    return response;
  };
}
