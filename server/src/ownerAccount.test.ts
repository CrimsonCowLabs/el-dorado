import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OwnerAccountExistsError, openOwnerAccountStore, type OwnerAccountStore } from "./ownerAccount.js";

// The Owner Account (#17), now the Users (ADR-0021, #60): the username and password that sign in
// to the web app, and the Web Sessions a sign-in opens, each a User's. Low scrypt cost keeps
// these tests fast; the format and the checks are the same at the real cost.

let sqlite: Database.Database;
let now: number;
let store: OwnerAccountStore;

const AARON = { id: 1, username: "aaron", role: "admin" };

beforeEach(() => {
  sqlite = new Database(":memory:");
  now = Date.parse("2026-12-08T12:00:00Z");
  store = openOwnerAccountStore(sqlite, { now: () => now, scryptCost: 1024, sessionTtlMs: 60_000 });
});

afterEach(() => sqlite.close());

/** A second User, put straight in the table: nothing makes one yet but the test. */
function addUser(id: number, username: string) {
  sqlite
    .prepare("INSERT INTO users (id, username, password_hash, role, created_at, password_changed_at) VALUES (?, ?, 'x', 'user', 'now', 'now')")
    .run(id, username);
}

describe("Owner Account", () => {
  it("doesn't exist on a fresh database", () => {
    expect(store.exists()).toBe(false);
    expect(store.firstAdmin()).toBeUndefined();
  });

  it("is created once, and a second account is refused", async () => {
    await store.create("aaron", "correct horse battery");
    expect(store.exists()).toBe(true);
    await expect(store.create("mallory", "another password")).rejects.toBeInstanceOf(OwnerAccountExistsError);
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
    await openOwnerAccountStore(other, { scryptCost: 1024 }).create("aaron", "correct horse battery");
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
    const upgraded = openOwnerAccountStore(existing);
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
    expect(store.checkSession(a.id)).toEqual({ expiresAt: new Date(now + 60_000).toISOString(), user: AARON });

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
