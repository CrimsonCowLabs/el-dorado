// The Owner Account HTTP API (#17, ADR-0016), behind the X-Api-Key check like every other
// non-public route. Its caller is the web app's server side, which keeps the session id in an
// HttpOnly cookie and gates every page and proxied /api call on it; the web proxy never
// forwards a browser's call here.
//
//   GET    /api/owner-account                   -> { exists }
//   POST   /api/owner-account                   { username, password } -> 201 { session } | 409 | 400
//   POST   /api/owner-account/sessions          { username, password } -> 201 { session } | 401 | 429
//   GET    /api/owner-account/sessions/current  (X-Session-Id) -> { expiresAt } | 401
//   DELETE /api/owner-account/sessions/current  (X-Session-Id) -> 204
//
// Passkeys (#18), whose `options` are WebAuthn's, for @simplewebauthn/browser:
//   POST   /api/owner-account/sessions/passkey/options          -> options | 409 (no passkeys here)
//   POST   /api/owner-account/sessions/passkey   { response }   -> 201 { session } | 401
//   GET    /api/owner-account/passkeys                          -> { available, origin, reason?, registered }
//   POST   /api/owner-account/passkeys/options   (X-Session-Id) -> options | 401 | 409
//   POST   /api/owner-account/passkeys           (X-Session-Id) { response } -> 201 | 400 | 401
//
// `session` is { id, expiresAt }. Nothing here ever returns the password or its hash.
import { Router, type Express, type RequestHandler } from "express";
import { requireApiKey } from "../auth.js";
import { OwnerAccountExistsError, credentialsProblem, type OwnerAccountStore } from "../ownerAccount.js";
import { PasskeysUnavailableError, type Passkeys } from "../passkeys.js";
import type { SignInThrottle } from "../signInThrottle.js";

/** One message for a wrong username and a wrong password, so neither is confirmed. */
const WRONG_CREDENTIALS = "Wrong username or password.";

export interface OwnerAccountDeps {
  store: OwnerAccountStore;
  throttle: SignInThrottle;
  passkeys: Passkeys;
}

function ownerAccountRouter({ store, throttle, passkeys }: OwnerAccountDeps) {
  const router = Router();

  router.get("/", (_req, res) => {
    res.json({ exists: store.exists() });
  });

  router.post("/", async (req, res, next) => {
    try {
      const { username, password } = req.body ?? {};
      const problem = credentialsProblem(username, password);
      if (problem) return res.status(400).json({ error: problem });
      await store.create(username, password);
      res.status(201).json({ session: store.createSession() });
    } catch (err) {
      if (err instanceof OwnerAccountExistsError) return res.status(409).json({ error: err.message });
      next(err);
    }
  });

  router.post("/sessions", async (req, res, next) => {
    try {
      // Checked before the password, so a guess made while limited is never tested.
      const retryAfterMs = throttle.retryAfterMs();
      if (retryAfterMs > 0) {
        res.setHeader("Retry-After", String(Math.ceil(retryAfterMs / 1000)));
        return res.status(429).json({ error: "Too many failed sign-ins. Try again in a few minutes." });
      }
      // Counted as a failure before the (slow, async) check, so guesses sent at the same time
      // can't all pass the limit above before any of them is counted; a success clears it.
      throttle.recordFailure();
      const { username, password } = req.body ?? {};
      if (typeof username !== "string" || typeof password !== "string" || !(await store.verify(username, password))) {
        return res.status(401).json({ error: WRONG_CREDENTIALS });
      }
      throttle.recordSuccess();
      res.status(201).json({ session: store.createSession() });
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
      if (!(await passkeys.verifySignIn(req.body?.response))) {
        return res.status(401).json({ error: "That passkey wasn't accepted. Try again, or use your password." });
      }
      res.status(201).json({ session: store.createSession() });
    } catch (err) {
      next(err);
    }
  });

  router.get("/passkeys", (_req, res) => {
    res.json(passkeys.status());
  });

  /** Registering a passkey needs a signed-in Web Session (X-Session-Id). */
  const requireSession: RequestHandler = (req, res, next) => {
    if (!store.checkSession(req.header("x-session-id") ?? "")) return res.status(401).json({ error: "Not signed in." });
    next();
  };

  router.post("/passkeys/options", requireSession, async (_req, res, next) => {
    try {
      res.json(await passkeys.registrationOptions(store.username() ?? ""));
    } catch (err) {
      if (err instanceof PasskeysUnavailableError) return res.status(409).json({ error: err.message });
      next(err);
    }
  });

  router.post("/passkeys", requireSession, async (req, res, next) => {
    try {
      if (!(await passkeys.register(req.body?.response))) {
        return res.status(400).json({ error: "That passkey couldn't be registered. Try again." });
      }
      res.status(201).json({ registered: true });
    } catch (err) {
      next(err);
    }
  });

  router.get("/sessions/current", (req, res) => {
    const session = store.checkSession(req.header("x-session-id") ?? "");
    if (!session) return res.status(401).json({ error: "Not signed in." });
    res.json(session);
  });

  router.delete("/sessions/current", (req, res) => {
    const id = req.header("x-session-id");
    if (id) store.endSession(id);
    res.status(204).end();
  });

  return router;
}

/** Mounts the Owner Account API at /api/owner-account behind the X-Api-Key check. */
export function mountOwnerAccountRoutes(app: Express, deps: OwnerAccountDeps): void {
  app.use("/api/owner-account", requireApiKey, ownerAccountRouter(deps));
}
