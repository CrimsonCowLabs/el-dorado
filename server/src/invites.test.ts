import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { INVITE_TTL_MS, InviteUnusableError, openInviteStore, type InviteStore } from "./invites.js";
import { openUserStore, type UserStore } from "./userStore.js";

// Invites (ADR-0021, #70): an Admin's single-use links, valid for 7 days, each letting one person
// choose a username and password and become a User. Kept only as a hash, and revocable.

let sqlite: Database.Database;
let now: number;
let invites: InviteStore;
let users: UserStore;
let annId: number;

const DAY = 24 * 60 * 60 * 1000;

beforeEach(async () => {
  sqlite = new Database(":memory:");
  now = Date.parse("2026-12-14T12:00:00Z");
  users = openUserStore(sqlite, { now: () => now, scryptCost: 1024 });
  invites = openInviteStore(sqlite, { now: () => now });
  annId = (await users.create("ann", "ann's password")).id;
});

afterEach(() => sqlite.close());

/** Accepts the invite as UserStore.signUp would: the User and the invite's use in one transaction. */
const accept = (token: string, username: string) =>
  users.signUp(username, "a password of theirs", (user) => invites.use(token, user.id));

describe("the InviteStore", () => {
  it("makes an invite valid for 7 days, kept only as a hash", () => {
    const { invite, token } = invites.create(annId);
    expect(INVITE_TTL_MS).toBe(7 * DAY);
    expect(token.length).toBeGreaterThan(40);
    expect(invite).toEqual({
      id: expect.any(Number),
      createdBy: "ann",
      createdAt: "2026-12-14T12:00:00.000Z",
      expiresAt: "2026-12-21T12:00:00.000Z",
      status: "pending",
      usedBy: null,
    });
    expect(invites.status(token)).toBe("valid");
    const stored = JSON.stringify(sqlite.prepare("SELECT * FROM invites").all());
    expect(stored).not.toContain(token);
  });

  it("makes a different token every time", () => {
    expect(invites.create(annId).token).not.toBe(invites.create(annId).token);
  });

  it("calls an unknown or empty token unknown", () => {
    invites.create(annId);
    expect(invites.status("not-a-token")).toBe("unknown");
    expect(invites.status("")).toBe("unknown");
  });

  describe("expiry", () => {
    it("works until 7 days have passed, and not after", async () => {
      const { token } = invites.create(annId);
      now += 7 * DAY - 1;
      expect(invites.status(token)).toBe("valid");
      now += 1;
      expect(invites.status(token)).toBe("expired");
      await expect(accept(token, "bea")).rejects.toThrow(InviteUnusableError);
      expect(users.byUsername("bea")).toBeUndefined();
      expect(invites.list()[0].status).toBe("expired");
    });
  });

  describe("reuse", () => {
    it("makes one User, then refuses the same invite again", async () => {
      const { token } = invites.create(annId);
      const bea = await accept(token, "bea");
      expect(bea).toMatchObject({ username: "bea", role: "user" });
      expect(invites.status(token)).toBe("used");
      expect(invites.list()[0]).toMatchObject({ status: "used", usedBy: "bea" });

      const refused = accept(token, "cy");
      await expect(refused).rejects.toThrow(InviteUnusableError);
      await expect(refused).rejects.toMatchObject({ status: "used" });
      expect(users.byUsername("cy")).toBeUndefined();
    });

    it("lets only one of two people accepting at once in", async () => {
      const { token } = invites.create(annId);
      const results = await Promise.allSettled([accept(token, "bea"), accept(token, "cy")]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(users.list().map((u) => u.username).filter((n) => n !== "ann")).toHaveLength(1);
    });

    it("stays unused when the username is taken, so the person can choose another", async () => {
      const { token } = invites.create(annId);
      await expect(accept(token, "ANN")).rejects.toThrow("Another User has that username.");
      expect(invites.status(token)).toBe("valid");
      await accept(token, "bea");
      expect(invites.status(token)).toBe("used");
    });
  });

  describe("revocation", () => {
    it("ends an invite before it is used", async () => {
      const { invite, token } = invites.create(annId);
      expect(invites.revoke(invite.id)).toBe(true);
      expect(invites.status(token)).toBe("unknown");
      await expect(accept(token, "bea")).rejects.toThrow(InviteUnusableError);
      expect(users.byUsername("bea")).toBeUndefined();
      expect(invites.list()).toEqual([]);
    });

    it("answers false for an invite that doesn't exist", () => {
      expect(invites.revoke(999)).toBe(false);
    });

    it("leaves the User an invite made when it is removed from the list afterwards", async () => {
      const { invite, token } = invites.create(annId);
      await accept(token, "bea");
      expect(invites.revoke(invite.id)).toBe(true);
      expect(users.byUsername("bea")).toBeDefined();
    });
  });

  it("lists every invite, newest first", () => {
    const first = invites.create(annId).invite;
    now += DAY;
    const second = invites.create(annId).invite;
    expect(invites.list().map((i) => i.id)).toEqual([second.id, first.id]);
  });

  it("makes a User who chose their own password, with nothing to change at sign-in", async () => {
    const { token } = invites.create(annId);
    const bea = await accept(token, "bea");
    expect(users.list().find((u) => u.id === bea.id)).toMatchObject({ role: "user", mustChangePassword: false, disabled: false });
    expect(await users.verify("bea", "a password of theirs")).toMatchObject({ id: bea.id });
  });
});
