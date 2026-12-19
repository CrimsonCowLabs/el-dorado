// @ts-check
// Robinhood's OAuth, as its Agentic Trading MCP server describes it (#124, ADR-0026,
// docs/research/robinhood-mcp.md): discovery from the MCP server's protected-resource metadata,
// dynamic client registration as a public client, an authorize URL with PKCE S256, and the token
// endpoint. Plain fetch, with no npm dependency: the batteries-included image installs none for a
// plugin. The check script (probe/oauth.js) runs the same flow with the MCP SDK, and shares the
// client's registration from here.
import { createHash, randomBytes } from "node:crypto";
import { RobinhoodError, jsonOf, robinhoodUrl, send } from "./http.js";

/** Robinhood's Agentic Trading MCP server. */
export const MCP_URL = "https://agent.robinhood.com/mcp/trading";
/** The name El Dorado registers with. */
export const CLIENT_NAME = "El Dorado";
/** How long a token call may take. Robinhood may rotate the refresh token, so an answer that comes
 * late is still worth having: giving up on it can lose the sign-in. */
const TOKEN_TIMEOUT_MS = 30_000;

/**
 * What discovery found: where to register, sign in and get tokens, and what to ask for.
 * @typedef {{ authorizationEndpoint: string; tokenEndpoint: string; registrationEndpoint: string; scope?: string; resource?: string }} OAuthServer
 */
/**
 * A token answer: the access token, when it expires (epoch ms, if Robinhood said) and the refresh
 * token, if it gave one.
 * @typedef {{ accessToken: string; expiresAt?: number; refreshToken?: string }} Tokens
 */

/**
 * The client metadata a registration sends: a public client.
 * @param {string} redirectUri
 */
export function clientMetadata(redirectUri) {
  return {
    client_name: CLIENT_NAME,
    redirect_uris: [redirectUri],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };
}

/** The first of `urls` that answers a JSON object, or null when none does. @param {import("./http.js").Fetch} fetch @param {URL[]} urls */
async function firstMetadata(fetch, urls) {
  for (const url of urls) {
    const res = await send(fetch, url, { headers: { accept: "application/json" } });
    const body = res.ok ? await jsonOf(res) : null;
    if (body) return body;
  }
  return null;
}

/** A well-known document's addresses for `url`: with its path, then at the root. @param {string} name @param {URL} url */
function wellKnown(name, url) {
  const path = url.pathname.replace(/\/$/, "");
  return [...(path ? [new URL(`/.well-known/${name}${path}`, url.origin)] : []), new URL(`/.well-known/${name}`, url.origin)];
}

/**
 * Reads the MCP server's protected-resource metadata (RFC 9728), then its authorization server's
 * (RFC 8414, or OpenID Connect's).
 * @param {import("./http.js").Fetch} fetch
 * @returns {Promise<OAuthServer>}
 */
export async function discover(fetch) {
  const mcp = new URL(MCP_URL);
  const resource = await firstMetadata(fetch, wellKnown("oauth-protected-resource", mcp));
  const issuer = robinhoodUrl(resource?.authorization_servers?.[0] ?? mcp.origin);
  const server = await firstMetadata(fetch, [
    ...wellKnown("oauth-authorization-server", issuer),
    ...wellKnown("openid-configuration", issuer),
    new URL(`${issuer.pathname.replace(/\/$/, "")}/.well-known/openid-configuration`, issuer.origin),
  ]);
  const methods = server?.code_challenge_methods_supported;
  if (!server?.authorization_endpoint || !server.token_endpoint || !server.registration_endpoint || (Array.isArray(methods) && !methods.includes("S256"))) {
    throw new RobinhoodError("failed", "Robinhood's sign-in has changed in a way El Dorado doesn't know.");
  }
  return {
    authorizationEndpoint: robinhoodUrl(server.authorization_endpoint).href,
    tokenEndpoint: robinhoodUrl(server.token_endpoint).href,
    registrationEndpoint: robinhoodUrl(server.registration_endpoint).href,
    ...(Array.isArray(resource?.scopes_supported) ? { scope: resource.scopes_supported.join(" ") } : {}),
    ...(typeof resource?.resource === "string" ? { resource: resource.resource } : {}),
  };
}

/** An OAuth error's code, when it looks like one, for a message: a token answer's or a callback's. @param {any} answer */
export function errorCode(answer) {
  return typeof answer?.error === "string" && /^[\w.-]{1,60}$/.test(answer.error) ? answer.error : undefined;
}

/**
 * Registers El Dorado for `redirectUri` and answers its client id. Robinhood answers every client
 * with the same one.
 * @param {import("./http.js").Fetch} fetch
 * @param {OAuthServer} server
 * @param {string} redirectUri
 * @returns {Promise<string>}
 */
export async function register(fetch, server, redirectUri) {
  const res = await send(fetch, server.registrationEndpoint, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ ...clientMetadata(redirectUri), ...(server.scope ? { scope: server.scope } : {}) }),
  });
  const body = await jsonOf(res);
  if (!res.ok || typeof body?.client_id !== "string" || body.client_id === "") {
    throw new RobinhoodError("failed", `Robinhood wouldn't register El Dorado for a sign-in (${errorCode(body) ?? `HTTP ${res.status}`}).`);
  }
  return body.client_id;
}

/** A PKCE pair: the verifier kept here, and its S256 challenge for the authorize page. */
export function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

/**
 * The page where the User signs in.
 * @param {OAuthServer} server
 * @param {{ clientId: string; redirectUri: string; state: string; challenge: string }} request
 */
export function authorizeUrl(server, { clientId, redirectUri, state, challenge }) {
  const url = new URL(server.authorizationEndpoint);
  const params = {
    response_type: "code",
    client_id: clientId,
    code_challenge: challenge,
    code_challenge_method: "S256",
    redirect_uri: redirectUri,
    state,
    ...(server.scope ? { scope: server.scope } : {}),
    ...(server.resource ? { resource: server.resource } : {}),
  };
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
  return url.href;
}

/**
 * One call to the token endpoint. A refused grant throws `refused`, naming Robinhood's OAuth error
 * code; no message ever holds a token or code.
 * @param {import("./http.js").Fetch} fetch
 * @param {OAuthServer} server
 * @param {Record<string, string>} params
 * @returns {Promise<Tokens>}
 */
async function tokenCall(fetch, server, params) {
  const body = new URLSearchParams({ ...params, ...(server.resource ? { resource: server.resource } : {}) });
  const headers = { "content-type": "application/x-www-form-urlencoded", accept: "application/json" };
  const res = await send(fetch, server.tokenEndpoint, { method: "POST", headers, body: body.toString() }, TOKEN_TIMEOUT_MS);
  const answer = await jsonOf(res);
  if (!res.ok) {
    const why = errorCode(answer) ?? `HTTP ${res.status}`;
    // OAuth refuses a grant with 400 or 401. Anything else isn't about this sign-in, and may pass.
    if (res.status === 400 || res.status === 401) throw new RobinhoodError("refused", `Robinhood refused the sign-in (${why}). Sign in again.`);
    throw new RobinhoodError("failed", `Robinhood couldn't renew or finish the sign-in (${why}).`);
  }
  if (typeof answer?.access_token !== "string" || answer.access_token === "") {
    throw new RobinhoodError("failed", "Robinhood answered the sign-in with no access token.");
  }
  const seconds = Number(answer.expires_in);
  return {
    accessToken: answer.access_token,
    ...(answer.expires_in != null && Number.isFinite(seconds) ? { expiresAt: Date.now() + seconds * 1000 } : {}),
    ...(typeof answer.refresh_token === "string" && answer.refresh_token !== "" ? { refreshToken: answer.refresh_token } : {}),
  };
}

/**
 * Trades the callback's code for tokens.
 * @param {import("./http.js").Fetch} fetch
 * @param {OAuthServer} server
 * @param {{ clientId: string; code: string; verifier: string; redirectUri: string }} grant
 */
export function exchangeCode(fetch, server, { clientId, code, verifier, redirectUri }) {
  return tokenCall(fetch, server, { grant_type: "authorization_code", client_id: clientId, code, code_verifier: verifier, redirect_uri: redirectUri });
}

/**
 * Trades a refresh token for a new access token, and perhaps a new refresh token.
 * @param {import("./http.js").Fetch} fetch
 * @param {OAuthServer} server
 * @param {{ clientId: string; refreshToken: string }} grant
 */
export function refresh(fetch, server, { clientId, refreshToken }) {
  return tokenCall(fetch, server, { grant_type: "refresh_token", client_id: clientId, refresh_token: refreshToken });
}
