import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openUserStore, type UserStore } from "./userStore.js";
import { resetPassword, usernameArg } from "./resetPassword.js";

// The recovery command (#17): run on the server when a User is locked out of the web app.

let sqlite: Database.Database;
let store: UserStore;

beforeEach(() => {
  sqlite = new Database(":memory:");
  store = openUserStore(sqlite, { scryptCost: 1024 });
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

  it("resets the User --username names (#67), case-insensitively, ending only their sessions", async () => {
    await store.create("aaron", "the admin's password");
    const bea = await store.add("Bea", "temporary password", "user");
    const beas = store.createSession(bea.id);
    const aarons = store.createSession(1);

    const result = await resetPassword({ store, username: " bea ", readPassword: answers("a new password", "a new password") });

    expect(result).toEqual({ ok: true, message: expect.stringContaining("Bea") });
    expect(await store.verify("bea", "a new password")).toEqual(bea);
    expect(await store.verify("aaron", "the admin's password")).toMatchObject({ id: 1 });
    expect(store.checkSession(beas.id)).toBeNull();
    expect(store.checkSession(aarons.id)).not.toBeNull();
    // The password is the one typed on the server, not a temporary one.
    expect(store.list()[1].mustChangePassword).toBe(false);
  });

  it("reads --username from the command line, and refuses one with no name rather than resetting the first Admin", () => {
    expect(usernameArg([])).toEqual({});
    expect(usernameArg(["--username", "bea"])).toEqual({ username: "bea" });
    expect(usernameArg(["--username=bea"])).toEqual({ username: "bea" });
    for (const argv of [["--username"], ["--username="], ["--username", "--other"], ["--username", "  "]]) {
      expect(usernameArg(argv)).toEqual({ error: expect.stringContaining("needs a User's name") });
    }
  });

  it("changes nothing for a username no User has", async () => {
    await store.create("aaron", "the admin's password");
    const result = await resetPassword({ store, username: "nobody", readPassword: answers("a new password", "a new password") });
    expect(result).toEqual({ ok: false, message: expect.stringContaining("no User named nobody") });
    expect(await store.verify("aaron", "the admin's password")).toMatchObject({ id: 1 });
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
