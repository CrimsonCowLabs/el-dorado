// The auth API (#17, ADR-0016, ADR-0021): how a User signs in, and manages their password,
// passkeys and Web Sessions. Behind the X-Api-Key check like every other
// non-public route. Its caller is the web app's server side, which keeps the session id in an
// HttpOnly cookie and gates every page and proxied /api call on it; the web proxy never
// forwards a browser's call here.
//
//   GET    /api/auth                   -> { exists }
//   POST   /api/auth                   { username, password } -> 201 { session } | 409 | 400
//   POST   /api/auth/sessions          { username, password } -> 201 { session } | 401 | 403 | 429
//   GET    /api/auth/sessions/current  (X-Session-Id) -> { expiresAt, username, role, mustChangePassword } | 401
//   DELETE /api/auth/sessions/current  (X-Session-Id) -> 204
//
// Passkeys (#18), whose `options` are WebAuthn's, for @simplewebauthn/browser:
//   POST   /api/auth/sessions/passkey/options          -> options | 409 (no passkeys here)
//   POST   /api/auth/sessions/passkey   { response }   -> 201 { session } | 401 | 403
//   GET    /api/auth/passkeys                          -> { available, origin, reason?, registered }
//   POST   /api/auth/passkeys/options   (X-Session-Id) -> options | 401 | 409
//   POST   /api/auth/passkeys           (X-Session-Id) { response } -> 201 | 400 | 401
//
// Managing the sign-in from Settings (#19), all for a signed-in session (X-Session-Id):
//   GET    /api/auth/passkeys/registered  -> { passkeys: [{ id, name, addedAt, lastUsedAt }] }
//   PATCH  /api/auth/passkeys/:id  { name } -> 204 | 400 | 404
//   DELETE /api/auth/passkeys/:id          -> 204 | 404
//   POST   /api/auth/password/options      -> options (to confirm with a passkey) | 409
//   POST   /api/auth/password  { newPassword, currentPassword | passkey } -> 204 | 400 | 403 | 429
//   DELETE /api/auth/sessions/others       -> { ended }
// Each also answers 401 without a live session.
//
// `session` is { id, expiresAt }. Nothing here ever returns the password or its hash.
//
// A User an Admin disabled (#67) is refused a sign-in with 403, once the password or passkey is
// right. One an Admin gave a temporary password signs in with it, and is then refused everywhere
// else (requireApiKey) until they choose their own with POST /password, giving the temporary one
// as the current password.
//
// A sign-in opens a session of the User it signed in as (ADR-0021, #60), and the Settings paths
// manage the session's own User's passkeys, password and sessions. POST / makes the first User,
// an Admin, and only while there is none. It was the Owner Account API, at /api/owner-account,
// until #66. The web proxy forwards the session to
// every other route as X-Session-Id, where requireApiKey (../auth.ts) resolves it to its User.
import { Router, type Express, type RequestHandler, type Response } from "express";
import { requireApiKeyOnly } from "../auth.js";
import {
  FirstUserExistsError,
  credentialsProblem,
  passwordProblem,
  type UserStore,
  type SessionCheck,
} from "../userStore.js";
import { PasskeysUnavailableError, passkeyNameProblem, type Passkeys } from "../passkeys.js";
import type { SignInThrottle } from "../signInThrottle.js";

/** One message for a wrong username and a wrong password, so neither is confirmed. */
const WRONG_CREDENTIALS = "Wrong username or password.";
/** Told only to someone who proved they are the User, with their password or a passkey. */
const DISABLED = "This account has been disabled. Ask an Admin to enable it.";

export interface AuthDeps {
  store: UserStore;
  throttle: SignInThrottle;
  passkeys: Passkeys;
}

function authRouter({ store, throttle, passkeys }: AuthDeps) {
  const router = Router();

  router.get("/", (_req, res) => {
    res.json({ exists: store.exists() });
  });

  router.post("/", async (req, res, next) => {
    try {
      const { username, password } = req.body ?? {};
      const problem = credentialsProblem(username, password);
      if (problem) return res.status(400).json({ error: problem });
      const user = await store.create(username, password);
      res.status(201).json({ session: store.createSession(user.id) });
    } catch (err) {
      if (err instanceof FirstUserExistsError) return res.status(409).json({ error: err.message });
      next(err);
    }
  });

  /** Answers 429 and returns true while password guesses are limited; otherwise counts this
   * attempt as a failure, which the caller clears with recordSuccess once the password is right.
   * Checked before the password, so a guess made while limited is never tested; counted before
   * the (slow, async) check, so guesses sent at the same time can't all pass the limit before
   * any of them is counted. */
  function passwordGuessLimited(res: Response): boolean {
    const retryAfterMs = throttle.retryAfterMs();
    if (retryAfterMs > 0) {
      res.setHeader("Retry-After", String(Math.ceil(retryAfterMs / 1000)));
      res.status(429).json({ error: "Too many failed sign-ins. Try again in a few minutes." });
      return true;
    }
    throttle.recordFailure();
    return false;
  }

  router.post("/sessions", async (req, res, next) => {
    try {
      if (passwordGuessLimited(res)) return;
      const { username, password } = req.body ?? {};
      const user = typeof username === "string" && typeof password === "string" ? await store.verify(username, password) : null;
      if (!user) return res.status(401).json({ error: WRONG_CREDENTIALS });
      throttle.recordSuccess();
      if (store.isDisabled(user.id)) return res.status(403).json({ error: DISABLED });
      res.status(201).json({ session: store.createSession(user.id) });
    } catch (err) {
      next(err);
    }
  });

  // Passkeys (#18). A passkey sign-in opens the same Web Session as a password and isn't
  // counted by the password limit: a forged or replayed answer fails its signature or
  // challenge check, which no amount of guessing gets past.
  router.post("/sessions/passkey/options", async (_req, res, next) => {
    try {
      res.json(await passkeys.signInOptions());
    } catch (err) {
      if (err instanceof PasskeysUnavailableError) return res.status(409).json({ error: err.message });
      next(err);
    }
  });

  router.post("/sessions/passkey", async (req, res, next) => {
    try {
      const userId = await passkeys.verifySignIn(req.body?.response);
      if (userId === null) {
        return res.status(401).json({ error: "That passkey wasn't accepted. Try again, or use your password." });
      }
      if (store.isDisabled(userId)) return res.status(403).json({ error: DISABLED });
      res.status(201).json({ session: store.createSession(userId) });
    } catch (err) {
      next(err);
    }
  });

  router.get("/passkeys", (_req, res) => {
    res.json(passkeys.status());
  });

  /** Registering a passkey needs a signed-in Web Session (X-Session-Id), whose User it is for. */
  const requireSession: RequestHandler = (req, res, next) => {
    const session = store.checkSession(req.header("x-session-id") ?? "");
    if (!session) return res.status(401).json({ error: "Not signed in." });
    res.locals.session = session;
    next();
  };
  /** The User of the session requireSession checked. */
  const sessionUser = (res: Response) => (res.locals.session as SessionCheck).user;

  router.post("/passkeys/options", requireSession, async (_req, res, next) => {
    try {
      res.json(await passkeys.registrationOptions(sessionUser(res)));
    } catch (err) {
      if (err instanceof PasskeysUnavailableError) return res.status(409).json({ error: err.message });
      next(err);
    }
  });

  router.post("/passkeys", requireSession, async (req, res, next) => {
    try {
      if (!(await passkeys.register(sessionUser(res).id, req.body?.response))) {
        return res.status(400).json({ error: "That passkey couldn't be registered. Try again." });
      }
      res.status(201).json({ registered: true });
    } catch (err) {
      next(err);
    }
  });

  // Managing the sign-in from Settings (#19). Removing a passkey needs only the session: the
  // password always stays, so even the last passkey can go without locking the User out.
  router.get("/passkeys/registered", requireSession, (_req, res) => {
    res.json({ passkeys: passkeys.list(sessionUser(res).id) });
  });

  router.patch("/passkeys/:id", requireSession, (req, res) => {
    const name = req.body?.name;
    const problem = passkeyNameProblem(name);
    if (problem) return res.status(400).json({ error: problem });
    if (!passkeys.rename(sessionUser(res).id, req.params.id, name)) return res.status(404).json({ error: "There is no such passkey." });
    res.status(204).end();
  });

  router.delete("/passkeys/:id", requireSession, (req, res) => {
    if (!passkeys.remove(sessionUser(res).id, req.params.id)) return res.status(404).json({ error: "There is no such passkey." });
    res.status(204).end();
  });

  router.post("/password/options", requireSession, async (_req, res, next) => {
    try {
      res.json(await passkeys.confirmationOptions());
    } catch (err) {
      if (err instanceof PasskeysUnavailableError) return res.status(409).json({ error: err.message });
      next(err);
    }
  });

  // Changing the password needs proof made in this request, not only the session: the current
  // password (counted by the same limit as a password sign-in, so a stolen session can't be
  // used to guess it) or a passkey's answer to a fresh confirmation challenge. Every other
  // session ends; this one stays signed in.
  router.post("/password", requireSession, async (req, res, next) => {
    try {
      const { newPassword, currentPassword, passkey } = req.body ?? {};
      const user = sessionUser(res);
      const problem = passwordProblem(newPassword);
      if (problem) return res.status(400).json({ error: problem });
      if (passkey !== undefined) {
        if (!(await passkeys.verifyConfirmation(user.id, passkey))) {
          return res.status(403).json({ error: "That passkey wasn't accepted. Try again, or use your current password." });
        }
      } else if (typeof currentPassword === "string") {
        if (passwordGuessLimited(res)) return;
        if ((await store.verify(user.username, currentPassword))?.id !== user.id) {
          return res.status(403).json({ error: "That isn't your current password." });
        }
        throttle.recordSuccess();
      } else {
        return res.status(403).json({ error: "Enter your current password, or confirm with a passkey." });
      }
      await store.changePassword(user.id, newPassword, req.header("x-session-id") ?? "");
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  });

  router.delete("/sessions/others", requireSession, (req, res) => {
    res.json({ ended: store.endOtherSessions(req.header("x-session-id") ?? "") });
  });

  router.get("/sessions/current", (req, res) => {
    const session = store.checkSession(req.header("x-session-id") ?? "");
    if (!session) return res.status(401).json({ error: "Not signed in." });
    // The username is for the TopBar's user menu (#52), the role for what an Admin alone sees, and
    // mustChangePassword for the page gate, which sends such a User to choose their password (#67).
    res.json({
      expiresAt: session.expiresAt,
      username: session.user.username,
      role: session.user.role,
      mustChangePassword: session.mustChangePassword,
    });
  });

  router.delete("/sessions/current", (req, res) => {
    const id = req.header("x-session-id");
    if (id) store.endSession(id);
    res.status(204).end();
  });

  return router;
}

/** Mounts the auth API at /api/auth behind the X-Api-Key check, acting for no
 * User: here X-Session-Id is the session being checked or used. */
export function mountAuthRoutes(app: Express, deps: AuthDeps): void {
  app.use("/api/auth", requireApiKeyOnly, authRouter(deps));
}
