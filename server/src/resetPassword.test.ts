import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openOwnerAccountStore, type OwnerAccountStore } from "./ownerAccount.js";
import { resetPassword } from "./resetPassword.js";

// The recovery command (#17): run on the server when the owner is locked out of the web app.

let sqlite: Database.Database;
let store: OwnerAccountStore;

beforeEach(() => {
  sqlite = new Database(":memory:");
  store = openOwnerAccountStore(sqlite, { scryptCost: 1024 });
});

afterEach(() => sqlite.close());

function answers(...values: string[]) {
  return async () => values.shift() ?? "";
}

describe("resetPassword", () => {
  it("sets the new password and ends every Web Session", async () => {
    await store.create("aaron", "forgotten password");
    const session = store.createSession(1);

    const result = await resetPassword({ store, readPassword: answers("a new password", "a new password") });

    expect(result).toEqual({ ok: true, message: expect.stringContaining("aaron") });
    expect(await store.verify("aaron", "a new password")).toMatchObject({ username: "aaron" });
    expect(await store.verify("aaron", "forgotten password")).toBeNull();
    expect(store.checkSession(session.id)).toBeNull();
  });

  it("can change the username too", async () => {
    await store.create("aaron", "forgotten password");
    await resetPassword({ store, username: "gooch", readPassword: answers("a new password", "a new password") });
    expect(await store.verify("gooch", "a new password")).toMatchObject({ username: "gooch" });
  });

  it("changes nothing when the two passwords differ or are too short", async () => {
    await store.create("aaron", "forgotten password");
    const mismatch = await resetPassword({ store, readPassword: answers("a new password", "another one") });
    const short = await resetPassword({ store, readPassword: answers("short", "short") });
    expect(mismatch.ok).toBe(false);
    expect(short.ok).toBe(false);
    expect(await store.verify("aaron", "forgotten password")).toMatchObject({ username: "aaron" });
  });

  it("points to the Setup Wizard when there is no account yet", async () => {
    const result = await resetPassword({ store, readPassword: answers("a new password", "a new password") });
    expect(result).toEqual({ ok: false, message: expect.stringContaining("Setup Wizard") });
    expect(store.exists()).toBe(false);
  });
});
