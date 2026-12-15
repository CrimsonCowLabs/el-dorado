// Signing up (ADR-0021): how someone who isn't a User yet gets an account of their own, as Sign-up
// mode allows. With Invite (#70) they need an Admin's invite link; with Open (#71) anyone who
// reaches the sign-in page can; with Closed nobody signs up (an Admin adds every User, routes/users.ts).
//
//   GET  /api/auth/sign-up?invite=<token>   -> { signUpMode, invite?: "valid" | "used" | "expired" | "unknown", full?: boolean }
//   POST /api/auth/sign-up  { username, password, invite? } -> 201 { session } | 400 | 403 | 409 | 410 | 429
//
// A sign-up makes a User who isn't an Admin, with the password they chose, starting with what
// every User starts with (their "Main" Portfolio), spends the invite in the same transaction, and
// opens a Web Session for them. Like the rest of the auth API, only the web app calls it, with the
// API key; the web app keeps the session in its cookie. An invite's token is 32 random bytes, so
// guessing one needs no limit here. Open sign-up has two limits (ADR-0021): an Admin's maximum
// number of Users (`full` says it is reached), and 5 attempts an hour per client address. The
// address is the client's only under TRUST_PROXY (index.ts); otherwise it is the web app's, so
// everyone shares one limit. An attempt counts once its username and password are acceptable,
// before the password is hashed, so a taken username counts too and the limit bounds the hashing.
import { Router, type Express } from "express";
import { requireApiKeyOnly } from "../auth.js";
import { maxUsers as currentMaxUsers, signUpMode as currentSignUpMode, type SignUpMode } from "../config.js";
import { InviteUnusableError, inviteRefusal, type InviteStore } from "../invites.js";
import { windowLimit, type WindowLimit } from "../rateLimit.js";
import { UsernameTakenError, credentialsProblem, type UserStore } from "../userStore.js";
import type { User } from "../users.js";

export interface SignUpDeps {
  store: UserStore;
  invites: InviteStore;
  /** Gives a new User what every User starts with, in the transaction that adds them. */
  startUsersData: (user: User) => void;
  /** Sign-up mode now; read on every call, so an Admin's change applies at once. */
  signUpMode?: () => SignUpMode;
  /** The most Users Open sign-up makes room for, or null for no maximum; read on every call. */
  maxUsers?: () => number | null;
  /** Open sign-up's limit per client address; 5 an hour unless a test gives its own. */
  openLimit?: WindowLimit;
}

/** Open sign-up's limit per client address (ADR-0021). */
export const OPEN_SIGN_UPS_PER_HOUR = 5;

/** Told to someone signing up while Sign-up mode doesn't let them. */
export const SIGN_UP_CLOSED = "Sign-up is closed on this server. Ask an Admin for an account.";

/** Told to someone signing up while the server has its maximum number of Users. */
export const SIGN_UP_FULL = "This server has as many Users as its Admins allow, so no more can sign up. Ask an Admin for an account.";

/** Told to someone signing up after their address's attempts this hour. */
export const SIGN_UP_TOO_OFTEN = "Too many accounts were tried from here recently. Try again later.";

/** Told to someone whose sign-up an Admin's change of Sign-up mode overtook. */
export const SIGN_UP_CHANGED = "Sign-up changed on this server while your account was being made. Reload and try again.";

/** Sign-up mode changed while a password was hashed: to Closed, or between Invite and Open. */
class SignUpChangedError extends Error {
  constructor(readonly closed: boolean) {
    super(closed ? SIGN_UP_CLOSED : SIGN_UP_CHANGED);
    this.name = "SignUpChangedError";
  }
}

class SignUpFullError extends Error {
  constructor() {
    super(SIGN_UP_FULL);
    this.name = "SignUpFullError";
  }
}

function signUpRouter({
  store,
  invites,
  startUsersData,
  signUpMode = currentSignUpMode,
  maxUsers = currentMaxUsers,
  openLimit = windowLimit({ windowMs: 60 * 60 * 1000, max: OPEN_SIGN_UPS_PER_HOUR }),
}: SignUpDeps) {
  const router = Router();
  /** Whether the maximum number of Users is reached, or, `counting` a User just added in this
   * transaction, whether that User went beyond it. */
  const full = ({ counting }: { counting: boolean } = { counting: false }) => {
    const max = maxUsers();
    return max !== null && store.count() > max - (counting ? 0 : 1);
  };

  router.get("/", (req, res) => {
    const mode = signUpMode();
    const invite = typeof req.query.invite === "string" ? req.query.invite : undefined;
    // An invite counts only while Sign-up is Invite: switched to Closed or Open, every link stops
    // working until it is Invite again (those not yet expired then work again).
    res.json({
      signUpMode: mode,
      ...(invite === undefined ? {} : { invite: mode === "invite" ? invites.status(invite) : "unknown" }),
      ...(mode === "open" ? { full: full() } : {}),
    });
  });

  router.post("/", async (req, res, next) => {
    try {
      const { username, password, invite } = req.body ?? {};
      const mode = signUpMode();
      if (mode === "closed") return res.status(403).json({ error: SIGN_UP_CLOSED });
      if (mode === "invite") {
        const status = typeof invite === "string" ? invites.status(invite) : "unknown";
        if (status !== "valid") return res.status(410).json({ error: inviteRefusal(status) });
      }
      const problem = credentialsProblem(username, password);
      if (problem) return res.status(400).json({ error: problem });
      if (mode === "open") {
        if (full()) return res.status(403).json({ error: SIGN_UP_FULL });
        const retryAfter = openLimit.take(req.ip ?? "unknown");
        if (retryAfter !== null) {
          res.setHeader("Retry-After", String(retryAfter));
          return res.status(429).json({ error: SIGN_UP_TOO_OFTEN });
        }
      }
      const user = await store.signUp(username, password, (added) => {
        // Checked again in the transaction: an Admin may have changed Sign-up while the password
        // was hashed, and another sign-up may have taken the last place.
        const modeNow = signUpMode();
        if (modeNow !== mode) throw new SignUpChangedError(modeNow === "closed");
        if (mode === "invite") invites.use(invite, added.id);
        else if (full({ counting: true })) throw new SignUpFullError();
        startUsersData(added);
      });
      res.status(201).json({ session: store.createSession(user.id) });
    } catch (err) {
      if (err instanceof SignUpChangedError) return res.status(err.closed ? 403 : 409).json({ error: err.message });
      if (err instanceof SignUpFullError) return res.status(403).json({ error: SIGN_UP_FULL });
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
