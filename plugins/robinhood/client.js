// @ts-check
// Calling Robinhood's tools as a given User, or as the first Admin for what every User shares
// (#124). Each User's sign-in is their own per-user Plugin Setting, read on every call, so signing
// in, signing out or deleting a User takes effect on the next one.
//
// The access token and MCP session belong to one sign-in, and are found by that sign-in's own
// refresh token, never by "the last one used": a call can only ever carry the token of the User it
// is for. The first Admin's own calls and the server's market data read the same sign-in, so they
// share its access token and, above all, its refresh: Robinhood may replace a refresh token when
// it is used, and two refreshes at once could lose the new one.
import { RobinhoodError } from "./http.js";
import { UnauthorizedError, createMcpSession } from "./mcp.js";
import { refresh } from "./oauth.js";

/**
 * Whose sign-in a call uses: a User's id, or `"server"`, the first Admin's, for market data.
 * @typedef {number | "server"} Who
 */
/**
 * Where sign-ins are kept: the per-user Plugin Setting. `save` with "" clears it.
 * @typedef {{ read: (who: Who) => string | undefined; save: (who: Who, value: string) => void }} SignInStore
 */
/** @typedef {{ clientId: string; refreshToken: string }} SignIn */
/**
 * One sign-in's live state. `savedAs` is the Setting value that holds it, or held it before a
 * refresh token that couldn't be saved.
 * @typedef {SignIn & {
 *   access: { token: string; expiresAt?: number } | null;
 *   refreshing: Promise<string> | null;
 *   refused: RobinhoodError | null;
 *   savedAs: string;
 *   saveFailed: boolean;
 *   mcp: ReturnType<typeof createMcpSession>;
 *   inTurn: ReturnType<typeof atMost>;
 *   paused: { until: number; error: RobinhoodError } | null;
 * }} Session
 */

/** How long before an access token expires it is refreshed. */
const REFRESH_EARLY_MS = 60_000;
/** How many tool calls one sign-in has under way at once: Robinhood publishes no rate limit (ADR-0026). */
export const MAX_CALLS_AT_ONCE = 4;

/** How long a sign-in's calls stop after a 429 that doesn't say, and the longest they stop when it does. */
const PAUSE_MS = 10_000;
const MAX_PAUSE_MS = 60_000;

/** Runs at most `max` tasks at once, the rest waiting their turn. @param {number} max */
function atMost(max) {
  let running = 0;
  /** @type {(() => void)[]} */
  const waiting = [];
  /** @template T @param {() => Promise<T>} task @returns {Promise<T>} */
  return async (task) => {
    if (running < max) running++;
    else await new Promise((resolve) => waiting.push(() => resolve(undefined)));
    try {
      return await task();
    } finally {
      // The turn passes to the next in line, if any.
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  };
}

/**
 * A sign-in as its Setting holds it: the client id it was made with, since a refresh must name it,
 * and the refresh token.
 * @param {SignIn} signIn
 */
export function packSignIn({ clientId, refreshToken }) {
  return `${encodeURIComponent(clientId)}:${encodeURIComponent(refreshToken)}`;
}

/** @param {string | undefined} value @returns {SignIn | null} null when there is none, or it isn't one */
export function unpackSignIn(value) {
  const parts = (value ?? "").split(":");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  try {
    return { clientId: decodeURIComponent(parts[0]), refreshToken: decodeURIComponent(parts[1]) };
  } catch {
    return null;
  }
}

/**
 * @param {{
 *   fetch: import("./http.js").Fetch;
 *   oauthServer: () => Promise<import("./oauth.js").OAuthServer>;
 *   store: SignInStore;
 *   onRefused?: (who: Who, error: RobinhoodError) => void;
 *   log?: (line: string) => void;
 * }} options `onRefused` hears of each call Robinhood refused a sign-in for, the moment it does.
 */
export function createRobinhoodClient({ fetch, oauthServer, store, onRefused = () => {}, log = () => {} }) {
  /** Live sessions, by the Setting value they were made from. @type {Map<string, Session>} */
  const sessions = new Map();
  /** The value each was last seen with, so a replaced one's session is dropped. @type {Map<Who, string>} */
  const lastSeen = new Map();

  /** @param {SignIn} signIn @returns {Session} */
  const newSession = (signIn) => ({ ...signIn, savedAs: packSignIn(signIn), saveFailed: false, access: null, refreshing: null, refused: null, mcp: createMcpSession(fetch), inTurn: atMost(MAX_CALLS_AT_ONCE), paused: null });

  /** Drops the session `who` last used, unless it is `value`'s. @param {Who} who @param {string | undefined} value */
  function dropOld(who, value) {
    const last = lastSeen.get(who);
    if (last !== undefined && last !== value) sessions.delete(last);
    if (value === undefined) lastSeen.delete(who);
    else lastSeen.set(who, value);
  }

  /** @param {Who} who @returns {Session} */
  function sessionOf(who) {
    const value = store.read(who) || undefined;
    dropOld(who, value);
    const signIn = unpackSignIn(value);
    if (!value || !signIn) throw new RobinhoodError("signed-out", "Signed out of Robinhood. Click Sign in with Robinhood.");
    let session = sessions.get(value);
    if (!session) sessions.set(value, (session = newSession(signIn)));
    return session;
  }

  /**
   * Saves the refresh token a session now has, when it isn't the saved one: Robinhood gave it in
   * place of the old. If the User signed out or in again meanwhile, what they did stands. If it
   * can't be saved the session goes on with it in memory, and each later refresh tries again.
   * @param {Who} who @param {Session} session
   */
  function saveRotated(who, session) {
    const before = session.savedAs;
    const after = packSignIn(session);
    if (after === before || store.read(who) !== before) return;
    try {
      store.save(who, after);
    } catch (err) {
      if (!session.saveFailed) log(`[robinhood] Couldn't save Robinhood's new refresh token, so a restart may need a new sign-in: ${err instanceof Error ? err.message : "unknown error"}`);
      session.saveFailed = true;
      return;
    }
    session.savedAs = after;
    session.saveFailed = false;
    sessions.delete(before);
    sessions.set(after, session);
    for (const [other, value] of lastSeen) if (value === before) lastSeen.set(other, after);
  }

  /** Refreshes a session's access token, one refresh at a time. @param {Who} who @param {Session} session */
  function refreshed(who, session) {
    session.refreshing ??= (async () => {
      try {
        const tokens = await refresh(fetch, await oauthServer(), session);
        session.access = { token: tokens.accessToken, expiresAt: tokens.expiresAt };
        session.refused = null;
        if (tokens.refreshToken) session.refreshToken = tokens.refreshToken;
        saveRotated(who, session);
        return tokens.accessToken;
      } catch (err) {
        // Only an answer about the sign-in itself ends it; anything else may pass.
        if (err instanceof RobinhoodError && err.reason === "refused") session.refused = err;
        throw err;
      } finally {
        session.refreshing = null;
      }
    })();
    return session.refreshing;
  }

  /** @param {Who} who @param {Session} session */
  async function accessToken(who, session) {
    // Refused once, it is refused for good: Robinhood isn't asked again until a Check or a new sign-in.
    if (session.refused) throw session.refused;
    const { access } = session;
    if (access && (access.expiresAt === undefined || access.expiresAt - REFRESH_EARLY_MS > Date.now())) return access.token;
    return refreshed(who, session);
  }

  /** @param {Who} who @param {string} name @param {Record<string, unknown>} args @returns {Promise<any>} */
  async function callTool(who, name, args) {
    const session = sessionOf(who);
    // Its User may have signed out, or in again, while it waited its turn.
    return session.inTurn(() => (sessionOf(who) === session ? callInSession(who, session, name, args) : callTool(who, name, args)));
  }

  /** @param {Who} who @param {Session} session @param {string} name @param {Record<string, unknown>} args */
  async function callInSession(who, session, name, args) {
    // Robinhood asked for a pause: it isn't asked again until that is over.
    if (session.paused && session.paused.until > Date.now()) throw session.paused.error;
    try {
      const token = await accessToken(who, session);
      try {
        return await session.mcp.callTool(token, name, args);
      } catch (err) {
        if (!(err instanceof UnauthorizedError)) throw err;
      }
      // A 401 means the tool wasn't run: once more, with a new token.
      if (session.access?.token === token) session.access = null;
      try {
        return await session.mcp.callTool(await accessToken(who, session), name, args);
      } catch (err) {
        if (!(err instanceof UnauthorizedError)) throw err;
        session.access = null;
        throw new RobinhoodError("refused", "Robinhood refused El Dorado's access. Sign in again.");
      }
    } catch (err) {
      if (err instanceof RobinhoodError && err.reason === "refused") onRefused(who, err);
      if (err instanceof RobinhoodError && err.reason === "rate-limited") {
        session.paused = { until: Date.now() + Math.min(err.retryAfterMs ?? PAUSE_MS, MAX_PAUSE_MS), error: err };
      }
      throw err;
    }
  }

  /** @param {Who} who */
  const caller = (who) => ({
    /** Whether there is a sign-in to call with. It may still be refused. */
    signedIn: () => unpackSignIn(store.read(who)) !== null,
    /**
     * What stands for the sign-in there is now: the same object until it is replaced or signed out,
     * whatever new refresh token Robinhood gives it. Null when there is none.
     * @returns {object | null}
     */
    session: () => (unpackSignIn(store.read(who)) ? sessionOf(who) : null),
    /**
     * Calls one of Robinhood's MCP tools and answers its `data`. Throws a RobinhoodError. It is
     * never sent twice unless Robinhood said the first wasn't run.
     * @param {string} name @param {Record<string, unknown>} [args]
     * @returns {Promise<any>}
     */
    callTool: (name, args = {}) => callTool(who, name, args),
    /** Lets a refused sign-in be tried once more: the User pressed Check. */
    tryAgain: () => {
      const session = sessions.get(store.read(who) ?? "");
      if (session) session.refused = null;
    },
  });

  return {
    /** Calls as one User, with their own sign-in. @param {number} userId */
    asUser: (userId) => caller(userId),
    /** Calls with the first Admin's sign-in, for what every User shares: market data. */
    asFirstAdmin: () => caller("server"),
    /**
     * Saves a User's new sign-in, replacing any before it, and starts with its access token.
     * @param {number} userId @param {string} clientId @param {import("./oauth.js").Tokens & { refreshToken: string }} tokens
     */
    signIn(userId, clientId, { accessToken: token, expiresAt, refreshToken }) {
      const signIn = { clientId, refreshToken };
      const value = packSignIn(signIn);
      store.save(userId, value);
      dropOld(userId, value);
      sessions.set(value, { ...newSession(signIn), access: { token, expiresAt } });
    },
    /** Forgets a User's sign-in. @param {number} userId */
    signOut(userId) {
      store.save(userId, "");
      dropOld(userId, undefined);
    },
    /** Forgets what is kept in memory for a User who was deleted. @param {number} userId */
    forget: (userId) => dropOld(userId, undefined),
  };
}
/** @typedef {ReturnType<typeof createRobinhoodClient>} RobinhoodClient */
/** @typedef {ReturnType<RobinhoodClient["asUser"]>} RobinhoodCaller */
