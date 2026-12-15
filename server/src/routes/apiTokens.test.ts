import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// API Tokens (ADR-0021, #68), end to end over real HTTP: the auth API, the Users API, the API
// Tokens API and the Portfolio routes are mounted as index.ts mounts them, on the real terminal.db.
// Ann makes the first User at /setup and adds Bea; each makes tokens in Settings › Profile (through
// the Web Session the web proxy forwards), and a script calls the API with one, no API_KEY, and
// acts as its User: a read-only one can only read, and a full one can't manage its User's sign-in.
// Revoked, expired and disabled Users' tokens are refused, and a deleted User's go with them.
// API_KEY alone names no User, so it reaches no one's data, only what is shared (#72).

const API_KEY = "api-tokens-test-key";
const ANN_PASSWORD = "ann's own password";
const BEA_PASSWORD = "bea's own password";
const DAY = 24 * 60 * 60 * 1000;

let tmpDir: string;
let db: (typeof import("../db.js"))["db"];
let baseUrl: string;
let close: () => void;
let now = Date.parse("2026-12-14T12:00:00Z");

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-api-tokens-test-"));
  process.env.DATA_DIR = tmpDir;
  process.env.API_KEY = API_KEY;
  ({ db } = await import("../db.js"));
  const auth = await import("../auth.js");
  const { openUserStore } = await import("../userStore.js");
  const { openApiTokenStore } = await import("../apiTokens.js");
  const { openPasskeys, relyingPartyFor } = await import("../passkeys.js");
  const { createSignInThrottle } = await import("../signInThrottle.js");
  const { mountAuthRoutes } = await import("./auth.js");
  const { mountUserRoutes } = await import("./users.js");
  const { mountApiTokenRoutes } = await import("./apiTokens.js");
  const { portfolioRouter } = await import("./portfolio.js");
  const { marketRouter } = await import("./market.js");
  const { openSettingsStore, setSettingsStore } = await import("../config.js");
  const usersData = await import("../usersData.js");
  const { openWorkspaceStore } = await import("../workspace.js");

  setSettingsStore(openSettingsStore(db));
  openWorkspaceStore(db);
  const store = openUserStore(db, { scryptCost: 1024 });
  const tokens = openApiTokenStore(db, { now: () => now });
  auth.setSessionUserLookup((sessionId) => {
    const session = store.checkSession(sessionId);
    return session ? { id: session.user.id, role: session.user.role, mustChangePassword: session.mustChangePassword } : null;
  });
  auth.setApiTokenLookup((token) => {
    const check = tokens.check(token);
    return check ? { id: check.userId, role: check.role, scope: check.scope, mustChangePassword: check.mustChangePassword } : null;
  });

  const app = express();
  app.use(express.json());
  mountAuthRoutes(app, {
    store,
    throttle: createSignInThrottle(),
    passkeys: openPasskeys(db, { relyingParty: relyingPartyFor("http://localhost:3000") }),
  });
  app.use("/api/portfolios", auth.requireApiKey, portfolioRouter);
  // Shared market data, keyless as index.ts mounts it, beside its one owned route (#72).
  app.use("/api", marketRouter);
  mountUserRoutes(app, {
    store,
    startUsersData: (user) => usersData.startUsersData(db, user.id),
    deleteUsersRows: (userId) => usersData.deleteUsersRows(db, userId),
    afterUserDeleted: () => {},
  });
  mountApiTokenRoutes(app, tokens);
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});

afterAll(() => {
  close();
  db.close();
  rmSync(tmpDir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
  delete process.env.API_KEY;
});

/** A call as the web proxy makes it (API_KEY and a Web Session), or as a script does (a token alone). */
async function call(method: string, path: string, { session, token, body }: { session?: string; token?: string; body?: unknown } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : { "X-Api-Key": API_KEY }),
      ...(session ? { "X-Session-Id": session } : {}),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function makeToken(session: string, scope: "read" | "full", expiresInDays: number | null = null) {
  const made = await call("POST", "/api/api-tokens", { session, body: { name: `${scope} script`, scope, expiresInDays } });
  expect(made.status).toBe(201);
  return made.body as { token: { id: number; name: string; scope: string; expiresAt: string | null }; value: string };
}

const portfolioNames = async (token: string) => (await call("GET", "/api/portfolios", { token })).body.map((p: { name: string }) => p.name);

let ann: string;
let bea: string;
let beaId: number;

describe("API Tokens (#68)", () => {
  beforeAll(async () => {
    ann = (await call("POST", "/api/auth", { body: { username: "Ann", password: ANN_PASSWORD } })).body.session.id;
    beaId = (await call("POST", "/api/users", { session: ann, body: { username: "Bea", password: "bea's temporary" } })).body.user.id;
    bea = (await call("POST", "/api/auth/sessions", { body: { username: "Bea", password: "bea's temporary" } })).body.session.id;
    await call("POST", "/api/auth/password", { session: bea, body: { currentPassword: "bea's temporary", newPassword: BEA_PASSWORD } });
    await call("POST", "/api/portfolios", { session: ann, body: { name: "Ann's IRA" } });
  });

  it("makes a token shown once, then lists it without its value, to its User alone", async () => {
    const made = await makeToken(bea, "read", 90);
    expect(made.value).toMatch(/^eldo_/);
    expect(made.token).toMatchObject({ name: "read script", scope: "read", expiresAt: new Date(now + 90 * DAY).toISOString() });
    const listed = await call("GET", "/api/api-tokens", { session: bea });
    expect(listed.status).toBe(200);
    expect(listed.body.tokens).toEqual([made.token]);
    expect(JSON.stringify(listed.body)).not.toContain(made.value);
    expect((await call("GET", "/api/api-tokens", { session: ann })).body.tokens).toEqual([]);
  });

  it("refuses a token it can't read", async () => {
    const bad = (body: unknown) => call("POST", "/api/api-tokens", { session: bea, body });
    expect((await bad({ name: "", scope: "read" })).status).toBe(400);
    expect((await bad({ name: "s", scope: "admin" })).status).toBe(400);
    expect((await bad({ name: "s", scope: "full", expiresInDays: 7 })).status).toBe(400);
  });

  it("acts as its User, with no API_KEY", async () => {
    const beas = await makeToken(bea, "read");
    const anns = await makeToken(ann, "read");
    expect(await portfolioNames(beas.value)).toEqual(["Main"]);
    expect(await portfolioNames(anns.value)).toEqual(["Main", "Ann's IRA"]);
    const used = (await call("GET", "/api/api-tokens", { session: bea })).body.tokens.find((t: { id: number }) => t.id === beas.token.id);
    expect(used.lastUsedAt).toBe(new Date(now).toISOString());
  });

  it("lets a read-only token only read", async () => {
    const { value } = await makeToken(bea, "read");
    const refused = await call("POST", "/api/portfolios", { token: value, body: { name: "Bea's IRA" } });
    expect(refused).toEqual({ status: 403, body: { error: expect.stringContaining("read-only") } });
    expect(await portfolioNames(value)).toEqual(["Main"]);
  });

  it("lets a full token write as its User, but only do what its User can", async () => {
    const { value } = await makeToken(bea, "full");
    expect((await call("POST", "/api/portfolios", { token: value, body: { name: "Bea's IRA" } })).status).toBe(201);
    expect(await portfolioNames(value)).toEqual(["Main", "Bea's IRA"]);
    expect((await call("GET", "/api/users", { token: value })).status).toBe(403);
    const annsFull = await makeToken(ann, "full");
    expect((await call("GET", "/api/users", { token: annsFull.value })).status).toBe(200);
  });

  it("never manages its User's sign-in, even a full one", async () => {
    const { value } = await makeToken(bea, "full");
    expect((await call("GET", "/api/api-tokens", { token: value })).status).toBe(403);
    expect((await call("POST", "/api/api-tokens", { token: value, body: { name: "s", scope: "full" } })).status).toBe(403);
    expect((await call("DELETE", `/api/api-tokens/1`, { token: value })).status).toBe(403);
    expect(
      (await call("POST", "/api/auth/password", { token: value, body: { currentPassword: BEA_PASSWORD, newPassword: "a new password" } })).status
    ).toBe(401);
    // Nor can an Admin's full token reset that Admin's own password from Settings › Users.
    const annsFull = await makeToken(ann, "full");
    const reset = await call("POST", "/api/users/1/password", { token: annsFull.value, body: { password: "taken over!" } });
    expect(reset.status).toBe(403);
    expect((await call("GET", "/api/users", { session: ann })).status).toBe(200);
    // Nor does API_KEY alone, which names no User at all (#72).
    expect((await call("GET", "/api/api-tokens")).status).toBe(401);
  });

  it("refuses API_KEY alone on a User's data, naming API Tokens, and still serves it shared market data (#72)", async () => {
    const { API_KEY_ALONE_ERROR } = await import("../auth.js");
    for (const path of ["/api/portfolios", "/api/credit-spread-candidates", "/api/users"]) {
      expect(await call("GET", path), path).toEqual({ status: 401, body: { error: API_KEY_ALONE_ERROR } });
    }
    expect(API_KEY_ALONE_ERROR).toMatch(/API Tokens/);
    expect((await call("GET", "/api/credit-spread-candidates/latest")).status).toBe(200);
    // The web proxy, which sends API_KEY with the signed-in User's Web Session, is unaffected.
    expect((await call("GET", "/api/portfolios", { session: ann })).status).toBe(200);
  });

  it("refuses an unknown token", async () => {
    const refused = await call("GET", "/api/portfolios", { token: "eldo_not-a-token" });
    expect(refused.status).toBe(401);
  });

  it("leaves a Bearer header that isn't an API Token to API_KEY and the Web Session", async () => {
    const res = await fetch(`${baseUrl}/api/portfolios`, {
      headers: { "X-Api-Key": API_KEY, "X-Session-Id": ann, Authorization: "Bearer some-proxy-token" },
    });
    expect(res.status).toBe(200);
    const without = await fetch(`${baseUrl}/api/portfolios`, { headers: { Authorization: "Bearer some-proxy-token" } });
    expect(without.status).toBe(401);
  });

  it("refuses a revoked token, and revokes only the User's own", async () => {
    const { token, value } = await makeToken(bea, "full");
    expect((await call("DELETE", `/api/api-tokens/${token.id}`, { session: ann })).status).toBe(404);
    expect((await call("GET", "/api/portfolios", { token: value })).status).toBe(200);
    expect((await call("DELETE", `/api/api-tokens/${token.id}`, { session: bea })).status).toBe(204);
    expect((await call("DELETE", `/api/api-tokens/${token.id}`, { session: bea })).status).toBe(404);
    expect((await call("DELETE", "/api/api-tokens/nope", { session: bea })).status).toBe(404);
    expect((await call("GET", "/api/portfolios", { token: value })).status).toBe(401);
  });

  it("refuses an expired token", async () => {
    const { value } = await makeToken(bea, "read", 30);
    expect((await call("GET", "/api/portfolios", { token: value })).status).toBe(200);
    now += 30 * DAY;
    expect((await call("GET", "/api/portfolios", { token: value })).status).toBe(401);
  });

  it("refuses a token whose User must choose their own password", async () => {
    const { value } = await makeToken(bea, "read");
    expect((await call("POST", `/api/users/${beaId}/password`, { session: ann, body: { password: "another temporary" } })).status).toBe(204);
    const refused = await call("GET", "/api/portfolios", { token: value });
    expect(refused).toEqual({ status: 403, body: { error: expect.stringContaining("temporary"), mustChangePassword: true } });
    bea = (await call("POST", "/api/auth/sessions", { body: { username: "Bea", password: "another temporary" } })).body.session.id;
    await call("POST", "/api/auth/password", { session: bea, body: { currentPassword: "another temporary", newPassword: BEA_PASSWORD } });
    expect((await call("GET", "/api/portfolios", { token: value })).status).toBe(200);
  });

  it("ends a disabled User's tokens", async () => {
    const { value } = await makeToken(bea, "full");
    expect((await call("PATCH", `/api/users/${beaId}`, { session: ann, body: { disabled: true } })).status).toBe(200);
    expect((await call("GET", "/api/portfolios", { token: value })).status).toBe(401);
    expect((await call("PATCH", `/api/users/${beaId}`, { session: ann, body: { disabled: false } })).status).toBe(200);
    expect((await call("GET", "/api/portfolios", { token: value })).status).toBe(401);
  });

  it("deletes a deleted User's tokens with them", async () => {
    bea = (await call("POST", "/api/auth/sessions", { body: { username: "Bea", password: BEA_PASSWORD } })).body.session.id;
    const { value } = await makeToken(bea, "full");
    expect((await call("DELETE", `/api/users/${beaId}?confirm=Bea`, { session: ann })).status).toBe(204);
    expect((await call("GET", "/api/portfolios", { token: value })).status).toBe(401);
    expect(db.prepare("SELECT COUNT(*) AS n FROM api_tokens WHERE user_id = ?").get(beaId)).toEqual({ n: 0 });
    expect((await call("GET", "/api/api-tokens", { session: ann })).body.tokens.length).toBeGreaterThan(0);
  });
});
