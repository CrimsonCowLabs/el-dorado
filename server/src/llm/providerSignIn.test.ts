import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FIRST_ADMIN_ID } from "../users.js";
import { listSettings, openSettingsStore, SETTINGS_TABLE_SQL, setSettingsStore } from "../config.js";
import {
  deleteProviderSignIn,
  hasUsableProviderSignIn,
  idTokenClaims,
  markProviderSignInExpired,
  providerSignInStatus,
  readProviderSignIn,
  saveProviderSignIn,
} from "./providerSignIn.js";

// The Provider Sign-in store (ADR-0014, eodgooch/OpenTerminal#237): kept in terminal.db's settings table, never a
// Setting, and shown to the browser only as a status read from the ID token.

function idToken(payload: Record<string, unknown>): string {
  return `h.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.s`;
}

const CHATGPT_ID_TOKEN = idToken({
  email: "trader@example.com",
  "https://api.openai.com/auth": { chatgpt_account_id: "acct-123", chatgpt_plan_type: "plus" },
});

const tokens = (n: number) => ({
  accessToken: `access-${n}`,
  refreshToken: `refresh-${n}`,
  idToken: CHATGPT_ID_TOKEN,
  accountId: "acct-123",
});

let sqlite: Database.Database;

beforeEach(() => {
  sqlite = new Database(":memory:");
  sqlite.exec(SETTINGS_TABLE_SQL);
  setSettingsStore(openSettingsStore(sqlite));
});

afterEach(() => {
  setSettingsStore(null);
  sqlite.close();
});

describe("Provider Sign-in store", () => {
  it("is not signed in until a sign-in is saved", () => {
    expect(providerSignInStatus(FIRST_ADMIN_ID, "openai-codex")).toEqual({ state: "not-signed-in" });
    expect(hasUsableProviderSignIn(FIRST_ADMIN_ID, "openai-codex")).toBe(false);
  });

  it("shows who is signed in, and on which plan, from the ID token", () => {
    saveProviderSignIn(FIRST_ADMIN_ID, "openai-codex", tokens(1));
    expect(providerSignInStatus(FIRST_ADMIN_ID, "openai-codex")).toEqual({ state: "signed-in", email: "trader@example.com", plan: "plus" });
    expect(hasUsableProviderSignIn(FIRST_ADMIN_ID, "openai-codex")).toBe(true);
  });

  it("keeps the tokens in terminal.db as its User's, under a name that isn't a Setting (#69)", () => {
    saveProviderSignIn(FIRST_ADMIN_ID, "openai-codex", tokens(1));
    const rows = sqlite.prepare("SELECT user_id AS userId, name FROM user_settings").all();
    expect(rows).toEqual([{ userId: FIRST_ADMIN_ID, name: "providerSignIn.openai-codex" }]);
    expect(readProviderSignIn(2, "openai-codex")).toBeUndefined();
    expect(JSON.stringify(listSettings(1))).not.toContain("access-1");
    expect(readProviderSignIn(FIRST_ADMIN_ID, "openai-codex")).toMatchObject(tokens(1));
  });

  it("is replaced by signing in again", () => {
    saveProviderSignIn(FIRST_ADMIN_ID, "openai-codex", tokens(1));
    markProviderSignInExpired(FIRST_ADMIN_ID, "openai-codex");
    saveProviderSignIn(FIRST_ADMIN_ID, "openai-codex", tokens(2));
    expect(readProviderSignIn(FIRST_ADMIN_ID, "openai-codex")).toMatchObject({ accessToken: "access-2", refreshToken: "refresh-2" });
    expect(providerSignInStatus(FIRST_ADMIN_ID, "openai-codex").state).toBe("signed-in");
  });

  it("is kept but shown as expired once marked so", () => {
    saveProviderSignIn(FIRST_ADMIN_ID, "openai-codex", tokens(1));
    markProviderSignInExpired(FIRST_ADMIN_ID, "openai-codex");
    expect(providerSignInStatus(FIRST_ADMIN_ID, "openai-codex")).toEqual({ state: "expired", email: "trader@example.com", plan: "plus" });
    expect(hasUsableProviderSignIn(FIRST_ADMIN_ID, "openai-codex")).toBe(false);
    expect(readProviderSignIn(FIRST_ADMIN_ID, "openai-codex")).toBeDefined();
  });

  it("is deleted by signing out", () => {
    saveProviderSignIn(FIRST_ADMIN_ID, "openai-codex", tokens(1));
    deleteProviderSignIn(FIRST_ADMIN_ID, "openai-codex");
    expect(readProviderSignIn(FIRST_ADMIN_ID, "openai-codex")).toBeUndefined();
    expect(providerSignInStatus(FIRST_ADMIN_ID, "openai-codex")).toEqual({ state: "not-signed-in" });
  });

  it("treats an unreadable stored value as not signed in", () => {
    sqlite.prepare("INSERT INTO settings (name, value) VALUES (?, ?)").run("providerSignIn.openai-codex", "{not json");
    expect(providerSignInStatus(FIRST_ADMIN_ID, "openai-codex")).toEqual({ state: "not-signed-in" });
  });
});

describe("idTokenClaims", () => {
  it("reads the email, plan and account id", () => {
    expect(idTokenClaims(CHATGPT_ID_TOKEN)).toEqual({ email: "trader@example.com", plan: "plus", accountId: "acct-123" });
  });

  it("gives nothing for a token it can't read", () => {
    expect(idTokenClaims("not-a-jwt")).toEqual({});
    expect(idTokenClaims("a.%%%.c")).toEqual({});
  });
});
