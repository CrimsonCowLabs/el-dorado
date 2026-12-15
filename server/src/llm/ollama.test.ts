import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FIRST_ADMIN_ID } from "../users.js";
import { ollamaProviderFor, ollamaSelfHostedProviderFor } from "./ollama.js";
import { LlmConfigError } from "./types.js";

// The first Admin's, whom the env vars below configure (#69).
const ollamaProvider = ollamaProviderFor(FIRST_ADMIN_ID);
const ollamaSelfHostedProvider = ollamaSelfHostedProviderFor(FIRST_ADMIN_ID);

function mockFetchOnce(status: number, body: unknown) {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("ollamaProvider", () => {
  const ORIGINAL_ENV = { ...process.env };

  beforeEach(() => {
    process.env.OLLAMA_API_KEY = "test-ollama-key";
    delete process.env.OLLAMA_BASE_URL;
    delete process.env.LLM_MODEL;
    delete process.env.OLLAMA_MODEL;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    process.env = { ...ORIGINAL_ENV };
  });

  it("reports credentials based on OLLAMA_API_KEY", () => {
    expect(ollamaProvider.hasCredentials()).toBe(true);
    delete process.env.OLLAMA_API_KEY;
    expect(ollamaProvider.hasCredentials()).toBe(false);
  });

  it("hits the native /api/chat endpoint with the bearer token, default model, and system+message shape", async () => {
    const fetchMock = mockFetchOnce(200, { message: { role: "assistant", content: "hello" } });

    const result = await ollamaProvider.chat({
      system: "be terse",
      messages: [{ role: "user", content: "hi" }],
    });

    expect(result).toEqual({ text: "hello", refused: false });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://ollama.com/api/chat");
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe("Bearer test-ollama-key");
    const body = JSON.parse(init.body);
    expect(body.model).toBe("gpt-oss:120b");
    expect(body.stream).toBe(false);
    expect(body.messages).toEqual([
      { role: "system", content: "be terse" },
      { role: "user", content: "hi" },
    ]);
    // No thinking/reasoning param is ever sent to Ollama Cloud.
    expect(body.thinking).toBeUndefined();
  });

  it("prepends the JSON context block ahead of the caller's messages", async () => {
    const fetchMock = mockFetchOnce(200, { message: { content: "ok" } });

    await ollamaProvider.chat({
      system: "sys",
      messages: [{ role: "user", content: "hi" }],
      context: { symbol: "AAPL" },
    });

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.messages[1]).toEqual({
      role: "user",
      content: `Current terminal context (JSON):\n${JSON.stringify({ symbol: "AAPL" })}`,
    });
    expect(body.messages[2]).toEqual({ role: "user", content: "hi" });
  });

  it("respects OLLAMA_BASE_URL and LLM_MODEL overrides", async () => {
    process.env.OLLAMA_BASE_URL = "https://custom.example.com/";
    process.env.LLM_MODEL = "some-other-model";
    const fetchMock = mockFetchOnce(200, { message: { content: "ok" } });

    await ollamaProvider.chat({ system: "sys", messages: [{ role: "user", content: "hi" }] });

    const [url] = fetchMock.mock.calls[0];
    expect(url).toBe("https://custom.example.com/api/chat");
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.model).toBe("some-other-model");
  });

  it("throws with the upstream status on a non-ok response", async () => {
    mockFetchOnce(429, "rate limited");

    await expect(
      ollamaProvider.chat({ system: "sys", messages: [{ role: "user", content: "hi" }] })
    ).rejects.toThrow(/429/);
  });

  it("omits `tools` from the request when no tools are passed", async () => {
    const fetchMock = mockFetchOnce(200, { message: { content: "ok" } });

    await ollamaProvider.chat({ system: "sys", messages: [{ role: "user", content: "hi" }] });

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.tools).toBeUndefined();
  });

  it("translates a neutral tool def into Ollama's OpenAI-function-style wire format", async () => {
    const fetchMock = mockFetchOnce(200, { message: { content: "ok" } });
    const tool = {
      name: "search_news",
      description: "search financial news",
      parameters: {
        type: "object" as const,
        properties: { symbol: { type: "string", description: "ticker" } },
        required: [],
      },
    };

    await ollamaProvider.chat({ system: "sys", messages: [{ role: "user", content: "hi" }], tools: [tool] });

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.tools).toEqual([
      { type: "function", function: { name: "search_news", description: "search financial news", parameters: tool.parameters } },
    ]);
  });

  it("parses message.tool_calls (object arguments) into neutral toolCalls", async () => {
    mockFetchOnce(200, {
      message: {
        role: "assistant",
        content: "",
        tool_calls: [{ id: "call_1", function: { name: "search_news", arguments: { symbol: "AAPL" } } }],
      },
    });

    const result = await ollamaProvider.chat({
      system: "sys",
      messages: [{ role: "user", content: "AAPL news?" }],
      tools: [
        { name: "search_news", description: "d", parameters: { type: "object", properties: {}, required: [] } },
      ],
    });

    expect(result.toolCalls).toEqual([{ id: "call_1", name: "search_news", arguments: { symbol: "AAPL" } }]);
  });

  it("parses message.tool_calls with stringified JSON arguments into neutral toolCalls", async () => {
    mockFetchOnce(200, {
      message: {
        content: "",
        tool_calls: [{ function: { name: "search_news", arguments: '{"symbol":"AAPL"}' } }],
      },
    });

    const result = await ollamaProvider.chat({
      system: "sys",
      messages: [{ role: "user", content: "AAPL news?" }],
    });

    expect(result.toolCalls).toEqual([{ id: "search_news-0", name: "search_news", arguments: { symbol: "AAPL" } }]);
  });

  it("leaves toolCalls undefined when the response has no tool_calls", async () => {
    mockFetchOnce(200, { message: { content: "ok" } });
    const result = await ollamaProvider.chat({ system: "sys", messages: [{ role: "user", content: "hi" }] });
    expect(result.toolCalls).toBeUndefined();
  });

  it("maps top-level prompt_eval_count/eval_count into neutral usage", async () => {
    mockFetchOnce(200, { message: { content: "ok" }, prompt_eval_count: 123, eval_count: 45 });

    const result = await ollamaProvider.chat({ system: "sys", messages: [{ role: "user", content: "hi" }] });

    expect(result.usage).toEqual({ inputTokens: 123, outputTokens: 45 });
  });

  it("omits usage when prompt_eval_count/eval_count are missing or non-numeric", async () => {
    mockFetchOnce(200, { message: { content: "ok" } });
    const result = await ollamaProvider.chat({ system: "sys", messages: [{ role: "user", content: "hi" }] });
    expect(result.usage).toBeUndefined();

    mockFetchOnce(200, { message: { content: "ok" }, prompt_eval_count: "oops", eval_count: 45 });
    const result2 = await ollamaProvider.chat({ system: "sys", messages: [{ role: "user", content: "hi" }] });
    expect(result2.usage).toBeUndefined();
  });

  it("translates an image-part message into Ollama's native {content, images} shape", async () => {
    const fetchMock = mockFetchOnce(200, { message: { content: "ok" } });

    await ollamaProvider.chat({
      system: "sys",
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "what is this?" },
            { type: "image", mimeType: "image/png", data: "aGVsbG8=" },
          ],
        },
      ],
    });

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.messages[1]).toEqual({ role: "user", content: "what is this?", images: ["aGVsbG8="] });
  });

  it("respects a per-call `model` override over LLM_MODEL", async () => {
    process.env.LLM_MODEL = "should-be-ignored";
    const fetchMock = mockFetchOnce(200, { message: { content: "ok" } });

    await ollamaProvider.chat({ system: "sys", messages: [{ role: "user", content: "hi" }], model: "vision-model" });

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.model).toBe("vision-model");
  });

  it("prefers OLLAMA_MODEL over LLM_MODEL when both are set (eodgooch/OpenTerminal#85)", async () => {
    process.env.OLLAMA_MODEL = "llama3.1";
    process.env.LLM_MODEL = "should-be-ignored";
    const fetchMock = mockFetchOnce(200, { message: { content: "ok" } });

    await ollamaProvider.chat({ system: "sys", messages: [{ role: "user", content: "hi" }] });

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.model).toBe("llama3.1");
    delete process.env.OLLAMA_MODEL;
  });
});

describe("ollamaSelfHostedProvider", () => {
  const ORIGINAL_ENV = { ...process.env };

  beforeEach(() => {
    delete process.env.OLLAMA_API_KEY;
    process.env.OLLAMA_BASE_URL = "http://localhost:11434";
    delete process.env.LLM_MODEL;
    delete process.env.OLLAMA_MODEL;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    process.env = { ...ORIGINAL_ENV };
  });

  it("reports credentials based on OLLAMA_BASE_URL, not OLLAMA_API_KEY", () => {
    expect(ollamaSelfHostedProvider.hasCredentials()).toBe(true);
    delete process.env.OLLAMA_BASE_URL;
    expect(ollamaSelfHostedProvider.hasCredentials()).toBe(false);
    // Setting an API key alone (no base URL) still must not count as ready.
    process.env.OLLAMA_API_KEY = "some-key";
    expect(ollamaSelfHostedProvider.hasCredentials()).toBe(false);
  });

  it("never sends an Authorization header, even when OLLAMA_API_KEY happens to be set", async () => {
    process.env.OLLAMA_API_KEY = "leftover-key";
    const fetchMock = mockFetchOnce(200, { message: { content: "hello" } });

    await ollamaSelfHostedProvider.chat({ system: "sys", messages: [{ role: "user", content: "hi" }] });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://localhost:11434/api/chat");
    expect(init.headers.Authorization).toBeUndefined();
  });

  it("uses OLLAMA_BASE_URL directly with no fallback to the hosted ollama.com default", async () => {
    process.env.OLLAMA_BASE_URL = "http://my-ollama-box:11434/";
    const fetchMock = mockFetchOnce(200, { message: { content: "ok" } });

    await ollamaSelfHostedProvider.chat({ system: "sys", messages: [{ role: "user", content: "hi" }] });

    const [url] = fetchMock.mock.calls[0];
    expect(url).toBe("http://my-ollama-box:11434/api/chat");
  });

  it("throws LlmConfigError instead of silently defaulting when OLLAMA_BASE_URL is unset", async () => {
    delete process.env.OLLAMA_BASE_URL;
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      ollamaSelfHostedProvider.chat({ system: "sys", messages: [{ role: "user", content: "hi" }] })
    ).rejects.toThrow(LlmConfigError);
    await expect(
      ollamaSelfHostedProvider.chat({ system: "sys", messages: [{ role: "user", content: "hi" }] })
    ).rejects.toThrow(/OLLAMA_BASE_URL/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("prefers OLLAMA_MODEL over LLM_MODEL for the self-hosted provider too (eodgooch/OpenTerminal#85) -- needed when ollama is only a fallback for a provider whose model lives in LLM_MODEL", async () => {
    process.env.OLLAMA_MODEL = "llama3.1";
    process.env.LLM_MODEL = "openai/gpt-oss-120b"; // e.g. Groq's model id, when ollama is only the fallback
    const fetchMock = mockFetchOnce(200, { message: { content: "ok" } });

    await ollamaSelfHostedProvider.chat({ system: "sys", messages: [{ role: "user", content: "hi" }] });

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.model).toBe("llama3.1");
    delete process.env.OLLAMA_MODEL;
  });

  it("resolveVisionModel chain is OLLAMA_VISION_MODEL || OLLAMA_MODEL || LLM_MODEL (eodgooch/OpenTerminal#85)", () => {
    process.env.LLM_MODEL = "text-only-fallback";
    expect(ollamaSelfHostedProvider.resolveVisionModel?.()).toEqual({ model: "text-only-fallback" });

    process.env.OLLAMA_MODEL = "llama3.1";
    expect(ollamaSelfHostedProvider.resolveVisionModel?.()).toEqual({ model: "llama3.1" });

    process.env.OLLAMA_VISION_MODEL = "llama3.2-vision";
    expect(ollamaSelfHostedProvider.resolveVisionModel?.()).toEqual({ model: "llama3.2-vision" });

    delete process.env.OLLAMA_VISION_MODEL;
    delete process.env.OLLAMA_MODEL;
  });

  it("still does native tool-calling and response parsing identically to ollama-cloud", async () => {
    mockFetchOnce(200, {
      message: {
        role: "assistant",
        content: "",
        tool_calls: [{ id: "call_1", function: { name: "search_news", arguments: { symbol: "AAPL" } } }],
      },
      prompt_eval_count: 10,
      eval_count: 5,
    });

    const result = await ollamaSelfHostedProvider.chat({
      system: "sys",
      messages: [{ role: "user", content: "AAPL news?" }],
      tools: [
        { name: "search_news", description: "d", parameters: { type: "object", properties: {}, required: [] } },
      ],
    });

    expect(result.toolCalls).toEqual([{ id: "call_1", name: "search_news", arguments: { symbol: "AAPL" } }]);
    expect(result.usage).toEqual({ inputTokens: 10, outputTokens: 5 });
  });
});
