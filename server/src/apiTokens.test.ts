import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { API_TOKEN_PREFIX, newApiTokenProblem, openApiTokenStore, type ApiTokenStore } from "./apiTokens.js";
import { openUserStore, type UserStore } from "./userStore.js";

// API Tokens (ADR-0021, #68): a User's own credentials for scripts, shown once, kept as a hash,
// read-only or full, optionally expiring, revocable, and ended with their User.

let sqlite: Database.Database;
let now: number;
let tokens: ApiTokenStore;
let users: UserStore;
let annId: number;
let beaId: number;

const DAY = 24 * 60 * 60 * 1000;

beforeEach(async () => {
  sqlite = new Database(":memory:");
  now = Date.parse("2026-12-14T12:00:00Z");
  users = openUserStore(sqlite, { now: () => now, scryptCost: 1024 });
  tokens = openApiTokenStore(sqlite, { now: () => now });
  annId = (await users.create("ann", "ann's password")).id;
  beaId = (await users.add("bea", "bea's temporary", "user")).id;
  await users.setPassword(beaId, "bea's own password");
});

afterEach(() => sqlite.close());

describe("the ApiTokenStore", () => {
  it("makes a token shown once and kept only as a hash", () => {
    const { token, value } = tokens.create(annId, { name: " my script ", scope: "read", expiresInDays: null });
    expect(value.startsWith(API_TOKEN_PREFIX)).toBe(true);
    expect(value.length).toBeGreaterThan(40);
    expect(token).toEqual({
      id: expect.any(Number),
      name: "my script",
      scope: "read",
      createdAt: "2026-12-14T12:00:00.000Z",
      expiresAt: null,
      lastUsedAt: null,
    });
    const stored = sqlite.prepare("SELECT * FROM api_tokens").all() as Array<Record<string, unknown>>;
    expect(JSON.stringify(stored)).not.toContain(value);
    expect(JSON.stringify(token)).not.toContain(value);
  });

  it("acts as its User with its scope, and records when it was used", () => {
    const { value } = tokens.create(beaId, { name: "s", scope: "full", expiresInDays: 30 });
    now += 1000;
    expect(tokens.check(value)).toEqual({ userId: beaId, role: "user", scope: "full", mustChangePassword: false });
    expect(tokens.list(beaId)[0].lastUsedAt).toBe(new Date(now).toISOString());
    expect(tokens.check(`${value}x`)).toBeNull();
    expect(tokens.check("")).toBeNull();
  });

  it("expires after the days it was given", () => {
    const { token, value } = tokens.create(annId, { name: "s", scope: "full", expiresInDays: 30 });
    expect(token.expiresAt).toBe(new Date(now + 30 * DAY).toISOString());
    now += 30 * DAY - 1;
    expect(tokens.check(value)).not.toBeNull();
    now += 1;
    expect(tokens.check(value)).toBeNull();
    expect(tokens.list(annId)).toHaveLength(1);
  });

  it("lists and revokes only the User's own tokens, newest first", () => {
    const first = tokens.create(annId, { name: "one", scope: "read", expiresInDays: null });
    const second = tokens.create(annId, { name: "two", scope: "full", expiresInDays: 365 });
    const beas = tokens.create(beaId, { name: "bea's", scope: "full", expiresInDays: null });
    expect(tokens.list(annId).map((t) => t.name)).toEqual(["two", "one"]);
    expect(tokens.list(beaId).map((t) => t.name)).toEqual(["bea's"]);

    expect(tokens.revoke(annId, beas.token.id)).toBe(false);
    expect(tokens.check(beas.value)).not.toBeNull();
    expect(tokens.revoke(annId, first.token.id)).toBe(true);
    expect(tokens.revoke(annId, first.token.id)).toBe(false);
    expect(tokens.check(first.value)).toBeNull();
    expect(tokens.check(second.value)).not.toBeNull();
  });

  it("ends a User's tokens when they are disabled or deleted", () => {
    const beas = tokens.create(beaId, { name: "s", scope: "full", expiresInDays: null });
    users.setDisabled(beaId, true);
    expect(tokens.check(beas.value)).toBeNull();
    users.setDisabled(beaId, false);
    expect(tokens.check(beas.value)).toBeNull();
    expect(tokens.list(beaId)).toEqual([]);

    const again = tokens.create(beaId, { name: "s", scope: "full", expiresInDays: null });
    users.remove(beaId);
    expect(tokens.check(again.value)).toBeNull();
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM api_tokens WHERE user_id = ?").get(beaId)).toEqual({ n: 0 });
  });

  it("refuses a disabled User's token even if one were left", () => {
    const beas = tokens.create(beaId, { name: "s", scope: "full", expiresInDays: null });
    sqlite.prepare("UPDATE users SET disabled = 1 WHERE id = ?").run(beaId);
    expect(tokens.check(beas.value)).toBeNull();
  });

  it("says when its User must still choose their own password", async () => {
    const beas = tokens.create(beaId, { name: "s", scope: "read", expiresInDays: null });
    await users.setTemporaryPassword(beaId, "another temporary");
    expect(tokens.check(beas.value)).toMatchObject({ mustChangePassword: true });
  });
});

describe("newApiTokenProblem", () => {
  it("accepts a name, a scope and one of the expiry choices", () => {
    for (const expiresInDays of [null, 30, 90, 365]) {
      expect(newApiTokenProblem({ name: "s", scope: "read", expiresInDays })).toBeNull();
    }
    expect(newApiTokenProblem({ name: "s", scope: "full", expiresInDays: null })).toBeNull();
  });

  it("refuses anything else", () => {
    expect(newApiTokenProblem({ name: " ", scope: "read", expiresInDays: null })).toMatch(/Name the token/);
    expect(newApiTokenProblem({ name: "x".repeat(65), scope: "read", expiresInDays: null })).toMatch(/at most 64/);
    expect(newApiTokenProblem({ name: "a\nb", scope: "read", expiresInDays: null })).toMatch(/control/);
    expect(newApiTokenProblem({ name: "s", scope: "admin", expiresInDays: null })).toMatch(/scope/);
    expect(newApiTokenProblem({ name: "s", scope: "read", expiresInDays: 7 })).toMatch(/expiresInDays/);
    expect(newApiTokenProblem({ name: "s", scope: "read", expiresInDays: "30" })).toMatch(/expiresInDays/);
  });
});
