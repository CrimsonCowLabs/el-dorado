import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
    expect(providerSignInStatus("openai-codex")).toEqual({ state: "not-signed-in" });
    expect(hasUsableProviderSignIn("openai-codex")).toBe(false);
  });

  it("shows who is signed in, and on which plan, from the ID token", () => {
    saveProviderSignIn("openai-codex", tokens(1));
    expect(providerSignInStatus("openai-codex")).toEqual({ state: "signed-in", email: "trader@example.com", plan: "plus" });
    expect(hasUsableProviderSignIn("openai-codex")).toBe(true);
  });

  it("keeps the tokens in terminal.db, under a name that isn't a Setting", () => {
    saveProviderSignIn("openai-codex", tokens(1));
    const rows = sqlite.prepare("SELECT name FROM settings").all() as Array<{ name: string }>;
    expect(rows.map((r) => r.name)).toEqual(["providerSignIn.openai-codex"]);
    expect(JSON.stringify(listSettings(1))).not.toContain("access-1");
    expect(readProviderSignIn("openai-codex")).toMatchObject(tokens(1));
  });

  it("is replaced by signing in again", () => {
    saveProviderSignIn("openai-codex", tokens(1));
    markProviderSignInExpired("openai-codex");
    saveProviderSignIn("openai-codex", tokens(2));
    expect(readProviderSignIn("openai-codex")).toMatchObject({ accessToken: "access-2", refreshToken: "refresh-2" });
    expect(providerSignInStatus("openai-codex").state).toBe("signed-in");
  });

  it("is kept but shown as expired once marked so", () => {
    saveProviderSignIn("openai-codex", tokens(1));
    markProviderSignInExpired("openai-codex");
    expect(providerSignInStatus("openai-codex")).toEqual({ state: "expired", email: "trader@example.com", plan: "plus" });
    expect(hasUsableProviderSignIn("openai-codex")).toBe(false);
    expect(readProviderSignIn("openai-codex")).toBeDefined();
  });

  it("is deleted by signing out", () => {
    saveProviderSignIn("openai-codex", tokens(1));
    deleteProviderSignIn("openai-codex");
    expect(readProviderSignIn("openai-codex")).toBeUndefined();
    expect(providerSignInStatus("openai-codex")).toEqual({ state: "not-signed-in" });
  });

  it("treats an unreadable stored value as not signed in", () => {
    sqlite.prepare("INSERT INTO settings (name, value) VALUES (?, ?)").run("providerSignIn.openai-codex", "{not json");
    expect(providerSignInStatus("openai-codex")).toEqual({ state: "not-signed-in" });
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
