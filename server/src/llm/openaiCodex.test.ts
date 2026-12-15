import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FIRST_ADMIN_ID } from "../users.js";
import { openSettingsStore, SETTINGS_TABLE_SQL, setSettingsStore, setStoredSetting } from "../config.js";
import {
  activeProvider,
  chatWithFallback,
  fallbackProvider,
  FALLBACK_LLM_PROVIDER_CHOICES,
  isAiAvailable,
  LLM_PROVIDER_CHOICES,
} from "./index.js";
import { CODEX_CLIENT_ID, OAUTH_TOKEN_URL } from "./openaiCodexAuth.js";
import {
  deleteProviderSignIn,
  markProviderSignInExpired,
  providerSignInStatus,
  readProviderSignIn,
  saveProviderSignIn,
} from "./providerSignIn.js";
import {
  CODEX_RESPONSES_URL,
  OPENAI_CODEX_DEFAULT_MODEL,
  openaiCodexProviderFor,
  parseCodexStream,
  usageLimitResetsAt,
} from "./openaiCodex.js";

// The first Admin's, whose LLM Provider these tests set up (#69).
const openaiCodexProvider = openaiCodexProviderFor(FIRST_ADMIN_ID);

// The openai-codex LLM Provider (ADR-0014): chosen like any other, with a Provider Sign-in for
// its credentials (eodgooch/OpenTerminal#237), chatting through the Codex backend's Responses API (eodgooch/OpenTerminal#238), and
// renewing its sign-in before the access token expires (eodgooch/OpenTerminal#239), and handing a request to the
// Fallback Provider when the ChatGPT plan's usage limit is reached (eodgooch/OpenTerminal#241).

let sqlite: Database.Database;
const ORIGINAL_ENV = { ...process.env };

beforeEach(() => {
  delete process.env.LLM_PROVIDER;
  delete process.env.FALLBACK_LLM_PROVIDER;
  delete process.env.LLM_MODEL;
  sqlite = new Database(":memory:");
  sqlite.exec(SETTINGS_TABLE_SQL);
  setSettingsStore(openSettingsStore(sqlite));
  setStoredSetting("LLM_PROVIDER", "openai-codex", FIRST_ADMIN_ID);
});

afterEach(() => {
  vi.unstubAllGlobals();
  setSettingsStore(null);
  sqlite.close();
  process.env = { ...ORIGINAL_ENV };
});

const signIn = () =>
  saveProviderSignIn(FIRST_ADMIN_ID, "openai-codex", { accessToken: "a", refreshToken: "r", idToken: "h.e30.s", accountId: "acct" });

describe("openai-codex LLM Provider", () => {
  it("is an LLM_PROVIDER choice", () => {
    expect(LLM_PROVIDER_CHOICES).toContain("openai-codex");
    expect(activeProvider(FIRST_ADMIN_ID).name).toBe("openai-codex");
  });

  it("is a Fallback Provider choice (eodgooch/OpenTerminal#241)", () => {
    expect(FALLBACK_LLM_PROVIDER_CHOICES).toContain("openai-codex");
    process.env.FALLBACK_LLM_PROVIDER = "openai-codex";
    expect(fallbackProvider(FIRST_ADMIN_ID)?.name).toBe("openai-codex");
  });

  it("has credentials only while signed in and not expired", () => {
    expect(isAiAvailable(FIRST_ADMIN_ID)).toBe(false);
    expect(activeProvider(FIRST_ADMIN_ID).missingCredentialHint()).toMatch(/sign in with ChatGPT/);
    signIn();
    expect(isAiAvailable(FIRST_ADMIN_ID)).toBe(true);
    markProviderSignInExpired(FIRST_ADMIN_ID, "openai-codex");
    expect(isAiAvailable(FIRST_ADMIN_ID)).toBe(false);
    expect(activeProvider(FIRST_ADMIN_ID).missingCredentialHint()).toMatch(/expired/);
  });
});

// --- chat (eodgooch/OpenTerminal#238): the Codex backend's Responses API, streamed and read in full ---

/** A server-sent event stream, one `event:`/`data:` pair per event. */
function sse(...events: Array<{ type: string } & Record<string, unknown>>): string {
  return events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
}

const completed = (usage?: unknown) => ({
  type: "response.completed",
  response: { id: "resp_1", status: "completed", ...(usage ? { usage } : {}) },
});

// Event sequences as the spike (eodgooch/OpenTerminal#236) saw them.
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

function mockFetch(...responses: Array<{ status?: number; body: string; headers?: Record<string, string> }>) {
  const fetchMock = vi.fn();
  for (const r of responses) {
    fetchMock.mockResolvedValueOnce(new Response(r.body, { status: r.status ?? 200, headers: r.headers }));
  }
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const hi = { system: "s", messages: [{ role: "user" as const, content: "hi" }] };

describe("openai-codex chat", () => {
  beforeEach(signIn);

  it("posts a streamed, unstored Responses API request with El Dorado's own headers", async () => {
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
    expect(init.headers.originator).toBe("eldorado");
    expect(init.headers["User-Agent"]).toMatch(/^ElDorado /);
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
    setStoredSetting("LLM_MODEL", "gpt-6-luna", FIRST_ADMIN_ID);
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
    saveProviderSignIn(FIRST_ADMIN_ID, "openai-codex", { accessToken: "a", refreshToken: "r", idToken: `h.${claims}.s` });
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

  // Images (eodgooch/OpenTerminal#240): sent natively, as `input_image` data URIs, on the regular model.
  it("needs no vision model: an image-bearing turn stays on the regular model", () => {
    expect(openaiCodexProvider.resolveVisionModel).toBeUndefined();
  });

  it("sends an image part as an input_image data URI beside the text", async () => {
    const fetchMock = mockFetch({ body: TEXT_STREAM });
    await openaiCodexProvider.chat({
      system: "s",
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
    expect(body.model).toBe(OPENAI_CODEX_DEFAULT_MODEL);
    expect(body.input).toEqual([
      {
        type: "message",
        role: "user",
        content: [
          { type: "input_text", text: "what is this?" },
          { type: "input_image", image_url: "data:image/png;base64,aGVsbG8=" },
        ],
      },
    ]);
  });

  it("fails loudly on an unresolved image-ref rather than dropping it", async () => {
    const fetchMock = mockFetch({ body: TEXT_STREAM });
    await expect(
      openaiCodexProvider.chat({
        system: "s",
        messages: [{ role: "user", content: [{ type: "image-ref", id: "abc.png", mimeType: "image/png" }] }],
      })
    ).rejects.toThrow(/Unresolved image-ref part \(id=abc\.png\)/);
    expect(fetchMock).not.toHaveBeenCalled();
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
      deleteProviderSignIn(FIRST_ADMIN_ID, "openai-codex");
      expect(openaiCodexProvider.isAuthError(await failure())).toBe(true);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("reports a sign-in with no ChatGPT account id as an auth error, without calling the backend", async () => {
      saveProviderSignIn(FIRST_ADMIN_ID, "openai-codex", { accessToken: "a", refreshToken: "r", idToken: "h.e30.s" });
      const fetchMock = mockFetch();
      expect(openaiCodexProvider.isAuthError(await failure())).toBe(true);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("names LLM_MODEL when the model isn't in the account's catalog, and isn't an auth error", async () => {
      setStoredSetting("LLM_MODEL", "no-such-model", FIRST_ADMIN_ID);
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

// --- usage limits (eodgooch/OpenTerminal#241): a 429 usage_limit_reached hands off to the Fallback Provider ---

/** The 429 body for a used-up plan, as the Codex source (codex-api/src/api_bridge.rs) reads it. */
const usageLimitBody = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    error: { type: "usage_limit_reached", message: "The usage limit has been reached", plan_type: "plus", ...extra },
  });

const RESETS_AT = Date.UTC(2026, 11, 7, 14, 30) / 1000;

const GROQ_ANSWER = JSON.stringify({ choices: [{ message: { content: "from groq" } }] });

describe("openai-codex usage limit", () => {
  beforeEach(signIn);

  const rejection = (call: Promise<unknown>) =>
    call.then(
      () => {
        throw new Error("expected the chat to fail");
      },
      (e: unknown) => e as Error
    );
  const failure = () => rejection(openaiCodexProvider.chat(hi));

  it("is a rate limit, so the request goes to the Fallback Provider", async () => {
    process.env.FALLBACK_LLM_PROVIDER = "groq";
    process.env.GROQ_API_KEY = "gsk_test";
    const fetchMock = mockFetch(
      { status: 429, body: usageLimitBody({ resets_at: RESETS_AT }) },
      { body: GROQ_ANSWER, headers: { "content-type": "application/json" } }
    );
    const result = await chatWithFallback(openaiCodexProvider, hi, () => hi, { userId: FIRST_ADMIN_ID });
    expect(result.usedFallback).toBe(true);
    expect(result.provider.name).toBe("groq");
    expect(result.response.text).toBe("from groq");
    expect(fetchMock.mock.calls[0]?.[0]).toBe(CODEX_RESPONSES_URL);
    expect(String(fetchMock.mock.calls[1]?.[0])).toMatch(/groq/);
  });

  it("without a Fallback Provider, fails naming the plan limit and when it resets", async () => {
    mockFetch({ status: 429, body: usageLimitBody({ resets_at: RESETS_AT }) });
    const err = await rejection(chatWithFallback(openaiCodexProvider, hi, () => hi, { userId: FIRST_ADMIN_ID }));
    expect(err.message).toBe(
      "openai-codex 429: your ChatGPT plan's Codex limit was reached. It resets at 2026-12-07 14:30 UTC."
    );
    expect(openaiCodexProvider.isRateLimitError?.(err)).toBe(true);
    expect(openaiCodexProvider.isAuthError(err)).toBe(false);
  });

  it("takes the reset time from the used-up window's x-codex headers when the body has none", async () => {
    mockFetch({
      status: 429,
      body: usageLimitBody(),
      headers: {
        "x-codex-primary-used-percent": "40",
        "x-codex-primary-reset-at": String(RESETS_AT - 3600),
        "x-codex-secondary-used-percent": "100",
        "x-codex-secondary-reset-at": String(RESETS_AT),
      },
    });
    expect((await failure()).message).toMatch(/It resets at 2026-12-07 14:30 UTC\.$/);
  });

  it("still names the plan limit when no reset time is given", async () => {
    mockFetch({ status: 429, body: usageLimitBody() });
    const err = await failure();
    expect(err.message).toMatch(/your ChatGPT plan's Codex limit was reached\. Try again once it resets\.$/);
    expect(openaiCodexProvider.isRateLimitError?.(err)).toBe(true);
  });

  it("isn't a rate limit for other errors", async () => {
    mockFetch({ status: 429, body: JSON.stringify({ detail: "Too many requests" }) });
    expect(openaiCodexProvider.isRateLimitError?.(await failure())).toBe(false);
    expect(openaiCodexProvider.isRateLimitError?.(new Error("usage_limit_reached"))).toBe(false);
  });

  it("reads resets_in_seconds when there is no resets_at", () => {
    const now = Date.UTC(2026, 11, 7, 14, 0);
    expect(usageLimitResetsAt({ resets_in_seconds: 1800 }, new Headers(), now)?.getTime()).toBe(now + 1_800_000);
  });

  it("can be the Fallback Provider, on its own default model rather than the Active Provider's", async () => {
    setStoredSetting("LLM_PROVIDER", "groq", FIRST_ADMIN_ID);
    setStoredSetting("LLM_MODEL", "openai/gpt-oss-120b", FIRST_ADMIN_ID);
    process.env.GROQ_API_KEY = "gsk_test";
    process.env.FALLBACK_LLM_PROVIDER = "openai-codex";
    const fetchMock = mockFetch({ status: 429, body: "rate limited" }, { body: TEXT_STREAM });
    const result = await chatWithFallback(activeProvider(FIRST_ADMIN_ID), hi, () => hi, { userId: FIRST_ADMIN_ID });
    expect(result).toMatchObject({ usedFallback: true, provider: { name: "openai-codex" }, response: { text: "Hello" } });
    expect(fetchMock.mock.calls[1]?.[0]).toBe(CODEX_RESPONSES_URL);
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)).model).toBe(OPENAI_CODEX_DEFAULT_MODEL);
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

// --- keeping the sign-in alive (eodgooch/OpenTerminal#239): refresh before expiry, one at a time ---

describe("openai-codex sign-in refresh", () => {
  const NOW = Date.UTC(2026, 11, 7, 12, 0, 0);
  const HOUR = 3_600_000;
  const ACCOUNT = { "https://api.openai.com/auth": { chatgpt_account_id: "acct", chatgpt_plan_type: "plus" } };
  const jwt = (claims: Record<string, unknown>) => `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`;
  /** A JWT-shaped access token whose `exp` is `expiresAt` (epoch ms). */
  const accessToken = (name: string, expiresAt: number) => jwt({ jti: name, exp: Math.floor(expiresAt / 1000) });
  const ID_TOKEN = jwt({ email: "trader@example.com", ...ACCOUNT });

  const OLD_ACCESS = accessToken("old", NOW + 2 * 60_000); // inside the renewal margin
  const NEW_ACCESS = accessToken("new", NOW + 240 * HOUR);
  const SIGNED_IN_AT = new Date(NOW - 240 * HOUR);
  const EARLIEST_REFRESH_AT = NOW + 120 * HOUR;

  const store = (access: string, extra: { earliestRefreshAt?: number } = {}) =>
    saveProviderSignIn(
      FIRST_ADMIN_ID,
      "openai-codex",
      { accessToken: access, refreshToken: "refresh-old", idToken: ID_TOKEN, accountId: "acct", ...extra },
      SIGNED_IN_AT
    );

  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  // The shape the spike (eodgooch/OpenTerminal#236) saw.
  const REFRESHED = {
    access_token: NEW_ACCESS,
    token_type: "Bearer",
    expires_in: 864000,
    scope: "openid profile email offline_access",
    id_token: ID_TOKEN,
    earliest_refresh_at: EARLIEST_REFRESH_AT / 1000,
    refresh_token: "refresh-new",
  };

  /** Routes the refresh call to `refresh` and every chat call to a text stream. */
  function route(refresh: () => Response | Promise<Response>) {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) =>
      String(input) === OAUTH_TOKEN_URL ? refresh() : new Response(TEXT_STREAM)
    );
    vi.stubGlobal("fetch", fetchMock);
    return {
      refreshCalls: () => fetchMock.mock.calls.filter(([url]) => String(url) === OAUTH_TOKEN_URL),
      chatCalls: () => fetchMock.mock.calls.filter(([url]) => String(url) === CODEX_RESPONSES_URL),
    };
  }

  const bearer = (call: [RequestInfo | URL, RequestInit?]) =>
    (call[1]?.headers as Record<string, string>).Authorization;
  const stored = () => readProviderSignIn(FIRST_ADMIN_ID, "openai-codex");

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("leaves a token far from its expiry alone", async () => {
    store(accessToken("fresh", NOW + 10 * HOUR));
    const { refreshCalls } = route(() => json(200, REFRESHED));
    await openaiCodexProvider.chat(hi);
    expect(refreshCalls()).toHaveLength(0);
  });

  it("refreshes a token within its renewal margin first, then chats with the new one", async () => {
    store(OLD_ACCESS);
    const { refreshCalls, chatCalls } = route(() => json(200, REFRESHED));

    expect((await openaiCodexProvider.chat(hi)).text).toBe("Hello");

    expect(refreshCalls()).toHaveLength(1);
    const [, init] = refreshCalls()[0];
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({
      grant_type: "refresh_token",
      client_id: CODEX_CLIENT_ID,
      refresh_token: "refresh-old",
    });
    expect(bearer(chatCalls()[0])).toBe(`Bearer ${NEW_ACCESS}`);
    expect(stored()).toEqual({
      accessToken: NEW_ACCESS,
      refreshToken: "refresh-new",
      idToken: ID_TOKEN,
      accountId: "acct",
      earliestRefreshAt: EARLIEST_REFRESH_AT,
      signedInAt: SIGNED_IN_AT.toISOString(),
    });
  });

  it("refreshes a token already past its expiry", async () => {
    store(accessToken("dead", NOW - HOUR));
    const { refreshCalls, chatCalls } = route(() => json(200, REFRESHED));
    await openaiCodexProvider.chat(hi);
    expect(refreshCalls()).toHaveLength(1);
    expect(bearer(chatCalls()[0])).toBe(`Bearer ${NEW_ACCESS}`);
  });

  it("waits for the server's earliest_refresh_at while the token still works, but not once it has expired", async () => {
    store(OLD_ACCESS, { earliestRefreshAt: NOW + HOUR });
    const { refreshCalls } = route(() => json(200, REFRESHED));
    await openaiCodexProvider.chat(hi);
    expect(refreshCalls()).toHaveLength(0);

    vi.setSystemTime(NOW + 3 * 60_000); // past the old token's exp, before earliest_refresh_at
    await openaiCodexProvider.chat(hi);
    expect(refreshCalls()).toHaveLength(1);
  });

  it("makes exactly one refresh call for concurrent chats, and both use the new token", async () => {
    store(OLD_ACCESS);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { refreshCalls, chatCalls } = route(async () => {
      await gate;
      return json(200, REFRESHED);
    });

    const both = Promise.all([openaiCodexProvider.chat(hi), openaiCodexProvider.chat(hi)]);
    await vi.waitFor(() => expect(refreshCalls()).toHaveLength(1));
    release();
    await both;

    expect(refreshCalls()).toHaveLength(1);
    expect(chatCalls().map(bearer)).toEqual([`Bearer ${NEW_ACCESS}`, `Bearer ${NEW_ACCESS}`]);
  });

  describe.each([
    ["refresh_token_expired", { error: { code: "refresh_token_expired", message: "expired" } }],
    ["refresh_token_reused", { error: { code: "refresh_token_reused" } }],
    ["refresh_token_invalidated", { error: { code: "refresh_token_invalidated" } }],
    ["invalid_grant", { error: "invalid_grant", error_description: "bad refresh token" }],
  ])("a terminal refresh error (%s)", (_code, body) => {
    it("marks the sign-in expired, not deleted, and the chat gets the sign-in-again auth error", async () => {
      store(OLD_ACCESS);
      const { chatCalls } = route(() => json(401, body));

      const err = await openaiCodexProvider.chat(hi).catch((e: unknown) => e);
      expect(openaiCodexProvider.isAuthError(err)).toBe(true);
      expect(openaiCodexProvider.missingCredentialHint()).toMatch(/expired\. Sign in again/);
      expect(chatCalls()).toHaveLength(0);
      expect(stored()).toMatchObject({ refreshToken: "refresh-old", expired: true });
      expect(providerSignInStatus(FIRST_ADMIN_ID, "openai-codex")).toEqual({ state: "expired", email: "trader@example.com", plan: "plus" });
      expect(openaiCodexProvider.hasCredentials()).toBe(false);
    });
  });

  it("clears the expired mark when the user signs in again", async () => {
    store(OLD_ACCESS);
    route(() => json(400, { error: "invalid_grant" }));
    await openaiCodexProvider.chat(hi).catch(() => undefined);
    expect(providerSignInStatus(FIRST_ADMIN_ID, "openai-codex").state).toBe("expired");

    saveProviderSignIn(FIRST_ADMIN_ID, "openai-codex", { accessToken: NEW_ACCESS, refreshToken: "r2", idToken: ID_TOKEN, accountId: "acct" });
    expect(providerSignInStatus(FIRST_ADMIN_ID, "openai-codex").state).toBe("signed-in");
    expect(openaiCodexProvider.hasCredentials()).toBe(true);
    expect((await openaiCodexProvider.chat(hi)).text).toBe("Hello");
  });

  describe.each([
    ["a network failure", () => Promise.reject(new TypeError("fetch failed"))],
    ["a 500", () => json(500, { error: "server_error" })],
    ["a 503", () => new Response("<html>unavailable</html>", { status: 503 })],
    ["a 4xx with another error code", () => json(400, { error: { code: "something_else" } })],
  ])("%s on refresh", (_name, refresh: () => Response | Promise<Response>) => {
    it("keeps the stored sign-in and chats with the still-working token", async () => {
      store(OLD_ACCESS);
      const before = stored();
      const { chatCalls } = route(refresh);

      expect((await openaiCodexProvider.chat(hi)).text).toBe("Hello");
      expect(bearer(chatCalls()[0])).toBe(`Bearer ${OLD_ACCESS}`);
      expect(stored()).toEqual(before);
    });

    it("keeps the stored sign-in once the token has expired, failing the chat without calling it an auth error", async () => {
      store(accessToken("dead", NOW - 60_000));
      const before = stored();
      const { chatCalls } = route(refresh);

      const err = (await openaiCodexProvider.chat(hi).catch((e: unknown) => e)) as Error;
      expect(err.message).toMatch(/^Couldn't renew the ChatGPT sign-in for OpenAI Codex: .*Try again shortly\.$/);
      expect(err.message).not.toMatch(/html|refresh-old/);
      expect(openaiCodexProvider.isAuthError(err)).toBe(false);
      expect(chatCalls()).toHaveLength(0);
      expect(stored()).toEqual(before);
    });
  });

  it("keeps a sign-in made while the refresh ran rather than overwriting or expiring it", async () => {
    store(OLD_ACCESS);
    route(() => {
      saveProviderSignIn(FIRST_ADMIN_ID, "openai-codex", { accessToken: "brand-new", refreshToken: "refresh-brand-new", idToken: ID_TOKEN, accountId: "acct" });
      return json(400, { error: "invalid_grant" });
    });
    await openaiCodexProvider.chat(hi);
    expect(stored()).toMatchObject({ accessToken: "brand-new", refreshToken: "refresh-brand-new" });
    expect(stored()?.expired).toBeUndefined();
  });
});
