import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Sign-up mode Open (ADR-0021, #71), end to end over real HTTP: the auth API, signing up, and the
// Settings, Users and Portfolio routes, mounted as index.ts mounts them on the real terminal.db.
// Ann, the first Admin, sets Sign-up to Open; then anyone signs up with no invite and is a User
// who isn't an Admin, with their own "Main" Portfolio. Each client address may try 5 an hour,
// told apart only under TRUST_PROXY, and an Admin's maximum number of Users stops sign-up once
// it is reached.

const API_KEY = "open-sign-up-test-key";
const ANN_PASSWORD = "ann's own password";
const PASSWORD = "a password of my own";
const HOUR = 60 * 60 * 1000;

let tmpDir: string;
let db: (typeof import("../db.js"))["db"];
/** The API as index.ts mounts it, without TRUST_PROXY: every caller has the same address. */
let baseUrl: string;
/** The same, with TRUST_PROXY=1: X-Forwarded-For names the caller. */
let trustingUrl: string;
const closers: Array<() => void> = [];
let now = Date.parse("2026-12-14T12:00:00Z");

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-open-sign-up-test-"));
  process.env.DATA_DIR = tmpDir;
  process.env.API_KEY = API_KEY;
  delete process.env.SIGN_UP_MODE;
  delete process.env.MAX_USERS;
  ({ db } = await import("../db.js"));
  const auth = await import("../auth.js");
  const { openUserStore } = await import("../userStore.js");
  const { openInviteStore } = await import("../invites.js");
  const { openPasskeys, relyingPartyFor } = await import("../passkeys.js");
  const { createSignInThrottle } = await import("../signInThrottle.js");
  const { windowLimit } = await import("../rateLimit.js");
  const { mountAuthRoutes } = await import("./auth.js");
  const { mountSignUpRoutes, OPEN_SIGN_UPS_PER_HOUR } = await import("./signUp.js");
  const { mountUserRoutes } = await import("./users.js");
  const { mountSettingsRoutes } = await import("./settings.js");
  const { portfolioRouter } = await import("./portfolio.js");
  const { openSettingsStore, setSettingsStore } = await import("../config.js");
  const usersData = await import("../usersData.js");

  setSettingsStore(openSettingsStore(db));
  const store = openUserStore(db, { scryptCost: 1024 });
  const invites = openInviteStore(db);
  auth.setSessionUserLookup((sessionId) => {
    const session = store.checkSession(sessionId);
    return session ? { id: session.user.id, role: session.user.role, mustChangePassword: session.mustChangePassword } : null;
  });
  const startUsersData = (user: { id: number }) => usersData.startUsersData(db, user.id);

  const listen = async (app: express.Express) => {
    const server = app.listen(0);
    await new Promise((r) => server.once("listening", r));
    closers.push(() => server.close());
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };

  const app = express();
  app.use(express.json());
  mountAuthRoutes(app, {
    store,
    throttle: createSignInThrottle(),
    passkeys: openPasskeys(db, { relyingParty: relyingPartyFor("http://localhost:3000") }),
  });
  mountSignUpRoutes(app, {
    store,
    invites,
    startUsersData,
    openLimit: windowLimit({ windowMs: HOUR, max: OPEN_SIGN_UPS_PER_HOUR, now: () => now }),
  });
  app.use("/api/portfolios", auth.requireApiKey, portfolioRouter);
  mountSettingsRoutes(app);
  mountUserRoutes(app, {
    store,
    startUsersData,
    deleteUsersRows: (userId) => usersData.deleteUsersRows(db, userId),
    afterUserDeleted: (userId) => usersData.afterUserDeleted(userId),
  });
  baseUrl = await listen(app);

  const trusting = express();
  trusting.set("trust proxy", 1);
  trusting.use(express.json());
  mountSignUpRoutes(trusting, {
    store,
    invites,
    startUsersData,
    openLimit: windowLimit({ windowMs: HOUR, max: OPEN_SIGN_UPS_PER_HOUR, now: () => now }),
  });
  trustingUrl = await listen(trusting);
});

afterAll(() => {
  for (const close of closers) close();
  db.close();
  rmSync(tmpDir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
  delete process.env.API_KEY;
});

async function call(
  method: string,
  path: string,
  { session, body, url = baseUrl, forwardedFor }: { session?: string; body?: unknown; url?: string; forwardedFor?: string } = {}
) {
  const res = await fetch(`${url}${path}`, {
    method,
    headers: {
      "X-Api-Key": API_KEY,
      ...(session ? { "X-Session-Id": session } : {}),
      ...(forwardedFor ? { "X-Forwarded-For": forwardedFor } : {}),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, retryAfter: res.headers.get("retry-after") };
}

const signUp = (username: string, { password = PASSWORD, url, forwardedFor }: { password?: string; url?: string; forwardedFor?: string } = {}) =>
  call("POST", "/api/auth/sign-up", { body: { username, password }, url, forwardedFor });
const setSetting = (body: Record<string, string>) => call("PUT", "/api/settings", { session: ann, body });
/** Starts the next hour, so every address may try 5 more. */
const nextHour = () => {
  now += HOUR;
};

let ann: string;

describe("Sign-up mode Open (#71)", () => {
  it("lets nobody sign up without an invite until an Admin sets Sign-up to Open", async () => {
    ann = (await call("POST", "/api/auth", { body: { username: "Ann", password: ANN_PASSWORD } })).body.session.id;
    expect((await call("GET", "/api/auth/sign-up")).body).toEqual({ signUpMode: "closed" });
    expect((await signUp("bea")).status).toBe(403);
    expect((await setSetting({ SIGN_UP_MODE: "invite" })).status).toBe(200);
    expect((await call("GET", "/api/auth/sign-up")).body).toEqual({ signUpMode: "invite" });
    expect((await signUp("bea")).status).toBe(410);
  });

  it("lets anyone sign up once it is Open, as a User who isn't an Admin, with a Main Portfolio", async () => {
    expect((await setSetting({ SIGN_UP_MODE: "open" })).status).toBe(200);
    expect((await call("GET", "/api/users", { session: ann })).body).toMatchObject({
      signUpMode: "open",
      maxUsers: { value: null, editable: true },
    });
    expect((await call("GET", "/api/auth/sign-up")).body).toEqual({ signUpMode: "open", full: false });
    const signedUp = await signUp(" Bea ");
    expect(signedUp.status).toBe(201);
    const bea = signedUp.body.session.id as string;
    expect((await call("GET", "/api/auth/sessions/current", { session: bea })).body).toMatchObject({
      username: "Bea",
      role: "user",
      mustChangePassword: false,
    });
    const portfolios = (await call("GET", "/api/portfolios", { session: bea })).body as Array<{ name: string }>;
    expect(portfolios.map((p) => p.name)).toEqual(["Main"]);
    // Open sign-up gives no Admin powers, nor any way to change Sign-up.
    expect((await call("PUT", "/api/settings", { session: bea, body: { SIGN_UP_MODE: "closed" } })).status).toBe(403);
    expect((await call("GET", "/api/users", { session: bea })).status).toBe(403);
  });

  it("ignores an invite while Open: none is needed", async () => {
    nextHour();
    const res = await call("POST", "/api/auth/sign-up", { body: { username: "cy", password: PASSWORD, invite: "not-a-real-invite" } });
    expect(res.status).toBe(201);
    expect((await call("GET", "/api/auth/sign-up?invite=anything")).body).toEqual({ signUpMode: "open", invite: "unknown", full: false });
  });

  it("allows 5 tries an hour from one address, shared by every caller without TRUST_PROXY", async () => {
    nextHour();
    // A taken username counts as a try (its password was hashed); a refused password doesn't.
    expect((await signUp("ANN")).status).toBe(409);
    expect((await signUp("dee", { password: "short" })).status).toBe(400);
    for (const name of ["dee", "eve", "fay", "gus"]) expect((await signUp(name)).status).toBe(201);
    // Without TRUST_PROXY, X-Forwarded-For is ignored: everyone shares the web app's address.
    const refused = await signUp("hal", { forwardedFor: "203.0.113.9" });
    expect(refused.status).toBe(429);
    expect(refused.body.error).toMatch(/Try again later/);
    expect(Number(refused.retryAfter)).toBeGreaterThan(0);
    expect((await call("POST", "/api/auth/sessions", { body: { username: "hal", password: PASSWORD } })).status).toBe(401);
    nextHour();
    expect((await signUp("hal")).status).toBe(201);
  });

  it("counts each client address on its own under TRUST_PROXY", async () => {
    nextHour();
    const from = (forwardedFor: string) => (username: string) => signUp(username, { url: trustingUrl, forwardedFor });
    const first = from("198.51.100.1");
    const second = from("198.51.100.2");
    for (const name of ["ivy1", "ivy2", "ivy3", "ivy4", "ivy5"]) expect((await first(name)).status).toBe(201);
    expect((await first("ivy6")).status).toBe(429);
    expect((await second("jo")).status).toBe(201);
  });

  it("stops sign-up once the maximum number of Users is reached", async () => {
    nextHour();
    expect((await setSetting({ MAX_USERS: "0" })).status).toBe(400);
    expect((await setSetting({ MAX_USERS: "lots" })).status).toBe(400);
    const count = ((await call("GET", "/api/users", { session: ann })).body.users as unknown[]).length;
    expect((await setSetting({ MAX_USERS: String(count + 1) })).status).toBe(200);
    expect((await call("GET", "/api/users", { session: ann })).body.maxUsers).toEqual({ value: count + 1, editable: true });
    expect((await call("GET", "/api/auth/sign-up")).body).toEqual({ signUpMode: "open", full: false });
    expect((await signUp("kit")).status).toBe(201);
    expect((await call("GET", "/api/auth/sign-up")).body).toEqual({ signUpMode: "open", full: true });
    const refused = await signUp("lee");
    expect(refused.status).toBe(403);
    expect(refused.body.error).toMatch(/as many Users/);
    // A refusal for being full uses none of the address's tries.
    expect((await setSetting({ MAX_USERS: "" })).status).toBe(200);
    for (const name of ["lee", "max", "ned", "oli"]) expect((await signUp(name)).status).toBe(201);
  });

  it("lets only one of two sign-ups racing for the last place in", async () => {
    nextHour();
    const count = ((await call("GET", "/api/users", { session: ann })).body.users as unknown[]).length;
    expect((await setSetting({ MAX_USERS: String(count + 1) })).status).toBe(200);
    // Both pass the first check and hash their passwords at once; the check in the transaction decides.
    const raced = await Promise.all([signUp("rae"), signUp("sid")]);
    expect(raced.map((r) => r.status).sort()).toEqual([201, 403]);
    expect(((await call("GET", "/api/users", { session: ann })).body.users as unknown[]).length).toBe(count + 1);
    expect((await setSetting({ MAX_USERS: "" })).status).toBe(200);
  });

  it("still lets an Admin add Users beyond the maximum", async () => {
    const count = ((await call("GET", "/api/users", { session: ann })).body.users as unknown[]).length;
    expect((await setSetting({ MAX_USERS: String(count) })).status).toBe(200);
    expect((await call("POST", "/api/users", { session: ann, body: { username: "pam", password: "temporary password" } })).status).toBe(201);
    expect((await setSetting({ MAX_USERS: "" })).status).toBe(200);
  });

  it("stops Open sign-up as soon as Sign-up is Closed or Invite again", async () => {
    nextHour();
    expect((await setSetting({ SIGN_UP_MODE: "closed" })).status).toBe(200);
    expect((await signUp("quinn")).status).toBe(403);
    expect((await setSetting({ SIGN_UP_MODE: "invite" })).status).toBe(200);
    expect((await signUp("quinn")).status).toBe(410);
    expect((await setSetting({ SIGN_UP_MODE: "open" })).status).toBe(200);
    expect((await signUp("quinn")).status).toBe(201);
  });
});
