// The Workspace HTTP API (ADR-0017, #43): the current User's Workspace (each User has their own,
// ADR-0021, #63), behind the X-Api-Key check like every other non-public route (the web app's
// /api proxy adds the key only for a signed-in Web Session, and names its User).
//
//   GET /api/workspace                  -> { workspace: {...} | null, version, updatedAt, identity, user }
//   GET /api/workspace?known=<version>&identity=<identity>
//                                       -> 204, nothing, when that is still the stored version
//                                          of this User's Workspace in this terminal.db (#44: a
//                                          tab coming back into focus asks this way; #47: the
//                                          identity)
//   PUT /api/workspace  { workspace, identity?, user? }
//                                       -> the same body, after storing it; 409 when `identity`
//                                          names another terminal.db than this one's (#47), or
//                                          `user` another User than the current one (#63)
//
// `identity` is made with the User's first save and never changes after (#47), so a browser can
// tell a replaced or fresh terminal.db from the one whose version it remembers. `user` is the
// User's id: a browser that more than one User signs in to remembers whose Workspace its copy is,
// and never saves one User's as another's.
//
// A PUT replaces the User's Workspace and bumps its version; the latest save wins. One that isn't
// the basic shape answers 400 and one over WORKSPACE_MAX_BYTES 413, and neither changes what is
// stored.
import express, { Router, type ErrorRequestHandler, type Express } from "express";
import { currentUser, requireApiKey } from "../auth.js";
import { rateLimit } from "../rateLimit.js";
import { WORKSPACE_MAX_BYTES, workspaceProblem, type Workspace, type WorkspaceStore } from "../workspace.js";

function workspaceRouter(store: WorkspaceStore) {
  const router = Router();

  router.get("/", (req, res) => {
    const user = currentUser(req).id;
    const stored = store.get(user);
    // The same version in another terminal.db is another Workspace (#47), so it counts only with
    // this one's identity; before the first save there is none, and nothing is "unchanged".
    const { known, identity } = req.query;
    if (stored.identity !== null && identity === stored.identity && known === String(stored.version)) {
      return res.status(204).end();
    }
    res.json({ ...stored, user });
  });

  router.put("/", (req, res) => {
    const user = currentUser(req).id;
    const workspace: unknown = req.body?.workspace;
    const problem = workspaceProblem(workspace);
    if (problem) return res.status(400).json({ error: problem });
    // A save made from another User's copy, as when another User signed in to the same browser
    // while it waited, is refused: the browser then takes this User's own (#63).
    const namedUser: unknown = req.body.user;
    if (typeof namedUser === "number" && namedUser !== user) {
      return res.status(409).json({ error: "This save is of another User's Workspace." });
    }
    // A save names the identity of the database it was made from (#47). Another one's would
    // replace this Workspace with a layout built on that one, so it is refused; the browser then
    // takes this one. One naming none, or any save to an empty database, is taken.
    const named: unknown = req.body.identity;
    const { identity } = store.get(user);
    if (typeof named === "string" && identity !== null && named !== identity) {
      return res.status(409).json({ error: "This save is of another database's Workspace." });
    }
    res.json({ ...store.put(user, workspace as Workspace), user });
  });

  return router;
}

/** A body that is too large or isn't JSON, as JSON rather than Express's HTML error page. */
const bodyProblem: ErrorRequestHandler = (err, _req, res, next) => {
  if (err?.type === "entity.too.large") {
    return res.status(413).json({ error: `A Workspace is at most ${WORKSPACE_MAX_BYTES / 1024} KB.` });
  }
  if (err?.type === "entity.parse.failed") return res.status(400).json({ error: "The body isn't JSON." });
  next(err);
};

/** Mounts the Workspace API at /api/workspace behind the X-Api-Key check. It parses its own
 * body, up to WORKSPACE_MAX_BYTES, so it must be mounted ahead of the API's blanket
 * express.json(), whose 100 KB default would otherwise refuse a large Workspace first. That also
 * puts it ahead of the API's per-IP /api limit, so it has one of its own, the same size; the web
 * app saves at most about once a second. */
export function mountWorkspaceRoutes(app: Express, store: WorkspaceStore): void {
  app.use(
    "/api/workspace",
    requireApiKey,
    rateLimit({ windowMs: 60_000, max: 240 }),
    express.json({ limit: WORKSPACE_MAX_BYTES }),
    workspaceRouter(store),
    bodyProblem
  );
}
