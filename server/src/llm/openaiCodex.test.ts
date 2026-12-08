import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openSettingsStore, SETTINGS_TABLE_SQL, setSettingsStore, setStoredSetting } from "../config.js";
import { activeProvider, fallbackProvider, FALLBACK_LLM_PROVIDER_CHOICES, isAiAvailable, LLM_PROVIDER_CHOICES } from "./index.js";
import { deleteProviderSignIn, markProviderSignInExpired, saveProviderSignIn } from "./providerSignIn.js";
import { CODEX_RESPONSES_URL, OPENAI_CODEX_DEFAULT_MODEL, openaiCodexProvider, parseCodexStream } from "./openaiCodex.js";

// The openai-codex LLM Provider (ADR-0014): chosen like any other, with a Provider Sign-in for
// its credentials (#237), chatting through the Codex backend's Responses API (#238).

let sqlite: Database.Database;
const ORIGINAL_ENV = { ...process.env };

beforeEach(() => {
  delete process.env.LLM_PROVIDER;
  delete process.env.FALLBACK_LLM_PROVIDER;
  delete process.env.LLM_MODEL;
  sqlite = new Database(":memory:");
  sqlite.exec(SETTINGS_TABLE_SQL);
  setSettingsStore(openSettingsStore(sqlite));
  setStoredSetting("LLM_PROVIDER", "openai-codex");
});

afterEach(() => {
  vi.unstubAllGlobals();
  setSettingsStore(null);
  sqlite.close();
  process.env = { ...ORIGINAL_ENV };
});

const signIn = () =>
  saveProviderSignIn("openai-codex", { accessToken: "a", refreshToken: "r", idToken: "h.e30.s", accountId: "acct" });

describe("openai-codex LLM Provider", () => {
  it("is an LLM_PROVIDER choice", () => {
    expect(LLM_PROVIDER_CHOICES).toContain("openai-codex");
    expect(activeProvider().name).toBe("openai-codex");
  });

  it("isn't a Fallback Provider choice until its usage limits are handled (#241)", () => {
    expect(FALLBACK_LLM_PROVIDER_CHOICES).not.toContain("openai-codex");
    process.env.FALLBACK_LLM_PROVIDER = "openai-codex";
    expect(() => fallbackProvider()).toThrow(/can't be the Fallback Provider yet/);
  });

  it("has credentials only while signed in and not expired", () => {
    expect(isAiAvailable()).toBe(false);
    expect(activeProvider().missingCredentialHint()).toMatch(/sign in with ChatGPT/);
    signIn();
    expect(isAiAvailable()).toBe(true);
    markProviderSignInExpired("openai-codex");
    expect(isAiAvailable()).toBe(false);
    expect(activeProvider().missingCredentialHint()).toMatch(/expired/);
  });
});

// --- chat (#238): the Codex backend's Responses API, streamed and read in full ---

/** A server-sent event stream, one `event:`/`data:` pair per event. */
function sse(...events: Array<{ type: string } & Record<string, unknown>>): string {
  return events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
}

const completed = (usage?: unknown) => ({
  type: "response.completed",
  response: { id: "resp_1", status: "completed", ...(usage ? { usage } : {}) },
});

// Event sequences as the spike (#236) saw them.
const TEXT_STREAM = sse(
  { type: "response.created", response: { id: "resp_1" } },
  { type: "response.in_progress", response: { id: "resp_1" } },
  { type: "response.output_item.added", item: { type: "message", role: "assistant", content: [] } },
  { type: "response.content_part.added", part: { type: "output_text", text: "" } },
  { type: "response.output_text.delta", delta: "Hel" },
  { type: "response.output_text.delta", delta: "lo" },
  { type: "response.metadata" },
  { type: "response.output_text.done", text: "Hello" },
  {
    type: "response.output_item.done",
    item: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Hello" }] },
  },
  completed({ input_tokens: 12, input_tokens_details: {}, output_tokens: 3, output_tokens_details: {}, total_tokens: 15 })
);

const TOOL_STREAM = sse(
  { type: "response.created", response: { id: "resp_1" } },
  { type: "response.output_item.added", item: { type: "function_call", name: "get_quote", call_id: "call_1" } },
  { type: "response.function_call_arguments.delta", delta: '{"symbol":' },
  { type: "response.function_call_arguments.done", arguments: '{"symbol":"AAPL"}' },
  {
    type: "response.output_item.done",
    item: { type: "function_call", id: "fc_1", call_id: "call_1", name: "get_quote", arguments: '{"symbol":"AAPL"}' },
  },
  { type: "response.metadata" },
  completed({ input_tokens: 40, output_tokens: 9 })
);

function mockFetch(...responses: Array<{ status?: number; body: string }>) {
  const fetchMock = vi.fn();
  for (const r of responses) fetchMock.mockResolvedValueOnce(new Response(r.body, { status: r.status ?? 200 }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const hi = { system: "s", messages: [{ role: "user" as const, content: "hi" }] };

describe("openai-codex chat", () => {
  beforeEach(signIn);

  it("posts a streamed, unstored Responses API request with OpenTerminal's own headers", async () => {
    const fetchMock = mockFetch({ body: TEXT_STREAM });
    await openaiCodexProvider.chat({
      system: "be terse",
      messages: [
        { role: "user", content: "hi" },
        { role: "assistant", content: "hello" },
        { role: "user", content: [{ type: "text", text: "and?" }] },
      ],
    });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(CODEX_RESPONSES_URL);
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe("Bearer a");
    expect(init.headers["ChatGPT-Account-ID"]).toBe("acct");
    expect(init.headers.originator).toBe("openterminal");
    expect(init.headers["User-Agent"]).toMatch(/^OpenTerminal /);
    expect(init.headers["User-Agent"]).not.toMatch(/codex/i);
    expect(JSON.parse(init.body)).toEqual({
      model: OPENAI_CODEX_DEFAULT_MODEL,
      instructions: "be terse",
      input: [
        { type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] },
        { type: "message", role: "assistant", content: [{ type: "output_text", text: "hello" }] },
        { type: "message", role: "user", content: [{ type: "input_text", text: "and?" }] },
      ],
      reasoning: { effort: "medium" },
      stream: true,
      store: false,
    });
  });

  it("uses LLM_MODEL unless the call names a model, and folds the terminal context in ahead of the messages", async () => {
    setStoredSetting("LLM_MODEL", "gpt-6-luna");
    const fetchMock = mockFetch({ body: TEXT_STREAM }, { body: TEXT_STREAM });
    await openaiCodexProvider.chat({ ...hi, context: { symbol: "AAPL" } });
    await openaiCodexProvider.chat({ ...hi, model: "gpt-6-sol" });

    const first = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(first.model).toBe("gpt-6-luna");
    expect(first.input[0].content[0].text).toBe('Current terminal context (JSON):\n{"symbol":"AAPL"}');
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).model).toBe("gpt-6-sol");
  });

  it("reads the account id from the ID token when the sign-in didn't store one", async () => {
    const claims = Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "from-token" } })).toString(
      "base64url"
    );
    saveProviderSignIn("openai-codex", { accessToken: "a", refreshToken: "r", idToken: `h.${claims}.s` });
    const fetchMock = mockFetch({ body: TEXT_STREAM });
    await openaiCodexProvider.chat(hi);
    expect(fetchMock.mock.calls[0][1].headers["ChatGPT-Account-ID"]).toBe("from-token");
  });

  it("returns the model's text and token usage from a text turn", async () => {
    mockFetch({ body: TEXT_STREAM });
    expect(await openaiCodexProvider.chat(hi)).toEqual({
      text: "Hello",
      refused: false,
      toolCalls: undefined,
      usage: { inputTokens: 12, outputTokens: 3 },
    });
  });

  it("offers the tools as function tools and returns the model's function calls as Tool Calls", async () => {
    const fetchMock = mockFetch({ body: TOOL_STREAM });
    const parameters = { type: "object" as const, properties: { symbol: { type: "string" } }, required: ["symbol"] };
    const result = await openaiCodexProvider.chat({
      system: "s",
      messages: [{ role: "user", content: "quote AAPL" }],
      tools: [{ name: "get_quote", description: "A quote", parameters }],
    });

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.tools).toEqual([{ type: "function", name: "get_quote", description: "A quote", parameters, strict: false }]);
    expect(body.tool_choice).toBe("auto");
    expect(result).toEqual({
      text: "",
      refused: false,
      toolCalls: [{ id: "call_1", name: "get_quote", arguments: { symbol: "AAPL" } }],
      usage: { inputTokens: 40, outputTokens: 9 },
    });
  });

  it("sends no tools when none are offered", async () => {
    const fetchMock = mockFetch({ body: TEXT_STREAM });
    await openaiCodexProvider.chat({ ...hi, tools: [] });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body).not.toHaveProperty("tools");
    expect(body).not.toHaveProperty("tool_choice");
  });

  it("declines image-bearing turns until #240", () => {
    expect(openaiCodexProvider.resolveVisionModel?.()).toMatchObject({ unsupported: true });
  });

  describe("errors", () => {
    const failure = () =>
      openaiCodexProvider.chat(hi).then(
        () => {
          throw new Error("expected chat() to fail");
        },
        (e: unknown) => e as Error & { status?: number; code?: string }
      );

    it("reports a rejected token (401) as an auth error", async () => {
      mockFetch({ status: 401, body: JSON.stringify({ detail: "Unauthorized" }) });
      const err = await failure();
      expect(err.message).toBe("openai-codex 401: Unauthorized");
      expect(openaiCodexProvider.isAuthError(err)).toBe(true);
    });

    it("reports a 403 as an auth error", async () => {
      mockFetch({ status: 403, body: "Forbidden" });
      expect(openaiCodexProvider.isAuthError(await failure())).toBe(true);
    });

    it("reports a sign-in gone by call time as an auth error, without calling the backend", async () => {
      const fetchMock = mockFetch();
      deleteProviderSignIn("openai-codex");
      expect(openaiCodexProvider.isAuthError(await failure())).toBe(true);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("reports a sign-in with no ChatGPT account id as an auth error, without calling the backend", async () => {
      saveProviderSignIn("openai-codex", { accessToken: "a", refreshToken: "r", idToken: "h.e30.s" });
      const fetchMock = mockFetch();
      expect(openaiCodexProvider.isAuthError(await failure())).toBe(true);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("names LLM_MODEL when the model isn't in the account's catalog, and isn't an auth error", async () => {
      setStoredSetting("LLM_MODEL", "no-such-model");
      mockFetch({
        status: 400,
        body: JSON.stringify({
          detail: "The 'no-such-model' model is not supported when using Codex with a ChatGPT account.",
          error: { type: "invalid_request_error", code: "model_not_found", subreason: "model_not_in_accessible_catalog" },
        }),
      });
      const err = await failure();
      expect(err.message).toMatch(/^openai-codex 400: the model "no-such-model" isn't available .*LLM_MODEL/);
      expect(err.code).toBe("model_not_found");
      expect(openaiCodexProvider.isAuthError(err)).toBe(false);
    });

    it("uses the body's detail for other HTTP errors", async () => {
      mockFetch({ status: 400, body: JSON.stringify({ detail: "Unsupported parameter: temperature" }) });
      const err = await failure();
      expect(err.message).toBe("openai-codex 400: Unsupported parameter: temperature");
      expect(err.status).toBe(400);
      expect(openaiCodexProvider.isAuthError(err)).toBe(false);
    });

    it("doesn't repeat a body that isn't JSON", async () => {
      mockFetch({ status: 502, body: "<html>bad gateway</html>" });
      const err = await failure();
      expect(err.message).not.toMatch(/html/);
      expect(err.status).toBe(502);
    });

    it("never treats a generic failure as an auth error", () => {
      expect(openaiCodexProvider.isAuthError(new Error("boom"))).toBe(false);
    });
  });
});

describe("parseCodexStream", () => {
  const thrown = (body: string) => {
    try {
      parseCodexStream(body);
    } catch (e) {
      return e;
    }
    throw new Error("expected parseCodexStream to throw");
  };

  it("falls back to the text deltas when no finished message arrived", () => {
    const result = parseCodexStream(
      sse({ type: "response.output_text.delta", delta: "O" }, { type: "response.output_text.delta", delta: "K" }, completed())
    );
    expect(result).toEqual({ text: "OK", refused: false, toolCalls: undefined, usage: undefined });
  });

  it("keeps the text said alongside function calls, and tolerates bad arguments", () => {
    const result = parseCodexStream(
      sse(
        { type: "response.output_item.done", item: { type: "message", content: [{ type: "output_text", text: "Checking." }] } },
        { type: "response.output_item.done", item: { type: "function_call", call_id: "c1", name: "a", arguments: "{}" } },
        { type: "response.output_item.done", item: { type: "function_call", call_id: "c2", name: "b", arguments: "not json" } },
        completed()
      )
    );
    expect(result.text).toBe("Checking.");
    expect(result.toolCalls).toEqual([
      { id: "c1", name: "a", arguments: {} },
      { id: "c2", name: "b", arguments: {} },
    ]);
  });

  it("ignores reasoning items and non-JSON data lines, and accepts CRLF line endings", () => {
    const body =
      sse({ type: "response.output_item.done", item: { type: "reasoning", summary: [] } }).replace(/\n/g, "\r\n") +
      "data: [DONE]\n\n" +
      sse({ type: "response.output_item.done", item: { type: "message", content: [{ type: "output_text", text: "hi" }] } }, completed());
    expect(parseCodexStream(body).text).toBe("hi");
  });

  it("marks a refusal", () => {
    const result = parseCodexStream(
      sse({ type: "response.output_item.done", item: { type: "message", content: [{ type: "refusal", refusal: "no" }] } }, completed())
    );
    expect(result.refused).toBe(true);
  });

  it("throws on a response.failed event, with its message and code", () => {
    const err = thrown(sse({ type: "response.failed", response: { error: { code: "server_error", message: "Something broke" } } }));
    expect(err).toMatchObject({ message: "openai-codex response failed: Something broke", code: "server_error", status: undefined });
    expect(openaiCodexProvider.isAuthError(err)).toBe(false);
  });

  it("throws on an error event", () => {
    expect(thrown(sse({ type: "error", code: "server_is_overloaded", message: "Slow down" }))).toMatchObject({
      message: "openai-codex stream error: Slow down",
      code: "server_is_overloaded",
    });
  });

  it("throws on an incomplete response", () => {
    expect(thrown(sse({ type: "response.incomplete", response: { incomplete_details: { reason: "max_output_tokens" } } }))).toMatchObject({
      message: "openai-codex response incomplete: max_output_tokens",
    });
  });

  it("throws when the stream ends before response.completed", () => {
    expect(thrown(sse({ type: "response.output_text.delta", delta: "Hel" }))).toMatchObject({
      message: expect.stringMatching(/ended before the response completed/),
    });
  });
});
