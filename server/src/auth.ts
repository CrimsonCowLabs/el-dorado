import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { NextFunction, Request, Response } from "express";
import { dataDir } from "./db.js";
import { API_TOKEN_PREFIX, type ApiTokenScope } from "./apiTokens.js";
import { FIRST_ADMIN_ID, type User } from "./users.js";

const keyFile = join(dataDir, ".api-key");

function resolveApiKey(): string {
  if (process.env.API_KEY) return process.env.API_KEY;
  if (existsSync(keyFile)) return readFileSync(keyFile, "utf8").trim();
  const generated = randomBytes(24).toString("hex");
  writeFileSync(keyFile, generated, { mode: 0o600 });
  return generated;
}

export const apiKey = resolveApiKey();

if (!process.env.API_KEY) {
  console.warn(
    `No API_KEY set — generated one and saved it to ${keyFile}. ` +
      "The bundled web app reads this file automatically for local use. " +
      "For any deployment reachable beyond localhost, set API_KEY explicitly " +
      "on both the api and web services and keep this file private."
  );
}

function hasApiKey(req: Request): boolean {
  const provided = req.header("x-api-key") ?? "";
  const expected = Buffer.from(apiKey);
  const actual = Buffer.from(provided);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function refuseWithoutApiKey(res: Response): void {
  res.status(401).json({ error: "missing or invalid X-Api-Key header" });
}

/**
 * The User a call to the API acts for (ADR-0021, #60): the Web Session's User when the web
 * proxy forwards one as X-Session-Id, else, for a call with `API_KEY` alone, the first Admin.
 */
export type CurrentUser = Pick<User, "id" | "role">;

/** Looks up a Web Session's User: the UserStore's checkSession, set by index.ts. `mustChangePassword`
 * says they signed in with a temporary password an Admin gave them (#67). */
export type SessionUserLookup = (sessionId: string) => (CurrentUser & { mustChangePassword?: boolean }) | null;

/** What a User who must still choose their own password (#67) is told, with 403, by every route. */
export const MUST_CHANGE_PASSWORD_ERROR = "Choose your own password first: you signed in with a temporary one.";

let lookupSessionUser: SessionUserLookup | null = null;

/** Sets how requireApiKey finds a Web Session's User. Without one, a call that names a Web
 * Session is refused, as its session can't be checked. */
export function setSessionUserLookup(lookup: SessionUserLookup | null): void {
  lookupSessionUser = lookup;
}

/** Looks up an API Token's User and scope (#68): the ApiTokenStore's check, set by index.ts. */
export type ApiTokenLookup = (token: string) => (CurrentUser & { scope: ApiTokenScope; mustChangePassword: boolean }) | null;

let lookupApiToken: ApiTokenLookup | null = null;

/** Sets how requireApiKey finds an API Token's User. Without one, every API Token is refused. */
export function setApiTokenLookup(lookup: ApiTokenLookup | null): void {
  lookupApiToken = lookup;
}

const currentUsers = new WeakMap<Request, CurrentUser>();
/** The requests that act for a User through a Web Session the web proxy forwarded. */
const webSessionRequests = new WeakSet<Request>();
/** The requests that act for a User through one of their API Tokens. */
const apiTokenRequests = new WeakSet<Request>();

/** Whether the request acts for its User through an API Token (#68). Only for a route behind requireApiKey. */
export function isApiTokenCall(req: Request): boolean {
  return apiTokenRequests.has(req);
}

/** The User the request acts for. Only for a route behind requireApiKey, which sets it. */
export function currentUser(req: Request): CurrentUser {
  const user = currentUsers.get(req);
  if (!user) throw new Error("currentUser() needs a route behind requireApiKey.");
  return user;
}

/**
 * For tests that mount a router without requireApiKey: every request acts for `user`, the first
 * Admin unless another is given, as a call with `API_KEY` alone would.
 */
export function actAs(user: CurrentUser = { id: FIRST_ADMIN_ID, role: "admin" }) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    currentUsers.set(req, user);
    next();
  };
}

const API_KEY_ALONE_WARNING =
  "A call to the API with API_KEY and no Web Session acted as the first Admin. This is deprecated " +
  "(ADR-0021): a later release refuses such calls on routes that hold a User's data, and scripts " +
  "will call those with a User's API Token instead.";
let warnedApiKeyAlone = false;

/** Logs the deprecation of `API_KEY` alone, once per process so a script can't flood the log. */
function warnApiKeyAlone(): void {
  if (warnedApiKeyAlone) return;
  warnedApiKeyAlone = true;
  console.warn(API_KEY_ALONE_WARNING);
}

/** For tests: lets the deprecation warning be logged again. */
export function resetApiKeyAloneWarning(): void {
  warnedApiKeyAlone = false;
}

/** The API Token a script sends as `Authorization: Bearer eldo_…`, or null when it sends none. A
 * Bearer header holding anything else (say, from a proxy in front) is left alone, so a call with
 * `API_KEY` beside it still works. */
function bearerToken(req: Request): string | null {
  const match = /^Bearer\s+(\S+)\s*$/i.exec(req.header("authorization") ?? "");
  return match && match[1].startsWith(API_TOKEN_PREFIX) ? match[1] : null;
}

/** What a read-only API Token may still do: read. */
const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export const READ_ONLY_TOKEN_ERROR = "This API Token is read-only: it can't change anything.";

/**
 * Guards every route that isn't public, and works out the User the call acts for (currentUser):
 *
 * - An API Token (#68), sent as `Authorization: Bearer <token>` and needing no `API_KEY`, acts as its
 *   User. An unknown, revoked or expired one, or a disabled User's, is refused with 401; a
 *   read-only one may only read (GET), and is refused anything else with 403.
 * - Otherwise the call needs the API key. The web proxy's X-Session-Id names a live Web Session,
 *   whose User it is (an ended or expired one is refused with 401), and with `API_KEY` alone it
 *   acts as the first Admin and logs a deprecation warning (ADR-0021).
 *
 * Either way a User who must still replace a temporary password (#67) is refused with 403.
 */
export function requireApiKey(req: Request, res: Response, next: NextFunction): void {
  const token = bearerToken(req);
  if (token !== null) {
    const user = lookupApiToken?.(token) ?? null;
    if (!user) {
      res.status(401).json({ error: "The API Token is unknown, revoked or expired." });
      return;
    }
    if (user.mustChangePassword) {
      res.status(403).json({ error: MUST_CHANGE_PASSWORD_ERROR, mustChangePassword: true });
      return;
    }
    if (user.scope === "read" && !READ_METHODS.has(req.method)) {
      res.status(403).json({ error: READ_ONLY_TOKEN_ERROR });
      return;
    }
    currentUsers.set(req, { id: user.id, role: user.role });
    apiTokenRequests.add(req);
    return next();
  }
  if (!hasApiKey(req)) return refuseWithoutApiKey(res);
  const sessionId = req.header("x-session-id");
  if (sessionId) {
    const user = lookupSessionUser?.(sessionId) ?? null;
    if (!user) {
      res.status(401).json({ error: "Not signed in." });
      return;
    }
    if (user.mustChangePassword) {
      res.status(403).json({ error: MUST_CHANGE_PASSWORD_ERROR, mustChangePassword: true });
      return;
    }
    currentUsers.set(req, { id: user.id, role: user.role });
    webSessionRequests.add(req);
  } else {
    warnApiKeyAlone();
    currentUsers.set(req, { id: FIRST_ADMIN_ID, role: "admin" });
  }
  next();
}

/**
 * Only the API key, acting for no User: for the auth API (routes/auth.ts),
 * which the web app calls before anyone is signed in and where X-Session-Id is the session
 * being checked, signed out or used, not who is asking.
 */
export function requireApiKeyOnly(req: Request, res: Response, next: NextFunction): void {
  if (!hasApiKey(req)) return refuseWithoutApiKey(res);
  next();
}

export const WEB_SESSION_ONLY_ERROR = "Manage your sign-in from Settings › Profile in the web app.";

/**
 * Guards what manages a User's own sign-in, such as their API Tokens (ADR-0021, #68): only the
 * User signed in to the web app, through the Web Session it forwards, may call it. An API Token,
 * even a full one, is refused with 403, as is `API_KEY` alone. Mounted after requireApiKey.
 */
export function requireWebSession(req: Request, res: Response, next: NextFunction): void {
  if (!webSessionRequests.has(req)) {
    res.status(403).json({ error: WEB_SESSION_ONLY_ERROR });
    return;
  }
  next();
}

/** Whether the request acts for an Admin. Only for a route behind requireApiKey. */
export function isAdmin(req: Request): boolean {
  return currentUser(req).role === "admin";
}

/** What a User who isn't an Admin is told, with 403, when they try to change the server. */
export const ADMIN_ONLY_ERROR = "Only an Admin can change the server's settings.";

/**
 * Guards a route that changes the server rather than a User's own data (ADR-0021, #64): only an
 * Admin may call it, and anyone else is refused with 403. Mounted after requireApiKey.
 */
export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  if (!isAdmin(req)) {
    res.status(403).json({ error: ADMIN_ONLY_ERROR });
    return;
  }
  next();
}
