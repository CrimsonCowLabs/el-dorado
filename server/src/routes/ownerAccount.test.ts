import Database from "better-sqlite3";
import express from "express";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { openOwnerAccountStore, type OwnerAccountStore } from "../ownerAccount.js";
import { openPasskeys, relyingPartyFor, type Passkeys } from "../passkeys.js";
import { createSoftAuthenticator, type SoftAuthenticator } from "../passkeys.testSupport.js";
import { createSignInThrottle } from "../signInThrottle.js";

// The Owner Account HTTP API (#17), over real HTTP with the real requireApiKey. Only the web
// app calls it: it holds the API key, keeps the session id in a cookie, and gates every page
// and proxied /api call on it. auth.ts resolves the API key at import time (and db.ts opens
// DATA_DIR), so both are set before the routes are dynamically imported.

const API_KEY = "test-api-key";
const ORIGINAL_ENV = { ...process.env };
let tmpDir: string;
let mountOwnerAccountRoutes: (typeof import("./ownerAccount.js"))["mountOwnerAccountRoutes"];
let sqlite: Database.Database;
let store: OwnerAccountStore;
let passkeys: Passkeys;
let app: express.Express;
const RELYING_PARTY = { id: "eldorado.tail1234.ts.net", origin: "https://eldorado.tail1234.ts.net" };

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-owner-account-test-"));
  process.env.DATA_DIR = tmpDir;
  process.env.API_KEY = API_KEY;
  ({ mountOwnerAccountRoutes } = await import("./ownerAccount.js"));
});

afterAll(() => {
  rmSync(tmpDir, { recursive: true, force: true });
  process.env = { ...ORIGINAL_ENV };
});

beforeEach(() => {
  sqlite = new Database(":memory:");
  store = openOwnerAccountStore(sqlite, { scryptCost: 1024 });
  passkeys = openPasskeys(sqlite, { relyingParty: relyingPartyFor(RELYING_PARTY.origin) });
  app = express();
  app.use(express.json());
  mountOwnerAccountRoutes(app, { store, throttle: createSignInThrottle({ maxFailures: 3 }), passkeys });
});

afterEach(() => sqlite.close());

async function call(
  method: string,
  path: string,
  { body, headers = {}, apiKey = true }: { body?: unknown; headers?: Record<string, string>; apiKey?: boolean } = {}
) {
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
      method,
      headers: {
        ...(apiKey ? { "x-api-key": API_KEY } : {}),
        ...headers,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, headers: res.headers, text, body: text ? JSON.parse(text) : undefined };
  } finally {
    server.close();
  }
}

const createAccount = (username = "aaron", password = "correct horse battery") =>
  call("POST", "/api/owner-account", { body: { username, password } });
const signIn = (username: string, password: string) =>
  call("POST", "/api/owner-account/sessions", { body: { username, password } });
const checkSession = (id: string) =>
  call("GET", "/api/owner-account/sessions/current", { headers: { "x-session-id": id } });

describe("who can call the Owner Account API", () => {
  it("answers 401 without the API key, and creates nothing", async () => {
    expect((await call("GET", "/api/owner-account", { apiKey: false })).status).toBe(401);
    const res = await call("POST", "/api/owner-account", {
      apiKey: false,
      body: { username: "aaron", password: "correct horse battery" },
    });
    expect(res.status).toBe(401);
    expect(store.exists()).toBe(false);
  });
});

describe("creating the Owner Account", () => {
  it("reports no account on a fresh install", async () => {
    expect((await call("GET", "/api/owner-account")).body).toEqual({ exists: false });
  });

  it("creates the account and opens a Web Session for it", async () => {
    const res = await createAccount();
    expect(res.status).toBe(201);
    expect(res.body.session.id).toEqual(expect.any(String));
    expect((await checkSession(res.body.session.id)).status).toBe(200);
    expect((await call("GET", "/api/owner-account")).body).toEqual({ exists: true });
  });

  it("refuses a second account", async () => {
    await createAccount();
    const res = await createAccount("mallory", "another password");
    expect(res.status).toBe(409);
    expect((await signIn("mallory", "another password")).status).toBe(401);
  });

  it("refuses a blank username or a password shorter than 8 characters", async () => {
    expect((await createAccount("  ", "correct horse battery")).status).toBe(400);
    expect((await createAccount("aaron", "short")).status).toBe(400);
    expect(store.exists()).toBe(false);
  });

  it("never returns the password or its hash", async () => {
    const created = await createAccount();
    const responses = [
      created,
      await call("GET", "/api/owner-account"),
      await signIn("aaron", "correct horse battery"),
      await checkSession(created.body.session.id),
    ];
    const hash = (sqlite.prepare("SELECT password_hash FROM owner_account").get() as { password_hash: string })
      .password_hash;
    for (const res of responses) {
      expect(res.text).not.toContain("correct horse battery");
      expect(res.text).not.toContain(hash.split("$").at(-1));
      expect(res.text).not.toMatch(/scrypt/);
    }
  });
});

describe("signing in", () => {
  beforeEach(async () => {
    await createAccount();
  });

  it("opens a Web Session for the right username and password", async () => {
    const res = await signIn("aaron", "correct horse battery");
    expect(res.status).toBe(201);
    expect(res.body.session).toEqual({ id: expect.any(String), expiresAt: expect.any(String) });
    expect((await checkSession(res.body.session.id)).body).toEqual({ expiresAt: res.body.session.expiresAt });
  });

  it("refuses a wrong password and a wrong username with the same message", async () => {
    const wrongPassword = await signIn("aaron", "wrong password");
    const wrongUsername = await signIn("someone", "correct horse battery");
    expect(wrongPassword.status).toBe(401);
    expect(wrongUsername.status).toBe(401);
    expect(wrongPassword.body).toEqual(wrongUsername.body);
    expect(wrongPassword.body.session).toBeUndefined();
  });

  it("limits repeated failures, refusing even the right password until the wait is over", async () => {
    for (let i = 0; i < 3; i++) expect((await signIn("aaron", "wrong password")).status).toBe(401);
    const limited = await signIn("aaron", "correct horse battery");
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(limited.body.session).toBeUndefined();
  });

  it("counts guesses sent at the same time, so a burst gets no more than the limit", async () => {
    const results = await Promise.all(Array.from({ length: 10 }, () => signIn("aaron", "wrong password")));
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((s) => s === 401)).toHaveLength(3);
    expect(statuses.filter((s) => s === 429)).toHaveLength(7);
  });
});

describe("Web Sessions", () => {
  it("refuses a missing or unknown session id", async () => {
    expect((await call("GET", "/api/owner-account/sessions/current")).status).toBe(401);
    expect((await checkSession("nope")).status).toBe(401);
  });

  it("signing out ends the session, so its id no longer works", async () => {
    const { session } = (await createAccount()).body;
    const res = await call("DELETE", "/api/owner-account/sessions/current", { headers: { "x-session-id": session.id } });
    expect(res.status).toBe(204);
    expect((await checkSession(session.id)).status).toBe(401);
  });
});

describe("passkeys (#18)", () => {
  const { origin, id: rpId } = RELYING_PARTY;
  let sessionId: string;

  beforeEach(async () => {
    sessionId = (await createAccount()).body.session.id;
  });

  const signedIn = (id = sessionId) => ({ "x-session-id": id });
  const registrationOptions = (headers: Record<string, string> = signedIn()) =>
    call("POST", "/api/owner-account/passkeys/options", { body: {}, headers });
  const signInOptions = () => call("POST", "/api/owner-account/sessions/passkey/options", { body: {} });

  async function registerPasskey(authenticator = createSoftAuthenticator()) {
    const options = await registrationOptions();
    expect(options.status).toBe(200);
    const res = await call("POST", "/api/owner-account/passkeys", {
      body: { response: authenticator.register({ challenge: options.body.challenge, origin, rpId }) },
      headers: signedIn(),
    });
    expect(res.status).toBe(201);
    return authenticator;
  }

  async function passkeySignIn(authenticator: SoftAuthenticator, signedOrigin = origin) {
    const options = await signInOptions();
    expect(options.status).toBe(200);
    return call("POST", "/api/owner-account/sessions/passkey", {
      body: { response: authenticator.signIn({ challenge: options.body.challenge, origin: signedOrigin, rpId }) },
    });
  }

  it("reports whether passkeys can work at the web origin, and whether one is registered", async () => {
    expect((await call("GET", "/api/owner-account/passkeys")).body).toEqual({ available: true, origin, registered: false });
    await registerPasskey();
    expect((await call("GET", "/api/owner-account/passkeys")).body).toEqual({ available: true, origin, registered: true });
  });

  it("registers a passkey only for a signed-in session", async () => {
    expect((await registrationOptions({})).status).toBe(401);
    expect((await registrationOptions(signedIn("nope"))).status).toBe(401);
    const options = await registrationOptions();
    const response = createSoftAuthenticator().register({ challenge: options.body.challenge, origin, rpId });
    expect((await call("POST", "/api/owner-account/passkeys", { body: { response } })).status).toBe(401);
    expect(passkeys.status().registered).toBe(false);
  });

  it("names the Owner Account in the registration options", async () => {
    const options = await registrationOptions();
    expect(options.body.user.name).toBe("aaron");
    expect(options.body.rp.id).toBe(rpId);
  });

  it("signs in with a registered passkey, opening the same kind of Web Session as a password", async () => {
    const authenticator = await registerPasskey();
    const res = await passkeySignIn(authenticator);
    expect(res.status).toBe(201);
    expect(res.body.session).toEqual({ id: expect.any(String), expiresAt: expect.any(String) });
    expect((await checkSession(res.body.session.id)).status).toBe(200);
  });

  it("refuses a registration made for another origin", async () => {
    const options = await registrationOptions();
    const response = createSoftAuthenticator().register({
      challenge: options.body.challenge,
      origin: "https://evil.example",
      rpId,
    });
    const res = await call("POST", "/api/owner-account/passkeys", { body: { response }, headers: signedIn() });
    expect(res.status).toBe(400);
    expect(passkeys.status().registered).toBe(false);
  });

  it("refuses a sign-in made for another origin", async () => {
    const res = await passkeySignIn(await registerPasskey(), "https://evil.example");
    expect(res.status).toBe(401);
    expect(res.body.session).toBeUndefined();
  });

  it("refuses a replayed sign-in", async () => {
    const authenticator = await registerPasskey();
    const options = await signInOptions();
    const response = authenticator.signIn({ challenge: options.body.challenge, origin, rpId });
    expect((await call("POST", "/api/owner-account/sessions/passkey", { body: { response } })).status).toBe(201);
    expect((await call("POST", "/api/owner-account/sessions/passkey", { body: { response } })).status).toBe(401);
  });

  it("isn't held back by the password sign-in limit", async () => {
    const authenticator = await registerPasskey();
    for (let i = 0; i < 3; i++) await signIn("aaron", "wrong password");
    expect((await signIn("aaron", "correct horse battery")).status).toBe(429);
    expect((await passkeySignIn(authenticator)).status).toBe(201);
  });

  it("answers 409 for options when the web origin can't use passkeys", async () => {
    app = express();
    app.use(express.json());
    mountOwnerAccountRoutes(app, {
      store,
      throttle: createSignInThrottle(),
      passkeys: openPasskeys(sqlite, { relyingParty: relyingPartyFor("http://192.168.1.20:3000") }),
    });
    const status = await call("GET", "/api/owner-account/passkeys");
    expect(status.body).toMatchObject({ available: false, registered: false });
    expect(status.body.reason).toMatch(/IP address/);
    expect((await signInOptions()).status).toBe(409);
    expect((await registrationOptions()).status).toBe(409);
  });
});
