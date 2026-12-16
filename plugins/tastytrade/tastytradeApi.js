// @ts-check
// tastytrade's REST API for one Order Environment (ADR-0011, eodgooch/OpenTerminal#204): the OAuth refresh-token
// exchange, authenticated GETs, and (for orders, #1) authenticated POST, PUT and DELETE. Runs
// only on the API server, so the client secret, the refresh token and every access token stay
// here and never reach the browser.
//
// Facts relied on (docs/research/tastytrade-api.md):
// - POST /oauth/token with a JSON body { grant_type: "refresh_token", refresh_token,
//   client_secret } answers { access_token, expires_in }; an access token lasts 15 minutes,
//   and refreshing doesn't rotate the refresh token. A new one is minted once the current one
//   is 10 minutes old, by a monotonic clock.
// - Repeated failed logins can block the IP for about 8 hours: a token call tastytrade answered
//   with a failure is never sent again by itself (the token lock). One that never reached
//   tastytrade (a network failure) is no failed login, so it is checked again by itself, with
//   backoff (#29). Any call answered `invalid_credentials` stops the client the same way (#30).
// - An expired or revoked access token gets HTTP 401 with a JSON error.
// - Every request, the OAuth call included, must send `User-Agent: <product>/<version>`, or
//   tastytrade answers a bare nginx 401 page.
// - Errors carry `{ error: { code, message } }`; OAuth errors may instead use the OAuth2
//   `error`/`error_description` shape, so both are read. A refused order (HTTP 422) lists each
//   reason in `error.errors[]`, each with its own `message`.

/** What every request sends as its User-Agent: this plugin, at its package.json version. */
export const USER_AGENT = "el-dorado-tastytrade/0.1.0";

/** tastytrade's REST hosts. Credentials from one don't work against the other. */
export const BASE_URLS = /** @type {const} */ ({
  production: "https://api.tastyworks.com",
  sandbox: "https://api.cert.tastyworks.com",
});

/**
 * How old an access token gets before a new one is minted, timed from when it arrived on a
 * monotonic clock: well inside its 15 minutes, whatever `expires_in` or the wall clock say.
 */
const TOKEN_MAX_AGE_MS = 10 * 60_000;
/** Per request; a connection check makes at most two in a row, inside the core's 15 seconds. */
const DEFAULT_TIMEOUT_MS = 6_000;
/**
 * How many times a GET is sent in all when it meets a rate limit (429), a server error (5xx) or a
 * network error, a timeout included (#21). tastytrade documents no rate-limit headers, so the
 * waits between them don't read any: about 1s, 2s, 4s and 8s, each with random jitter.
 */
const GET_ATTEMPTS = 5;
const FIRST_BACKOFF_MS = 1_000;
/** Each wait is its nominal length times 0.75 to 1.25, so later waits are always longer. */
const JITTER = 0.25;
/**
 * After a token call meets a network failure, the waits before each automatic check (#29): about
 * 30s, 1m, 2m, 4m, 8m, then 15 minutes from then on, each with the same jitter as a GET's.
 */
const FIRST_RECHECK_MS = 30_000;
const MAX_RECHECK_MS = 15 * 60_000;

/**
 * Why a call to tastytrade failed, each with a readable message (never containing a secret). A
 * refusal is classified by its HTTP status and tastytrade's `error.code` alone, never by the text
 * of its message (#22):
 * - `missing-credentials`: the client secret or refresh token isn't set;
 * - `bad-credentials`: tastytrade rejected them (or they belong to the other environment), or
 *   didn't accept the access token;
 * - `no-customer`: the login has no customer record (it never finished opening an account);
 * - `bad-request`: a 400, a parameter tastytrade didn't take;
 * - `forbidden`: a 403, the grant's scopes or the account's authority level don't cover the call;
 * - `not-found`: a 404, most likely the wrong account number or the wrong environment;
 * - `user-agent`: tastytrade turned the User-Agent away;
 * - `rate-limited`, `unreachable`, `failed`.
 * There is no reason for a login without two-factor authentication: tastytrade documents no code
 * for it, so it shows as whatever status and code tastytrade answers.
 * @typedef {"missing-credentials" | "bad-credentials" | "no-customer" | "bad-request" | "forbidden" | "not-found" | "user-agent" | "rate-limited" | "unreachable" | "failed"} TastytradeFailureReason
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
/**
 * @typedef {{ headers?: Record<string, string>; backoff?: boolean }} RequestOptions Extra headers,
 *   such as `Accept-Version`; and for a GET, `backoff: false` to send it only once whatever the
 *   failure, for a read whose caller retries it itself or must answer quickly.
 */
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
 * @property {() => Promise<string>} accessToken A currently valid access token, minted again once
 *   the last one is 10 minutes old: what the account streamer sends.
 * @property {() => void} clearTokenLock Lets the next call ask for a token again after a failed
 *   token call (or `invalid_credentials` on any call, #30) locked the client, and cancels any
 *   automatic check scheduled (#29): what the connection check does first.
 * @property {() => string | null} lockMessage While the token lock holds on the credentials set
 *   now, the text every caller gets (what failed, and when El Dorado tries again or that the
 *   person must act); otherwise null.
 */

/** The text of a refusal: tastytrade's message, then each listed reason's. @param {any} error */
function refusalText(error) {
  if (typeof error !== "object" || error === null) return "";
  const parts = [error.message, ...(Array.isArray(error.errors) ? error.errors.map((/** @type {any} */ e) => e?.message) : [])];
  return parts.map(sentence).filter((m) => m !== "").join(": ");
}

/** What an error code looks like; anything else in its place (a sentence, markup) isn't shown. */
const CODE = /^[\w.:-]{1,100}$/;

/** A piece of tastytrade's text, trimmed and without its final full stop. @param {unknown} text */
function sentence(text) {
  return typeof text === "string" ? text.trim().replace(/\.$/, "") : "";
}

/**
 * tastytrade's error code and message from an error body: `{ error: { code, message, errors? } }`,
 * or OAuth2's `{ error, error_description }`. @param {any} body
 */
function refusal(body) {
  const error = body?.error;
  const rawCode = (typeof error === "object" ? error?.code : error) ?? body?.error_code;
  const code = typeof rawCode === "string" && CODE.test(rawCode) ? rawCode : undefined;
  const message = refusalText(error) || sentence(body?.error_description) || sentence(body?.message);
  return { code, message };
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
 * Whether a failure is transient, so the same GET may succeed if sent again after a wait: a rate
 * limit, a server error or a network error (which carries no status). @param {unknown} err
 */
function transient(err) {
  if (!(err instanceof TastytradeError)) return false;
  if (err.status === undefined) return networkFailure(err);
  return err.status === 429 || err.status >= 500;
}

/**
 * Whether a failure got no HTTP answer at all: a timeout, a DNS failure, a connection refused or
 * reset (all `unreachable`, which only a fetch that threw gives). @param {unknown} err
 */
function networkFailure(err) {
  return err instanceof TastytradeError && err.reason === "unreachable" && err.status === undefined;
}

/** A wait in words, roughly: "about 30 seconds", "about 4 minutes". @param {number} ms */
function roughly(ms) {
  const [n, unit] = ms < 90_000 ? [Math.max(1, Math.round(ms / 1_000)), "second"] : [Math.round(ms / 60_000), "minute"];
  return `about ${n} ${unit}${n === 1 ? "" : "s"}`;
}

/** tastytrade's code for a login with no customer record (docs: Streaming). */
const NO_CUSTOMER = "quote_streamer.customer_not_found_error";
/** tastytrade's code for credentials it doesn't know, as from the other environment's OAuth app. */
const INVALID_CREDENTIALS = "invalid_credentials";
const OTHER_ENVIRONMENT = "These credentials may belong to the other environment (sandbox and production use separate OAuth apps).";

/**
 * Classifies a failed answer by its status and `error.code` (#22), never by the text of
 * tastytrade's message. `onTokenCall` is set for POST /oauth/token: there a 4xx means the
 * credentials were refused, and the text carries only the status and code, never tastytrade's
 * message (which might echo a credential). Any other call's text carries tastytrade's code and
 * message, with each of `secrets` cut out of it.
 * @param {number} status
 * @param {string} text
 * @param {boolean} onTokenCall
 * @param {string[]} [secrets]
 * @returns {TastytradeError}
 */
function failure(status, text, onTokenCall, secrets = []) {
  const body = parseBody(text);
  const refused = refusal(body);
  // Real secrets and tokens are long; a short string would cut ordinary words apart.
  const long = secrets.filter((secret) => secret.length >= 8);
  // A "code" holding a secret (OAuth2's `error` echoing one, say) isn't shown at all.
  const code = refused.code && !long.some((secret) => refused.code?.includes(secret)) ? refused.code : undefined;
  const details = { status, code };
  const shown = onTokenCall ? "" : long.reduce((m, secret) => m.split(secret).join("…"), refused.message);
  /**
   * The text: what happened, then tastytrade's status, code and message, then a hint.
   * @param {TastytradeFailureReason} reason
   * @param {string} what
   * @param {string} [hint]
   */
  const fail = (reason, what, hint = "") =>
    new TastytradeError(reason, `${what} (HTTP ${status}${code ? `, ${code}` : ""})${shown ? `: ${shown}` : ""}.${hint ? ` ${hint}` : ""}`, details);

  if (code === NO_CUSTOMER) {
    return fail("no-customer", "This tastytrade login has no customer record", "Finish opening a tastytrade account, then try again.");
  }
  // Whatever its status: the client stops on it (#30), so the text must say why.
  if (code === INVALID_CREDENTIALS) return fail("bad-credentials", "tastytrade rejected the client secret or refresh token", OTHER_ENVIRONMENT);
  if (status === 429) return fail("rate-limited", "tastytrade is rate limiting these requests", "Try again in a minute.");
  if (status === 401 && body === undefined && /<html/i.test(text)) {
    return fail("user-agent", "tastytrade turned away the request's User-Agent header");
  }
  if (onTokenCall) {
    if (status < 400 || status >= 500) return fail("failed", "tastytrade couldn't issue an access token");
    return fail(
      "bad-credentials",
      "tastytrade rejected the client secret or refresh token",
      "Check they belong to this environment's OAuth app, that its grant hasn't been deleted, and that the login has two-factor authentication turned on."
    );
  }
  if (status === 401) return fail("bad-credentials", "tastytrade didn't accept the access token");
  if (status === 400) return fail("bad-request", "tastytrade rejected a parameter of the request");
  if (status === 403) {
    return fail(
      "forbidden",
      "tastytrade refused the request",
      "The grant's scope or the account's authority level doesn't allow it: the grant needs the read scope (and the trade scope for orders)."
    );
  }
  if (status === 404) return fail("not-found", "tastytrade found nothing there", "Wrong account number, or the wrong environment.");
  // A refused order says why: pass that on, it's what the user needs to see.
  if (status === 422) return fail("failed", "tastytrade refused it");
  return fail("failed", "tastytrade answered with an error");
}

/**
 * A REST client for one environment. `credentials` is read on every call, so a change in
 * Settings applies at once (and drops a token minted with the old ones).
 *
 * The token lock (#20): once a POST /oauth/token fails (an HTTP error or a network error),
 * every later call fails at once with that failure, sending nothing, until the client secret
 * or refresh token changes or `clearTokenLock` is called. So nothing with a timer (the account
 * streamer, fill checks, DXLink reconnects) can send failed logins by itself.
 *
 * `invalid_credentials` (#30), on any call (the token call, a GET, an order call), takes the
 * same lock at once: no 401 retry, no backoff, never an automatic check. Its text says the
 * credentials may belong to the other environment, and every caller gets it, so the person sees
 * it in the next Broker error and in the Check.
 *
 * After a network failure (#29), and only then, the client also checks the token again by
 * itself after a wait (about 30s, doubling up to 15 minutes, jittered), one check at a time.
 * Callers still get the stored failure at once meanwhile. A check that succeeds unlocks the
 * client; one that meets another network failure waits longer; one tastytrade answers with a
 * failure leaves the lock as an HTTP failure's, with no more checks.
 *
 * `onLockChange` is told whenever the lock is taken, and when it is lifted: by a token call
 * that succeeds (an automatic check, or the first call after the credentials changed) or by
 * `clearTokenLock`. Credentials changing alone lifts the lock without telling it, since the
 * new ones haven't been tried yet; their first token call tells it either way (#34).
 *
 * @param {{
 *   environment: TastytradeEnvironment;
 *   credentials: () => TastytradeCredentials;
 *   fetch: FetchLike;
 *   monotonicNow?: () => number;
 *   timeoutMs?: number;
 *   random?: () => number;
 *   onLockChange?: () => void;
 * }} options `monotonicNow` is a clock in milliseconds that never jumps, `performance.now` by default.
 *   `random` gives the backoff's jitter, a number from 0 up to 1, `Math.random` by default.
 *   `onLockChange` is called with no arguments when the token lock changes (see above); read
 *   `lockMessage` for what it is now.
 * @returns {TastytradeApi}
 */
export function createTastytradeApi({
  environment,
  credentials,
  fetch,
  monotonicNow = () => performance.now(),
  timeoutMs = DEFAULT_TIMEOUT_MS,
  random = Math.random,
  onLockChange = () => {},
}) {
  const baseUrl = BASE_URLS[environment];
  /** @type {{ token: string; arrivedAt: number; key: string } | null} */
  let cached = null;
  /** @type {{ key: string; promise: Promise<string> } | null} */
  let refreshing = null;
  /**
   * The failed token call locking this client, and the credentials it was made with. `recheck` is
   * the automatic check a network failure schedules (#29): which one it is (from 1), and when it
   * is due on the monotonic clock (`undefined` once it is under way). A lock without one is never
   * checked again by itself.
   * @typedef {{ attempt: number; dueAt: number | undefined; timer: ReturnType<typeof setTimeout> | undefined }} Recheck
   * @typedef {{ key: string; error: TastytradeError; recheck: Recheck | null }} TokenLock
   * @type {TokenLock | null}
   */
  let locked = null;
  /** The lock `onLockChange` was last told about, so a lift it never heard of isn't told. @type {TokenLock | null} */
  let toldLock = null;
  /** Failures that were a refused access token: a 401 with a JSON body. @type {WeakSet<TastytradeError>} */
  const tokenRefusals = new WeakSet();

  /**
   * @param {string} path
   * @param {{ method: string; headers?: Record<string, string>; body?: string }} init
   * @param {boolean} onTokenCall
   */
  async function call(path, init, onTokenCall) {
    /** @param {unknown} err */
    const unreachable = (err) => new TastytradeError("unreachable", `Couldn't reach tastytrade (${err instanceof Error ? err.message : String(err)}).`);
    let response;
    let text;
    try {
      response = await fetch(`${baseUrl}${path}`, {
        method: init.method,
        headers: { "User-Agent": USER_AGENT, Accept: "application/json", ...init.headers },
        ...(init.body !== undefined ? { body: init.body } : {}),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw unreachable(err);
    }
    try {
      // The timeout, or a dropped connection, can cut the body off too.
      text = await response.text();
    } catch (err) {
      // An error status is tastytrade's answer even without its body: on a token call that is a
      // failed login, never a network failure to check again by itself (#29).
      if (response.ok) throw unreachable(err);
      text = "";
    }
    if (!response.ok) {
      // tastytrade's code and message are shown, so cut out anything secret they might repeat.
      const { clientSecret = "", refreshToken = "" } = credentials();
      const secrets = [init.headers?.Authorization?.replace(/^Bearer /, "") ?? "", clientSecret, refreshToken];
      const error = failure(response.status, text, onTokenCall, secrets);
      if (!onTokenCall && response.status === 401 && parseBody(text) !== undefined) tokenRefusals.add(error);
      throw error;
    }
    const body = parseBody(text);
    if (body === undefined) throw new TastytradeError("failed", "tastytrade answered with something that isn't JSON.");
    return body;
  }

  function currentCredentials() {
    const { clientSecret, refreshToken } = credentials();
    if (!clientSecret || !refreshToken) {
      throw new TastytradeError(
        "missing-credentials",
        `Set the ${environment} client secret and refresh token in Settings › tastytrade.`
      );
    }
    return { clientSecret, refreshToken, key: `${clientSecret}\u0000${refreshToken}` };
  }

  /** The credentials set now, or null if either is missing. */
  function credentialsNow() {
    try {
      return currentCredentials();
    } catch {
      return null;
    }
  }

  /** `nominal` milliseconds times a random 0.75 to 1.25. @param {number} nominal */
  function jittered(nominal) {
    return Math.round(nominal * (1 - JITTER + 2 * JITTER * random()));
  }

  /** Tells `onLockChange` if the lock isn't the one it was last told about. */
  function tellLockChange() {
    if (locked === toldLock) return;
    toldLock = locked;
    onLockChange();
  }

  /** Lifts the token lock, and cancels any automatic check it had scheduled. */
  function unlock() {
    if (locked?.recheck?.timer !== undefined) clearTimeout(locked.recheck.timer);
    locked = null;
  }

  /**
   * Whether `key`'s lock is one only the person lifts: a lock with no automatic check. A token
   * call under way when it was set (one made before it) neither lifts nor replaces it (#30).
   * @param {string} key
   */
  function heldForThePerson(key) {
    return locked?.key === key && locked.recheck === null;
  }

  /**
   * Locks this client after a failed token call, or after any call tastytrade answered
   * `invalid_credentials` (#30). A network failure also schedules the `attempt`th automatic
   * check; any other failure (`invalid_credentials` always) locks it until the person acts.
   * @param {string} key
   * @param {TastytradeError} error
   * @param {number} attempt
   */
  function lock(key, error, attempt) {
    unlock();
    if (!networkFailure(error)) {
      locked = { key, error, recheck: null };
      return;
    }
    const wait = jittered(Math.min(FIRST_RECHECK_MS * 2 ** (attempt - 1), MAX_RECHECK_MS));
    /** @type {Recheck} */
    const recheck = { attempt, dueAt: monotonicNow() + wait, timer: undefined };
    /** @type {TokenLock} */
    const current = { key, error, recheck };
    locked = current;
    recheck.timer = setTimeout(() => runRecheck(current), wait);
    recheck.timer.unref?.();
  }

  /** `lock`, then telling `onLockChange`. @param {string} key @param {TastytradeError} error @param {number} attempt */
  function lockAndTell(key, error, attempt) {
    lock(key, error, attempt);
    tellLockChange();
  }

  /**
   * The automatic check: one token call, shared with any caller that asks once the lock is
   * gone (a Check pressed meanwhile). Sends nothing if the lock was lifted; if the credentials
   * changed or were cleared since, it lifts the lock instead, as a caller would, so the next
   * caller asks with the ones then set.
   * @param {TokenLock} current
   */
  function runRecheck(current) {
    const recheck = current.recheck;
    if (locked !== current || !recheck) return;
    recheck.timer = undefined;
    const creds = credentialsNow();
    if (creds?.key !== current.key) {
      unlock();
      return;
    }
    recheck.dueAt = undefined;
    const promise = mintToken(creds, recheck.attempt + 1).finally(() => {
      if (refreshing?.promise === promise) refreshing = null;
    });
    refreshing = { key: creds.key, promise };
    // Its outcome is the lock or the token: nobody waits on it but a caller who shares it.
    promise.catch(() => {});
  }

  /**
   * Exchanges the refresh token for an access token. Only the access token is kept: the
   * refresh token stays the one in Settings, whatever the answer holds. A network failure
   * schedules the `recheckAttempt`th automatic check.
   * @param {{ clientSecret: string; refreshToken: string; key: string }} creds
   * @param {number} [recheckAttempt]
   */
  async function mintToken(creds, recheckAttempt = 1) {
    let body;
    try {
      body = await call(
        "/oauth/token",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ grant_type: "refresh_token", refresh_token: creds.refreshToken, client_secret: creds.clientSecret }),
        },
        true
      );
      if (typeof body?.access_token !== "string" || !body.access_token) {
        throw new TastytradeError("failed", "tastytrade's token answer had no access token.");
      }
    } catch (err) {
      const error = err instanceof TastytradeError ? err : new TastytradeError("failed", "tastytrade's token answer couldn't be read.");
      // A call with credentials since changed locks nothing: a lock on the new ones (a failed
      // login among them) mustn't be replaced by one a caller would lift at once.
      if (credentialsNow()?.key === creds.key && !heldForThePerson(creds.key)) lockAndTell(creds.key, error, recheckAttempt);
      throw error;
    }
    // A Check shared this call, or it was the automatic one: either way the lock is over. (Not a
    // lock on other credentials, which a call with the old ones mustn't lift, nor one tastytrade
    // set meanwhile by answering another call `invalid_credentials`.)
    // Nor is the token kept then: Check's one try asks for a new one.
    if (heldForThePerson(creds.key)) return body.access_token;
    if (locked?.key === creds.key) unlock();
    cached = { token: body.access_token, arrivedAt: monotonicNow(), key: creds.key };
    // Also a lock lifted unannounced when the credentials changed: these new ones work.
    if (!locked) tellLockChange();
    return body.access_token;
  }

  /**
   * What a caller gets while `current` holds: the failure, then what happens next.
   * @param {TokenLock} current
   */
  function lockText({ error, recheck }) {
    const next = !recheck
      ? "Nothing is sent to tastytrade until the credentials change or Check is pressed in Settings › tastytrade."
      : recheck.dueAt === undefined
        ? "El Dorado is trying again by itself now."
        : `El Dorado will try again by itself in ${roughly(Math.max(0, recheck.dueAt - monotonicNow()))}, or at once if the credentials change or Check is pressed in Settings › tastytrade.`;
    return `${error.message} ${next}`;
  }

  /** A valid access token, and the key of the credentials it was asked for with. */
  async function tokenAndKey() {
    const { key } = currentCredentials();
    return { token: await accessToken(), key };
  }

  async function accessToken() {
    const creds = currentCredentials();
    if (locked && locked.key !== creds.key) unlock();
    if (locked) {
      const { reason, status, code } = locked.error;
      throw new TastytradeError(reason, lockText(locked), { status, code });
    }
    if (cached && cached.key === creds.key && monotonicNow() - cached.arrivedAt < TOKEN_MAX_AGE_MS) return cached.token;
    if (refreshing && refreshing.key === creds.key) return refreshing.promise;
    const promise = mintToken(creds).finally(() => {
      if (refreshing?.promise === promise) refreshing = null;
    });
    refreshing = { key: creds.key, promise };
    return promise;
  }

  /** The wait before sending a GET again after its `attempt`th failed (counting from 1). @param {number} attempt */
  function backoffMs(attempt) {
    return jittered(FIRST_BACKOFF_MS * 2 ** (attempt - 1));
  }

  /**
   * An authenticated call. A GET whose token is refused (a 401 with a JSON body) is sent once
   * more with a new token. A GET that meets a rate limit, a server error or a network error is
   * sent again after a wait, up to GET_ATTEMPTS in all (#21); the 401 retry isn't one of them.
   * A POST, PUT or DELETE is never sent again, since it may be an order: it fails with the
   * reason, and the core's lookup by Client Order ID decides what happens next. Any call answered
   * `invalid_credentials` is never sent again either, and locks this client as a failed token
   * call does, with no automatic check (#30): tastytrade has said the credentials are wrong.
   * @param {string} method
   * @param {string} path
   * @param {RequestOptions & { body?: unknown }} [options]
   */
  async function authed(method, path, { headers = {}, body, backoff = true } = {}) {
    const json = body === undefined ? undefined : JSON.stringify(body);
    let refreshed = false;
    for (let attempt = 1; ; ) {
      const { token, key } = await tokenAndKey();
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
        if (err instanceof TastytradeError && err.code === INVALID_CREDENTIALS) {
          if (cached?.token === token) cached = null;
          // Credentials changed since are a new try: they aren't locked by the old ones' answer.
          // (No network failure, so `lock` schedules no check and the attempt number is unused.)
          if (credentialsNow()?.key === key) lockAndTell(key, err, 1);
          throw err;
        }
        if (err instanceof TastytradeError && tokenRefusals.has(err)) {
          // A token tastytrade no longer takes (revoked, or expired early): later calls mint another.
          if (cached?.token === token) cached = null;
          if (method !== "GET" || refreshed) throw err;
          refreshed = true;
          continue;
        }
        if (method !== "GET" || !backoff || !transient(err) || attempt >= GET_ATTEMPTS) throw err;
        await new Promise((resolve) => setTimeout(resolve, backoffMs(attempt)));
        attempt++;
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
    clearTokenLock: () => {
      unlock();
      tellLockChange();
    },
    // A lock on credentials since changed or cleared no longer holds: the next call tries the new ones.
    lockMessage: () => (locked && credentialsNow()?.key === locked.key ? lockText(locked) : null),
  };
}
