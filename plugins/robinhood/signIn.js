// @ts-check
// Signing in to Robinhood through the Plugin's own routes (#124, ADR-0026):
//
//   POST /sign-in   { origin } -> { url }   starts a sign-in: the page to open at Robinhood
//   GET  /callback  ?code&state             finishes it, and goes back to the Robinhood row
//   POST /sign-out                -> {}     forgets the User's sign-in
//
// All are behind the core's own sign-in, at /api/plugins/robinhood, and run for the User who made
// the request. Robinhood sends the browser back to http://localhost:<port>/callback, the one
// address its authorize page is confirmed to take (docs/research/robinhood-mcp.md); the web app
// hands that to GET /callback here by the Plugin id `state` starts with (Plugin API 2.8.0).
//
// A sign-in belongs to the User who started it: its `state` is random, works once, for that User
// alone, and for ten minutes. So nobody can finish another's, or have another finish theirs and
// end up with the wrong Robinhood account. The PKCE verifier never leaves this process.
import { randomBytes } from "node:crypto";
import express from "express";
import { reasonOf } from "./connectionCheck.js";
import { RobinhoodError } from "./http.js";
import { authorizeUrl, errorCode, exchangeCode, pkce, register } from "./oauth.js";

/** How long a started sign-in can be finished. */
export const SIGN_IN_TTL_MS = 10 * 60_000;
/** The only origins Robinhood is known to come back to: localhost, with its port. */
const LOCALHOST = /^http:\/\/localhost:\d{1,5}$/;
/** Where the Robinhood row is. */
const ROW = "/settings/brokers/robinhood";

/** @param {string} text */
const escapeHtml = (text) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * A small page: the web app passes on no redirect, so a finished sign-in goes back to the row with
 * a refresh, and a failed one says why and links it.
 * @param {string} text @param {{ goBack?: boolean }} [options]
 */
function page(text, { goBack = false } = {}) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Robinhood sign-in</title>${
    goBack ? `<meta http-equiv="refresh" content="0;url=${ROW}">` : ""
  }</head><body><p>${escapeHtml(text)}</p><p><a href="${ROW}">Back to El Dorado</a></p></body></html>`;
}

/**
 * @param {{
 *   fetch: import("./http.js").Fetch;
 *   oauthServer: () => Promise<import("./oauth.js").OAuthServer>;
 *   client: import("./client.js").RobinhoodClient;
 *   pluginId: string;
 *   actingUserId: () => number | undefined;
 *   onSignedIn: (userId: number) => Promise<void>;
 *   onSignedOut: (userId: number) => void;
 * }} options `onSignedIn` is awaited before the browser goes back, so the row's lamp is already right.
 */
export function createSignIn({ fetch, oauthServer, client, pluginId, actingUserId, onSignedIn, onSignedOut }) {
  /** Started sign-ins, by `state`; at most one for each User. @type {Map<string, { userId: number; clientId: string; redirectUri: string; verifier: string; expiresAt: number; used?: boolean }>} */
  const pending = new Map();

  /** @param {number} userId */
  const forget = (userId) => {
    for (const [state, entry] of pending) if (entry.userId === userId) pending.delete(state);
  };

  const userOf = () => {
    const userId = actingUserId();
    if (userId === undefined) throw new Error("A Robinhood sign-in is always a User's.");
    return userId;
  };

  /** Starts a sign-in for the acting User. @param {string} origin */
  async function start(origin) {
    const userId = userOf();
    const redirectUri = `${origin}/callback`;
    const server = await oauthServer();
    const clientId = await register(fetch, server, redirectUri);
    const { verifier, challenge } = pkce();
    const state = `${pluginId}.${randomBytes(32).toString("base64url")}`;
    forget(userId);
    pending.set(state, { userId, clientId, redirectUri, verifier, expiresAt: Date.now() + SIGN_IN_TTL_MS });
    return authorizeUrl(server, { clientId, redirectUri, state, challenge });
  }

  /** Finishes a sign-in for the acting User. @param {Record<string, unknown>} query */
  async function finish(query) {
    const userId = userOf();
    const state = typeof query.state === "string" ? query.state : "";
    const entry = pending.get(state);
    // Whatever comes of it, a state works once.
    if (entry && !entry.used) {
      entry.used = true;
      try {
        if (entry.userId === userId && entry.expiresAt > Date.now()) return await exchange(userId, state, entry, query);
      } finally {
        pending.delete(state);
      }
    }
    throw new RobinhoodError("failed", "This sign-in isn't one you have under way here, or it took too long. Start it again.");
  }

  /**
   * @param {number} userId @param {string} state
   * @param {{ clientId: string; redirectUri: string; verifier: string }} entry @param {Record<string, unknown>} query
   */
  async function exchange(userId, state, entry, { code, error }) {
    if (error !== undefined) {
      const said = errorCode({ error });
      throw new RobinhoodError("failed", `Robinhood didn't let you sign in${said ? ` (${said})` : ""}. Start it again.`);
    }
    if (typeof code !== "string" || code === "") throw new RobinhoodError("failed", "Robinhood came back without finishing the sign-in. Start it again.");
    const { refreshToken, ...tokens } = await exchangeCode(fetch, await oauthServer(), { ...entry, code });
    if (!refreshToken) throw new RobinhoodError("failed", "Robinhood gave no lasting sign-in, so El Dorado can't stay connected.");
    // Forgotten while Robinhood answered: the User signed out, started again or was deleted.
    if (pending.get(state) !== entry) throw new RobinhoodError("failed", "You signed out or started again before this sign-in finished.");
    client.signIn(userId, entry.clientId, { ...tokens, refreshToken });
    await onSignedIn(userId);
  }

  const router = express.Router();
  // A JSON body only: a page on another origin can't send one without asking first, so it can't
  // start a sign-in or sign the User out. (The web app's cookie goes with any localhost page's form.)
  router.post(["/sign-in", "/sign-out"], express.json(), (req, res, next) =>
    req.is("application/json") ? next() : res.status(415).json({ error: "Send JSON." })
  );
  router.post("/sign-in", async (req, res) => {
    const origin = req.body?.origin;
    if (typeof origin !== "string" || !LOCALHOST.test(origin)) {
      return res.status(400).json({
        error:
          "Robinhood's sign-in only comes back to localhost. Open El Dorado at http://localhost with its port, such as http://localhost:3000, and start again there. If it runs on another machine, the Setup steps say how to reach it on localhost.",
      });
    }
    try {
      res.json({ url: await start(origin) });
    } catch (err) {
      res.status(502).json({ error: reasonOf(err) });
    }
  });
  router.post("/sign-out", (_req, res) => {
    const userId = userOf();
    forget(userId);
    try {
      client.signOut(userId);
    } catch (err) {
      return res.status(409).json({ error: `Couldn't sign out: ${err instanceof Error ? err.message : "unknown error"}.` });
    }
    onSignedOut(userId);
    res.json({});
  });
  router.get("/callback", async (req, res) => {
    try {
      await finish(req.query);
      res.type("html").send(page("Signed in to Robinhood. Going back to El Dorado.", { goBack: true }));
    } catch (err) {
      // The core's own words when the sign-in can't be saved; they never hold the value.
      const why = err instanceof RobinhoodError ? err.message : `El Dorado couldn't save the sign-in: ${err instanceof Error ? err.message : "unknown error"}.`;
      res.status(400).type("html").send(page(why));
    }
  });

  return { router: /** @type {import("@crimsoncowlabs/el-dorado-plugin-api").PluginRouter} */ (router), forget };
}
