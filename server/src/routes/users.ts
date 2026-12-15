// Settings › Users (ADR-0021, #67): an Admin manages the server's Users. With Sign-up mode Closed,
// this is the only way a second User gets an account; with Invite (#70) an Admin's invite links,
// made at /api/users/invites (invites.ts), let people sign up too (signUp.ts), and with Open (#71)
// anyone can, up to the maximum number of Users this route reports.
//
//   GET    /api/users                  -> { users: [UserAccount], signUpMode, maxUsers: { value, editable } }
//   POST   /api/users  { username, password, role? }   -> 201 { user } | 400 | 409
//   PATCH  /api/users/:id  { role } | { disabled }      -> { user } | 400 | 404 | 409
//   POST   /api/users/:id/password  { password }       -> 204 | 400 | 404
//   DELETE /api/users/:id?confirm=<username>           -> 204 | 400 | 404 | 409
//
// Every path is the Admins' alone (requireAdmin): anyone else is refused with 403. A User is added
// with a temporary password, which they must change at their first sign-in, and a reset gives
// them another and ends their Web Sessions; their passkeys are left alone. Disabling a User ends
// their Web Sessions and stops them signing in. Deleting one deletes all their data, and must name
// them in `confirm`. The last Admin, and the first (see lastAdminProblem), can't be demoted,
// disabled or deleted (409), and an Admin can't disable or delete themselves, so they can't
// lock themselves out mid-request; they may step down while another Admin remains. An Admin's API
// Token can't reset that Admin's own password (#68).
import { Router, type Express } from "express";
import { currentUser, isApiTokenCall, requireAdmin, requireApiKey, WEB_SESSION_ONLY_ERROR } from "../auth.js";
import { maxUsers, resolveSetting, signUpMode } from "../config.js";
import {
  AdminRequiredError,
  NoSuchUserError,
  UsernameTakenError,
  credentialsProblem,
  passwordProblem,
  type UserStore,
} from "../userStore.js";
import type { User, UserRole } from "../users.js";

export interface UsersDeps {
  store: UserStore;
  /** Gives a new User what every User starts with, in the transaction that adds them. */
  startUsersData: (user: User) => void;
  /** Deletes a User's data, in the transaction that deletes them. */
  deleteUsersRows: (userId: number) => void;
  /** Once a User is deleted: what can't be in the transaction (their files, the Plugins). */
  afterUserDeleted: (userId: number) => void;
}

const ROLES: readonly UserRole[] = ["admin", "user"];
const isRole = (value: unknown): value is UserRole => typeof value === "string" && (ROLES as readonly string[]).includes(value);

function usersRouter({ store, startUsersData, deleteUsersRows, afterUserDeleted }: UsersDeps) {
  const router = Router();
  const account = (id: number) => store.list().find((u) => u.id === id);
  /** The `:id` as a User's id, or null when it names no User. */
  const userIdParam = (raw: string): number | null => {
    const id = /^[1-9]\d*$/.test(raw) ? Number(raw) : NaN;
    return Number.isSafeInteger(id) && store.user(id) ? id : null;
  };
  const NOT_FOUND = { error: "There is no such User." };

  router.get("/", (_req, res) => {
    // The maximum number of Users is editable here unless an env var sets it (#71).
    res.json({
      users: store.list(),
      signUpMode: signUpMode(),
      maxUsers: { value: maxUsers(), editable: resolveSetting("MAX_USERS").source !== "env" },
    });
  });

  router.post("/", async (req, res, next) => {
    try {
      const { username, password, role = "user" } = req.body ?? {};
      const problem = credentialsProblem(username, password);
      if (problem) return res.status(400).json({ error: problem });
      if (!isRole(role)) return res.status(400).json({ error: 'role must be "admin" or "user".' });
      const user = await store.add(username, password, role, startUsersData);
      res.status(201).json({ user: account(user.id) });
    } catch (err) {
      if (err instanceof UsernameTakenError) return res.status(409).json({ error: err.message });
      next(err);
    }
  });

  router.patch("/:id", (req, res, next) => {
    try {
      const id = userIdParam(req.params.id);
      if (id === null) return res.status(404).json(NOT_FOUND);
      const { role, disabled } = req.body ?? {};
      // One change a call, so a refused one never leaves the other half made.
      if ((role === undefined) === (disabled === undefined)) {
        return res.status(400).json({ error: "Send either a role or whether the User is disabled." });
      }
      if (role !== undefined && !isRole(role)) return res.status(400).json({ error: 'role must be "admin" or "user".' });
      if (disabled !== undefined && typeof disabled !== "boolean") return res.status(400).json({ error: "disabled must be true or false." });
      if (disabled === true && id === currentUser(req).id) {
        return res.status(409).json({ error: "You can't disable yourself. Ask another Admin." });
      }
      if (role !== undefined) store.setRole(id, role);
      if (disabled !== undefined) store.setDisabled(id, disabled);
      res.json({ user: account(id) });
    } catch (err) {
      if (err instanceof AdminRequiredError) return res.status(409).json({ error: err.message });
      if (err instanceof NoSuchUserError) return res.status(404).json(NOT_FOUND);
      next(err);
    }
  });

  router.post("/:id/password", async (req, res, next) => {
    try {
      const id = userIdParam(req.params.id);
      if (id === null) return res.status(404).json(NOT_FOUND);
      // An Admin's own password is their sign-in, which an API Token never manages (#68).
      if (id === currentUser(req).id && isApiTokenCall(req)) return res.status(403).json({ error: WEB_SESSION_ONLY_ERROR });
      const password = req.body?.password;
      const problem = passwordProblem(password);
      if (problem) return res.status(400).json({ error: problem });
      await store.setTemporaryPassword(id, password);
      res.status(204).end();
    } catch (err) {
      if (err instanceof NoSuchUserError) return res.status(404).json(NOT_FOUND);
      next(err);
    }
  });

  router.delete("/:id", (req, res, next) => {
    try {
      const id = userIdParam(req.params.id);
      if (id === null) return res.status(404).json(NOT_FOUND);
      const user = store.user(id)!;
      if (req.query.confirm !== user.username) {
        return res.status(400).json({ error: `To delete ${user.username} and all their data, confirm with their username.` });
      }
      if (id === currentUser(req).id) return res.status(409).json({ error: "You can't delete yourself. Ask another Admin." });
      store.remove(id, deleteUsersRows);
      afterUserDeleted(id);
      res.status(204).end();
    } catch (err) {
      if (err instanceof AdminRequiredError) return res.status(409).json({ error: err.message });
      if (err instanceof NoSuchUserError) return res.status(404).json(NOT_FOUND);
      next(err);
    }
  });

  return router;
}

/** Mounts Settings › Users' API at /api/users, for Admins only. */
export function mountUserRoutes(app: Express, deps: UsersDeps): void {
  app.use("/api/users", requireApiKey, requireAdmin, usersRouter(deps));
}
