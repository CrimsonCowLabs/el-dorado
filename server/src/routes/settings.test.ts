import Database from "better-sqlite3";
import express from "express";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getSetting, openSettingsStore, SETTINGS, SETTINGS_TABLE_SQL, setSettingsStore } from "../config.js";
import { activeProvider } from "../llm/index.js";

// The Settings HTTP API (ADR-0010, #171), exercised over real HTTP with the real
// requireApiKey. auth.ts resolves the API key at import time (and db.ts, which it imports,
// opens DATA_DIR), so both are set before settings.js is dynamically imported.

const API_KEY = "test-api-key";
const ORIGINAL_ENV = { ...process.env };
let tmpDir: string;
let mountSettingsRoutes: (typeof import("./settings.js"))["mountSettingsRoutes"];
let sqlite: Database.Database;
let app: express.Express;

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "openterminal-settings-test-"));
  process.env.DATA_DIR = tmpDir;
  process.env.API_KEY = API_KEY;
  ({ mountSettingsRoutes } = await import("./settings.js"));
});

afterAll(() => {
  rmSync(tmpDir, { recursive: true, force: true });
  process.env = { ...ORIGINAL_ENV };
});

beforeEach(() => {
  for (const name of Object.keys(SETTINGS)) delete process.env[name];
  sqlite = new Database(":memory:");
  sqlite.exec(SETTINGS_TABLE_SQL);
  setSettingsStore(openSettingsStore(sqlite));
  app = express();
  mountSettingsRoutes(app);
});

afterEach(() => {
  setSettingsStore(null);
  sqlite.close();
  for (const name of Object.keys(SETTINGS)) delete process.env[name];
});

// Kept before any test stubs global fetch, so calls to the app under test still go out.
const realFetch = globalThis.fetch;

async function call(method: string, body?: unknown, headers: Record<string, string> = { "x-api-key": API_KEY }) {
  return callAt("/api/settings", method, body, headers);
}

async function callAt(
  path: string,
  method: string,
  body?: unknown,
  headers: Record<string, string> = { "x-api-key": API_KEY }
) {
  const server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  try {
    const res = await realFetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
      method,
      headers: { ...headers, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, text, body: text ? JSON.parse(text) : undefined };
  } finally {
    server.close();
  }
}

function byName(body: { settings: Array<{ name: string }> }) {
  return Object.fromEntries(body.settings.map((s) => [s.name, s])) as Record<string, Record<string, unknown>>;
}

describe("who can read and change Settings", () => {
  it("answers 401 to a read without the API key", async () => {
    expect((await call("GET", undefined, {})).status).toBe(401);
  });

  it("answers 401 to a write with the wrong API key, and changes nothing", async () => {
    const res = await call("PUT", { LLM_PROVIDER: "groq" }, { "x-api-key": "nope" });
    expect(res.status).toBe(401);
    expect(getSetting("LLM_PROVIDER")).toBe("anthropic");
  });
});

describe("GET /api/settings", () => {
  it("lists only the setup-tier Settings, never advanced, plugin or env-only ones", async () => {
    const res = await call("GET");
    expect(res.status).toBe(200);
    expect(res.body.settings.map((s: { name: string }) => s.name).sort()).toEqual(
      [
        "ANTHROPIC_API_KEY",
        "FINNHUB_API_KEY",
        "GROQ_API_KEY",
        "LLM_MODEL",
        "LLM_PROVIDER",
        "OLLAMA_API_KEY",
        "OLLAMA_BASE_URL",
      ].sort()
    );
  });

  it("reports a plain Setting's value and source", async () => {
    const res = await call("GET");
    expect(byName(res.body).LLM_PROVIDER).toEqual({
      name: "LLM_PROVIDER",
      tier: "setup",
      source: "default",
      editable: true,
      secret: false,
      value: "anthropic",
    });
  });

  it("shows an env secret as set by environment, with its last 4 characters, and not editable", async () => {
    process.env.ANTHROPIC_API_KEY = "sk-ant-from-env-a1B2";
    const res = await call("GET");
    expect(byName(res.body).ANTHROPIC_API_KEY).toEqual({
      name: "ANTHROPIC_API_KEY",
      tier: "setup",
      source: "env",
      editable: false,
      secret: true,
      set: true,
      last4: "a1B2",
    });
    expect(res.text).not.toContain("sk-ant-from-env");
  });

  it("reports an unset secret as not set", async () => {
    const res = await call("GET");
    expect(byName(res.body).GROQ_API_KEY).toMatchObject({ source: "default", set: false, last4: null });
  });

  it("doesn't reveal any of a secret too short to keep 4 characters back", async () => {
    process.env.FINNHUB_API_KEY = "abc123";
    const res = await call("GET");
    expect(byName(res.body).FINNHUB_API_KEY).toMatchObject({ set: true, last4: null });
    expect(res.text).not.toContain("123");
  });
});

describe("PUT /api/settings", () => {
  it("saves the Active Provider, its key and the model, applied on the next read with no restart", async () => {
    const res = await call("PUT", { LLM_PROVIDER: "groq", GROQ_API_KEY: "gsk_live_secret_WXYZ", LLM_MODEL: "llama-3.3-70b" });
    expect(res.status).toBe(200);
    expect(getSetting("LLM_PROVIDER")).toBe("groq");
    expect(getSetting("GROQ_API_KEY")).toBe("gsk_live_secret_WXYZ");
    expect(getSetting("LLM_MODEL")).toBe("llama-3.3-70b");
    const settings = byName(res.body);
    expect(settings.GROQ_API_KEY).toMatchObject({ source: "stored", set: true, last4: "WXYZ" });
    expect(settings.LLM_MODEL).toMatchObject({ source: "stored", value: "llama-3.3-70b" });
  });

  it("makes the next AI chat go to Groq with the saved key and model", async () => {
    await call("PUT", { LLM_PROVIDER: "groq", GROQ_API_KEY: "gsk_live_secret_WXYZ", LLM_MODEL: "llama-3.3-70b" });

    const provider = activeProvider();
    expect(provider.name).toBe("groq");
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ "content-type": "application/json" }),
      json: async () => ({ choices: [{ message: { role: "assistant", content: "hi" }, finish_reason: "stop" }] }),
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      await provider.chat({ system: "s", messages: [{ role: "user", content: "hi" }] });
    } finally {
      vi.unstubAllGlobals();
    }
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toMatch(/groq\.com/);
    expect(init.headers.Authorization).toBe("Bearer gsk_live_secret_WXYZ");
    expect(JSON.parse(init.body).model).toBe("llama-3.3-70b");
  });

  it("never sends a stored secret back, on the write or on a later read", async () => {
    const write = await call("PUT", { GROQ_API_KEY: "gsk_live_secret_WXYZ", FINNHUB_API_KEY: "finnhub-raw-key-9876" });
    const read = await call("GET");
    for (const text of [write.text, read.text]) {
      expect(text).not.toContain("gsk_live_secret");
      expect(text).not.toContain("finnhub-raw-key");
    }
  });

  it("clears a stored secret with null or an empty string", async () => {
    await call("PUT", { GROQ_API_KEY: "gsk_live_secret_WXYZ", FINNHUB_API_KEY: "finnhub-raw-key-9876" });
    const res = await call("PUT", { GROQ_API_KEY: null, FINNHUB_API_KEY: "" });
    expect(res.status).toBe(200);
    expect(getSetting("GROQ_API_KEY")).toBeUndefined();
    expect(getSetting("FINNHUB_API_KEY")).toBeUndefined();
    expect(byName(res.body).GROQ_API_KEY).toMatchObject({ source: "default", set: false, last4: null });
  });

  it("leaves Settings it wasn't sent alone", async () => {
    await call("PUT", { GROQ_API_KEY: "gsk_live_secret_WXYZ" });
    await call("PUT", { LLM_MODEL: "m" });
    expect(getSetting("GROQ_API_KEY")).toBe("gsk_live_secret_WXYZ");
  });

  it("trims whitespace pasted around a value", async () => {
    await call("PUT", { GROQ_API_KEY: "  gsk_live_secret_WXYZ\n" });
    expect(getSetting("GROQ_API_KEY")).toBe("gsk_live_secret_WXYZ");
  });

  it("accepts 'none' as the Active Provider", async () => {
    expect((await call("PUT", { LLM_PROVIDER: "none" })).status).toBe(200);
    expect(getSetting("LLM_PROVIDER")).toBe("none");
  });

  it("refuses an unknown LLM Provider, and saves nothing from that request", async () => {
    const res = await call("PUT", { LLM_MODEL: "m", LLM_PROVIDER: "openai" });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/LLM_PROVIDER/);
    expect(getSetting("LLM_MODEL")).toBeUndefined();
  });

  it("refuses a Setting set by environment, since a stored value would never take effect", async () => {
    process.env.ANTHROPIC_API_KEY = "sk-ant-from-env-a1B2";
    const res = await call("PUT", { ANTHROPIC_API_KEY: "sk-ant-other" });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/environment/);
    expect(res.text).not.toContain("sk-ant");
  });

  it("refuses Settings outside the setup tier and env-only names", async () => {
    for (const name of ["FALLBACK_LLM_PROVIDER", "OPENTERMINAL_LICENSE_KEY", "API_KEY", "DATA_DIR"]) {
      const res = await call("PUT", { [name]: "x" });
      expect(res.status, name).toBe(400);
    }
    expect(getSetting("FALLBACK_LLM_PROVIDER")).toBeUndefined();
  });

  it("refuses a body that isn't an object of strings or nulls", async () => {
    expect((await call("PUT", ["LLM_MODEL"])).status).toBe(400);
    expect((await call("PUT", { LLM_MODEL: 42 })).status).toBe(400);
  });
});

describe("POST /api/settings/test-connection", () => {
  const SECRET = "gsk_live_secret_value_WXYZ";
  const testConnection = (body: unknown, headers?: Record<string, string>) =>
    callAt("/api/settings/test-connection", "POST", body, headers);

  /** Stubs the LLM Provider's HTTP API with one answer, and records what it was sent. */
  function providerAnswers(status: number, body: unknown = {}) {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
      text: async () => JSON.stringify(body),
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  afterEach(() => vi.unstubAllGlobals());

  it("answers 401 without the API key, and calls no provider", async () => {
    const fetchMock = providerAnswers(200);
    const res = await testConnection({ LLM_PROVIDER: "groq", GROQ_API_KEY: SECRET }, {});
    expect(res.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("tests the values sent, without saving them", async () => {
    const fetchMock = providerAnswers(200, { data: [{ id: "llama-x" }] });
    const res = await testConnection({ LLM_PROVIDER: "groq", GROQ_API_KEY: SECRET, LLM_MODEL: "llama-x" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, model: "llama-x" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.groq.com/openai/v1/models");
    expect(init.headers.Authorization).toBe(`Bearer ${SECRET}`);
    expect(getSetting("LLM_PROVIDER")).toBe("anthropic");
    expect(getSetting("GROQ_API_KEY")).toBeUndefined();
    expect(getSetting("LLM_MODEL")).toBeUndefined();
  });

  it("falls back to the saved key when none is sent, so the secret never has to reach the browser", async () => {
    await call("PUT", { GROQ_API_KEY: SECRET });
    const fetchMock = providerAnswers(200, { data: [{ id: "m" }] });
    const res = await testConnection({ LLM_PROVIDER: "groq", LLM_MODEL: "m" });
    expect(res.body.ok).toBe(true);
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe(`Bearer ${SECRET}`);
  });

  it("tests with no key when the draft clears it (null)", async () => {
    await call("PUT", { GROQ_API_KEY: SECRET });
    const fetchMock = providerAnswers(200);
    const res = await testConnection({ LLM_PROVIDER: "groq", GROQ_API_KEY: null });
    expect(res.body).toMatchObject({ ok: false, reason: "missing-key" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("uses an env value over a sent one, since env is what would apply", async () => {
    process.env.OLLAMA_BASE_URL = "http://from-env:11434";
    const fetchMock = providerAnswers(200, { models: [{ name: "m:latest" }] });
    await testConnection({ LLM_PROVIDER: "ollama", OLLAMA_BASE_URL: "http://typed:11434", LLM_MODEL: "m" });
    expect(fetchMock.mock.calls[0][0]).toBe("http://from-env:11434/api/tags");
  });

  it("tests the saved Active Provider when none is sent", async () => {
    await call("PUT", { LLM_PROVIDER: "ollama", OLLAMA_BASE_URL: "http://saved:11434" });
    const fetchMock = providerAnswers(200, { models: [] });
    await testConnection({});
    expect(fetchMock.mock.calls[0][0]).toBe("http://saved:11434/api/tags");
  });

  it("gives a wrong key, an unreachable URL and an unknown model distinct readable messages", async () => {
    providerAnswers(401);
    const badKey = await testConnection({ LLM_PROVIDER: "anthropic", ANTHROPIC_API_KEY: SECRET });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed")));
    const unreachable = await testConnection({ LLM_PROVIDER: "ollama", OLLAMA_BASE_URL: "http://nowhere:1" });
    providerAnswers(200, { data: [{ id: "llama-x" }] });
    const unknownModel = await testConnection({ LLM_PROVIDER: "groq", GROQ_API_KEY: SECRET, LLM_MODEL: "nope" });
    expect([badKey.status, unreachable.status, unknownModel.status]).toEqual([200, 200, 200]);
    expect(badKey.body).toMatchObject({ ok: false, reason: "bad-key" });
    expect(unreachable.body).toMatchObject({ ok: false, reason: "unreachable" });
    expect(unknownModel.body).toMatchObject({ ok: false, reason: "unknown-model" });
    expect(new Set([badKey.body.message, unreachable.body.message, unknownModel.body.message]).size).toBe(3);
  });

  it("never echoes the key back, whatever the provider answers", async () => {
    for (const status of [200, 401, 404, 500]) {
      providerAnswers(status, { error: { message: `bad key ${SECRET}` } });
      const res = await testConnection({ LLM_PROVIDER: "groq", GROQ_API_KEY: SECRET });
      expect(res.text).not.toContain(SECRET);
    }
  });

  it("refuses 'none' and unknown providers", async () => {
    for (const provider of ["none", "openai"]) {
      const res = await testConnection({ LLM_PROVIDER: provider });
      expect(res.status, provider).toBe(400);
      expect(res.body.error).toMatch(/LLM_PROVIDER/);
    }
  });

  it("refuses names it doesn't test with, and values that aren't strings or null", async () => {
    expect((await testConnection({ LLM_PROVIDER: "groq", FINNHUB_API_KEY: "x" })).status).toBe(400);
    expect((await testConnection({ LLM_PROVIDER: "groq", GROQ_API_KEY: 42 })).status).toBe(400);
    expect((await testConnection(["groq"])).status).toBe(400);
  });
});
