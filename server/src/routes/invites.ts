// Settings › Users' invites (ADR-0021, #70): with Sign-up mode Invite, an Admin makes single-use
// invite links, valid for 7 days, and revokes them.
//
//   GET    /api/users/invites       -> { invites: [Invite] }
//   POST   /api/users/invites       -> 201 { invite: Invite, token } | 409 (Sign-up isn't Invite)
//   DELETE /api/users/invites/:id   -> 204 | 404
//
// `token` goes in the invite link (the web app's /sign-up?invite=<token>) and is returned only
// here, once. Every path is the Admins' alone (requireAdmin). Someone opening a link signs up at
// /api/auth/sign-up (signUp.ts).
import { Router, type Express } from "express";
import { currentUser, requireAdmin, requireApiKey } from "../auth.js";
import { signUpMode as currentSignUpMode, type SignUpMode } from "../config.js";
import type { InviteStore } from "../invites.js";

export interface InviteRoutesDeps {
  invites: InviteStore;
  /** Sign-up mode now; read on every call. */
  signUpMode?: () => SignUpMode;
}

function invitesRouter({ invites, signUpMode = currentSignUpMode }: InviteRoutesDeps) {
  const router = Router();

  router.get("/", (_req, res) => {
    res.json({ invites: invites.list() });
  });

  router.post("/", (req, res) => {
    if (signUpMode() !== "invite") {
      return res.status(409).json({ error: "Set Sign-up to Invite before making invite links: they work only then." });
    }
    res.status(201).json(invites.create(currentUser(req).id));
  });

  router.delete("/:id", (req, res) => {
    const id = /^[1-9]\d*$/.test(req.params.id) ? Number(req.params.id) : NaN;
    if (!Number.isSafeInteger(id) || !invites.revoke(id)) return res.status(404).json({ error: "There is no such invite." });
    res.status(204).end();
  });

  return router;
}

/** Mounts the invites API at /api/users/invites, for Admins only. Mount it ahead of /api/users. */
export function mountInviteRoutes(app: Express, deps: InviteRoutesDeps): void {
  app.use("/api/users/invites", requireApiKey, requireAdmin, invitesRouter(deps));
}
