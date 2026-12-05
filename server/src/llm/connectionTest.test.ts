import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SETTINGS } from "../config.js";
import { testLlmConnection } from "./connectionTest.js";

// Test connection (ADR-0010, #172): each LLM Provider's cheapest request, run against the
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
    const result = await testLlmConnection({ provider: "anthropic", apiKey: SECRET, model: "claude-test" });
    expect(result).toEqual({ ok: true, model: "claude-test", message: expect.stringContaining("claude-test") });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.anthropic.com/v1/models/claude-test");
    expect(init.method ?? "GET").toBe("GET");
    expect(init.headers["x-api-key"]).toBe(SECRET);
    expect(init.headers["anthropic-version"]).toBeDefined();
  });

  it("checks the provider's default model when none is given", async () => {
    const fetchMock = respond(200, {});
    const result = await testLlmConnection({ provider: "anthropic", apiKey: SECRET });
    expect(result.ok).toBe(true);
    expect(fetchMock.mock.calls[0][0]).toMatch(/^https:\/\/api\.anthropic\.com\/v1\/models\/claude-/);
  });

  it("uses a custom base URL", async () => {
    const fetchMock = respond(200, {});
    await testLlmConnection({ provider: "anthropic", apiKey: SECRET, baseUrl: "https://proxy.example/", model: "m" });
    expect(fetchMock.mock.calls[0][0]).toBe("https://proxy.example/v1/models/m");
  });

  it("calls a 401 a wrong key", async () => {
    respond(401, { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } });
    const result = await testLlmConnection({ provider: "anthropic", apiKey: SECRET, model: "m" });
    expect(result).toMatchObject({ ok: false, reason: "bad-key" });
  });

  it("calls a 404 naming the model an unknown model", async () => {
    respond(404, { type: "error", error: { type: "not_found_error", message: "model: nope" } });
    const result = await testLlmConnection({ provider: "anthropic", apiKey: SECRET, model: "nope" });
    expect(result).toMatchObject({ ok: false, reason: "unknown-model" });
    expect(result.message).toContain("nope");
  });

  it("calls any other 404 a base URL that doesn't serve Anthropic's API, not an unknown model", async () => {
    respond(404, "<html>Not Found</html>");
    const result = await testLlmConnection({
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
    const result = await testLlmConnection({ provider: "anthropic" });
    expect(result).toMatchObject({ ok: false, reason: "missing-key" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("groq", () => {
  it("lists models with the key, and finds a model whose id has a slash (the default)", async () => {
    const fetchMock = respond(200, { object: "list", data: [{ id: "llama-x" }, { id: "openai/gpt-oss-120b" }] });
    const result = await testLlmConnection({ provider: "groq", apiKey: SECRET });
    expect(result).toMatchObject({ ok: true, model: "openai/gpt-oss-120b" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.groq.com/openai/v1/models");
    expect(init.headers.Authorization).toBe(`Bearer ${SECRET}`);
  });

  it("calls a 401 a wrong key and a model missing from the list an unknown model", async () => {
    respond(401, { error: { message: "Invalid API Key" } });
    expect(await testLlmConnection({ provider: "groq", apiKey: SECRET, model: "m" })).toMatchObject({ reason: "bad-key" });
    respond(200, { data: [{ id: "llama-x" }] });
    expect(await testLlmConnection({ provider: "groq", apiKey: SECRET, model: "m" })).toMatchObject({
      reason: "unknown-model",
    });
  });
});

describe("ollama-cloud", () => {
  it("sends a one-token chat with the key, since listing models doesn't check the key", async () => {
    const fetchMock = respond(200, { message: { role: "assistant", content: "h" }, done: true });
    const result = await testLlmConnection({ provider: "ollama-cloud", apiKey: SECRET, model: "gpt-oss:20b" });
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
    const result = await testLlmConnection({ provider: "ollama-cloud", apiKey: SECRET, baseUrl: "https://x.example" });
    expect(result).toMatchObject({ ok: false, reason: "unreachable" });
  });

  it("calls a 401 a wrong key and a 404 an unknown model", async () => {
    respond(401, "unauthorized");
    expect(await testLlmConnection({ provider: "ollama-cloud", apiKey: SECRET, model: "m" })).toMatchObject({
      reason: "bad-key",
    });
    respond(404, { error: "model 'm' not found" });
    expect(await testLlmConnection({ provider: "ollama-cloud", apiKey: SECRET, model: "m" })).toMatchObject({
      reason: "unknown-model",
    });
  });
});

describe("self-hosted ollama", () => {
  it("lists the server's models with no auth, and finds the model", async () => {
    const fetchMock = respond(200, { models: [{ name: "llama3.2:latest", model: "llama3.2:latest" }] });
    const result = await testLlmConnection({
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
    const result = await testLlmConnection({ provider: "ollama", baseUrl: "http://h:11434", model: "llama3.2" });
    expect(result).toMatchObject({ ok: false, reason: "unknown-model" });
    expect(result.message).toContain("llama3.2");
    expect(result.message).toContain("qwen3:8b");
  });

  it("calls a server that answers but isn't Ollama a wrong base URL, not a missing model", async () => {
    respond(200, "<html>a web page</html>");
    expect(await testLlmConnection({ provider: "ollama", baseUrl: "http://h", model: "m" })).toMatchObject({
      reason: "unreachable",
    });
    respond(404, "Not Found");
    expect(await testLlmConnection({ provider: "ollama", baseUrl: "http://h", model: "m" })).toMatchObject({
      reason: "unreachable",
    });
  });

  it("calls a server that doesn't answer unreachable", async () => {
    failToConnect();
    const result = await testLlmConnection({ provider: "ollama", baseUrl: "http://nowhere:11434", model: "m" });
    expect(result).toMatchObject({ ok: false, reason: "unreachable" });
    expect(result.message).toContain("http://nowhere:11434");
  });

  it("calls a base URL that isn't an http(s) URL unreachable, without calling anything", async () => {
    const fetchMock = respond(200);
    const result = await testLlmConnection({ provider: "ollama", baseUrl: "localhost:11434", model: "m" });
    expect(result).toMatchObject({ ok: false, reason: "unreachable" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("says the base URL is missing", async () => {
    const result = await testLlmConnection({ provider: "ollama", model: "m" });
    expect(result).toMatchObject({ ok: false, reason: "missing-base-url" });
  });
});

describe("every provider", () => {
  it.each(["anthropic", "ollama-cloud", "groq"])("%s: calls a network failure unreachable", async (provider) => {
    failToConnect();
    const result = await testLlmConnection({ provider, apiKey: SECRET, model: "m" });
    expect(result).toMatchObject({ ok: false, reason: "unreachable" });
  });

  it("gives a wrong key, an unreachable URL and an unknown model distinct messages", async () => {
    respond(401);
    const badKey = await testLlmConnection({ provider: "groq", apiKey: SECRET, model: "m" });
    failToConnect();
    const unreachable = await testLlmConnection({ provider: "groq", apiKey: SECRET, model: "m" });
    respond(200, { data: [] });
    const unknownModel = await testLlmConnection({ provider: "groq", apiKey: SECRET, model: "m" });
    expect(new Set([badKey.message, unreachable.message, unknownModel.message]).size).toBe(3);
  });

  it("reports any other HTTP status as a provider error with its status", async () => {
    respond(503, "overloaded");
    const result = await testLlmConnection({ provider: "groq", apiKey: SECRET, model: "m" });
    expect(result).toMatchObject({ ok: false, reason: "provider-error" });
    expect(result.message).toContain("503");
  });

  it("never puts the key in a message, even when the provider echoes it back", async () => {
    for (const status of [200, 401, 404, 500]) {
      respond(status, { error: { message: `bad key ${SECRET}` }, models: [] });
      for (const provider of ["anthropic", "ollama-cloud", "groq"]) {
        const result = await testLlmConnection({ provider, apiKey: SECRET, model: "m" });
        expect(JSON.stringify(result)).not.toContain(SECRET);
      }
    }
  });

  it("rejects a provider it doesn't know", async () => {
    await expect(testLlmConnection({ provider: "none" })).rejects.toThrow(/none/);
  });
});
