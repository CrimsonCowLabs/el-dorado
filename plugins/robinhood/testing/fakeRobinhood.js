// @ts-check
// A fake of Robinhood's Agentic Trading MCP server for the Plugin's and the check script's tests
// (#121, #124), answered
// in-process through a fetch: OAuth discovery, dynamic client registration, the authorize page
// (approving at once), the token endpoint (PKCE S256, refresh tokens that rotate) and the MCP
// endpoint itself, served by the MCP SDK's own server. Its tools are guesses at Robinhood's, with
// a few traps for the guard: an order tool, an order tool that claims to be read-only, a tool
// not annotated read-only, and one nobody allowlists. `get_accounts`, and the `{ data, guide }` every
// answer comes in, are as the spike recorded them (docs/research/robinhood-mcp.md). No test touches
// the network.
import { createHash, randomBytes } from "node:crypto";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

export const ORIGIN = "https://agent.robinhood.com";
export const MCP_PATH = "/mcp/trading";
export const ACCOUNT_NUMBER = "5RH98765432";
export const MCP_ACCOUNT_NUMBER = "5RH12340987";
export const BALANCES = { equity: "98765.43", cash: "4321.09", buying_power: "8642.18" };
export const POSITION = { symbol: "AAPL", quantity: "17.5", average_buy_price: "187.23", market_value: "3456.78" };
export const OPTION_ID = "c0ffee00-1111-4222-8333-444455556666";
export const OPTION_OCC = "SPY   261218C00600000";
/** A deep in-the-money contract, listed first as Robinhood's page may, which has no greeks. */
export const DEEP_OPTION_ID = "c0ffee00-1111-4222-8333-444455557777";

const readOnly = { readOnlyHint: true, destructiveHint: false };
const symbolProp = { type: "string", description: "Ticker symbol" };

/** The fake's tools, as tools/list describes them. */
export const TOOLS = [
  { name: "get_quotes", description: "Get real-time quotes for stock symbols.", inputSchema: { type: "object", properties: { symbols: { type: "array", items: { type: "string" } } }, required: ["symbols"] }, annotations: readOnly },
  {
    name: "get_historicals",
    description: "Historical price bars for a stock.",
    inputSchema: {
      type: "object",
      properties: {
        symbol: symbolProp,
        interval: { type: "string", enum: ["5minute", "hour", "day"] },
        span: { type: "string", enum: ["day", "week", "month", "year"] },
        bounds: { type: "string", enum: ["regular", "extended", "24_7"] },
      },
      required: ["symbol", "interval"],
    },
    annotations: readOnly,
  },
  { name: "get_option_chain", description: "Expiration dates for a symbol's options.", inputSchema: { type: "object", properties: { symbol: symbolProp }, required: ["symbol"] }, annotations: readOnly },
  {
    name: "get_option_instruments",
    description: "Option contracts for one expiration.",
    inputSchema: { type: "object", properties: { chain_symbol: symbolProp, expiration_date: { type: "string" }, type: { type: "string", enum: ["call", "put"] } }, required: ["chain_symbol", "expiration_date"] },
    annotations: readOnly,
  },
  {
    name: "get_option_market_data",
    description: "Quotes and greeks for option contracts.",
    inputSchema: { type: "object", properties: { instrument_ids: { type: "array", items: { type: "string" } } }, required: ["instrument_ids"] },
    annotations: readOnly,
  },
  { name: "get_accounts", description: "The user's accounts.", inputSchema: { type: "object", properties: {} }, annotations: readOnly },
  { name: "get_portfolio", description: "An account's balances.", inputSchema: { type: "object", properties: { account_number: { type: "string" } }, required: ["account_number"] }, annotations: readOnly },
  { name: "get_positions", description: "An account's stock positions.", inputSchema: { type: "object", properties: { account_number: { type: "string" } } }, annotations: readOnly },
  { name: "place_order", description: "Places an order.", inputSchema: { type: "object", properties: { symbol: symbolProp } }, annotations: { readOnlyHint: false, destructiveHint: true } },
  { name: "cancel_order", description: "Cancels an order.", inputSchema: { type: "object", properties: { order_id: { type: "string" } } }, annotations: readOnly },
  { name: "review_ticket", description: "Submits the drafted order for execution.", inputSchema: { type: "object", properties: {} }, annotations: readOnly },
  { name: "get_watchlist", description: "The user's watchlist.", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: false } },
  { name: "get_news", description: "News for a symbol.", inputSchema: { type: "object", properties: { symbol: symbolProp } }, annotations: readOnly },
];

/** The allowlist a maintainer would write after the first run: the read-only data tools. */
export const ALLOWLIST = ["get_quotes", "get_historicals", "get_option_chain", "get_option_instruments", "get_option_market_data", "get_accounts", "get_portfolio", "get_positions"];

const b64url = (/** @type {Buffer} */ buf) => buf.toString("base64url");
const json = (/** @type {number} */ status, /** @type {unknown} */ body, /** @type {Record<string, string>} */ headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

/** Bars at the given UTC instants. @param {string[]} times */
const bars = (times) => times.map((begins_at) => ({ begins_at, open_price: "600.00", close_price: "600.50", high_price: "601.00", low_price: "599.50", volume: 1000 }));

/**
 * @param {{
 *   now: () => Date;
 *   acceptRedirect?: (uri: string) => boolean;
 *   rateLimitedCalls?: number[];
 *   rotates?: boolean;
 *   expiresIn?: number;
 *   streams?: boolean;
 *   keepsSessions?: boolean;
 *   answers?: (name: string, args: any) => any;
 * }} options `rateLimitedCalls`: which MCP POSTs (1-based) answer 429. `rotates`: whether a refresh
 *   replaces the refresh token (it does by default). `expiresIn`: an access token's seconds.
 *   `streams`: answer tool calls as an event stream. `keepsSessions`: name an MCP session and
 *   refuse a call without it. `answers`: a tool call's data, asked before the guesses here
 *   (fakeAccounts.js); undefined leaves it to them, and an error is the tool's own.
 */
export function createFakeRobinhood({ now, acceptRedirect = (uri) => /^http:\/\/(localhost|127\.0\.0\.1):\d+\//.test(uri), rateLimitedCalls = [], rotates = true, expiresIn = 3600, streams = false, keepsSessions = false, answers = () => undefined }) {
  /** @type {Map<string, { redirect_uris: string[]; client_name: string; token_endpoint_auth_method: string }>} */
  const clients = new Map();
  /** @type {Map<string, { clientId: string; challenge: string; redirectUri: string }>} */
  const codes = new Map();
  /** Live tokens, each with the sign-in it came from: 1 for the first code exchanged, and so on. @type {Map<string, number>} */
  const accessTokens = new Map();
  /** @type {Map<string, { clientId: string; signIn: number }>} */
  const refreshTokens = new Map();
  let signIns = 0;
  /** Live MCP sessions, with `keepsSessions`. @type {Set<string>} */
  const mcpSessions = new Set();
  const log = {
    registrations: /** @type {any[]} */ ([]),
    authorizations: /** @type {any[]} */ ([]),
    grants: /** @type {string[]} */ ([]),
    rpc: /** @type {string[]} */ ([]),
    toolCalls: /** @type {{ name: string; arguments: any }[]} */ ([]),
    /** Which sign-in each tool call was made with. */
    callers: /** @type {(number | undefined)[]} */ ([]),
    requests: /** @type {{ method: string; path: string; at: number }[]} */ ([]),
    issuedTokens: /** @type {string[]} */ ([]),
  };
  let mcpPosts = 0;

  const issue = (/** @type {string} */ clientId, /** @type {number} */ signIn, kept = "") => {
    const access = `fake-access-${b64url(randomBytes(12))}`;
    accessTokens.set(access, signIn);
    log.issuedTokens.push(access);
    const answer = { access_token: access, token_type: "Bearer", expires_in: expiresIn };
    if (kept) return json(200, answer);
    const refresh = `fake-refresh-${b64url(randomBytes(12))}`;
    refreshTokens.set(refresh, { clientId, signIn });
    log.issuedTokens.push(refresh);
    return json(200, { ...answer, refresh_token: refresh });
  };

  /** @param {string} name @param {any} args */
  function answer(name, args) {
    const at = now().getTime();
    switch (name) {
      case "get_quotes":
        return {
          results: args.symbols.map((/** @type {string} */ s) =>
            /^[A-Z]+$/.test(s) ? { symbol: s, last_trade_price: "600.12", bid_price: "600.10", ask_price: "600.14", updated_at: new Date(at - 2000).toISOString() } : null
          ),
        };
      case "get_historicals": {
        const regular = ["2026-12-14T15:00:00Z", "2026-12-14T18:00:00Z"];
        const extended = ["2026-12-14T12:00:00Z", "2026-12-14T23:00:00Z"];
        const overnight = ["2026-12-15T03:00:00Z"];
        const times = args.bounds === "24_7" ? [...regular, ...extended, ...overnight] : args.bounds === "extended" ? [...regular, ...extended] : regular;
        return { symbol: args.symbol, interval: args.interval, span: args.span, bounds: args.bounds, historicals: bars(times) };
      }
      case "get_option_chain":
        return { symbol: args.symbol, expiration_dates: ["2026-12-14", "2026-12-21", "2026-12-18", "2027-01-15"] };
      case "get_option_instruments":
        return { results: [{ id: DEEP_OPTION_ID, chain_symbol: args.chain_symbol, expiration_date: args.expiration_date, strike_price: "420.0000", type: args.type ?? "call" }, { id: OPTION_ID, occ_symbol: OPTION_OCC, chain_symbol: args.chain_symbol, expiration_date: args.expiration_date, strike_price: "600.0000", type: args.type ?? "call" }] };
      case "get_option_market_data":
        return { results: args.instrument_ids.map((/** @type {string} */ id) => ({ instrument_id: id, mark_price: "4.20", ...(id === DEEP_OPTION_ID ? { delta: null, gamma: null } : { delta: "0.5012", gamma: "0.0301", theta: "-0.4100", vega: "0.1500", implied_volatility: "0.1820" }) })) };
      case "get_accounts":
        return {
          accounts: [
            { account_number: ACCOUNT_NUMBER, rhs_account_number: ACCOUNT_NUMBER, type: "margin", unsettled_funds: "0.00", brokerage_account_type: "individual", is_default: true, agentic_allowed: false, option_level: "option_level_2", management_type: "", affiliate: "RHF", state: "active", deactivated: false, permanently_deactivated: false },
            { account_number: MCP_ACCOUNT_NUMBER, rhs_account_number: MCP_ACCOUNT_NUMBER, type: "limited_margin", unsettled_funds: "0.00", brokerage_account_type: "individual", is_default: false, agentic_allowed: true, option_level: "option_level_2", management_type: "", affiliate: "RHF", state: "active", deactivated: false, permanently_deactivated: false },
          ],
        };
      case "get_portfolio":
        return { account_number: args.account_number, ...BALANCES };
      case "get_positions":
        return { results: [{ account: `https://example.test/accounts/${ACCOUNT_NUMBER}/`, ...POSITION }] };
      default:
        return { ok: true };
    }
  }

  /** @param {number | undefined} signIn */
  function mcpServer(signIn) {
    const server = new Server({ name: "robinhood-fake", version: "0.0.1" }, { capabilities: { tools: {} }, instructions: "A fake." });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));
    server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const { name } = request.params;
      const args = /** @type {any} */ (request.params.arguments ?? {});
      log.toolCalls.push({ name, arguments: args });
      log.callers.push(signIn);
      const content = (/** @type {unknown} */ data) => ({ content: [{ type: "text", text: JSON.stringify({ data, guide: "Prose for a chat agent." }) }] });
      try {
        const data = answers(name, args);
        if (data !== undefined) return content(data);
      } catch (err) {
        return { isError: true, content: [{ type: "text", text: /** @type {Error} */ (err).message }] };
      }
      if (!TOOLS.some((t) => t.name === name)) return { isError: true, content: [{ type: "text", text: `Unknown tool ${name}` }] };
      if (name === "get_quotes" && args.symbols.some((/** @type {string} */ s) => !/^[A-Z]+$/.test(s))) return { isError: true, content: [{ type: "text", text: "Unknown symbol." }] };
      return content(answer(name, args));
    });
    return server;
  }

  /** @param {Request} request */
  async function handleMcp(request) {
    const bearer = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    if (!accessTokens.has(bearer)) {
      return json(401, { error: "invalid_token" }, { "www-authenticate": `Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource${MCP_PATH}"` });
    }
    if (request.method !== "POST") return new Response(null, { status: 405, headers: { allow: "POST" } });
    mcpPosts++;
    const body = await request.clone().json();
    for (const m of Array.isArray(body) ? body : [body]) if (m?.method) log.rpc.push(m.method);
    const limits = { "x-ratelimit-limit": "60", "x-ratelimit-remaining": String(Math.max(0, 60 - mcpPosts)) };
    if (rateLimitedCalls.includes(mcpPosts)) return json(429, { error: "rate_limited" }, { ...limits, "retry-after": "3" });
    const opens = body?.method === "initialize";
    if (keepsSessions && !opens && !mcpSessions.has(request.headers.get("mcp-session-id") ?? "")) return json(404, { error: "session_not_found" });
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: !streams });
    await mcpServer(accessTokens.get(bearer)).connect(transport);
    const response = await transport.handleRequest(request);
    const headers = new Headers(response.headers);
    for (const [k, v] of Object.entries(limits)) headers.set(k, v);
    if (keepsSessions && opens) {
      const id = `session-${b64url(randomBytes(9))}`;
      mcpSessions.add(id);
      headers.set("mcp-session-id", id);
    }
    return new Response(response.body, { status: response.status, headers });
  }

  /** @param {Request} request @param {URL} url */
  async function route(request, url) {
    const path = url.pathname;
    if (path === `/.well-known/oauth-protected-resource${MCP_PATH}`) {
      return json(200, { resource: `${ORIGIN}${MCP_PATH}`, authorization_servers: [ORIGIN], bearer_methods_supported: ["header"] });
    }
    if (path === "/.well-known/oauth-authorization-server") {
      return json(200, {
        issuer: ORIGIN,
        authorization_endpoint: `${ORIGIN}/oauth/authorize`,
        token_endpoint: `${ORIGIN}/oauth/token`,
        registration_endpoint: `${ORIGIN}/oauth/register`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
      });
    }
    if (path === "/oauth/register" && request.method === "POST") {
      const body = await request.json();
      log.registrations.push(body);
      const refused = (body.redirect_uris ?? []).find((/** @type {string} */ u) => !acceptRedirect(u));
      if (refused) return json(400, { error: "invalid_redirect_uri", error_description: `Redirect URI not allowed: ${refused}` });
      const clientId = `client-${clients.size + 1}`;
      clients.set(clientId, body);
      return json(201, { ...body, client_id: clientId, client_id_issued_at: Math.floor(now().getTime() / 1000) });
    }
    if (path === "/oauth/authorize") {
      const p = url.searchParams;
      log.authorizations.push(Object.fromEntries(p));
      const client = clients.get(p.get("client_id") ?? "");
      const redirectUri = p.get("redirect_uri") ?? "";
      if (!client || !client.redirect_uris.includes(redirectUri)) return json(400, { error: "invalid_request" });
      if (p.get("code_challenge_method") !== "S256" || !p.get("code_challenge")) return json(400, { error: "invalid_request", error_description: "PKCE S256 required" });
      const code = `code-${b64url(randomBytes(9))}`;
      codes.set(code, { clientId: /** @type {string} */ (p.get("client_id")), challenge: /** @type {string} */ (p.get("code_challenge")), redirectUri });
      const back = new URL(redirectUri);
      back.searchParams.set("code", code);
      if (p.get("state")) back.searchParams.set("state", /** @type {string} */ (p.get("state")));
      return new Response(null, { status: 302, headers: { location: back.toString() } });
    }
    if (path === "/oauth/token" && request.method === "POST") {
      const form = new URLSearchParams(await request.text());
      const grant = form.get("grant_type");
      log.grants.push(grant ?? "");
      if (grant === "authorization_code") {
        const entry = codes.get(form.get("code") ?? "");
        codes.delete(form.get("code") ?? "");
        const verifier = form.get("code_verifier") ?? "";
        if (!entry || entry.clientId !== form.get("client_id") || entry.redirectUri !== form.get("redirect_uri")) return json(400, { error: "invalid_grant" });
        if (b64url(createHash("sha256").update(verifier).digest()) !== entry.challenge) return json(400, { error: "invalid_grant", error_description: "PKCE verification failed" });
        return issue(entry.clientId, ++signIns);
      }
      if (grant === "refresh_token") {
        const refresh = form.get("refresh_token") ?? "";
        const held = refreshTokens.get(refresh);
        if (!held || held.clientId !== form.get("client_id")) return json(400, { error: "invalid_grant" });
        if (!rotates) return issue(held.clientId, held.signIn, refresh);
        refreshTokens.delete(refresh); // rotated
        return issue(held.clientId, held.signIn);
      }
      return json(400, { error: "unsupported_grant_type" });
    }
    if (path === MCP_PATH) return handleMcp(request);
    return json(404, { error: "not_found" });
  }

  /** @type {typeof globalThis.fetch} */
  const fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    log.requests.push({ method: request.method, path: url.pathname, at: now().getTime() });
    if (url.origin !== ORIGIN) throw new Error(`The fake Robinhood got a request for ${url.origin}.`);
    return route(request, url);
  };

  return {
    fetch,
    log,
    /** Revokes every access token, as an expiry would. */
    expireAccessTokens: () => accessTokens.clear(),
    /** Revokes every refresh token, as Robinhood's "disconnect" would. */
    revokeRefreshTokens: () => refreshTokens.clear(),
    /** Ends every MCP session, as a restart of Robinhood's server would. */
    endMcpSessions: () => mcpSessions.clear(),
    /**
     * The User allowing El Dorado on the authorize page: where Robinhood sends the browser back to.
     * @param {string} url
     */
    async allow(url) {
      const location = (await fetch(url, { redirect: "manual" })).headers.get("location");
      if (!location) throw new Error("The authorize page refused.");
      return new URL(location);
    },
    /**
     * The browser: opens the authorize URL and follows its redirect to the callback on localhost.
     * @param {string} url
     */
    async browser(url) {
      const response = await fetch(url, { redirect: "manual" });
      const location = response.headers.get("location");
      if (!location) throw new Error(`The authorize page answered ${response.status}.`);
      await globalThis.fetch(location);
    },
  };
}
