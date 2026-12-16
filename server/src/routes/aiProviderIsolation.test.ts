import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { DeviceCodeSignIn } from "../llm/openaiCodexAuth.js";

// Each User brings their own LLM Provider, and an Admin's Shared AI switch lends the server's to
// those without one (ADR-0021, #69). Ann, the first Admin, whose LLM Provider is the server's,
// and Bea, a User who isn't an Admin, sign in to the same server: Bea sets up, tests and signs in
// to her own LLM Provider without seeing or changing Ann's; with neither her own nor Shared AI
// she can't chat; with Shared AI on she chats on Ann's; and with her own she chats on hers. The
// routers are mounted behind requireApiKey as index.ts mounts them, and each User is told apart
// by the Web Session the web proxy forwards. Groq stands in for every LLM Provider: whose key a
// chat sends shows whose LLM Provider answered.

const API_KEY = "ai-provider-isolation-test-key";
const ANN = 1;
const BEA = 2;
const GROQ = "https://api.groq.com/openai/v1/chat/completions";
const ANNS_KEY = "gsk_ann_secret_AAAA";
const BEAS_KEY = "gsk_bea_secret_BBBB";

let tmpDir: string;
let config: typeof import("../config.js");
let baseUrl: string;
let close: () => void;
const realFetch = globalThis.fetch;
/** The Groq key each chat sent, in order. */
const keysSent: string[] = [];
/** Each User's device-code sign-in, as the route asked for it. */
const flows = new Map<number, DeviceCodeSignIn>();

function stubFlow(): DeviceCodeSignIn {
  return {
    start: vi.fn(async () => ({ state: "idle" as const })),
    cancel: vi.fn(),
    view: () => ({ state: "idle" }),
    settled: async () => {},
  };
}

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-ai-provider-isolation-test-"));
  process.env.DATA_DIR = tmpDir;
  process.env.API_KEY = API_KEY;
  for (const name of ["LLM_PROVIDER", "LLM_MODEL", "GROQ_API_KEY", "ANTHROPIC_API_KEY", "SHARED_AI", "FALLBACK_LLM_PROVIDER"]) {
    delete process.env[name];
  }
  const { db } = await import("../db.js");
  config = await import("../config.js");
  const auth = await import("../auth.js");
  const { mountSettingsRoutes } = await import("./settings.js");
  const { mountProviderSignInRoutes } = await import("./providerSignIn.js");
  const { aiRouter } = await import("./ai.js");

  const now = new Date().toISOString();
  const addUser = db.prepare("INSERT INTO users (username, password_hash, role, created_at, password_changed_at) VALUES (?, 'x', ?, ?, ?)");
  addUser.run("ann", "admin", now, now);
  addUser.run("bea", "user", now, now);
  const sessions: Record<string, { id: number; role: "admin" | "user" }> = {
    "ann-session": { id: ANN, role: "admin" },
    "bea-session": { id: BEA, role: "user" },
  };
  auth.setSessionUserLookup((id) => sessions[id] ?? null);

  vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
    if (String(url).startsWith(baseUrl)) return realFetch(url, init);
    const key = () => String((init?.headers as Record<string, string>).Authorization).replace("Bearer ", "");
    if (String(url) === GROQ) {
      keysSent.push(key());
      return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "Hi." } }] }), { status: 200 });
    }
    // Groq's model list, which Test connection reads.
    if (String(url) === "https://api.groq.com/openai/v1/models") {
      keysSent.push(key());
      return new Response(JSON.stringify({ data: [{ id: "llama" }] }), { status: 200 });
    }
    throw new Error(`unexpected fetch ${String(url)}`);
  });

  const app = express();
  mountSettingsRoutes(app);
  mountProviderSignInRoutes(app, (userId) => {
    if (!flows.has(userId)) flows.set(userId, stubFlow());
    return flows.get(userId)!;
  });
  app.use("/api/ai", auth.requireApiKey, express.json(), aiRouter);
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});

beforeEach(() => {
  config.setSettingsStore(config.memorySettingsStore());
  // Ann's LLM Provider, the server's: Groq with her key.
  config.setStoredSetting("LLM_PROVIDER", "groq", ANN);
  config.setStoredSetting("GROQ_API_KEY", ANNS_KEY, ANN);
  keysSent.length = 0;
  flows.clear();
});

afterAll(() => {
  vi.unstubAllGlobals();
  close();
  rmSync(tmpDir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
  delete process.env.API_KEY;
});

async function as(session: string, method: string, path: string, body?: unknown) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { "Content-Type": "application/json", "X-Api-Key": API_KEY, "X-Session-Id": session },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, text };
}
const asAnn = (method: string, path: string, body?: unknown) => as("ann-session", method, path, body);
const asBea = (method: string, path: string, body?: unknown) => as("bea-session", method, path, body);
const chat = (ask: typeof asAnn) => ask("POST", "/api/ai/chat", { messages: [{ role: "user", content: "Hello" }] });
const setting = (body: { settings: Array<{ name: string }> }, name: string) => body.settings.find((s) => s.name === name);

describe("Bea's own LLM Provider", () => {
  it("is hers to set up, and leaves Ann's as it was", async () => {
    const saved = await asBea("PUT", "/api/settings", { LLM_PROVIDER: "groq", GROQ_API_KEY: BEAS_KEY, LLM_MODEL: "llama" });
    expect(saved.status).toBe(200);
    expect(setting(saved.body, "GROQ_API_KEY")).toMatchObject({ set: true, last4: "BBBB" });
    expect(config.getSetting("GROQ_API_KEY", BEA)).toBe(BEAS_KEY);
    expect(config.getSetting("GROQ_API_KEY", ANN)).toBe(ANNS_KEY);
    expect(config.getSetting("LLM_MODEL", ANN)).toBeUndefined();
  });

  it("doesn't show her Ann's, nor Ann hers", async () => {
    config.setStoredSetting("GROQ_API_KEY", BEAS_KEY, BEA);
    const beas = await asBea("GET", "/api/settings");
    expect(setting(beas.body, "LLM_PROVIDER")).toMatchObject({ value: "anthropic", source: "default" });
    expect(setting(beas.body, "GROQ_API_KEY")).toMatchObject({ last4: "BBBB" });
    expect(beas.text).not.toContain("AAAA");
    expect((await asAnn("GET", "/api/settings")).text).not.toContain("BBBB");
  });

  it("is what her Test connection tests, never Ann's saved key", async () => {
    const res = await asBea("POST", "/api/settings/test-connection", { LLM_PROVIDER: "groq", LLM_MODEL: "llama" });
    expect(res.body).toMatchObject({ ok: false, reason: "missing-key" });
    config.setStoredSetting("GROQ_API_KEY", BEAS_KEY, BEA);
    expect((await asBea("POST", "/api/settings/test-connection", { LLM_PROVIDER: "groq", LLM_MODEL: "llama" })).body).toMatchObject({ ok: true });
    expect(keysSent).toEqual([BEAS_KEY]);
  });

  it("has its own ChatGPT sign-in: Bea signs in and out of hers, never Ann's", async () => {
    config.setStoredProviderSignIn(ANN, "openai-codex", JSON.stringify({ accessToken: "a", refreshToken: "r", idToken: "h.e30.s" }));
    expect((await asBea("GET", "/api/provider-sign-in/openai-codex")).body.signIn).toEqual({ state: "not-signed-in" });
    expect((await asBea("POST", "/api/provider-sign-in/openai-codex/device-code")).status).toBe(200);
    expect(flows.get(BEA)?.start).toHaveBeenCalledOnce();
    expect(flows.get(ANN)).toBeUndefined();
    expect((await asBea("DELETE", "/api/provider-sign-in/openai-codex")).status).toBe(200);
    expect((await asAnn("GET", "/api/provider-sign-in/openai-codex")).body.signIn.state).toBe("signed-in");
  });

  it("is what the Settings board checks for her on load, and its answer is hers alone (#88)", async () => {
    (await import("../llm/onLoadCheck.js")).resetLlmOnLoadChecks();
    config.setStoredSetting("LLM_MODEL", "llama", ANN);
    config.setStoredSetting("LLM_MODEL", "llama", BEA);
    expect((await asAnn("GET", "/api/settings/llm-checks")).body.provider).toMatchObject({ state: "ok" });
    // Bea's own Groq has no key: Ann's answer is never hers.
    config.setStoredSetting("LLM_PROVIDER", "groq", BEA);
    expect((await asBea("GET", "/api/settings/llm-checks")).body.provider).toMatchObject({ state: "failed", reason: "missing-key" });
    config.setStoredSetting("GROQ_API_KEY", BEAS_KEY, BEA);
    expect((await asBea("GET", "/api/settings/llm-checks")).body.provider).toMatchObject({ state: "ok" });
    expect(keysSent).toEqual([ANNS_KEY, BEAS_KEY]);
  });
});

describe("with Shared AI off, the default", () => {
  it("leaves Bea, with no LLM Provider of her own, unable to chat, and says so", async () => {
    expect((await asBea("GET", "/api/settings/ai")).body).toEqual({ available: false, source: null, sharedAi: false, ownIsServers: false });
    const res = await chat(asBea);
    expect(res.status).toBe(503);
    expect(keysSent).toEqual([]);
  });

  it("still lets Ann chat on hers", async () => {
    expect((await asAnn("GET", "/api/settings/ai")).body).toEqual({ available: true, source: "own", sharedAi: false, ownIsServers: true });
    expect((await chat(asAnn)).status).toBe(200);
    expect(keysSent).toEqual([ANNS_KEY]);
  });
});

describe("with Shared AI on", () => {
  beforeEach(() => config.setStoredSetting("SHARED_AI", "true"));

  it("lets Bea, with no LLM Provider of her own, chat on the server's", async () => {
    expect((await asBea("GET", "/api/settings/ai")).body).toEqual({ available: true, source: "shared", sharedAi: true, ownIsServers: false });
    expect((await chat(asBea)).status).toBe(200);
    expect(keysSent).toEqual([ANNS_KEY]);
  });

  it("still sends Bea's chat to her own LLM Provider once she has one", async () => {
    config.setStoredSetting("LLM_PROVIDER", "groq", BEA);
    config.setStoredSetting("GROQ_API_KEY", BEAS_KEY, BEA);
    expect((await asBea("GET", "/api/settings/ai")).body).toMatchObject({ source: "own" });
    expect((await chat(asBea)).status).toBe(200);
    expect(keysSent).toEqual([BEAS_KEY]);
  });

  it("is only an Admin's to turn on or off", async () => {
    expect((await asBea("PUT", "/api/settings", { SHARED_AI: "false" })).status).toBe(403);
    expect(config.sharedAi()).toBe(true);
    expect((await asAnn("PUT", "/api/settings", { SHARED_AI: "false" })).status).toBe(200);
    expect(config.sharedAi()).toBe(false);
    expect((await chat(asBea)).status).toBe(503);
  });

  it("lends nothing while the server's LLM Provider isn't set up", async () => {
    config.clearStoredSetting("GROQ_API_KEY", ANN);
    expect((await asBea("GET", "/api/settings/ai")).body).toMatchObject({ available: false, source: null });
    expect((await chat(asBea)).status).toBe(503);
  });
});

describe("the env vars", () => {
  it("are the first Admin's LLM Provider, never Bea's", async () => {
    process.env.GROQ_API_KEY = "gsk_env_secret_EEEE";
    try {
      expect(setting((await asAnn("GET", "/api/settings")).body, "GROQ_API_KEY")).toMatchObject({ source: "env", last4: "EEEE" });
      // Bea picks Groq but brings no key: the env key isn't hers, so her chat can't use it.
      expect((await asBea("PUT", "/api/settings", { LLM_PROVIDER: "groq" })).status).toBe(200);
      const beas = await asBea("GET", "/api/settings");
      expect(setting(beas.body, "GROQ_API_KEY")).toMatchObject({ source: "default", set: false, editable: true });
      expect((await chat(asBea)).status).toBe(503);
      expect((await chat(asAnn)).status).toBe(200);
      expect(keysSent).toEqual(["gsk_env_secret_EEEE"]);
    } finally {
      delete process.env.GROQ_API_KEY;
    }
  });
});
