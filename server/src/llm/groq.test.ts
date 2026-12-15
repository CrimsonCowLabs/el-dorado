import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FIRST_ADMIN_ID } from "../users.js";
import { groqProviderFor } from "./groq.js";

// The first Admin's, whom the env vars below configure (#69).
const groqProvider = groqProviderFor(FIRST_ADMIN_ID);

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

describe("groqProvider", () => {
  const ORIGINAL_ENV = { ...process.env };

  beforeEach(() => {
    process.env.GROQ_API_KEY = "test-groq-key";
    delete process.env.LLM_MODEL;
    delete process.env.GROQ_VISION_MODEL;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    process.env = { ...ORIGINAL_ENV };
  });

  it("reports credentials based on GROQ_API_KEY", () => {
    expect(groqProvider.hasCredentials()).toBe(true);
    delete process.env.GROQ_API_KEY;
    expect(groqProvider.hasCredentials()).toBe(false);
  });

  it("names GROQ_API_KEY in the missing-credential hint", () => {
    expect(groqProvider.missingCredentialHint()).toMatch(/GROQ_API_KEY/);
  });

  it("hits Groq's OpenAI-compatible chat-completions endpoint with the bearer token, default model, and system+message shape", async () => {
    const fetchMock = mockFetchOnce(200, {
      choices: [{ message: { role: "assistant", content: "hello" }, finish_reason: "stop" }],
    });

    const result = await groqProvider.chat({
      system: "be terse",
      messages: [{ role: "user", content: "hi" }],
    });

    expect(result).toEqual({ text: "hello", refused: false });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.groq.com/openai/v1/chat/completions");
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe("Bearer test-groq-key");
    const body = JSON.parse(init.body);
    expect(body.model).toBe("openai/gpt-oss-120b");
    expect(body.stream).toBe(false);
    expect(body.messages).toEqual([
      { role: "system", content: "be terse" },
      { role: "user", content: "hi" },
    ]);
  });

  it("prepends the JSON context block ahead of the caller's messages", async () => {
    const fetchMock = mockFetchOnce(200, { choices: [{ message: { content: "ok" }, finish_reason: "stop" }] });

    await groqProvider.chat({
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

  it("respects the LLM_MODEL override", async () => {
    process.env.LLM_MODEL = "some-other-model";
    const fetchMock = mockFetchOnce(200, { choices: [{ message: { content: "ok" }, finish_reason: "stop" }] });

    await groqProvider.chat({ system: "sys", messages: [{ role: "user", content: "hi" }] });

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.model).toBe("some-other-model");
  });

  it("respects a per-call `model` override over LLM_MODEL", async () => {
    process.env.LLM_MODEL = "should-be-ignored";
    const fetchMock = mockFetchOnce(200, { choices: [{ message: { content: "ok" }, finish_reason: "stop" }] });

    await groqProvider.chat({ system: "sys", messages: [{ role: "user", content: "hi" }], model: "vision-model" });

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.model).toBe("vision-model");
  });

  it("throws with the upstream status on a non-ok response", async () => {
    mockFetchOnce(429, "rate limited");

    await expect(
      groqProvider.chat({ system: "sys", messages: [{ role: "user", content: "hi" }] })
    ).rejects.toThrow(/429/);
  });

  it("omits `tools` from the request when no tools are passed", async () => {
    const fetchMock = mockFetchOnce(200, { choices: [{ message: { content: "ok" }, finish_reason: "stop" }] });

    await groqProvider.chat({ system: "sys", messages: [{ role: "user", content: "hi" }] });

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.tools).toBeUndefined();
  });

  it("translates a neutral tool def into the OpenAI-function-style wire format", async () => {
    const fetchMock = mockFetchOnce(200, { choices: [{ message: { content: "ok" }, finish_reason: "stop" }] });
    const tool = {
      name: "search_news",
      description: "search financial news",
      parameters: {
        type: "object" as const,
        properties: { symbol: { type: "string", description: "ticker" } },
        required: [],
      },
    };

    await groqProvider.chat({ system: "sys", messages: [{ role: "user", content: "hi" }], tools: [tool] });

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.tools).toEqual([
      { type: "function", function: { name: "search_news", description: "search financial news", parameters: tool.parameters } },
    ]);
  });

  it("parses choices[0].message.tool_calls (stringified JSON arguments) into neutral toolCalls", async () => {
    mockFetchOnce(200, {
      choices: [
        {
          message: {
            role: "assistant",
            content: "",
            tool_calls: [{ id: "call_1", function: { name: "search_news", arguments: '{"symbol":"AAPL"}' } }],
          },
          finish_reason: "tool_calls",
        },
      ],
    });

    const result = await groqProvider.chat({
      system: "sys",
      messages: [{ role: "user", content: "AAPL news?" }],
      tools: [
        { name: "search_news", description: "d", parameters: { type: "object", properties: {}, required: [] } },
      ],
    });

    expect(result.toolCalls).toEqual([{ id: "call_1", name: "search_news", arguments: { symbol: "AAPL" } }]);
  });

  it("parses choices[0].message.tool_calls with object arguments into neutral toolCalls too", async () => {
    mockFetchOnce(200, {
      choices: [
        {
          message: { content: "", tool_calls: [{ function: { name: "search_news", arguments: { symbol: "AAPL" } } }] },
          finish_reason: "tool_calls",
        },
      ],
    });

    const result = await groqProvider.chat({
      system: "sys",
      messages: [{ role: "user", content: "AAPL news?" }],
    });

    expect(result.toolCalls).toEqual([{ id: "search_news-0", name: "search_news", arguments: { symbol: "AAPL" } }]);
  });

  it("leaves toolCalls undefined when the response has no tool_calls", async () => {
    mockFetchOnce(200, { choices: [{ message: { content: "ok" }, finish_reason: "stop" }] });
    const result = await groqProvider.chat({ system: "sys", messages: [{ role: "user", content: "hi" }] });
    expect(result.toolCalls).toBeUndefined();
  });

  it("ignores an optional `reasoning` field alongside tool_calls", async () => {
    mockFetchOnce(200, {
      choices: [
        {
          message: {
            content: "",
            reasoning: "thinking it through...",
            tool_calls: [{ id: "call_1", function: { name: "search_news", arguments: "{}" } }],
          },
          finish_reason: "tool_calls",
        },
      ],
    });

    const result = await groqProvider.chat({ system: "sys", messages: [{ role: "user", content: "hi" }] });
    expect(result.text).toBe("");
    expect(result.toolCalls).toEqual([{ id: "call_1", name: "search_news", arguments: {} }]);
  });

  it("maps usage.prompt_tokens/completion_tokens into neutral usage", async () => {
    mockFetchOnce(200, {
      choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 123, completion_tokens: 45, total_tokens: 168 },
    });

    const result = await groqProvider.chat({ system: "sys", messages: [{ role: "user", content: "hi" }] });

    expect(result.usage).toEqual({ inputTokens: 123, outputTokens: 45 });
  });

  it("omits usage when prompt_tokens/completion_tokens are missing or non-numeric", async () => {
    mockFetchOnce(200, { choices: [{ message: { content: "ok" }, finish_reason: "stop" }] });
    const result = await groqProvider.chat({ system: "sys", messages: [{ role: "user", content: "hi" }] });
    expect(result.usage).toBeUndefined();

    mockFetchOnce(200, {
      choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
      usage: { prompt_tokens: "oops", completion_tokens: 45 },
    });
    const result2 = await groqProvider.chat({ system: "sys", messages: [{ role: "user", content: "hi" }] });
    expect(result2.usage).toBeUndefined();
  });

  it("translates an image-part message into OpenAI-style multi-part content with a data: URI", async () => {
    const fetchMock = mockFetchOnce(200, { choices: [{ message: { content: "ok" }, finish_reason: "stop" }] });

    await groqProvider.chat({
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
    expect(body.messages[1]).toEqual({
      role: "user",
      content: [
        { type: "text", text: "what is this?" },
        { type: "image_url", image_url: { url: "data:image/png;base64,aGVsbG8=" } },
      ],
    });
  });

  it("keeps plain-string content as a string when there's no image", async () => {
    const fetchMock = mockFetchOnce(200, { choices: [{ message: { content: "ok" }, finish_reason: "stop" }] });

    await groqProvider.chat({ system: "sys", messages: [{ role: "user", content: "hi" }] });

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.messages[1]).toEqual({ role: "user", content: "hi" });
  });

  it("throws loudly on an unresolved image-ref part instead of silently dropping it", async () => {
    mockFetchOnce(200, { choices: [{ message: { content: "ok" }, finish_reason: "stop" }] });

    await expect(
      groqProvider.chat({
        system: "sys",
        messages: [{ role: "user", content: [{ type: "image-ref", id: "abc123.png", mimeType: "image/png" }] }],
      })
    ).rejects.toThrow(/Unresolved image-ref part/);
  });

  it("isAuthError is true for 401/403, false otherwise", async () => {
    mockFetchOnce(401, { error: { message: "invalid api key" } });
    await expect(
      groqProvider.chat({ system: "sys", messages: [{ role: "user", content: "hi" }] })
    ).rejects.toSatisfy((err: unknown) => groqProvider.isAuthError(err));

    mockFetchOnce(500, "boom");
    await expect(
      groqProvider.chat({ system: "sys", messages: [{ role: "user", content: "hi" }] })
    ).rejects.toSatisfy((err: unknown) => !groqProvider.isAuthError(err));
  });

  it("isRateLimitError is true for a 429 GroqHttpError, false for other statuses and non-Groq errors (eodgooch/OpenTerminal#85)", async () => {
    mockFetchOnce(429, "rate limited");
    await expect(
      groqProvider.chat({ system: "sys", messages: [{ role: "user", content: "hi" }] })
    ).rejects.toSatisfy((err: unknown) => groqProvider.isRateLimitError?.(err) === true);

    mockFetchOnce(500, "boom");
    await expect(
      groqProvider.chat({ system: "sys", messages: [{ role: "user", content: "hi" }] })
    ).rejects.toSatisfy((err: unknown) => groqProvider.isRateLimitError?.(err) === false);

    expect(groqProvider.isRateLimitError?.(new Error("429 but not a GroqHttpError"))).toBe(false);
  });

  describe("resolveVisionModel", () => {
    it("returns GROQ_VISION_MODEL when set", () => {
      process.env.GROQ_VISION_MODEL = "qwen/qwen3.8-27b";
      expect(groqProvider.resolveVisionModel?.()).toEqual({ model: "qwen/qwen3.8-27b" });
    });

    it("declines with an actionable reason naming GROQ_VISION_MODEL when unset, rather than falling back to LLM_MODEL", () => {
      process.env.LLM_MODEL = "openai/gpt-oss-120b";
      const resolution = groqProvider.resolveVisionModel?.();
      expect(resolution).toMatchObject({ unsupported: true });
      expect((resolution as { reason: string }).reason).toMatch(/GROQ_VISION_MODEL/);
    });
  });
});
