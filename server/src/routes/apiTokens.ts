// A User's API Tokens (ADR-0021, #68), managed in Settings › Profile:
//
//   GET    /api/api-tokens                                  -> { tokens: [ApiToken] }
//   POST   /api/api-tokens  { name, scope, expiresInDays }  -> 201 { token: ApiToken, value } | 400
//   DELETE /api/api-tokens/:id                              -> 204 | 404
//
// `scope` is "read" or "full"; `expiresInDays` is null (never), 30, 90 or 365. `value` is the
// token itself, returned only here, once. Each User sees and revokes only their own tokens.
// Managing tokens is managing one's sign-in, so only the web app's signed-in User may do it
// (requireWebSession): a token, even a full one, can't make or revoke tokens.
import { Router, type Express } from "express";
import { currentUser, requireApiKey, requireWebSession } from "../auth.js";
import { newApiTokenProblem, type ApiTokenStore, type NewApiToken } from "../apiTokens.js";

function apiTokensRouter(store: ApiTokenStore) {
  const router = Router();
  const NOT_FOUND = { error: "You have no such API Token." };

  router.get("/", (req, res) => {
    res.json({ tokens: store.list(currentUser(req).id) });
  });

  router.post("/", (req, res) => {
    const body = req.body ?? {};
    const input = { name: body.name, scope: body.scope, expiresInDays: body.expiresInDays === undefined ? null : body.expiresInDays };
    const problem = newApiTokenProblem(input);
    if (problem) return res.status(400).json({ error: problem });
    res.status(201).json(store.create(currentUser(req).id, input as NewApiToken));
  });

  router.delete("/:id", (req, res) => {
    const id = /^[1-9]\d*$/.test(req.params.id) ? Number(req.params.id) : NaN;
    if (!Number.isSafeInteger(id) || !store.revoke(currentUser(req).id, id)) return res.status(404).json(NOT_FOUND);
    res.status(204).end();
  });

  return router;
}

/** Mounts Settings › Profile's API Tokens API at /api/api-tokens, for the signed-in User only. */
export function mountApiTokenRoutes(app: Express, store: ApiTokenStore): void {
  app.use("/api/api-tokens", requireApiKey, requireWebSession, apiTokensRouter(store));
}
