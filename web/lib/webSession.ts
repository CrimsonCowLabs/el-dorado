// Server-side only: the web app's half of signing in (#17, ADR-0016, ADR-0021). The API server
// keeps the Users and their Web Sessions (its auth API, server/src/routes/auth.ts); this module calls
// it with the API key, and keeps a session's id in an HttpOnly cookie the browser can't read.
// The page gate (middleware.ts), the /api proxy and the /auth routes all go through here.

import { NextResponse, type NextRequest } from "next/server";
import { getApiKey } from "./api-key";
import { apiUrl } from "./env";
import type { UserRole } from "./useWebSession";

export const SESSION_COOKIE = "eldorado_session";

/** The header that carries a Web Session's id to the API server: to the auth API, and
 * from the /api proxy to every other route, where it names the User the call is for (ADR-0021). */
export const SESSION_HEADER = "x-session-id";

/** The auth API's path on the API server. The /api proxy never forwards to it. */
export const AUTH_API_PATH = "auth";

function authApiUrl(path = ""): string {
  return `${apiUrl()}/api/${AUTH_API_PATH}${path}`;
}

function headers(extra: Record<string, string> = {}): Headers {
  const h = new Headers(extra);
  const apiKey = getApiKey();
  if (apiKey) h.set("x-api-key", apiKey);
  return h;
}

/** Whether any User exists, so /setup is done. Throws when the API server can't answer. */
export async function usersExist(): Promise<boolean> {
  const res = await fetch(authApiUrl(), { headers: headers(), cache: "no-store" });
  if (!res.ok) throw new Error(`The API server answered ${res.status}.`);
  return ((await res.json()) as { exists: boolean }).exists;
}

/** Whether the session id (from the cookie) is a live Web Session. Throws when the API
 * server can't answer, so a caller fails closed rather than letting the request through. */
export async function isSignedIn(sessionId: string | undefined): Promise<boolean> {
  return (await currentSession(sessionId)) !== null;
}

/** The live Web Session's username (for the TopBar's user menu, #52), its User's role (for
 * what only an Admin sees, #64) and whether they must still replace a temporary password (#67),
 * or null when the session id isn't a live one. A role the API doesn't give as "admin" is "user".
 * Throws when the API server can't answer. */
export async function currentSession(
  sessionId: string | undefined
): Promise<{ username: string; role: UserRole; mustChangePassword: boolean } | null> {
  if (!sessionId) return null;
  const res = await fetch(authApiUrl("/sessions/current"), {
    headers: headers({ [SESSION_HEADER]: sessionId }),
    cache: "no-store",
  });
  if (res.status === 401) return null;
  if (!res.ok) throw new Error(`The API server answered ${res.status}.`);
  const body = (await res.json().catch(() => ({}))) as { username?: unknown; role?: unknown; mustChangePassword?: unknown };
  return {
    username: typeof body.username === "string" ? body.username : "",
    role: body.role === "admin" ? "admin" : "user",
    mustChangePassword: body.mustChangePassword === true,
  };
}

export type SessionResult =
  | { ok: true; session: { id: string; expiresAt: string } }
  | { ok: false; status: number; error: string; retryAfter?: string };

async function sessionResult(res: Response): Promise<SessionResult> {
  const body = (await res.json().catch(() => ({}))) as { session?: { id: string; expiresAt: string }; error?: string };
  if (res.ok && body.session) return { ok: true, session: body.session };
  return {
    ok: false,
    status: res.ok ? 502 : res.status,
    error: body.error ?? `The API server answered ${res.status}.`,
    retryAfter: res.headers.get("retry-after") ?? undefined,
  };
}

async function postCredentials(path: string, username: unknown, password: unknown): Promise<SessionResult> {
  const answer = await callAuthApi("POST", path, { body: { username, password } });
  return answer instanceof Response ? sessionResult(answer) : answer;
}

/** Creates the first User, an Admin (the Setup Wizard's first step), and opens a Web Session. */
export function createFirstUser(username: unknown, password: unknown): Promise<SessionResult> {
  return postCredentials("", username, password);
}

/** Signs in with a username and password, opening a Web Session. */
export function signIn(username: unknown, password: unknown): Promise<SessionResult> {
  return postCredentials("/sessions", username, password);
}

/** Signs up as Sign-up mode allows (ADR-0021): with Invite (#70), using an Admin's invite link, or
 * with Open (#71), with none. Makes a User with the username and password they chose, and opens a
 * Web Session. `forwardedFor` is the browser request's X-Forwarded-For, relayed as the /api proxy
 * relays it: Open sign-up's limit per client address reads it, but only under TRUST_PROXY. */
export async function signUp({
  username,
  password,
  invite,
  forwardedFor,
}: {
  username: unknown;
  password: unknown;
  invite: unknown;
  forwardedFor?: string | null;
}): Promise<SessionResult> {
  const answer = await callAuthApi("POST", "/sign-up", { body: { username, password, invite }, forwardedFor });
  return answer instanceof Response ? sessionResult(answer) : answer;
}

/** Signs in with a passkey's answer to a sign-in challenge (#18), opening a Web Session. */
export async function signInWithPasskey(response: unknown): Promise<SessionResult> {
  const answer = await callAuthApi("POST", "/sessions/passkey", { body: { response } });
  return answer instanceof Response ? sessionResult(answer) : answer;
}

/**
 * Calls one of the auth API's paths that answer with no session to set (the passkey
 * paths of #18, the Settings paths of #19) and relays its answer as is: the WebAuthn options,
 * the status, the list, or the refusal with its Retry-After. `sessionId` goes along as
 * X-Session-Id for the paths that need a signed-in owner.
 */
export async function relayAuthCall(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  { body, sessionId }: { body?: unknown; sessionId?: string } = {}
): Promise<NextResponse> {
  const answer = await callAuthApi(method, path, { body, sessionId });
  if (!(answer instanceof Response)) return NextResponse.json({ error: answer.error }, { status: answer.status });
  const headers: Record<string, string> = { "cache-control": "no-store" };
  const retryAfter = answer.headers.get("retry-after");
  if (retryAfter) headers["retry-after"] = retryAfter;
  if (answer.status === 204) return new NextResponse(null, { status: 204, headers });
  const json = await answer.json().catch(() => ({ error: `The API server answered ${answer.status}.` }));
  return NextResponse.json(json, { status: answer.status, headers });
}

/** The auth API's path for one passkey (#19); its id escaped, so it stays one segment. */
export function passkeyPath(id: string): string {
  return `/passkeys/${encodeURIComponent(id)}`;
}

async function callAuthApi(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  { body, sessionId, forwardedFor }: { body?: unknown; sessionId?: string; forwardedFor?: string | null }
): Promise<Response | { ok: false; status: number; error: string }> {
  const extra: Record<string, string> = {};
  if (body !== undefined) extra["content-type"] = "application/json";
  if (sessionId) extra[SESSION_HEADER] = sessionId;
  if (forwardedFor) extra["x-forwarded-for"] = forwardedFor;
  try {
    return await fetch(authApiUrl(path), {
      method,
      headers: headers(extra),
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
    });
  } catch {
    return { ok: false, status: 503, error: "The API server isn't reachable." };
  }
}

/** Ends the Web Session, so its id no longer works anywhere. */
export async function endSession(sessionId: string): Promise<void> {
  await fetch(authApiUrl("/sessions/current"), {
    method: "DELETE",
    headers: headers({ [SESSION_HEADER]: sessionId }),
    cache: "no-store",
  });
}

/** The session cookie's attributes: HttpOnly and SameSite=Lax always, and Secure when the
 * browser reached the web app over HTTPS (directly, or through a proxy that says so). */
export function sessionCookie(
  session: { id: string; expiresAt: string },
  request: { url: string; headers: Headers },
  now = Date.now()
) {
  return {
    name: SESSION_COOKIE,
    value: session.id,
    httpOnly: true,
    sameSite: "lax" as const,
    secure: isHttps(request),
    path: "/",
    maxAge: Math.max(0, Math.floor((Date.parse(session.expiresAt) - now) / 1000)),
  };
}

function isHttps(request: { url: string; headers: Headers }): boolean {
  return new URL(request.url).protocol === "https:" || request.headers.get("x-forwarded-proto") === "https";
}

/** The /auth routes' answer to a sign-in or account creation: the session cookie on success
 * (its id never appears in the body), else the API server's status and message. */
export function respondWithSession(result: SessionResult, request: NextRequest, successStatus: number): NextResponse {
  if (!result.ok) {
    const res = NextResponse.json({ error: result.error }, { status: result.status });
    if (result.retryAfter) res.headers.set("retry-after", result.retryAfter);
    return res;
  }
  const res = NextResponse.json({ signedIn: true }, { status: successStatus });
  res.cookies.set(sessionCookie(result.session, request));
  return res;
}

/**
 * A 403 for a POST to an /auth route that a page on another site (or a sibling subdomain) sent,
 * else null. SameSite=Lax keeps the cookie off such a request, but without this another site
 * could still sign the owner out, or create the first User on a fresh install, or sign the
 * browser in to an account of its own choosing. Browsers send Sec-Fetch-Site on every request;
 * a client without it (curl, a script) is let through, as it could send anything anyway.
 */
export function refuseCrossSite(request: NextRequest): NextResponse | null {
  const site = request.headers.get("sec-fetch-site");
  if (site === null || site === "same-origin" || site === "none") return null;
  return NextResponse.json({ error: "Refused a request from another site." }, { status: 403 });
}

/** A 415 unless the body is declared JSON: an HTML form can't send that to another origin
 * without a CORS preflight, which the web app never grants. Else null. */
export function refuseNonJson(request: NextRequest, what = "the username and password"): NextResponse | null {
  const type = request.headers.get("content-type") ?? "";
  if (type.split(";")[0].trim().toLowerCase() === "application/json") return null;
  return NextResponse.json({ error: `Send ${what} as JSON.` }, { status: 415 });
}

/** The JSON body's `response`: a passkey's answer from @simplewebauthn/browser (#18). */
export async function passkeyResponseFrom(request: NextRequest): Promise<unknown> {
  const body = (await request.json().catch(() => null)) as { response?: unknown } | null;
  return body?.response ?? null;
}

/** The JSON body's username and password, or nulls when the body isn't JSON. */
export async function credentialsFrom(request: NextRequest): Promise<{ username: unknown; password: unknown }> {
  const body = (await request.json().catch(() => null)) as { username?: unknown; password?: unknown } | null;
  return { username: body?.username ?? null, password: body?.password ?? null };
}
