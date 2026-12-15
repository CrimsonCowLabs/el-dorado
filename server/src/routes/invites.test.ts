import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Sign-up mode Invite (ADR-0021, #70), end to end over real HTTP: the auth API, signing up, the
// Settings, Users and invites APIs and the Portfolio routes, mounted as index.ts mounts them on
// the real terminal.db. Ann, the first Admin, sets Sign-up to Invite and makes invite links; Bea
// opens one, chooses her username and password, and is signed in as a User who isn't an Admin,
// with her own "Main" Portfolio. A link works once, for 7 days, until it is revoked, and only
// while Sign-up is Invite.

const API_KEY = "invites-test-key";
const ANN_PASSWORD = "ann's own password";
const BEA_PASSWORD = "bea's own password";
const DAY = 24 * 60 * 60 * 1000;

let tmpDir: string;
let db: (typeof import("../db.js"))["db"];
let baseUrl: string;
let close: () => void;
let now = Date.parse("2026-12-14T12:00:00Z");

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-invites-test-"));
  process.env.DATA_DIR = tmpDir;
  process.env.API_KEY = API_KEY;
  delete process.env.SIGN_UP_MODE;
  ({ db } = await import("../db.js"));
  const auth = await import("../auth.js");
  const { openUserStore } = await import("../userStore.js");
  const { openInviteStore } = await import("../invites.js");
  const { openPasskeys, relyingPartyFor } = await import("../passkeys.js");
  const { createSignInThrottle } = await import("../signInThrottle.js");
  const { mountAuthRoutes } = await import("./auth.js");
  const { mountSignUpRoutes } = await import("./signUp.js");
  const { mountInviteRoutes } = await import("./invites.js");
  const { mountUserRoutes } = await import("./users.js");
  const { mountSettingsRoutes } = await import("./settings.js");
  const { portfolioRouter } = await import("./portfolio.js");
  const { openSettingsStore, setSettingsStore } = await import("../config.js");
  const usersData = await import("../usersData.js");

  setSettingsStore(openSettingsStore(db));
  const store = openUserStore(db, { scryptCost: 1024 });
  const invites = openInviteStore(db, { now: () => now });
  auth.setSessionUserLookup((sessionId) => {
    const session = store.checkSession(sessionId);
    return session ? { id: session.user.id, role: session.user.role, mustChangePassword: session.mustChangePassword } : null;
  });

  const app = express();
  app.use(express.json());
  mountAuthRoutes(app, {
    store,
    throttle: createSignInThrottle(),
    passkeys: openPasskeys(db, { relyingParty: relyingPartyFor("http://localhost:3000") }),
  });
  mountSignUpRoutes(app, { store, invites, startUsersData: (user) => usersData.startUsersData(db, user.id) });
  app.use("/api/portfolios", auth.requireApiKey, portfolioRouter);
  mountSettingsRoutes(app);
  mountInviteRoutes(app, { invites });
  mountUserRoutes(app, {
    store,
    startUsersData: (user) => usersData.startUsersData(db, user.id),
    deleteUsersRows: (userId) => usersData.deleteUsersRows(db, userId),
    afterUserDeleted: (userId) => usersData.afterUserDeleted(userId),
  });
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

async function call(method: string, path: string, { session, body }: { session?: string; body?: unknown } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      "X-Api-Key": API_KEY,
      ...(session ? { "X-Session-Id": session } : {}),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const signUp = (invite: unknown, username: string, password = BEA_PASSWORD) =>
  call("POST", "/api/auth/sign-up", { body: { username, password, invite } });
const makeInvite = async (session: string) => {
  const made = await call("POST", "/api/users/invites", { session });
  expect(made.status).toBe(201);
  return made.body as { invite: { id: number }; token: string };
};

let ann: string;
let bea: string;

describe("Sign-up mode Invite (#70)", () => {
  it("starts Closed: nobody signs up, and an Admin can't make an invite yet", async () => {
    ann = (await call("POST", "/api/auth", { body: { username: "Ann", password: ANN_PASSWORD } })).body.session.id;
    expect((await call("GET", "/api/auth/sign-up")).body).toEqual({ signUpMode: "closed" });
    expect((await signUp("anything", "bea")).status).toBe(403);
    expect((await call("POST", "/api/users/invites", { session: ann })).status).toBe(409);
  });

  it("lets an Admin set Sign-up to Invite and make an invite link", async () => {
    expect((await call("PUT", "/api/settings", { session: ann, body: { SIGN_UP_MODE: "invite" } })).status).toBe(200);
    expect((await call("GET", "/api/users", { session: ann })).body.signUpMode).toBe("invite");
    const { invite, token } = await makeInvite(ann);
    expect(invite).toMatchObject({ createdBy: "Ann", status: "pending", usedBy: null });
    expect((await call("GET", "/api/users/invites", { session: ann })).body.invites).toEqual([invite]);
    expect((await call("GET", `/api/auth/sign-up?invite=${token}`)).body).toEqual({ signUpMode: "invite", invite: "valid" });
  });

  it("accepting an invite makes a User who isn't an Admin, with a Main Portfolio, and signs them in", async () => {
    const { token } = await makeInvite(ann);
    const signedUp = await signUp(token, " Bea ");
    expect(signedUp.status).toBe(201);
    bea = signedUp.body.session.id;
    expect((await call("GET", "/api/auth/sessions/current", { session: bea })).body).toMatchObject({
      username: "Bea",
      role: "user",
      mustChangePassword: false,
    });
    const portfolios = (await call("GET", "/api/portfolios", { session: bea })).body as Array<{ name: string }>;
    expect(portfolios.map((p) => p.name)).toEqual(["Main"]);
    expect((await call("POST", "/api/auth/sessions", { body: { username: "bea", password: BEA_PASSWORD } })).status).toBe(201);
    const listed = (await call("GET", "/api/users/invites", { session: ann })).body.invites as Array<{ status: string; usedBy: string | null }>;
    expect(listed[0]).toMatchObject({ status: "used", usedBy: "Bea" });
  });

  it("refuses an invite used once already (410)", async () => {
    const { token } = await makeInvite(ann);
    expect((await signUp(token, "cy")).status).toBe(201);
    const again = await signUp(token, "dee");
    expect(again).toEqual({ status: 410, body: { error: expect.stringContaining("already been used") } });
    expect((await call("GET", `/api/auth/sign-up?invite=${token}`)).body.invite).toBe("used");
  });

  it("refuses an invite after 7 days (410)", async () => {
    const { token } = await makeInvite(ann);
    now += 7 * DAY;
    try {
      expect((await call("GET", `/api/auth/sign-up?invite=${token}`)).body.invite).toBe("expired");
      const refused = await signUp(token, "eve");
      expect(refused).toEqual({ status: 410, body: { error: expect.stringContaining("expired") } });
    } finally {
      now -= 7 * DAY;
    }
  });

  it("refuses a revoked invite (410), and 404s revoking one that isn't there", async () => {
    const { invite, token } = await makeInvite(ann);
    expect((await call("DELETE", `/api/users/invites/${invite.id}`, { session: ann })).status).toBe(204);
    expect((await call("DELETE", `/api/users/invites/${invite.id}`, { session: ann })).status).toBe(404);
    expect((await call("GET", `/api/auth/sign-up?invite=${token}`)).body.invite).toBe("unknown");
    expect((await signUp(token, "fay")).status).toBe(410);
    expect((await signUp(undefined, "fay")).status).toBe(410);
  });

  it("keeps an invite unused when the username is taken or the password too short", async () => {
    const { token } = await makeInvite(ann);
    expect((await signUp(token, "ANN")).status).toBe(409);
    expect((await signUp(token, "gus", "short")).status).toBe(400);
    expect((await call("GET", `/api/auth/sign-up?invite=${token}`)).body.invite).toBe("valid");
    expect((await signUp(token, "gus")).status).toBe(201);
  });

  it("stops every invite working once Sign-up is Closed again", async () => {
    const { token } = await makeInvite(ann);
    expect((await call("PUT", "/api/settings", { session: ann, body: { SIGN_UP_MODE: "closed" } })).status).toBe(200);
    expect((await call("GET", `/api/auth/sign-up?invite=${token}`)).body).toEqual({ signUpMode: "closed", invite: "unknown" });
    expect((await signUp(token, "hal")).status).toBe(403);
    expect((await call("PUT", "/api/settings", { session: ann, body: { SIGN_UP_MODE: "invite" } })).status).toBe(200);
    expect((await signUp(token, "hal")).status).toBe(201);
  });

  it("refuses every User who isn't an Admin the invites API", async () => {
    expect((await call("GET", "/api/users/invites", { session: bea })).status).toBe(403);
    expect((await call("POST", "/api/users/invites", { session: bea })).status).toBe(403);
    expect((await call("DELETE", "/api/users/invites/1", { session: bea })).status).toBe(403);
    expect((await call("PUT", "/api/settings", { session: bea, body: { SIGN_UP_MODE: "closed" } })).status).toBe(403);
  });
});
