// Signing in to the `openai-codex` LLM Provider with a ChatGPT device code (ADR-0014, #237).
//
//   1. POST auth.openai.com/api/accounts/deviceauth/usercode  {client_id}
//        -> {device_auth_id, user_code, interval}; a 404 means device-code login isn't enabled
//   2. The user opens auth.openai.com/codex/device on any computer and types the user code.
//   3. POST …/deviceauth/token  {device_auth_id, user_code} every `interval` seconds:
//        403/404 = still pending; 200 = {authorization_code, code_verifier, code_challenge}
//   4. POST auth.openai.com/oauth/token (form) grant_type=authorization_code, code,
//        code_verifier, client_id, redirect_uri=https://auth.openai.com/deviceauth/callback
//        -> {id_token, access_token, refresh_token}, saved as the Provider Sign-in.
//
// All of it runs on the server, so it works when OpenTerminal runs on another machine: the
// browser only ever sees the user code, the link, the time left and the state (DeviceCodeView).
//
// Keeping it alive (#239): renewProviderSignIn() refreshes the access token shortly before its
// JWT `exp`, with a JSON `{grant_type: "refresh_token", client_id, refresh_token}` to
// …/oauth/token (the shape the spike, #236, saw work). Refresh tokens rotate, so renewals run
// one at a time and re-read the stored sign-in first: two chats at once never spend the same
// refresh token. A refresh the server refuses for good marks the sign-in expired; a network
// failure, a 5xx or any other answer leaves it as it was.
//
// The endpoints and client id are the Codex CLI's, which are unofficial and may change.
// Messages never repeat a response body, so no token or code can reach the browser through one.
import {
  idTokenClaims,
  jwtExpiresAt,
  markProviderSignInExpired,
  readProviderSignIn,
  saveProviderSignIn,
  type ProviderSignIn,
  type ProviderSignInTokens,
} from "./providerSignIn.js";

/** The Codex CLI's public OAuth client id, which ADR-0014 reuses. */
export const CODEX_CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
export const OPENAI_AUTH_ISSUER = "https://auth.openai.com";
/** Where the user types the code. */
export const DEVICE_CODE_VERIFICATION_URL = `${OPENAI_AUTH_ISSUER}/codex/device`;
/** How to turn on device-code login for a personal account (ChatGPT › Settings › Security). */
export const DEVICE_CODE_SETTINGS_URL = "https://chatgpt.com/#settings/Security";

const USER_CODE_URL = `${OPENAI_AUTH_ISSUER}/api/accounts/deviceauth/usercode`;
const DEVICE_TOKEN_URL = `${OPENAI_AUTH_ISSUER}/api/accounts/deviceauth/token`;
export const OAUTH_TOKEN_URL =`${OPENAI_AUTH_ISSUER}/oauth/token`;
const DEVICE_REDIRECT_URI = `${OPENAI_AUTH_ISSUER}/deviceauth/callback`;

/** How long a code stays valid (the Codex CLI's own limit). */
export const DEVICE_CODE_LIFETIME_MS = 15 * 60_000;
const DEFAULT_POLL_INTERVAL_MS = 5_000;
const MIN_POLL_INTERVAL_MS = 1_000;
const REQUEST_TIMEOUT_MS = 30_000;

const NOT_ENABLED_MESSAGE =
  "Device code sign-in isn't enabled for this ChatGPT account. For a personal account, turn on " +
  "device code authorization for Codex in ChatGPT's Settings › Security. For a Business or " +
  "Enterprise workspace, ask your workspace admin to allow it. Then start again.";

/** The device-code flow as the browser sees it. Never a token or the device auth id. */
export type DeviceCodeView =
  | { state: "idle" }
  | { state: "pending"; userCode: string; verificationUrl: string; expiresInSeconds: number }
  | { state: "expired" }
  | { state: "not-enabled"; message: string; settingsUrl: string }
  | { state: "failed"; message: string };

export interface DeviceCodeSignInDeps {
  fetch: typeof fetch;
  now: () => number;
  /** Waits `ms`, or until `signal` aborts (then resolves early). */
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  /** Stores the tokens as the Provider Sign-in. */
  save: (tokens: ProviderSignInTokens) => void;
}

export interface DeviceCodeSignIn {
  /** Requests a new code, replacing (and cancelling) any flow under way, and starts polling. */
  start(): Promise<DeviceCodeView>;
  /** Stops polling. The flow goes back to idle. */
  cancel(): void;
  view(): DeviceCodeView;
  /** Resolves when the current polling stops, for whatever reason. For tests. */
  settled(): Promise<void>;
}

type State =
  | { state: "idle" }
  | { state: "pending"; userCode: string; expiresAt: number }
  | { state: "expired" }
  | { state: "not-enabled" }
  | { state: "failed"; message: string };

class DeviceCodeError extends Error {
  constructor(message: string, readonly notEnabled = false) {
    super(message);
    this.name = "DeviceCodeError";
  }
}

const defaultSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    timer.unref?.();
    signal.addEventListener("abort", done, { once: true });
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
  });

/** The device-code sign-in for `openai-codex`. There is one flow at a time; the default deps
 * call OpenAI for real and save to terminal.db. */
export function createDeviceCodeSignIn(overrides: Partial<DeviceCodeSignInDeps> = {}): DeviceCodeSignIn {
  const deps: DeviceCodeSignInDeps = {
    fetch: (...args) => fetch(...args),
    now: Date.now,
    sleep: defaultSleep,
    save: (tokens) => saveProviderSignIn("openai-codex", tokens),
    ...overrides,
  };
  let state: State = { state: "idle" };
  let controller: AbortController | null = null;
  let polling: Promise<void> = Promise.resolve();

  const post = (url: string, init: { body: string; contentType: string }, signal: AbortSignal) =>
    deps.fetch(url, {
      method: "POST",
      headers: { "Content-Type": init.contentType, Accept: "application/json" },
      body: init.body,
      signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
    });
  const postJson = (url: string, body: unknown, signal: AbortSignal) =>
    post(url, { body: JSON.stringify(body), contentType: "application/json" }, signal);

  async function requestUserCode(signal: AbortSignal) {
    let res: Response;
    try {
      res = await postJson(USER_CODE_URL, { client_id: CODEX_CLIENT_ID }, signal);
    } catch {
      throw new DeviceCodeError("Couldn't reach auth.openai.com to get a sign-in code. Check the server's network.");
    }
    if (res.status === 404) throw new DeviceCodeError(NOT_ENABLED_MESSAGE, true);
    if (!res.ok) throw new DeviceCodeError(`auth.openai.com answered HTTP ${res.status} when asked for a sign-in code.`);
    const data = await readJson(res);
    const deviceAuthId = data?.device_auth_id;
    const userCode = data?.user_code ?? data?.usercode;
    if (typeof deviceAuthId !== "string" || typeof userCode !== "string") {
      throw new DeviceCodeError("auth.openai.com sent a sign-in code OpenTerminal doesn't understand.");
    }
    const seconds = Number(data?.interval);
    const intervalMs = Number.isFinite(seconds) && seconds > 0 ? Math.max(seconds * 1000, MIN_POLL_INTERVAL_MS) : DEFAULT_POLL_INTERVAL_MS;
    return { deviceAuthId, userCode, intervalMs };
  }

  async function exchangeCode(authorizationCode: string, codeVerifier: string, signal: AbortSignal): Promise<ProviderSignInTokens> {
    const form = new URLSearchParams({
      grant_type: "authorization_code",
      code: authorizationCode,
      redirect_uri: DEVICE_REDIRECT_URI,
      client_id: CODEX_CLIENT_ID,
      code_verifier: codeVerifier,
    });
    const res = await post(OAUTH_TOKEN_URL, { body: form.toString(), contentType: "application/x-www-form-urlencoded" }, signal);
    if (!res.ok) throw new DeviceCodeError(`auth.openai.com answered HTTP ${res.status} when finishing the sign-in. Start again.`);
    const data = await readJson(res);
    const { id_token: idToken, access_token: accessToken, refresh_token: refreshToken } = data ?? {};
    if (typeof idToken !== "string" || typeof accessToken !== "string" || typeof refreshToken !== "string") {
      throw new DeviceCodeError("auth.openai.com finished the sign-in without the tokens OpenTerminal needs. Start again.");
    }
    return { accessToken, refreshToken, idToken, accountId: idTokenClaims(idToken).accountId };
  }

  /** Polls until the code is approved, expires, fails, or the flow is cancelled. */
  async function poll(code: { deviceAuthId: string; userCode: string; intervalMs: number }, expiresAt: number, signal: AbortSignal) {
    const isCurrent = () => !signal.aborted;
    try {
      for (;;) {
        await deps.sleep(Math.min(code.intervalMs, Math.max(expiresAt - deps.now(), 0)), signal);
        if (!isCurrent()) return;
        if (deps.now() >= expiresAt) {
          state = { state: "expired" };
          return;
        }
        let res: Response;
        try {
          res = await postJson(DEVICE_TOKEN_URL, { device_auth_id: code.deviceAuthId, user_code: code.userCode }, signal);
        } catch {
          // A network blip or timeout: keep polling until the code expires.
          continue;
        }
        if (!isCurrent()) return;
        // 403/404 mean "not approved yet"; a 429 or 5xx may pass, so keep polling for those too.
        if (res.status === 403 || res.status === 404 || res.status === 429 || res.status >= 500) continue;
        if (!res.ok) {
          const notEnabled = mentionsDeviceCodeNotEnabled(await readJson(res));
          state = notEnabled
            ? { state: "not-enabled" }
            : { state: "failed", message: `auth.openai.com answered HTTP ${res.status} while waiting for the code. Start again.` };
          return;
        }
        const data = await readJson(res);
        if (typeof data?.authorization_code !== "string" || typeof data?.code_verifier !== "string") {
          state = { state: "failed", message: "auth.openai.com approved the code in a way OpenTerminal doesn't understand." };
          return;
        }
        const tokens = await exchangeCode(data.authorization_code, data.code_verifier, signal);
        if (!isCurrent()) return;
        deps.save(tokens);
        state = { state: "idle" };
        return;
      }
    } catch (err) {
      if (!isCurrent()) return;
      state = {
        state: "failed",
        message: err instanceof DeviceCodeError ? err.message : "The sign-in couldn't finish. Start again.",
      };
    }
  }

  function cancel() {
    controller?.abort();
    controller = null;
    state = { state: "idle" };
  }

  return {
    async start() {
      cancel();
      const own = new AbortController();
      controller = own;
      try {
        const code = await requestUserCode(own.signal);
        if (controller !== own) return view();
        const expiresAt = deps.now() + DEVICE_CODE_LIFETIME_MS;
        state = { state: "pending", userCode: code.userCode, expiresAt };
        polling = poll(code, expiresAt, own.signal);
      } catch (err) {
        if (controller !== own) return view();
        const failure = err instanceof DeviceCodeError ? err : new DeviceCodeError("Couldn't start the sign-in.");
        state = failure.notEnabled ? { state: "not-enabled" } : { state: "failed", message: failure.message };
      }
      return view();
    },
    cancel,
    view,
    settled: () => polling,
  };

  function view(): DeviceCodeView {
    switch (state.state) {
      case "pending":
        return {
          state: "pending",
          userCode: state.userCode,
          verificationUrl: DEVICE_CODE_VERIFICATION_URL,
          expiresInSeconds: Math.max(0, Math.ceil((state.expiresAt - deps.now()) / 1000)),
        };
      case "not-enabled":
        return { state: "not-enabled", message: NOT_ENABLED_MESSAGE, settingsUrl: DEVICE_CODE_SETTINGS_URL };
      default:
        return state;
    }
  }
}

/** Whether an error answer says device-code login is turned off for the account. Its exact
 * shape hasn't been seen (the spike's account had it on, #236), so this reads the error code
 * and message loosely, and never echoes them. */
function mentionsDeviceCodeNotEnabled(body: any): boolean {
  const error = body?.error;
  const text = [error?.code, error?.message, typeof error === "string" ? error : undefined, body?.detail, body?.code]
    .filter((v): v is string => typeof v === "string")
    .join(" ");
  return /device[\s_-]*(code|auth)/i.test(text) && /not[\s_-]*(enabled|allowed)|disabled/i.test(text);
}

async function readJson(res: Response): Promise<any> {
  return res.json().catch(() => undefined);
}

// --- Keeping the sign-in alive (#239) ---

/** How long before the access token's `exp` a chat renews it. */
export const TOKEN_REFRESH_MARGIN_MS = 5 * 60_000;

/** The refresh errors that can't be retried (ADR-0014): the sign-in is marked expired. */
export const TERMINAL_REFRESH_ERRORS: ReadonlySet<string> = new Set([
  "refresh_token_expired",
  "refresh_token_reused",
  "refresh_token_invalidated",
  "invalid_grant",
]);

/** What one refresh call came to. `rejected` is a terminal error; `failed` is anything that may
 * pass (a network failure, a 5xx, an answer OpenTerminal doesn't understand). */
export type TokenRefreshResult =
  | { outcome: "refreshed"; tokens: ProviderSignInTokens }
  | { outcome: "rejected"; code: string }
  | { outcome: "failed"; message: string };

/** One refresh call to auth.openai.com. Never throws, and no message repeats a token or body. */
export async function requestTokenRefresh(
  current: ProviderSignInTokens,
  fetchImpl: typeof fetch = (...args) => fetch(...args)
): Promise<TokenRefreshResult> {
  let res: Response;
  try {
    res = await fetchImpl(OAUTH_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ grant_type: "refresh_token", client_id: CODEX_CLIENT_ID, refresh_token: current.refreshToken }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    return { outcome: "failed", message: "couldn't reach auth.openai.com" };
  }
  const data = await readJson(res);
  if (!res.ok) {
    const code = refreshErrorCode(data);
    if (code && TERMINAL_REFRESH_ERRORS.has(code)) return { outcome: "rejected", code };
    return { outcome: "failed", message: `auth.openai.com answered HTTP ${res.status}` };
  }
  const { access_token: accessToken, refresh_token: refreshToken, id_token: idToken, earliest_refresh_at: earliest } = data ?? {};
  if (typeof accessToken !== "string" || accessToken === "") {
    return { outcome: "failed", message: "auth.openai.com renewed the sign-in without an access token" };
  }
  // A refresh may leave out a token it doesn't rotate: keep the one already held.
  const nextIdToken = typeof idToken === "string" && idToken !== "" ? idToken : current.idToken;
  return {
    outcome: "refreshed",
    tokens: {
      accessToken,
      refreshToken: typeof refreshToken === "string" && refreshToken !== "" ? refreshToken : current.refreshToken,
      idToken: nextIdToken,
      accountId: idTokenClaims(nextIdToken).accountId ?? current.accountId,
      earliestRefreshAt: typeof earliest === "number" && Number.isFinite(earliest) ? earliest * 1000 : undefined,
    },
  };
}

/** The error code of a refused refresh: OAuth's `{error: "invalid_grant"}` or OpenAI's
 * `{error: {code: "refresh_token_expired"}}`. */
function refreshErrorCode(body: any): string | undefined {
  const error = body?.error;
  const code = typeof error === "string" ? error : (error?.code ?? body?.code);
  return typeof code === "string" ? code : undefined;
}

/** Whether the sign-in's access token is due for renewal at `now`. A token whose expiry can't
 * be read isn't renewed: a 401 from the backend reports it instead. Before the server's
 * `earliest_refresh_at`, a token that still works is left alone. */
export function isRefreshDue(signIn: ProviderSignIn, now: number): boolean {
  const expiresAt = jwtExpiresAt(signIn.accessToken);
  if (expiresAt === undefined || now < expiresAt - TOKEN_REFRESH_MARGIN_MS) return false;
  if (signIn.earliestRefreshAt !== undefined && now < signIn.earliestRefreshAt && now < expiresAt) return false;
  return true;
}

/** A renewal was due and failed in a way that may pass, and the access token has already
 * expired. The stored sign-in is untouched. */
export class TokenRefreshFailedError extends Error {
  constructor(reason: string) {
    super(`Couldn't renew the ChatGPT sign-in for OpenAI Codex: ${reason}. Try again shortly.`);
    this.name = "TokenRefreshFailedError";
  }
}

export interface RenewDeps {
  fetch: typeof fetch;
  now: () => number;
}

let renewalQueue: Promise<unknown> = Promise.resolve();

/** The stored `openai-codex` sign-in, renewed first when its access token is due. Calls run one
 * at a time and each re-reads the store, so a renewal another call just finished is used
 * rather than spending the rotated refresh token again. Resolves to undefined when there is no
 * sign-in, to an expired one when the server refused the refresh for good, and throws
 * TokenRefreshFailedError only when a retryable failure leaves no working token. */
export function renewProviderSignIn(overrides: Partial<RenewDeps> = {}): Promise<ProviderSignIn | undefined> {
  const deps: RenewDeps = { fetch: (...args) => fetch(...args), now: Date.now, ...overrides };
  const run = renewalQueue.then(() => renewIfDue(deps));
  renewalQueue = run.catch(() => undefined);
  return run;
}

async function renewIfDue(deps: RenewDeps): Promise<ProviderSignIn | undefined> {
  const signIn = readProviderSignIn("openai-codex");
  if (!signIn || signIn.expired || !isRefreshDue(signIn, deps.now())) return signIn;

  const result = await requestTokenRefresh(signIn, deps.fetch);
  // The user may have signed in again, or out, while the refresh ran: that wins.
  const current = readProviderSignIn("openai-codex");
  if (current?.refreshToken !== signIn.refreshToken) return current;

  switch (result.outcome) {
    case "refreshed": {
      const signedInAt = new Date(signIn.signedInAt);
      saveProviderSignIn("openai-codex", result.tokens, Number.isNaN(signedInAt.getTime()) ? new Date(deps.now()) : signedInAt);
      return readProviderSignIn("openai-codex");
    }
    case "rejected":
      markProviderSignInExpired("openai-codex");
      return readProviderSignIn("openai-codex");
    case "failed": {
      // Inside the renewal margin the old token still works, and the next chat tries again.
      const expiresAt = jwtExpiresAt(signIn.accessToken);
      if (expiresAt !== undefined && deps.now() < expiresAt) return signIn;
      throw new TokenRefreshFailedError(result.message);
    }
  }
}
