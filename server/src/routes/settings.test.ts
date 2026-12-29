import Database from "better-sqlite3";
import express from "express";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { firstAdminHeaders, firstAdminSession } from "../auth.testSupport.js";
import { FIRST_ADMIN_ID } from "../users.js";
import { getSetting, isPerUser, openSettingsStore, SETTINGS, SETTINGS_TABLE_SQL, setSettingsStore } from "../config.js";
import { activeProvider } from "../llm/index.js";
import { saveProviderSignIn } from "../llm/providerSignIn.js";

// The Settings HTTP API (ADR-0010, eodgooch/OpenTerminal#171), exercised over real HTTP with the real
// requireApiKey. auth.ts resolves the API key at import time (and db.ts, which it imports,
// opens DATA_DIR), so both are set before settings.js is dynamically imported.

const API_KEY = "test-api-key";
const ORIGINAL_ENV = { ...process.env };
let tmpDir: string;
let mountSettingsRoutes: (typeof import("./settings.js"))["mountSettingsRoutes"];
let aiRouter: (typeof import("./ai.js"))["aiRouter"];
let actAs: (typeof import("../auth.js"))["actAs"];
let sqlite: Database.Database;
let app: express.Express;

beforeAll(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "eldorado-settings-test-"));
  process.env.DATA_DIR = tmpDir;
  process.env.API_KEY = API_KEY;
  // As the first Admin, through a Web Session as the web proxy sends one: API_KEY alone names no User (#72).
  (await import("../auth.js")).setSessionUserLookup(firstAdminSession);
  ({ mountSettingsRoutes } = await import("./settings.js"));
  ({ aiRouter } = await import("./ai.js"));
  ({ actAs } = await import("../auth.js"));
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
  // The AI chat route, so a Setting saved through the API can be seen to change the next chat.
  app.use("/api/ai", actAs(), express.json({ limit: "1mb" }), aiRouter);
});

afterEach(() => {
  setSettingsStore(null);
  sqlite.close();
  for (const name of Object.keys(SETTINGS)) delete process.env[name];
});

// Kept before any test stubs global fetch, so calls to the app under test still go out.
const realFetch = globalThis.fetch;

async function call(method: string, body?: unknown, headers: Record<string, string> = firstAdminHeaders(API_KEY)) {
  return callAt("/api/settings", method, body, headers);
}

async function callAt(
  path: string,
  method: string,
  body?: unknown,
  headers: Record<string, string> = firstAdminHeaders(API_KEY)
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
    expect(getSetting("LLM_PROVIDER", FIRST_ADMIN_ID)).toBe("anthropic");
  });
});

describe("GET /api/settings", () => {
  it("lists the setup, Advanced and License Key Settings, never env-only ones", async () => {
    const res = await call("GET");
    expect(res.status).toBe(200);
    expect(res.body.settings.map((s: { name: string }) => s.name).sort()).toEqual(
      [
        "ANTHROPIC_API_KEY",
        "FINNHUB_API_KEY",
        "GROQ_API_KEY",
        "LLM_MODEL",
        "LLM_PROVIDER",
        "MAX_USERS",
        "OLLAMA_API_KEY",
        "OLLAMA_BASE_URL",
        "ANTHROPIC_BASE_URL",
        "BARGO_API_KEY",
        "FALLBACK_LLM_PROVIDER",
        "GROQ_VISION_MODEL",
        "OLLAMA_MODEL",
        "OLLAMA_VISION_MODEL",
        "ELDORADO_LICENSE_KEY",
        "TRADING_ENABLED",
        "SIGN_UP_MODE",
        "SHARED_AI",
        "NTFY_TOPIC_URL",
        "NTFY_ACCESS_TOKEN",
        "TELEGRAM_BOT_TOKEN",
        "TELEGRAM_CHAT_ID",
      ].sort()
    );
  });

  it("reports a Price Alert's delivery channels (#165) as the User's own, with the tokens write-only, and checks their values", async () => {
    const settings = byName((await call("GET")).body);
    expect(settings.NTFY_TOPIC_URL).toMatchObject({ tier: "advanced", secret: false, value: null });
    expect(settings.NTFY_ACCESS_TOKEN).toMatchObject({ secret: true, set: false });
    expect(settings.TELEGRAM_BOT_TOKEN).toMatchObject({ secret: true, set: false });
    expect((await call("PUT", { NTFY_TOPIC_URL: "not a url" })).status).toBe(400);
    expect((await call("PUT", { TELEGRAM_BOT_TOKEN: "nope" })).status).toBe(400);
    expect((await call("PUT", { TELEGRAM_CHAT_ID: "my chat" })).status).toBe(400);
    const saved = await call("PUT", {
      NTFY_TOPIC_URL: "https://ntfy.sh/my-alerts",
      TELEGRAM_BOT_TOKEN: "123456:ABCdefGHIjklMNOpqrSTUvwxYZ_0123456",
      TELEGRAM_CHAT_ID: "-1001234567890",
    });
    expect(saved.status).toBe(200);
    expect(byName(saved.body).TELEGRAM_BOT_TOKEN).toMatchObject({ set: true, last4: "3456" });
    expect(JSON.stringify(saved.body)).not.toContain("ABCdefGHI");
    expect(isPerUser("NTFY_TOPIC_URL") && isPerUser("TELEGRAM_BOT_TOKEN")).toBe(true);
  });

  it("reports the Trading Switch as an Advanced Setting that is on by default, and takes only true or false", async () => {
    expect(byName((await call("GET")).body).TRADING_ENABLED).toMatchObject({ tier: "advanced", source: "default", value: "true" });
    expect((await call("PUT", { TRADING_ENABLED: "maybe" })).status).toBe(400);
  });

  it("reports Sign-up mode, Closed by default, and takes only Closed, Invite and Open (#67, #70, #71)", async () => {
    expect(byName((await call("GET")).body).SIGN_UP_MODE).toMatchObject({ tier: "advanced", source: "default", value: "closed" });
    expect((await call("PUT", { SIGN_UP_MODE: "anyone" })).status).toBe(400);
    expect((await call("PUT", { SIGN_UP_MODE: "open" })).status).toBe(200);
    expect((await call("PUT", { SIGN_UP_MODE: "closed" })).status).toBe(200);
  });

  it("takes a maximum number of Users that is a whole number above 0, or none (#71)", async () => {
    expect(byName((await call("GET")).body).MAX_USERS).toMatchObject({ tier: "advanced", source: "default", value: null });
    for (const bad of ["0", "-1", "2.5", "many"]) expect((await call("PUT", { MAX_USERS: bad })).status).toBe(400);
    expect((await call("PUT", { MAX_USERS: "50" })).status).toBe(200);
    expect(byName((await call("GET")).body).MAX_USERS).toMatchObject({ source: "stored", value: "50" });
    expect((await call("PUT", { MAX_USERS: null })).status).toBe(200);
  });

  it("reports each Advanced Setting's tier, and one set by environment as not editable", async () => {
    process.env.OLLAMA_VISION_MODEL = "llava-from-env";
    const settings = byName((await call("GET")).body);
    expect(settings.FALLBACK_LLM_PROVIDER).toEqual({
      name: "FALLBACK_LLM_PROVIDER",
      tier: "advanced",
      source: "default",
      editable: true,
      secret: false,
      value: null,
    });
    expect(settings.OLLAMA_VISION_MODEL).toMatchObject({
      tier: "advanced",
      source: "env",
      editable: false,
      value: "llava-from-env",
    });
  });

  it("reports BARGO_API_KEY as a write-only Advanced secret, set by environment when env has it", async () => {
    expect(byName((await call("GET")).body).BARGO_API_KEY).toEqual({
      name: "BARGO_API_KEY",
      tier: "advanced",
      source: "default",
      editable: true,
      secret: true,
      set: false,
      last4: null,
    });
    process.env.BARGO_API_KEY = "bargo-env-key-Q7zX";
    const res = await call("GET");
    expect(byName(res.body).BARGO_API_KEY).toMatchObject({ tier: "advanced", source: "env", editable: false, set: true, last4: "Q7zX" });
    expect(res.text).not.toContain("bargo-env-key");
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
    expect(getSetting("LLM_PROVIDER", FIRST_ADMIN_ID)).toBe("groq");
    expect(getSetting("GROQ_API_KEY", FIRST_ADMIN_ID)).toBe("gsk_live_secret_WXYZ");
    expect(getSetting("LLM_MODEL", FIRST_ADMIN_ID)).toBe("llama-3.3-70b");
    const settings = byName(res.body);
    expect(settings.GROQ_API_KEY).toMatchObject({ source: "stored", set: true, last4: "WXYZ" });
    expect(settings.LLM_MODEL).toMatchObject({ source: "stored", value: "llama-3.3-70b" });
  });

  it("makes the next AI chat go to Groq with the saved key and model", async () => {
    await call("PUT", { LLM_PROVIDER: "groq", GROQ_API_KEY: "gsk_live_secret_WXYZ", LLM_MODEL: "llama-3.3-70b" });

    const provider = activeProvider(FIRST_ADMIN_ID);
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
    expect(getSetting("GROQ_API_KEY", FIRST_ADMIN_ID)).toBeUndefined();
    expect(getSetting("FINNHUB_API_KEY")).toBeUndefined();
    expect(byName(res.body).GROQ_API_KEY).toMatchObject({ source: "default", set: false, last4: null });
  });

  it("leaves Settings it wasn't sent alone", async () => {
    await call("PUT", { GROQ_API_KEY: "gsk_live_secret_WXYZ" });
    await call("PUT", { LLM_MODEL: "m" });
    expect(getSetting("GROQ_API_KEY", FIRST_ADMIN_ID)).toBe("gsk_live_secret_WXYZ");
  });

  it("trims whitespace pasted around a value", async () => {
    await call("PUT", { GROQ_API_KEY: "  gsk_live_secret_WXYZ\n" });
    expect(getSetting("GROQ_API_KEY", FIRST_ADMIN_ID)).toBe("gsk_live_secret_WXYZ");
  });

  it("accepts 'none' as the Active Provider", async () => {
    expect((await call("PUT", { LLM_PROVIDER: "none" })).status).toBe(200);
    expect(getSetting("LLM_PROVIDER", FIRST_ADMIN_ID)).toBe("none");
  });

  it("refuses an unknown LLM Provider, and saves nothing from that request", async () => {
    const res = await call("PUT", { LLM_MODEL: "m", LLM_PROVIDER: "openai" });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/LLM_PROVIDER/);
    expect(getSetting("LLM_MODEL", FIRST_ADMIN_ID)).toBeUndefined();
  });

  it("refuses a Setting set by environment, since a stored value would never take effect", async () => {
    process.env.ANTHROPIC_API_KEY = "sk-ant-from-env-a1B2";
    const res = await call("PUT", { ANTHROPIC_API_KEY: "sk-ant-other" });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/environment/);
    expect(res.text).not.toContain("sk-ant");
  });

  it("refuses env-only names", async () => {
    for (const name of ["API_KEY", "DATA_DIR", "ELDORADO_CONFIG"]) {
      const res = await call("PUT", { [name]: "x" });
      expect(res.status, name).toBe(400);
    }
  });

  it("saves and clears the License Key (eodgooch/OpenTerminal#179), shown only as set with its last 4 characters", async () => {
    const res = await call("PUT", { ELDORADO_LICENSE_KEY: "ot_live_license_key_K9pQ" });
    expect(res.status).toBe(200);
    expect(getSetting("ELDORADO_LICENSE_KEY")).toBe("ot_live_license_key_K9pQ");
    expect(byName(res.body).ELDORADO_LICENSE_KEY).toEqual({
      name: "ELDORADO_LICENSE_KEY",
      tier: "plugins",
      source: "stored",
      editable: true,
      secret: true,
      set: true,
      last4: "K9pQ",
    });
    expect(res.text).not.toContain("ot_live_license_key");
    expect((await call("PUT", { ELDORADO_LICENSE_KEY: null })).status).toBe(200);
    expect(getSetting("ELDORADO_LICENSE_KEY")).toBeUndefined();
  });

  it("saves the Advanced Settings, applied on the next read with no restart", async () => {
    const res = await call("PUT", {
      FALLBACK_LLM_PROVIDER: "groq",
      OLLAMA_MODEL: "gpt-oss:20b",
      OLLAMA_VISION_MODEL: "llama3.2-vision",
      GROQ_VISION_MODEL: "qwen/qwen3.8-27b",
      ANTHROPIC_BASE_URL: "https://proxy.example.test",
    });
    expect(res.status).toBe(200);
    expect(getSetting("FALLBACK_LLM_PROVIDER", FIRST_ADMIN_ID)).toBe("groq");
    expect(getSetting("OLLAMA_MODEL", FIRST_ADMIN_ID)).toBe("gpt-oss:20b");
    expect(getSetting("OLLAMA_VISION_MODEL", FIRST_ADMIN_ID)).toBe("llama3.2-vision");
    expect(getSetting("GROQ_VISION_MODEL", FIRST_ADMIN_ID)).toBe("qwen/qwen3.8-27b");
    expect(getSetting("ANTHROPIC_BASE_URL", FIRST_ADMIN_ID)).toBe("https://proxy.example.test");
    expect(byName(res.body).FALLBACK_LLM_PROVIDER).toMatchObject({ source: "stored", value: "groq" });
    expect((await call("PUT", { FALLBACK_LLM_PROVIDER: null })).status).toBe(200);
    expect(getSetting("FALLBACK_LLM_PROVIDER", FIRST_ADMIN_ID)).toBeUndefined();
  });

  it("refuses a Fallback Provider that isn't an LLM Provider, including 'none'", async () => {
    for (const value of ["none", "openai"]) {
      const res = await call("PUT", { FALLBACK_LLM_PROVIDER: value });
      expect(res.status, value).toBe(400);
      expect(res.body.error).toMatch(/FALLBACK_LLM_PROVIDER/);
    }
    expect(getSetting("FALLBACK_LLM_PROVIDER", FIRST_ADMIN_ID)).toBeUndefined();
  });

  it("refuses an Advanced Setting set by environment", async () => {
    process.env.FALLBACK_LLM_PROVIDER = "ollama";
    const res = await call("PUT", { FALLBACK_LLM_PROVIDER: "groq" });
    expect(res.status).toBe(409);
    expect(getSetting("FALLBACK_LLM_PROVIDER", FIRST_ADMIN_ID)).toBe("ollama");
  });

  it("refuses a body that isn't an object of strings or nulls", async () => {
    expect((await call("PUT", ["LLM_MODEL"])).status).toBe(400);
    expect((await call("PUT", { LLM_MODEL: 42 })).status).toBe(400);
  });
});

describe("Advanced Settings saved from the UI change the next chat", () => {
  const IMAGE_PART = { type: "image", mimeType: "image/png", data: "aGVsbG8=" };
  const chat = (messages: unknown[]) => callAt("/api/ai/chat", "POST", { messages });

  afterEach(() => vi.unstubAllGlobals());

  /** Any Groq call answers 429; the self-hosted Ollama at localhost:11434 answers `ollamaText`. */
  function providersAnswer(ollamaText: string) {
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      const rateLimited = String(url).includes("api.groq.com");
      const body = rateLimited ? { error: { message: "rate limited" } } : { message: { content: ollamaText } };
      return Promise.resolve({
        ok: !rateLimited,
        status: rateLimited ? 429 : 200,
        headers: new Headers({ "content-type": "application/json" }),
        json: async () => body,
        text: async () => JSON.stringify(body),
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("a FALLBACK_LLM_PROVIDER saved from the UI serves a request the Active Provider rate-limits", async () => {
    await call("PUT", { LLM_PROVIDER: "groq", GROQ_API_KEY: "gsk_live_secret_WXYZ", OLLAMA_BASE_URL: "http://localhost:11434" });
    providersAnswer("from the fallback");
    expect((await chat([{ role: "user", content: "hi" }])).status).toBe(502);

    expect((await call("PUT", { FALLBACK_LLM_PROVIDER: "ollama" })).status).toBe(200);
    const fetchMock = providersAnswer("from the fallback");
    const res = await chat([{ role: "user", content: "hi" }]);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ text: "from the fallback" });
    const hosts = fetchMock.mock.calls.map((c) => new URL(String(c[0])).host);
    expect(hosts).toEqual(["api.groq.com", "localhost:11434"]);
  });

  it("an OLLAMA_VISION_MODEL saved from the UI gets the image-bearing turns, and LLM_MODEL the rest", async () => {
    await call("PUT", {
      LLM_PROVIDER: "ollama",
      OLLAMA_BASE_URL: "http://localhost:11434",
      LLM_MODEL: "gpt-oss:20b",
      OLLAMA_VISION_MODEL: "llama3.2-vision",
    });
    const fetchMock = providersAnswer("a chart");
    expect((await chat([{ role: "user", content: [{ type: "text", text: "what is this?" }, IMAGE_PART] }])).status).toBe(200);
    expect((await chat([{ role: "user", content: "hi" }])).status).toBe(200);
    const models = fetchMock.mock.calls.map((c) => JSON.parse(c[1].body).model);
    expect(models).toEqual(["llama3.2-vision", "gpt-oss:20b"]);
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
    expect(getSetting("LLM_PROVIDER", FIRST_ADMIN_ID)).toBe("anthropic");
    expect(getSetting("GROQ_API_KEY", FIRST_ADMIN_ID)).toBeUndefined();
    expect(getSetting("LLM_MODEL", FIRST_ADMIN_ID)).toBeUndefined();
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

  it("tests an unsaved OLLAMA_MODEL, which Ollama uses ahead of the Model field", async () => {
    await call("PUT", { OLLAMA_MODEL: "saved-model" });
    const fetchMock = providerAnswers(200, { message: { content: "" } });
    const typed = await testConnection({ LLM_PROVIDER: "ollama-cloud", OLLAMA_API_KEY: SECRET, OLLAMA_MODEL: "typed-model" });
    expect(typed.body).toMatchObject({ ok: true, model: "typed-model" });
    const saved = await testConnection({ LLM_PROVIDER: "ollama-cloud", OLLAMA_API_KEY: SECRET, LLM_MODEL: "m" });
    expect(saved.body).toMatchObject({ ok: true, model: "saved-model" });
    const cleared = await testConnection({ LLM_PROVIDER: "ollama-cloud", OLLAMA_API_KEY: SECRET, OLLAMA_MODEL: "", LLM_MODEL: "m" });
    expect(cleared.body).toMatchObject({ ok: true, model: "m" });
    expect(fetchMock.mock.calls.map((c) => JSON.parse(c[1].body).model)).toEqual(["typed-model", "saved-model", "m"]);
    expect(getSetting("OLLAMA_MODEL", FIRST_ADMIN_ID)).toBe("saved-model");
  });

  it("tests an unsaved ANTHROPIC_BASE_URL", async () => {
    const fetchMock = providerAnswers(200, {});
    await testConnection({ LLM_PROVIDER: "anthropic", ANTHROPIC_API_KEY: SECRET, ANTHROPIC_BASE_URL: "https://proxy.example.test" });
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/^https:\/\/proxy\.example\.test\/v1\/models\//);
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

  it("tests openai-codex with its Provider Sign-in and no key, and says when it isn't signed in (eodgooch/OpenTerminal#242)", async () => {
    const fetchMock = providerAnswers(200, { models: [{ slug: "gpt-6-luna", visibility: "list" }] });
    const notSignedIn = await testConnection({ LLM_PROVIDER: "openai-codex" });
    expect(notSignedIn.body).toMatchObject({ ok: false, reason: "not-signed-in" });
    expect(fetchMock).not.toHaveBeenCalled();
    saveProviderSignIn(FIRST_ADMIN_ID, "openai-codex", { accessToken: "a", refreshToken: "r", idToken: "h.e30.s", accountId: "acct" });
    const res = await testConnection({ LLM_PROVIDER: "openai-codex", LLM_MODEL: "gpt-6-luna" });
    expect(res.body).toMatchObject({ ok: true, model: "gpt-6-luna" });
    expect(String(fetchMock.mock.calls[0][0])).toMatch(/^https:\/\/chatgpt\.com\/backend-api\/codex\/models\?client_version=/);
    expect(getSetting("LLM_PROVIDER", FIRST_ADMIN_ID)).toBe("anthropic");
    expect(getSetting("LLM_MODEL", FIRST_ADMIN_ID)).toBeUndefined();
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

describe("GET /api/settings/llm-checks (#88)", () => {
  const SECRET = "gsk_live_secret_value_WXYZ";
  const llmChecks = () => callAt("/api/settings/llm-checks", "GET");

  /** Stubs every LLM Provider's HTTP API with one answer, and records what it was sent. */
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

  afterEach(async () => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    (await import("../llm/onLoadCheck.js")).resetLlmOnLoadChecks();
  });

  it("shows a refused key as failed, with no key or response body in the answer", async () => {
    await call("PUT", { LLM_PROVIDER: "groq", GROQ_API_KEY: SECRET });
    providerAnswers(401, { error: { message: `bad key ${SECRET}` } });
    const res = await llmChecks();
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      provider: { state: "failed", reason: "bad-key", message: expect.any(String), checkedAt: expect.any(String) },
      fallback: { state: "none" },
    });
    expect(res.text).not.toContain(SECRET);
    expect(res.text).not.toContain("bad key");
  });

  it("checks the Fallback Provider with its own Settings", async () => {
    await call("PUT", { LLM_PROVIDER: "ollama", OLLAMA_BASE_URL: "http://ollama:11434", LLM_MODEL: "m", FALLBACK_LLM_PROVIDER: "groq", GROQ_API_KEY: SECRET });
    const fetchMock = vi.fn(async (url: string) =>
      url.startsWith("http://ollama")
        ? { ok: true, status: 200, json: async () => ({ models: [{ name: "m:latest" }] }) }
        : { ok: false, status: 401, json: async () => ({}) }
    );
    vi.stubGlobal("fetch", fetchMock);
    const { body } = await llmChecks();
    expect(body.provider).toMatchObject({ state: "ok" });
    expect(body.fallback).toMatchObject({ state: "failed", reason: "bad-key" });
    expect(fetchMock.mock.calls.map((c) => c[0])).toContain("https://api.groq.com/openai/v1/models");
  });

  it("never probes ollama-cloud, whose probe costs tokens: it stays not checked yet", async () => {
    await call("PUT", { LLM_PROVIDER: "ollama-cloud", OLLAMA_API_KEY: SECRET, FALLBACK_LLM_PROVIDER: "ollama-cloud" });
    const fetchMock = providerAnswers(200);
    expect((await llmChecks()).body).toEqual({ provider: { state: "not-checked" }, fallback: { state: "not-checked" } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("has nothing to check with the AI assistant off and no Fallback Provider", async () => {
    await call("PUT", { LLM_PROVIDER: "none" });
    const fetchMock = providerAnswers(200);
    expect((await llmChecks()).body).toEqual({ provider: { state: "none" }, fallback: { state: "none" } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("answers a reload within 5 minutes from the last check, and checks again after", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await call("PUT", { LLM_PROVIDER: "groq", GROQ_API_KEY: SECRET });
    const fetchMock = providerAnswers(200, { data: [{ id: "openai/gpt-oss-120b" }, { id: "m" }] });
    await call("PUT", { LLM_MODEL: "m" });
    expect((await llmChecks()).body.provider.state).toBe("ok");
    vi.setSystemTime(Date.now() + 4 * 60_000);
    expect((await llmChecks()).body.provider.state).toBe("ok");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 2 * 60_000);
    await llmChecks();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("forgets the answer when the row is saved, even unchanged, so the next load checks again", async () => {
    await call("PUT", { LLM_PROVIDER: "groq", GROQ_API_KEY: SECRET });
    const fetchMock = providerAnswers(401);
    expect((await llmChecks()).body.provider.reason).toBe("bad-key");
    await call("PUT", { LLM_PROVIDER: "groq" });
    providerAnswers(200, { data: [{ id: "openai/gpt-oss-120b" }] });
    await llmChecks();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((await llmChecks()).body.provider.state).not.toBe("failed");
  });

  it("keeps the answer when a Setting the row doesn't hold is saved", async () => {
    await call("PUT", { LLM_PROVIDER: "groq", GROQ_API_KEY: SECRET });
    const fetchMock = providerAnswers(401);
    await llmChecks();
    await call("PUT", { TRADING_ENABLED: "false" });
    await llmChecks();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("never answers Test connection from it", async () => {
    await call("PUT", { LLM_PROVIDER: "groq", GROQ_API_KEY: SECRET });
    const fetchMock = providerAnswers(401);
    await llmChecks();
    await callAt("/api/settings/test-connection", "POST", {});
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("shows a provider that doesn't answer in time, or can't be reached, as unreachable", async () => {
    await call("PUT", { LLM_PROVIDER: "groq", GROQ_API_KEY: SECRET });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(Object.assign(new Error("timed out"), { name: "TimeoutError" })));
    expect((await llmChecks()).body.provider).toMatchObject({ state: "failed", reason: "unreachable" });
  });
});
