import { describe, expect, it, vi } from "vitest";
import { send } from "./http.js";
import { authorizeUrl, discover, refresh, register } from "./oauth.js";
import { createFakeRobinhood } from "./testing/fakeRobinhood.js";

// What the Plugin will and won't reach (#124, ADR-0026), and discovery where Robinhood's addresses
// are the ones the spike saw: robinhood.com's authorize page and api.robinhood.com's token endpoint.

const json = (status, body, headers) => new Response(JSON.stringify(body), { status, headers });
const REAL = {
  authorization_endpoint: "https://robinhood.com/oauth",
  token_endpoint: "https://api.robinhood.com/oauth2/token/",
  registration_endpoint: "https://agent.robinhood.com/oauth/register",
  code_challenge_methods_supported: ["S256"],
};
/** A fetch answering `routes` by URL, else 404. */
const answering = (routes) => vi.fn(async (url) => routes[String(url)]?.() ?? json(404, {}));
const RESOURCE = "https://agent.robinhood.com/.well-known/oauth-protected-resource/mcp/trading";
const described = (server, issuer = "https://agent.robinhood.com/mcp/trading") =>
  answering({
    [RESOURCE]: () => json(200, { resource: "https://agent.robinhood.com/mcp/trading", authorization_servers: [issuer], scopes_supported: ["internal"] }),
    "https://agent.robinhood.com/.well-known/oauth-authorization-server/mcp/trading": () => json(200, server),
  });

describe("discover", () => {
  it("reads the fake's endpoints, and registers there", async () => {
    const fake = createFakeRobinhood({ now: () => new Date() });
    const server = await discover(fake.fetch);
    expect(await register(fake.fetch, server, "http://localhost:3000/callback")).toBe("client-1");
    expect(fake.log.registrations[0]).toMatchObject({ client_name: "El Dorado", redirect_uris: ["http://localhost:3000/callback"], token_endpoint_auth_method: "none" });
  });

  it("takes the addresses the spike saw, with their scope and resource", async () => {
    const server = await discover(described(REAL));
    expect(server).toEqual({
      authorizationEndpoint: REAL.authorization_endpoint,
      tokenEndpoint: REAL.token_endpoint,
      registrationEndpoint: REAL.registration_endpoint,
      scope: "internal",
      resource: "https://agent.robinhood.com/mcp/trading",
    });
    const url = new URL(authorizeUrl(server, { clientId: "c", redirectUri: "http://localhost:3000/callback", state: "robinhood.x", challenge: "ch" }));
    expect(url.origin + url.pathname).toBe("https://robinhood.com/oauth");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: "code", client_id: "c", code_challenge: "ch", code_challenge_method: "S256",
      redirect_uri: "http://localhost:3000/callback", state: "robinhood.x", scope: "internal", resource: "https://agent.robinhood.com/mcp/trading",
    });
  });

  it("refuses an address that isn't Robinhood's, its private API, or a server without PKCE S256", async () => {
    for (const bad of [
      { token_endpoint: "https://evil.example/token" },
      { token_endpoint: "http://api.robinhood.com/oauth2/token/" },
      { token_endpoint: "https://api.robinhood.com/accounts/" },
      { authorization_endpoint: "https://robinhood.com.evil.example/oauth" },
      { code_challenge_methods_supported: ["plain"] },
      { registration_endpoint: undefined },
    ]) {
      await expect(discover(described({ ...REAL, ...bad })), JSON.stringify(bad)).rejects.toMatchObject({ reason: "failed" });
    }
    await expect(discover(described(REAL, "https://evil.example"))).rejects.toMatchObject({ reason: "failed" });
  });
});

describe("send", () => {
  const from = "https://agent.robinhood.com/a";
  it("follows a redirect that keeps the request within the origin, and no other", async () => {
    const to = (location) => answering({ [from]: () => new Response(null, { status: 307, headers: { location } }), "https://agent.robinhood.com/b": () => json(200, {}) });
    expect((await send(to("/b"), from, { method: "POST" })).status).toBe(200);
    for (const location of ["https://evil.example/b", "https://robinhood.com/b", "http://agent.robinhood.com/b", "/a"]) {
      const fetch = to(location);
      await expect(send(fetch, from, { method: "POST" }), location).rejects.toMatchObject({ reason: "failed" });
      expect(fetch.mock.calls.every(([url]) => url === from)).toBe(true);
    }
  });

  it("calls a 5xx and a lost connection unreachable, without repeating the cause", async () => {
    await expect(send(answering({ [from]: () => json(503, {}) }), from)).rejects.toMatchObject({ reason: "unreachable" });
    const lost = async () => Promise.reject(new TypeError("secret-token in the cause"));
    await expect(send(lost, from)).rejects.toMatchObject({ reason: "unreachable", message: "Robinhood can't be reached." });
  });
});

describe("a token call", () => {
  it("tells a refused sign-in from another failure, and never quotes the token", async () => {
    const server = await discover(described(REAL));
    const refusal = (status, body) => refresh(answering({ [REAL.token_endpoint]: () => json(status, body) }), server, { clientId: "c", refreshToken: "secret-refresh" });
    await expect(refusal(400, { error: "invalid_grant" })).rejects.toMatchObject({ reason: "refused" });
    await expect(refusal(401, { detail: "secret-refresh is bad" })).rejects.toMatchObject({ reason: "refused", message: "Robinhood refused the sign-in (HTTP 401). Sign in again." });
    await expect(refusal(403, { error: "secret-refresh <b>" })).rejects.toMatchObject({ reason: "failed", message: "Robinhood couldn't renew or finish the sign-in (HTTP 403)." });
    await expect(refusal(200, {})).rejects.toMatchObject({ reason: "failed" });
  });
});
