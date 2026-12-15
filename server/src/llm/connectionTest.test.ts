import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FIRST_ADMIN_ID } from "../users.js";
import { openSettingsStore, SETTINGS, SETTINGS_TABLE_SQL, setSettingsStore } from "../config.js";
import { testLlmConnection } from "./connectionTest.js";
import { CODEX_CLIENT_VERSION, OPENAI_CODEX_DEFAULT_MODEL } from "./openaiCodex.js";
import { markProviderSignInExpired, saveProviderSignIn } from "./providerSignIn.js";

// Test connection (ADR-0010, eodgooch/OpenTerminal#172): each LLM Provider's cheapest request, run against the
// values given, with the provider's HTTP API stubbed through global fetch.

const SECRET = "sk-secret-value-that-must-not-leak-1234";

function respond(status: number, body: unknown = {}) {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function failToConnect() {
  const fetchMock = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  for (const name of Object.keys(SETTINGS)) delete process.env[name];
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const name of Object.keys(SETTINGS)) delete process.env[name];
});

describe("anthropic", () => {
  it("looks up the model with the key, and reports success with the model it checked", async () => {
    const fetchMock = respond(200, { id: "claude-test", type: "model" });
    const result = await testLlmConnection({ userId: FIRST_ADMIN_ID, provider: "anthropic", apiKey: SECRET, model: "claude-test" });
    expect(result).toEqual({ ok: true, model: "claude-test", message: expect.stringContaining("claude-test") });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.anthropic.com/v1/models/claude-test");
    expect(init.method ?? "GET").toBe("GET");
    expect(init.headers["x-api-key"]).toBe(SECRET);
    expect(init.headers["anthropic-version"]).toBeDefined();
  });

  it("checks the provider's default model when none is given", async () => {
    const fetchMock = respond(200, {});
    const result = await testLlmConnection({ userId: FIRST_ADMIN_ID, provider: "anthropic", apiKey: SECRET });
    expect(result.ok).toBe(true);
    expect(fetchMock.mock.calls[0][0]).toMatch(/^https:\/\/api\.anthropic\.com\/v1\/models\/claude-/);
  });

  it("uses a custom base URL", async () => {
    const fetchMock = respond(200, {});
    await testLlmConnection({ userId: FIRST_ADMIN_ID, provider: "anthropic", apiKey: SECRET, baseUrl: "https://proxy.example/", model: "m" });
    expect(fetchMock.mock.calls[0][0]).toBe("https://proxy.example/v1/models/m");
  });

  it("calls a 401 a wrong key", async () => {
    respond(401, { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } });
    const result = await testLlmConnection({ userId: FIRST_ADMIN_ID, provider: "anthropic", apiKey: SECRET, model: "m" });
    expect(result).toMatchObject({ ok: false, reason: "bad-key" });
  });

  it("calls a 404 naming the model an unknown model", async () => {
    respond(404, { type: "error", error: { type: "not_found_error", message: "model: nope" } });
    const result = await testLlmConnection({ userId: FIRST_ADMIN_ID, provider: "anthropic", apiKey: SECRET, model: "nope" });
    expect(result).toMatchObject({ ok: false, reason: "unknown-model" });
    expect(result.message).toContain("nope");
  });

  it("calls any other 404 a base URL that doesn't serve Anthropic's API, not an unknown model", async () => {
    respond(404, "<html>Not Found</html>");
    const result = await testLlmConnection({
      userId: FIRST_ADMIN_ID,
      provider: "anthropic",
      apiKey: SECRET,
      baseUrl: "https://user:hunter2@proxy.example",
      model: "m",
    });
    expect(result).toMatchObject({ ok: false, reason: "unreachable" });
    expect(result.message).toContain("https://proxy.example");
    expect(result.message).not.toContain("hunter2");
  });

  it("says the key is missing without calling anything", async () => {
    const fetchMock = respond(200);
    const result = await testLlmConnection({ userId: FIRST_ADMIN_ID, provider: "anthropic" });
    expect(result).toMatchObject({ ok: false, reason: "missing-key" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("groq", () => {
  it("lists models with the key, and finds a model whose id has a slash (the default)", async () => {
    const fetchMock = respond(200, { object: "list", data: [{ id: "llama-x" }, { id: "openai/gpt-oss-120b" }] });
    const result = await testLlmConnection({ userId: FIRST_ADMIN_ID, provider: "groq", apiKey: SECRET });
    expect(result).toMatchObject({ ok: true, model: "openai/gpt-oss-120b" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.groq.com/openai/v1/models");
    expect(init.headers.Authorization).toBe(`Bearer ${SECRET}`);
  });

  it("calls a 401 a wrong key and a model missing from the list an unknown model", async () => {
    respond(401, { error: { message: "Invalid API Key" } });
    expect(await testLlmConnection({ userId: FIRST_ADMIN_ID, provider: "groq", apiKey: SECRET, model: "m" })).toMatchObject({ reason: "bad-key" });
    respond(200, { data: [{ id: "llama-x" }] });
    expect(await testLlmConnection({ userId: FIRST_ADMIN_ID, provider: "groq", apiKey: SECRET, model: "m" })).toMatchObject({
      reason: "unknown-model",
    });
  });
});

describe("ollama-cloud", () => {
  it("sends a one-token chat with the key, since listing models doesn't check the key", async () => {
    const fetchMock = respond(200, { message: { role: "assistant", content: "h" }, done: true });
    const result = await testLlmConnection({ userId: FIRST_ADMIN_ID, provider: "ollama-cloud", apiKey: SECRET, model: "gpt-oss:20b" });
    expect(result).toMatchObject({ ok: true, model: "gpt-oss:20b" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://ollama.com/api/chat");
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe(`Bearer ${SECRET}`);
    const body = JSON.parse(init.body);
    expect(body).toMatchObject({ model: "gpt-oss:20b", stream: false, options: { num_predict: 1 } });
  });

  it("prefers OLLAMA_MODEL over the given model, as chat does, and says so", async () => {
    const fetchMock = respond(200, { message: { content: "" } });
    const result = await testLlmConnection({
      userId: FIRST_ADMIN_ID,
      provider: "ollama-cloud",
      apiKey: SECRET,
      model: "other",
      modelOverride: "ollama-specific",
    });
    expect(result).toMatchObject({ ok: true, model: "ollama-specific" });
    expect(result.message).toContain("OLLAMA_MODEL");
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).model).toBe("ollama-specific");
  });

  it("calls a 404 that isn't about the model a wrong base URL", async () => {
    respond(404, "404 page not found");
    const result = await testLlmConnection({ userId: FIRST_ADMIN_ID, provider: "ollama-cloud", apiKey: SECRET, baseUrl: "https://x.example" });
    expect(result).toMatchObject({ ok: false, reason: "unreachable" });
  });

  it("calls a 401 a wrong key and a 404 an unknown model", async () => {
    respond(401, "unauthorized");
    expect(await testLlmConnection({ userId: FIRST_ADMIN_ID, provider: "ollama-cloud", apiKey: SECRET, model: "m" })).toMatchObject({
      reason: "bad-key",
    });
    respond(404, { error: "model 'm' not found" });
    expect(await testLlmConnection({ userId: FIRST_ADMIN_ID, provider: "ollama-cloud", apiKey: SECRET, model: "m" })).toMatchObject({
      reason: "unknown-model",
    });
  });
});

describe("self-hosted ollama", () => {
  it("lists the server's models with no auth, and finds the model", async () => {
    const fetchMock = respond(200, { models: [{ name: "llama3.2:latest", model: "llama3.2:latest" }] });
    const result = await testLlmConnection({
      userId: FIRST_ADMIN_ID,
      provider: "ollama",
      baseUrl: "http://localhost:11434/",
      model: "llama3.2",
    });
    expect(result).toMatchObject({ ok: true, model: "llama3.2" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://localhost:11434/api/tags");
    expect(init.headers?.Authorization).toBeUndefined();
  });

  it("calls a model the server doesn't have an unknown model, and names what it has", async () => {
    respond(200, { models: [{ name: "qwen3:8b" }] });
    const result = await testLlmConnection({ userId: FIRST_ADMIN_ID, provider: "ollama", baseUrl: "http://h:11434", model: "llama3.2" });
    expect(result).toMatchObject({ ok: false, reason: "unknown-model" });
    expect(result.message).toContain("llama3.2");
    expect(result.message).toContain("qwen3:8b");
  });

  it("calls a server that answers but isn't Ollama a wrong base URL, not a missing model", async () => {
    respond(200, "<html>a web page</html>");
    expect(await testLlmConnection({ userId: FIRST_ADMIN_ID, provider: "ollama", baseUrl: "http://h", model: "m" })).toMatchObject({
      reason: "unreachable",
    });
    respond(404, "Not Found");
    expect(await testLlmConnection({ userId: FIRST_ADMIN_ID, provider: "ollama", baseUrl: "http://h", model: "m" })).toMatchObject({
      reason: "unreachable",
    });
  });

  it("calls a server that doesn't answer unreachable", async () => {
    failToConnect();
    const result = await testLlmConnection({ userId: FIRST_ADMIN_ID, provider: "ollama", baseUrl: "http://nowhere:11434", model: "m" });
    expect(result).toMatchObject({ ok: false, reason: "unreachable" });
    expect(result.message).toContain("http://nowhere:11434");
  });

  it("calls a base URL that isn't an http(s) URL unreachable, without calling anything", async () => {
    const fetchMock = respond(200);
    const result = await testLlmConnection({ userId: FIRST_ADMIN_ID, provider: "ollama", baseUrl: "localhost:11434", model: "m" });
    expect(result).toMatchObject({ ok: false, reason: "unreachable" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("says the base URL is missing", async () => {
    const result = await testLlmConnection({ userId: FIRST_ADMIN_ID, provider: "ollama", model: "m" });
    expect(result).toMatchObject({ ok: false, reason: "missing-base-url" });
  });
});

describe("every provider", () => {
  it.each(["anthropic", "ollama-cloud", "groq"])("%s: calls a network failure unreachable", async (provider) => {
    failToConnect();
    const result = await testLlmConnection({ userId: FIRST_ADMIN_ID, provider, apiKey: SECRET, model: "m" });
    expect(result).toMatchObject({ ok: false, reason: "unreachable" });
  });

  it("gives a wrong key, an unreachable URL and an unknown model distinct messages", async () => {
    respond(401);
    const badKey = await testLlmConnection({ userId: FIRST_ADMIN_ID, provider: "groq", apiKey: SECRET, model: "m" });
    failToConnect();
    const unreachable = await testLlmConnection({ userId: FIRST_ADMIN_ID, provider: "groq", apiKey: SECRET, model: "m" });
    respond(200, { data: [] });
    const unknownModel = await testLlmConnection({ userId: FIRST_ADMIN_ID, provider: "groq", apiKey: SECRET, model: "m" });
    expect(new Set([badKey.message, unreachable.message, unknownModel.message]).size).toBe(3);
  });

  it("reports any other HTTP status as a provider error with its status", async () => {
    respond(503, "overloaded");
    const result = await testLlmConnection({ userId: FIRST_ADMIN_ID, provider: "groq", apiKey: SECRET, model: "m" });
    expect(result).toMatchObject({ ok: false, reason: "provider-error" });
    expect(result.message).toContain("503");
  });

  it("never puts the key in a message, even when the provider echoes it back", async () => {
    for (const status of [200, 401, 404, 500]) {
      respond(status, { error: { message: `bad key ${SECRET}` }, models: [] });
      for (const provider of ["anthropic", "ollama-cloud", "groq"]) {
        const result = await testLlmConnection({ userId: FIRST_ADMIN_ID, provider, apiKey: SECRET, model: "m" });
        expect(JSON.stringify(result)).not.toContain(SECRET);
      }
    }
  });

  it("rejects a provider it doesn't know", async () => {
    await expect(testLlmConnection({ userId: FIRST_ADMIN_ID, provider: "none" })).rejects.toThrow(/none/);
  });
});

describe("openai-codex (eodgooch/OpenTerminal#242)", () => {
  // Its credentials are a Provider Sign-in in the settings store, not a key.
  let sqlite: Database.Database;
  const ACCESS_TOKEN = "codex-access-token-that-must-not-leak";
  const MODELS = {
    models: [
      { slug: "gpt-6.2-sol", visibility: "list" },
      { slug: "gpt-reserve", visibility: "hide" },
      { slug: "gpt-6-luna", visibility: "list" },
    ],
  };

  beforeEach(() => {
    sqlite = new Database(":memory:");
    sqlite.exec(SETTINGS_TABLE_SQL);
    setSettingsStore(openSettingsStore(sqlite));
  });

  afterEach(() => {
    setSettingsStore(null);
    sqlite.close();
  });

  const signIn = () =>
    saveProviderSignIn(FIRST_ADMIN_ID, "openai-codex", { accessToken: ACCESS_TOKEN, refreshToken: "r", idToken: "h.e30.s", accountId: "acct" });

  it("lists the account's models with the sign-in's headers, and finds the default model", async () => {
    signIn();
    const fetchMock = respond(200, MODELS);
    const result = await testLlmConnection({ userId: FIRST_ADMIN_ID, provider: "openai-codex" });
    expect(result).toEqual({
      ok: true,
      model: OPENAI_CODEX_DEFAULT_MODEL,
      message: expect.stringContaining(OPENAI_CODEX_DEFAULT_MODEL),
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`https://chatgpt.com/backend-api/codex/models?client_version=${CODEX_CLIENT_VERSION}`);
    expect(init.method).toBe("GET");
    expect(init.headers.Authorization).toBe(`Bearer ${ACCESS_TOKEN}`);
    expect(init.headers["ChatGPT-Account-ID"]).toBe("acct");
    expect(init.headers.originator).toBe("eldorado");
  });

  it("checks LLM_MODEL against the list", async () => {
    signIn();
    respond(200, MODELS);
    expect(await testLlmConnection({ userId: FIRST_ADMIN_ID, provider: "openai-codex", model: "gpt-6-luna" })).toMatchObject({
      ok: true,
      model: "gpt-6-luna",
    });
  });

  it("calls a model that isn't listed an unknown model, and names only the listed ones", async () => {
    signIn();
    respond(200, MODELS);
    for (const model of ["gpt-nope", "gpt-reserve"]) {
      const result = await testLlmConnection({ userId: FIRST_ADMIN_ID, provider: "openai-codex", model });
      expect(result).toMatchObject({ ok: false, reason: "unknown-model" });
      expect(result.message).toContain(`"${model}"`);
      expect(result.message.split("It has:")[1]).toBe(" gpt-6.2-sol, gpt-6-luna.");
    }
  });

  it("says it isn't signed in without calling anything", async () => {
    const fetchMock = respond(200, MODELS);
    const result = await testLlmConnection({ userId: FIRST_ADMIN_ID, provider: "openai-codex" });
    expect(result).toMatchObject({ ok: false, reason: "not-signed-in" });
    expect(result.message).toMatch(/Sign in with ChatGPT/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("says an expired sign-in needs signing in again", async () => {
    signIn();
    markProviderSignInExpired(FIRST_ADMIN_ID, "openai-codex");
    const fetchMock = respond(200, MODELS);
    const result = await testLlmConnection({ userId: FIRST_ADMIN_ID, provider: "openai-codex" });
    expect(result).toMatchObject({ ok: false, reason: "not-signed-in" });
    expect(result.message).toMatch(/expired/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("calls a 401 a rejected sign-in", async () => {
    signIn();
    respond(401, { detail: "Unauthorized" });
    const result = await testLlmConnection({ userId: FIRST_ADMIN_ID, provider: "openai-codex" });
    expect(result).toMatchObject({ ok: false, reason: "not-signed-in" });
    expect(result.message).toMatch(/rejected the ChatGPT sign-in/);
  });

  it("reports another HTTP status, a network failure, or an answer that isn't the list readably", async () => {
    signIn();
    respond(400, { detail: "client_version is required" });
    const badRequest = await testLlmConnection({ userId: FIRST_ADMIN_ID, provider: "openai-codex" });
    expect(badRequest).toMatchObject({ ok: false, reason: "provider-error" });
    expect(badRequest.message).toContain("400");
    failToConnect();
    expect(await testLlmConnection({ userId: FIRST_ADMIN_ID, provider: "openai-codex" })).toMatchObject({ reason: "unreachable" });
    respond(200, "<html>a web page</html>");
    const notTheList = await testLlmConnection({ userId: FIRST_ADMIN_ID, provider: "openai-codex" });
    expect(notTheList).toMatchObject({ ok: false, reason: "unreachable" });
    expect(notTheList.message).toMatch(/unofficial endpoint may have changed/);
  });

  it("renews an expired access token first, as chat does, and reports a failed renewal readably", async () => {
    const expiredJwt = `h.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) - 60 })).toString("base64url")}.s`;
    saveProviderSignIn(FIRST_ADMIN_ID, "openai-codex", { accessToken: expiredJwt, refreshToken: "r", idToken: "h.e30.s", accountId: "acct" });
    const fetchMock = respond(500, "auth down");
    const result = await testLlmConnection({ userId: FIRST_ADMIN_ID, provider: "openai-codex" });
    expect(result).toMatchObject({ ok: false, reason: "provider-error" });
    expect(result.message).toMatch(/Couldn't renew the ChatGPT sign-in/);
    expect(result.message).not.toContain(expiredJwt);
    expect(fetchMock.mock.calls[0][0]).toMatch(/auth\.openai\.com/);
  });

  it("never puts a token in a message", async () => {
    signIn();
    for (const status of [200, 400, 401, 404, 500]) {
      respond(status, { detail: `bad token ${ACCESS_TOKEN}`, models: [{ slug: ACCESS_TOKEN, visibility: "hide" }] });
      const result = await testLlmConnection({ userId: FIRST_ADMIN_ID, provider: "openai-codex" });
      expect(JSON.stringify(result)).not.toContain(ACCESS_TOKEN);
    }
  });
});
