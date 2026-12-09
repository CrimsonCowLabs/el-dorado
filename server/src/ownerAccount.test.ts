import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OwnerAccountExistsError, openOwnerAccountStore, type OwnerAccountStore } from "./ownerAccount.js";

// The Owner Account (#17): the one username and password that sign in to the web app, and
// the Web Sessions a sign-in opens. Low scrypt cost keeps these tests fast; the format and
// the checks are the same at the real cost.

let sqlite: Database.Database;
let now: number;
let store: OwnerAccountStore;

beforeEach(() => {
  sqlite = new Database(":memory:");
  now = Date.parse("2026-12-08T12:00:00Z");
  store = openOwnerAccountStore(sqlite, { now: () => now, scryptCost: 1024, sessionTtlMs: 60_000 });
});

afterEach(() => sqlite.close());

describe("Owner Account", () => {
  it("doesn't exist on a fresh database", () => {
    expect(store.exists()).toBe(false);
  });

  it("is created once, and a second account is refused", async () => {
    await store.create("aaron", "correct horse battery");
    expect(store.exists()).toBe(true);
    await expect(store.create("mallory", "another password")).rejects.toBeInstanceOf(OwnerAccountExistsError);
    expect(await store.verify("mallory", "another password")).toBe(false);
  });

  it("verifies only the right username and password", async () => {
    await store.create("aaron", "correct horse battery");
    expect(await store.verify("aaron", "correct horse battery")).toBe(true);
    expect(await store.verify("aaron", "wrong password")).toBe(false);
    expect(await store.verify("someone", "correct horse battery")).toBe(false);
  });

  it("verifies nothing before the account exists", async () => {
    expect(await store.verify("aaron", "anything")).toBe(false);
  });

  it("stores the password only as a salted scrypt hash", async () => {
    await store.create("aaron", "correct horse battery");
    const row = sqlite.prepare("SELECT * FROM owner_account").get() as Record<string, unknown>;
    const stored = JSON.stringify(row);
    expect(stored).not.toContain("correct horse battery");
    expect(row.password_hash).toMatch(/^scrypt\$/);

    // A second database with the same password gets a different hash: the salt is random.
    const other = new Database(":memory:");
    await openOwnerAccountStore(other, { scryptCost: 1024 }).create("aaron", "correct horse battery");
    const otherHash = (other.prepare("SELECT password_hash FROM owner_account").get() as { password_hash: string })
      .password_hash;
    other.close();
    expect(otherHash).not.toBe(row.password_hash);
  });

  it("changes the password, which ends every Web Session", async () => {
    await store.create("aaron", "correct horse battery");
    const session = store.createSession();
    await store.setPassword("a brand new password");
    expect(await store.verify("aaron", "correct horse battery")).toBe(false);
    expect(await store.verify("aaron", "a brand new password")).toBe(true);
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
    const a = store.createSession();
    const b = store.createSession();
    expect(a.id).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a.id).not.toBe(b.id);
    expect(store.checkSession(a.id)).toEqual({ expiresAt: new Date(now + 60_000).toISOString() });

    now += 60_000;
    expect(store.checkSession(a.id)).toBeNull();
  });

  it("refuses an id it never issued", () => {
    expect(store.checkSession("not-a-session")).toBeNull();
    expect(store.checkSession("")).toBeNull();
  });

  it("ends a session so its id no longer works", () => {
    const session = store.createSession();
    const other = store.createSession();
    store.endSession(session.id);
    expect(store.checkSession(session.id)).toBeNull();
    expect(store.checkSession(other.id)).not.toBeNull();
  });

  it("ends every other session, keeping the one given", () => {
    const current = store.createSession();
    const laptop = store.createSession();
    const phone = store.createSession();
    expect(store.endOtherSessions(current.id)).toBe(2);
    expect(store.checkSession(current.id)).not.toBeNull();
    expect(store.checkSession(laptop.id)).toBeNull();
    expect(store.checkSession(phone.id)).toBeNull();
  });

  it("changes the password from a session, ending every other session but that one", async () => {
    const current = store.createSession();
    const other = store.createSession();
    await store.changePassword("a brand new password", current.id);
    expect(await store.verify("aaron", "correct horse battery")).toBe(false);
    expect(await store.verify("aaron", "a brand new password")).toBe(true);
    expect(store.checkSession(current.id)).not.toBeNull();
    expect(store.checkSession(other.id)).toBeNull();
  });

  it("stores only a hash of the session id", () => {
    const session = store.createSession();
    const rows = JSON.stringify(sqlite.prepare("SELECT * FROM web_sessions").all());
    expect(rows).not.toContain(session.id);
  });
});
