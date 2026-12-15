import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  AdminRequiredError,
  FirstUserExistsError,
  NoSuchUserError,
  UsernameTakenError,
  lastAdminProblem,
  openUserStore,
  type UserStore,
} from "./userStore.js";

// The Users (ADR-0021, #60), who replaced the Owner Account (#17): the username and password that sign in
// to the web app, and the Web Sessions a sign-in opens, each a User's. Low scrypt cost keeps
// these tests fast; the format and the checks are the same at the real cost.

let sqlite: Database.Database;
let now: number;
let store: UserStore;

const AARON = { id: 1, username: "aaron", role: "admin" };

beforeEach(() => {
  sqlite = new Database(":memory:");
  now = Date.parse("2026-12-08T12:00:00Z");
  store = openUserStore(sqlite, { now: () => now, scryptCost: 1024, sessionTtlMs: 60_000 });
});

afterEach(() => sqlite.close());

/** A second User, put straight in the table: nothing makes one yet but the test. */
function addUser(id: number, username: string) {
  sqlite
    .prepare("INSERT INTO users (id, username, password_hash, role, created_at, password_changed_at) VALUES (?, ?, 'x', 'user', 'now', 'now')")
    .run(id, username);
}

describe("the UserStore", () => {
  it("doesn't exist on a fresh database", () => {
    expect(store.exists()).toBe(false);
    expect(store.firstAdmin()).toBeUndefined();
  });

  it("is created once, and a second account is refused", async () => {
    await store.create("aaron", "correct horse battery");
    expect(store.exists()).toBe(true);
    await expect(store.create("mallory", "another password")).rejects.toBeInstanceOf(FirstUserExistsError);
    expect(await store.verify("mallory", "another password")).toBeNull();
  });

  it("is the first User, an Admin (ADR-0021)", async () => {
    expect(await store.create("aaron", "correct horse battery")).toEqual(AARON);
    expect(store.user(1)).toEqual(AARON);
    expect(store.firstAdmin()).toEqual(AARON);
    expect(store.user(2)).toBeUndefined();
  });

  it("verifies only the right username and password", async () => {
    await store.create("aaron", "correct horse battery");
    expect(await store.verify("aaron", "correct horse battery")).toEqual(AARON);
    expect(await store.verify("aaron", "wrong password")).toBeNull();
    expect(await store.verify("someone", "correct horse battery")).toBeNull();
  });

  it("compares usernames case-insensitively, and keeps them unique that way", async () => {
    await store.create("Aaron", "correct horse battery");
    expect(await store.verify(" aaron ", "correct horse battery")).toMatchObject({ id: 1, username: "Aaron" });
    expect(() => addUser(2, "AARON")).toThrow(/UNIQUE/);
  });

  it("verifies nothing before the account exists", async () => {
    expect(await store.verify("aaron", "anything")).toBeNull();
  });

  it("stores the password only as a salted scrypt hash", async () => {
    await store.create("aaron", "correct horse battery");
    const row = sqlite.prepare("SELECT * FROM users").get() as Record<string, unknown>;
    const stored = JSON.stringify(row);
    expect(stored).not.toContain("correct horse battery");
    expect(row.password_hash).toMatch(/^scrypt\$/);

    // A second database with the same password gets a different hash: the salt is random.
    const other = new Database(":memory:");
    await openUserStore(other, { scryptCost: 1024 }).create("aaron", "correct horse battery");
    const otherHash = (other.prepare("SELECT password_hash FROM users").get() as { password_hash: string })
      .password_hash;
    other.close();
    expect(otherHash).not.toBe(row.password_hash);
  });

  it("changes the password, which ends every Web Session", async () => {
    await store.create("aaron", "correct horse battery");
    const session = store.createSession(1);
    await store.setPassword(1, "a brand new password");
    expect(await store.verify("aaron", "correct horse battery")).toBeNull();
    expect(await store.verify("aaron", "a brand new password")).toMatchObject({ username: "aaron" });
    expect(store.checkSession(session.id)).toBeNull();
  });

  it("keeps existing rows of the database it is opened on", () => {
    const existing = new Database(":memory:");
    existing.exec("CREATE TABLE portfolios (id INTEGER PRIMARY KEY, name TEXT)");
    existing.prepare("INSERT INTO portfolios (name) VALUES ('Main')").run();
    const upgraded = openUserStore(existing);
    expect(upgraded.exists()).toBe(false);
    expect(existing.prepare("SELECT name FROM portfolios").all()).toEqual([{ name: "Main" }]);
    existing.close();
  });
});

describe("Web Sessions", () => {
  beforeEach(async () => {
    await store.create("aaron", "correct horse battery");
  });

  it("opens a session with an opaque random id that checks out until it expires", () => {
    const a = store.createSession(1);
    const b = store.createSession(1);
    expect(a.id).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a.id).not.toBe(b.id);
    expect(store.checkSession(a.id)).toEqual({ expiresAt: new Date(now + 60_000).toISOString(), user: AARON, mustChangePassword: false });

    now += 60_000;
    expect(store.checkSession(a.id)).toBeNull();
  });

  it("refuses an id it never issued", () => {
    expect(store.checkSession("not-a-session")).toBeNull();
    expect(store.checkSession("")).toBeNull();
  });

  it("ends a session so its id no longer works", () => {
    const session = store.createSession(1);
    const other = store.createSession(1);
    store.endSession(session.id);
    expect(store.checkSession(session.id)).toBeNull();
    expect(store.checkSession(other.id)).not.toBeNull();
  });

  it("ends every other session, keeping the one given", () => {
    const current = store.createSession(1);
    const laptop = store.createSession(1);
    const phone = store.createSession(1);
    expect(store.endOtherSessions(current.id)).toBe(2);
    expect(store.checkSession(current.id)).not.toBeNull();
    expect(store.checkSession(laptop.id)).toBeNull();
    expect(store.checkSession(phone.id)).toBeNull();
  });

  it("changes the password from a session, ending every other session but that one", async () => {
    const current = store.createSession(1);
    const other = store.createSession(1);
    await store.changePassword(1, "a brand new password", current.id);
    expect(await store.verify("aaron", "correct horse battery")).toBeNull();
    expect(await store.verify("aaron", "a brand new password")).toMatchObject({ username: "aaron" });
    expect(store.checkSession(current.id)).not.toBeNull();
    expect(store.checkSession(other.id)).toBeNull();
  });

  it("stores only a hash of the session id", () => {
    const session = store.createSession(1);
    const rows = JSON.stringify(sqlite.prepare("SELECT * FROM web_sessions").all());
    expect(rows).not.toContain(session.id);
  });
});

describe("Web Sessions belong to a User (ADR-0021)", () => {
  beforeEach(async () => {
    await store.create("aaron", "correct horse battery");
    addUser(2, "bea");
  });

  it("checks out as the User who opened it", () => {
    expect(store.checkSession(store.createSession(2).id)?.user).toEqual({ id: 2, username: "bea", role: "user" });
  });

  it("ends only the same User's other sessions", async () => {
    const current = store.createSession(1);
    const mine = store.createSession(1);
    const beas = store.createSession(2);
    expect(store.endOtherSessions(current.id)).toBe(1);
    expect(store.checkSession(mine.id)).toBeNull();
    expect(store.checkSession(beas.id)).not.toBeNull();

    await store.changePassword(1, "a brand new password", current.id);
    expect(store.checkSession(beas.id)).not.toBeNull();
    await store.setPassword(1, "another new password");
    expect(store.checkSession(current.id)).toBeNull();
    expect(store.checkSession(beas.id)).not.toBeNull();
  });

  it("ends nothing for a session id it doesn't know", () => {
    store.createSession(1);
    expect(store.endOtherSessions("not-a-session")).toBe(0);
  });

  it("goes when its User does", () => {
    sqlite.pragma("foreign_keys = ON");
    const beas = store.createSession(2);
    sqlite.prepare("DELETE FROM users WHERE id = 2").run();
    expect(store.checkSession(beas.id)).toBeNull();
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM web_sessions WHERE user_id = 2").get()).toEqual({ n: 0 });
  });
});

// Settings › Users (#67): an Admin adds, disables, deletes, promotes and demotes Users, and resets
// their passwords; the Admins the server needs are never taken away.
describe("managing Users", () => {
  beforeEach(async () => {
    await store.create("aaron", "correct horse battery");
  });

  it("adds a User with a temporary password they must change, listed oldest first", async () => {
    const bea = await store.add(" bea ", "temporary password", "user");
    expect(bea).toEqual({ id: 2, username: "bea", role: "user" });
    expect(store.list()).toEqual([
      { ...AARON, disabled: false, mustChangePassword: false, createdAt: new Date(now).toISOString() },
      { ...bea, disabled: false, mustChangePassword: true, createdAt: new Date(now).toISOString() },
    ]);
    expect(await store.verify("bea", "temporary password")).toEqual(bea);
    const session = store.createSession(bea.id);
    expect(store.checkSession(session.id)?.mustChangePassword).toBe(true);

    await store.changePassword(bea.id, "bea's own password", session.id);
    expect(store.checkSession(session.id)?.mustChangePassword).toBe(false);
    expect(store.list()[1].mustChangePassword).toBe(false);
  });

  it("refuses a username another User has, compared case-insensitively, and adds nothing", async () => {
    await expect(store.add("AARON", "another password", "user")).rejects.toBeInstanceOf(UsernameTakenError);
    expect(store.list()).toHaveLength(1);
  });

  it("runs what a new User starts with in the same transaction, and adds no one when it fails", async () => {
    const seen: number[] = [];
    await store.add("bea", "temporary password", "user", (user) => seen.push(user.id));
    expect(seen).toEqual([2]);
    await expect(
      store.add("cy", "temporary password", "user", () => {
        throw new Error("no room");
      })
    ).rejects.toThrow("no room");
    expect(store.byUsername("cy")).toBeUndefined();
  });

  it("finds a User by username, case-insensitively", async () => {
    await store.add("Bea", "temporary password", "user");
    expect(store.byUsername(" bea")).toEqual({ id: 2, username: "Bea", role: "user" });
    expect(store.byUsername("nobody")).toBeUndefined();
  });

  it("disables a User, ending their sessions and refusing any left, and enables them again", async () => {
    const bea = await store.add("bea", "temporary password", "user");
    const session = store.createSession(bea.id);
    store.setDisabled(bea.id, true);
    expect(store.isDisabled(bea.id)).toBe(true);
    expect(store.checkSession(session.id)).toBeNull();
    // A session made anyway (a sign-in racing the disable) still doesn't check out.
    expect(store.checkSession(store.createSession(bea.id).id)).toBeNull();
    store.setDisabled(bea.id, false);
    expect(store.isDisabled(bea.id)).toBe(false);
    expect(store.checkSession(store.createSession(bea.id).id)).not.toBeNull();
  });

  it("gives a User a temporary password, ending their sessions", async () => {
    const bea = await store.add("bea", "temporary password", "user");
    await store.changePassword(bea.id, "bea's own password", store.createSession(bea.id).id);
    const session = store.createSession(bea.id);
    await store.setTemporaryPassword(bea.id, "another temporary one");
    expect(store.checkSession(session.id)).toBeNull();
    expect(await store.verify("bea", "bea's own password")).toBeNull();
    expect(await store.verify("bea", "another temporary one")).toEqual(bea);
    expect(store.list()[1].mustChangePassword).toBe(true);
    await expect(store.setTemporaryPassword(9, "another temporary one")).rejects.toBeInstanceOf(NoSuchUserError);
  });

  it("promotes and demotes", async () => {
    const bea = await store.add("bea", "temporary password", "user");
    store.setRole(bea.id, "admin");
    expect(store.user(bea.id)?.role).toBe("admin");
    store.setRole(bea.id, "user");
    expect(store.user(bea.id)?.role).toBe("user");
    expect(() => store.setRole(9, "admin")).toThrow(NoSuchUserError);
  });

  it("never demotes, disables or deletes the last Admin", async () => {
    expect(() => store.setRole(1, "user")).toThrow(AdminRequiredError);
    expect(() => store.setDisabled(1, true)).toThrow(AdminRequiredError);
    expect(() => store.remove(1)).toThrow(AdminRequiredError);
    expect(store.list()[0]).toMatchObject({ role: "admin", disabled: false });
  });

  it("counts only enabled Admins", async () => {
    const bea = await store.add("bea", "temporary password", "admin");
    store.setDisabled(bea.id, true);
    // Bea, disabled, doesn't count, so Aaron is the last Admin.
    expect(() => store.setRole(1, "user")).toThrow(/last Admin/);
  });

  it("never takes away the first Admin, even with other Admins", async () => {
    const bea = await store.add("bea", "temporary password", "admin");
    expect(() => store.setRole(1, "user")).toThrow(/first Admin/);
    expect(() => store.setDisabled(1, true)).toThrow(/first Admin/);
    expect(() => store.remove(1)).toThrow(/first Admin/);
    // Another Admin may step down while the first remains.
    store.setRole(bea.id, "user");
    expect(store.user(bea.id)?.role).toBe("user");
  });

  it("deletes a User with their passkeys and sessions, running what deletes the rest in the same transaction", async () => {
    const bea = await store.add("bea", "temporary password", "user");
    const session = store.createSession(bea.id);
    sqlite
      .prepare("INSERT INTO passkeys (credential_id, user_id, public_key, counter, transports, created_at) VALUES ('c', ?, x'00', 0, '[]', 'now')")
      .run(bea.id);
    const deleted: number[] = [];
    store.remove(bea.id, (id) => deleted.push(id));
    expect(deleted).toEqual([bea.id]);
    expect(store.user(bea.id)).toBeUndefined();
    expect(store.checkSession(session.id)).toBeNull();
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM passkeys").get()).toEqual({ n: 0 });
    expect(() => store.remove(bea.id)).toThrow(NoSuchUserError);
  });

  it("keeps the User when deleting the rest of their data fails", async () => {
    const bea = await store.add("bea", "temporary password", "user");
    expect(() =>
      store.remove(bea.id, () => {
        throw new Error("disk full");
      })
    ).toThrow("disk full");
    expect(store.user(bea.id)).toEqual(bea);
  });

  it("never reuses a deleted User's id", async () => {
    const bea = await store.add("bea", "temporary password", "user");
    store.remove(bea.id);
    expect((await store.add("cy", "temporary password", "user")).id).toBe(bea.id + 1);
  });
});

describe("a users table from before #67", () => {
  it("gains must_change_password, off for every User", () => {
    const old = new Database(":memory:");
    old.exec(`
      CREATE TABLE users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL COLLATE NOCASE UNIQUE,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('admin','user')),
        disabled INTEGER NOT NULL DEFAULT 0 CHECK (disabled IN (0,1)),
        created_at TEXT NOT NULL,
        password_changed_at TEXT NOT NULL,
        passkey_user_handle TEXT UNIQUE
      );
      INSERT INTO users (id, username, password_hash, role, created_at, password_changed_at) VALUES (1, 'aaron', 'x', 'admin', 'then', 'then');
    `);
    const upgraded = openUserStore(old, { scryptCost: 1024 });
    expect(upgraded.list()).toEqual([{ ...AARON, disabled: false, mustChangePassword: false, createdAt: "then" }]);
    openUserStore(old, { scryptCost: 1024 });
    old.close();
  });
});

describe("lastAdminProblem", () => {
  it("lets a User who isn't an enabled Admin go", () => {
    expect(lastAdminProblem([1], 2)).toBeNull();
  });
  it("keeps the last Admin and the first", () => {
    expect(lastAdminProblem([2], 2)).toMatch(/last Admin/);
    expect(lastAdminProblem([1, 2], 1)).toMatch(/first Admin/);
    expect(lastAdminProblem([1, 2], 2)).toBeNull();
  });
});
