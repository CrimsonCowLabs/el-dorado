// @ts-check
// Signing in to Robinhood's Agentic Trading MCP server for the check script (#121), with the MCP
// SDK's OAuth client: dynamic client registration as a public client named "El Dorado", PKCE
// S256, the authorize page opened in the browser and its callback received on localhost, and a
// refresh token kept in `data/probe/robinhood/oauth.json` (gitignored, mode 0600), refreshed on
// every later run.
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname } from "node:path";
import { auth, discoverOAuthServerInfo, registerClient, startAuthorization } from "@modelcontextprotocol/sdk/client/auth.js";
import { MCP_URL } from "./guard.js";

/** The name Robinhood shows on its authorize page and its list of connected apps. */
export const CLIENT_NAME = "El Dorado";
/** The callback's port unless the command line names another. */
export const DEFAULT_CALLBACK_PORT = 8765;
/** How long sign-in waits for the browser to come back. */
const SIGN_IN_WAIT_MS = 5 * 60_000;

/** A sign-in that needs the browser, where the caller can't open one. */
export class SignInNeededError extends Error {
  constructor() {
    super("Signing in again is needed: run `node plugins/robinhood/probe/cli.js sign-in`.");
    this.name = "SignInNeededError";
  }
}

/**
 * What `oauth.json` holds: the registered client and the tokens, as the SDK handed them over.
 * @typedef {{ clientInformation?: any; tokens?: any; signedInAt?: string; refreshedAt?: string }} StoredAuth
 */

/**
 * The token file, written with mode 0600 in a 0700 folder.
 * @param {string} file
 * @param {() => Date} now
 */
export function createTokenStore(file, now) {
  /** @returns {StoredAuth} */
  function read() {
    if (!existsSync(file)) return {};
    try {
      return JSON.parse(readFileSync(file, "utf8"));
    } catch {
      return {};
    }
  }
  /** @param {StoredAuth} value */
  function write(value) {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
    chmodSync(file, 0o600);
  }
  return {
    file,
    read,
    /** @param {any} clientInformation */
    saveClient(clientInformation) {
      write({ ...read(), clientInformation, tokens: undefined });
    },
    /** @param {any} tokens @param {"signedInAt" | "refreshedAt"} stamp */
    saveTokens(tokens, stamp) {
      write({ ...read(), tokens, [stamp]: now().toISOString() });
    },
    clearTokens() {
      write({ ...read(), tokens: undefined });
    },
  };
}
/** @typedef {ReturnType<typeof createTokenStore>} TokenStore */

/**
 * The client metadata a registration sends.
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

/**
 * The SDK's view of the token file.
 * Implements the SDK's OAuthClientProvider.
 */
class ProbeOAuthProvider {
  /**
   * @param {{ store: TokenStore; redirectUri: string; state?: string; onRedirect: (url: URL) => void | Promise<void>; signingIn?: boolean }} options
   *   `signingIn`: a sign-in through the browser, which shows the SDK no stored token, so it
   *   never refreshes instead.
   */
  constructor({ store, redirectUri, state, onRedirect, signingIn = false }) {
    this.store = store;
    this.redirectUri = redirectUri;
    this.stateValue = state;
    this.onRedirect = onRedirect;
    /** @type {string | undefined} */
    this.verifier = undefined;
    this.signingIn = signingIn;
  }
  get redirectUrl() {
    return this.redirectUri;
  }
  get clientMetadata() {
    return clientMetadata(this.redirectUri);
  }
  state() {
    return this.stateValue ?? randomBytes(16).toString("hex");
  }
  clientInformation() {
    const client = this.store.read().clientInformation;
    // A client registered for another redirect URI is registered again.
    return client?.redirect_uris?.includes(this.redirectUri) || (client && !client.redirect_uris) ? client : undefined;
  }
  /** @param {any} info */
  saveClientInformation(info) {
    this.store.saveClient({ ...info, redirect_uris: info.redirect_uris ?? [this.redirectUri] });
  }
  tokens() {
    return this.signingIn ? undefined : this.store.read().tokens;
  }
  /** @param {any} tokens */
  saveTokens(tokens) {
    const previous = this.store.read().tokens;
    // A refresh that sends no new refresh token keeps the old one.
    const kept = this.signingIn || tokens.refresh_token || !previous?.refresh_token ? tokens : { ...tokens, refresh_token: previous.refresh_token };
    this.store.saveTokens(kept, this.signingIn ? "signedInAt" : "refreshedAt");
  }
  /** @param {URL} url */
  redirectToAuthorization(url) {
    return this.onRedirect(url);
  }
  /** @param {string} verifier */
  saveCodeVerifier(verifier) {
    this.verifier = verifier;
  }
  codeVerifier() {
    if (!this.verifier) throw new Error("No PKCE code verifier was saved for this sign-in.");
    return this.verifier;
  }
  /** @param {"all" | "client" | "tokens" | "verifier" | "discovery"} scope */
  invalidateCredentials(scope) {
    if (scope === "all" || scope === "client") this.store.saveClient(undefined);
    else if (scope === "tokens") this.store.clearTokens();
    if (scope === "all" || scope === "verifier") this.verifier = undefined;
  }
}

/** A provider for a run that may refresh but never opens the browser. @param {TokenStore} store */
export function refreshOnlyProvider(store) {
  const redirectUri = store.read().clientInformation?.redirect_uris?.[0] ?? `http://localhost:${DEFAULT_CALLBACK_PORT}/callback`;
  return new ProbeOAuthProvider({
    store,
    redirectUri,
    onRedirect: () => {
      throw new SignInNeededError();
    },
  });
}

/**
 * Listens on localhost for the authorize page's callback.
 * @param {number} port
 * @param {string} state
 */
async function listenForCallback(port, state) {
  /** @type {(code: string) => void} */
  let resolve = () => {};
  /** @type {(err: Error) => void} */
  let reject = () => {};
  /** @type {Promise<string>} */
  const code = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  code.catch(() => {}); // awaited later; a refusal before then isn't unhandled
  /** @type {import("node:http").RequestListener} */
  const handle = (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname !== "/callback") {
      res.writeHead(404).end();
      return;
    }
    const error = url.searchParams.get("error");
    const answer = (/** @type {number} */ status, /** @type {string} */ text) => res.writeHead(status, { "content-type": "text/plain; charset=utf-8" }).end(text);
    if (url.searchParams.get("state") !== state) {
      answer(400, "This sign-in doesn't match the one El Dorado's check script started. Close this tab.");
      reject(new Error("The callback's state didn't match the sign-in's."));
    } else if (error) {
      answer(400, `Robinhood refused the sign-in: ${error}. Close this tab.`);
      reject(new Error(`Robinhood refused the sign-in: ${error}${url.searchParams.get("error_description") ? ` (${url.searchParams.get("error_description")})` : ""}.`));
    } else if (url.searchParams.get("code")) {
      answer(200, "Signed in to Robinhood for El Dorado's check script. You can close this tab.");
      resolve(/** @type {string} */ (url.searchParams.get("code")));
    } else {
      answer(400, "The callback carried no code. Close this tab.");
      reject(new Error("The callback carried no code."));
    }
  };
  // `localhost` may resolve to 127.0.0.1 or ::1 in the browser, so listen on both loopbacks
  // (the spike's first sign-in, #122, hit ::1 while the script listened on 127.0.0.1 only).
  // Never on every interface: the callback carries the sign-in's code.
  /** @param {import("node:http").Server} server @param {number} p @param {string} host */
  const listen = (server, p, host) =>
    new Promise((res, rej) => {
      server.once("error", rej);
      server.listen(p, host, () => res(undefined));
    });
  const servers = [createServer(handle)];
  await listen(servers[0], port, "127.0.0.1");
  const address = servers[0].address();
  const actualPort = typeof address === "object" && address ? address.port : port;
  const v6 = createServer(handle);
  try {
    await listen(v6, actualPort, "::1");
    servers.push(v6);
  } catch {
    // no IPv6 loopback here: 127.0.0.1 alone
  }
  const close = () => Promise.all(servers.map((server) => new Promise((res) => server.close(() => res(undefined)))));
  return { redirectUri: `http://localhost:${actualPort}/callback`, code, close };
}

/**
 * Gets the run a working access token: refreshes the stored one when it can, else (or with
 * `force`) signs in through the browser.
 * @param {{
 *   store: TokenStore;
 *   fetch: typeof globalThis.fetch;
 *   port: number;
 *   openBrowser: (url: string) => void | Promise<void>;
 *   log: (line: string) => void;
 *   force?: boolean;
 *   waitMs?: number;
 * }} options
 * @returns {Promise<"refreshed" | "signed-in">}
 */
export async function authorize({ store, fetch, port, openBrowser, log, force = false, waitMs = SIGN_IN_WAIT_MS }) {
  if (!force && store.read().tokens?.refresh_token) {
    try {
      if ((await auth(refreshOnlyProvider(store), { serverUrl: MCP_URL, fetchFn: fetch })) === "AUTHORIZED") return "refreshed";
    } catch (err) {
      if (!(err instanceof SignInNeededError)) throw err;
      log("The stored refresh token was refused; signing in again.");
    }
  }
  const state = randomBytes(16).toString("hex");
  const callback = await listenForCallback(port, state);
  try {
    const provider = new ProbeOAuthProvider({
      store,
      redirectUri: callback.redirectUri,
      state,
      signingIn: true,
      onRedirect: async (url) => {
        log(`Opening Robinhood's sign-in page. If no browser opens, open this URL by hand:\n${url}`);
        await openBrowser(url.toString());
      },
    });
    if ((await auth(provider, { serverUrl: MCP_URL, fetchFn: fetch })) === "AUTHORIZED") return "signed-in";
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    const timeout = new Promise((_, rej) => {
      timer = setTimeout(() => rej(new Error("No sign-in came back within five minutes.")), waitMs);
    });
    const code = await Promise.race([callback.code, timeout]).finally(() => clearTimeout(timer));
    await auth(provider, { serverUrl: MCP_URL, authorizationCode: /** @type {string} */ (code), fetchFn: fetch });
    return "signed-in";
  } finally {
    await callback.close();
  }
}

/**
 * The redirect URI matrix: one client registered for each candidate redirect URI, and whether
 * Robinhood accepted it, with the authorize URL to open by hand. Nothing here is saved to the
 * token file.
 * @param {{ fetch: typeof globalThis.fetch; candidates: { label: string; redirectUri: string }[] }} options
 */
export async function redirectMatrix({ fetch, candidates }) {
  const info = await discoverOAuthServerInfo(MCP_URL, { fetchFn: fetch });
  const metadata = info.authorizationServerMetadata;
  const resource = info.resourceMetadata?.resource;
  const scope = info.resourceMetadata?.scopes_supported?.join(" ");
  const results = [];
  for (const { label, redirectUri } of candidates) {
    try {
      const client = await registerClient(info.authorizationServerUrl, { metadata, clientMetadata: clientMetadata(redirectUri), scope, fetchFn: fetch });
      const { authorizationUrl } = await startAuthorization(info.authorizationServerUrl, {
        metadata,
        clientInformation: client,
        redirectUrl: redirectUri,
        scope,
        state: randomBytes(16).toString("hex"),
        resource: resource ? new URL(resource) : undefined,
      });
      results.push({ label, redirectUri, accepted: true, clientId: client.client_id, registeredRedirectUris: client.redirect_uris, authorizeUrl: authorizationUrl.toString() });
    } catch (err) {
      results.push({ label, redirectUri, accepted: false, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return {
    authorizationServer: String(info.authorizationServerUrl),
    authorizationServerMetadata: metadata,
    protectedResourceMetadata: info.resourceMetadata,
    results,
  };
}
