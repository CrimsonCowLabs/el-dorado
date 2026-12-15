// Signing up (ADR-0021): how someone who isn't a User yet gets an account of their own, as Sign-up
// mode allows. With Invite (#70) they need an Admin's invite link; with Closed nobody signs up
// (an Admin adds every User, routes/users.ts). Open (#71) is to come, through the same paths.
//
//   GET  /api/auth/sign-up?invite=<token>        -> { signUpMode, invite?: "valid" | "used" | "expired" | "unknown" }
//   POST /api/auth/sign-up  { username, password, invite } -> 201 { session } | 400 | 403 | 409 | 410
//
// A sign-up makes a User who isn't an Admin, with the password they chose, starting with what
// every User starts with (their "Main" Portfolio), spends the invite in the same transaction, and
// opens a Web Session for them. Like the rest of the auth API, only the web app calls it, with the
// API key; the web app keeps the session in its cookie. An invite's token is 32 random bytes, so
// guessing one needs no limit here.
import { Router, type Express } from "express";
import { requireApiKeyOnly } from "../auth.js";
import { signUpMode as currentSignUpMode, type SignUpMode } from "../config.js";
import { InviteUnusableError, inviteRefusal, type InviteStore } from "../invites.js";
import { UsernameTakenError, credentialsProblem, type UserStore } from "../userStore.js";
import type { User } from "../users.js";

export interface SignUpDeps {
  store: UserStore;
  invites: InviteStore;
  /** Gives a new User what every User starts with, in the transaction that adds them. */
  startUsersData: (user: User) => void;
  /** Sign-up mode now; read on every call, so an Admin's change applies at once. */
  signUpMode?: () => SignUpMode;
}

/** Told to someone signing up while Sign-up mode doesn't let them. */
export const SIGN_UP_CLOSED = "Sign-up is closed on this server. Ask an Admin for an account.";

class SignUpClosedError extends Error {
  constructor() {
    super(SIGN_UP_CLOSED);
    this.name = "SignUpClosedError";
  }
}

function signUpRouter({ store, invites, startUsersData, signUpMode = currentSignUpMode }: SignUpDeps) {
  const router = Router();

  router.get("/", (req, res) => {
    const mode = signUpMode();
    const invite = typeof req.query.invite === "string" ? req.query.invite : undefined;
    // An invite counts only while Sign-up is Invite: switched to Closed, every link stops working
    // until it is Invite again (those not yet expired then work again).
    res.json(invite === undefined ? { signUpMode: mode } : { signUpMode: mode, invite: mode === "invite" ? invites.status(invite) : "unknown" });
  });

  router.post("/", async (req, res, next) => {
    try {
      const { username, password, invite } = req.body ?? {};
      if (signUpMode() !== "invite") return res.status(403).json({ error: SIGN_UP_CLOSED });
      const status = typeof invite === "string" ? invites.status(invite) : "unknown";
      if (status !== "valid") return res.status(410).json({ error: inviteRefusal(status) });
      const problem = credentialsProblem(username, password);
      if (problem) return res.status(400).json({ error: problem });
      const user = await store.signUp(username, password, (added) => {
        // Checked again in the transaction: an Admin may have closed Sign-up while the password was hashed.
        if (signUpMode() !== "invite") throw new SignUpClosedError();
        invites.use(invite, added.id);
        startUsersData(added);
      });
      res.status(201).json({ session: store.createSession(user.id) });
    } catch (err) {
      if (err instanceof SignUpClosedError) return res.status(403).json({ error: SIGN_UP_CLOSED });
      if (err instanceof UsernameTakenError) return res.status(409).json({ error: err.message });
      if (err instanceof InviteUnusableError) return res.status(410).json({ error: err.message });
      next(err);
    }
  });

  return router;
}

/** Mounts signing up at /api/auth/sign-up, behind the X-Api-Key check like the rest of the auth API. */
export function mountSignUpRoutes(app: Express, deps: SignUpDeps): void {
  app.use("/api/auth/sign-up", requireApiKeyOnly, signUpRouter(deps));
}
