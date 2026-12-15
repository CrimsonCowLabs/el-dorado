// The `openai-codex` LLM Provider (ADR-0014): "OpenAI Codex (sign in with ChatGPT)". Its
// credentials are a Provider Sign-in (providerSignIn.ts), made by the device-code sign-in in
// openaiCodexAuth.ts, not an API key Setting.
//
// chat() (eodgooch/OpenTerminal#238) calls the Codex backend's Responses API with `stream: true` and `store: false`
// and reads the whole event stream before returning, so the LlmProvider contract stays
// non-streaming. The endpoint is unofficial and may change. The request and event shapes were
// checked against a real account in the spike (eodgooch/OpenTerminal#236).
//
// chat() gets its tokens from credentialsForChat(), which renews them first when they are due
// (eodgooch/OpenTerminal#239, renewCodexSignIn() in openaiCodexAuth.ts).
//
// Images (eodgooch/OpenTerminal#240) reach the model natively, as `input_image` data URIs on the regular model, so
// there is no resolveVisionModel() and no Vision Model. The route's capLiveImages
// (imageHistoryCap.ts) has already turned older images into text placeholders, as for every
// LLM Provider.
//
// Usage limits (eodgooch/OpenTerminal#241): when the ChatGPT plan's Codex limit is hit, the backend answers 429 with
// an error of type `usage_limit_reached`. isRateLimitError() says so, so chatWithFallback (llm/index.ts)
// hands the request to the Fallback Provider when one is set. Without one, the chat error names the plan
// limit and when it resets (usageLimitResetsAt()).
//
// As the Fallback Provider it skips LLM_MODEL, which then names the Active Provider's model,
// and uses its own default model.
import { getSetting } from "../config.js";
import { renewCodexSignIn } from "./openaiCodexAuth.js";
import { hasUsableProviderSignIn, idTokenClaims, readProviderSignIn } from "./providerSignIn.js";
import {
  withContext,
  type ChatMessage,
  type ChatMessagePart,
  type LlmChatRequest,
  type LlmChatResponse,
  type LlmProvider,
  type ToolCall,
  type ToolDef,
} from "./types.js";

/** The model used when LLM_MODEL is unset: the first listed model in the spike (eodgooch/OpenTerminal#236). */
export const OPENAI_CODEX_DEFAULT_MODEL = "gpt-6.2-sol";
/** The Codex backend: unofficial, so it may change (ADR-0014). */
export const CODEX_BASE_URL = "https://chatgpt.com/backend-api/codex";
export const CODEX_RESPONSES_URL = `${CODEX_BASE_URL}/responses`;
/** Sent as `client_version` when listing models (Test connection, eodgooch/OpenTerminal#242). The backend requires
 * it and picks the catalog by it: the spike (eodgooch/OpenTerminal#236) got the real list from the Codex CLI release
 * it was tested against, and only a hidden model from an older one. Set here alone. */
export const CODEX_CLIENT_VERSION = "0.174.0";
/**
 * Sent as `originator`. El Dorado names itself rather than posing as the Codex CLI. The value
 * is a free-form client name (third-party Codex clients each send their own), not a registered one.
 */
const CODEX_ORIGINATOR = "eldorado";
/** El Dorado's own User-Agent, never the Codex CLI's. */
const CODEX_USER_AGENT = `ElDorado (${process.platform}; ${process.arch}) Node.js/${process.versions.node}`;
/** Fixed for now (ADR-0014): there is no Setting for it. */
const REASONING_EFFORT = "medium";
// Covers reading the whole stream, and a medium-effort reasoning turn can run long.
const REQUEST_TIMEOUT_MS = 300_000;

/** A failed call to the Codex backend: an HTTP error (`status` set), or a failure reported
 * inside the event stream (`status` undefined). The message never repeats a token. */
export class CodexError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    /** The error code from the body or the failure event, e.g. "model_not_found". */
    readonly code?: string
  ) {
    super(message);
    this.name = "CodexError";
  }
}

/** The Provider Sign-in was missing, expired or without a ChatGPT account id when chat() (or
 * Test connection) ran. */
export class CodexNotSignedInError extends Error {
  constructor() {
    super("not signed in with ChatGPT");
    this.name = "CodexNotSignedInError";
  }
}

/** The credentials one chat call sends, renewed first when the access token is due (eodgooch/OpenTerminal#239). A
 * sign-in the refresh marked expired is not signed in, so the chat gets the 503 asking the user
 * to sign in again. A retryable refresh failure that leaves no working token throws
 * TokenRefreshFailedError, which is not an auth error. */
async function credentialsForChat(userId: number): Promise<{ accessToken: string; accountId: string }> {
  const signIn = await renewCodexSignIn(userId);
  if (!signIn || signIn.expired) throw new CodexNotSignedInError();
  // The backend needs the account id. A sign-in without one can't chat, and signing in again
  // is the fix, so it counts as not signed in.
  const accountId = signIn.accountId ?? idTokenClaims(signIn.idToken).accountId;
  if (!accountId) throw new CodexNotSignedInError();
  return { accessToken: signIn.accessToken, accountId };
}

/** The headers that authenticate a request to the Codex backend, from the same credentials
 * chat uses (renewed first when due). Test connection (eodgooch/OpenTerminal#242) sends them to list models.
 * Throws CodexNotSignedInError or TokenRefreshFailedError as credentialsForChat() does. */
export async function codexAuthHeaders(userId: number): Promise<Record<string, string>> {
  return authHeaders(await credentialsForChat(userId));
}

function authHeaders({ accessToken, accountId }: { accessToken: string; accountId: string }): Record<string, string> {
  return {
    Authorization: `Bearer ${accessToken}`,
    "ChatGPT-Account-ID": accountId,
    originator: CODEX_ORIGINATOR,
    "User-Agent": CODEX_USER_AGENT,
  };
}

function requestHeaders(credentials: { accessToken: string; accountId: string }): Record<string, string> {
  return { "Content-Type": "application/json", Accept: "text/event-stream", ...authHeaders(credentials) };
}

/** Neutral tool def -> a Responses API function tool. */
function toCodexTool(tool: ToolDef) {
  return { type: "function", name: tool.name, description: tool.description, parameters: tool.parameters, strict: false };
}

type InputContent =
  | { type: "input_text" | "output_text"; text: string }
  | { type: "input_image"; image_url: string };

/** Neutral content part -> a Responses API content part. An image goes as an `input_image`
 * data URI, as checked in the spike (eodgooch/OpenTerminal#236). `mimeType` is validated upstream
 * (validateImagePart in types.ts). */
function toInputContent(role: ChatMessage["role"], part: ChatMessagePart): InputContent {
  if (part.type === "text") return { type: role === "assistant" ? "output_text" : "input_text", text: part.text };
  if (part.type === "image") return { type: "input_image", image_url: `data:${part.mimeType};base64,${part.data}` };
  // llm/imageHistoryCap.ts's capLiveImages resolves every `image-ref` into either a
  // rehydrated `image` or a text placeholder before any message list reaches a provider, so
  // reaching here is a broken contract upstream: fail loudly rather than drop the image, as
  // the other providers do.
  throw new Error(`Unresolved image-ref part (id=${part.id}) reached the openai-codex provider.`);
}

/** Neutral ChatMessage -> a Responses API message input item. */
function toCodexInputItem(message: ChatMessage) {
  const parts: ChatMessagePart[] =
    typeof message.content === "string" ? [{ type: "text", text: message.content }] : message.content;
  return { type: "message", role: message.role, content: parts.map((p) => toInputContent(message.role, p)) };
}

/** LLM_MODEL, but only while openai-codex is the Active Provider. As the Fallback Provider
 * (eodgooch/OpenTerminal#241), LLM_MODEL holds the Active Provider's model id, which the Codex backend doesn't know. */
function configuredModel(userId: number): string | undefined {
  return getSetting("LLM_PROVIDER", userId) === "openai-codex" ? getSetting("LLM_MODEL", userId) : undefined;
}

/** The Responses API request body for one chat call. */
function requestBody({ system, messages, context, tools, model }: LlmChatRequest, userId: number) {
  return {
    model: model || configuredModel(userId) || OPENAI_CODEX_DEFAULT_MODEL,
    instructions: system,
    input: withContext(messages, context).map(toCodexInputItem),
    ...(tools && tools.length > 0 ? { tools: tools.map(toCodexTool), tool_choice: "auto" } : {}),
    reasoning: { effort: REASONING_EFFORT },
    stream: true,
    store: false,
  };
}

/** The `data:` payloads of a server-sent event stream, parsed as JSON. Lines that aren't JSON
 * (such as a `[DONE]` marker) are skipped. */
function sseEvents(body: string): Record<string, unknown>[] {
  const events: Record<string, unknown>[] = [];
  for (const block of body.split(/\r?\n\r?\n/)) {
    const data = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).replace(/^ /, ""))
      .join("\n");
    if (!data) continue;
    try {
      const parsed: unknown = JSON.parse(data);
      if (parsed && typeof parsed === "object") events.push(parsed as Record<string, unknown>);
    } catch {
      // not JSON: skip
    }
  }
  return events;
}

const asRecord = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const asString = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);
/** A finite number, or a numeric string (as in a header) read as one. */
const asNumber = (v: unknown): number | undefined => {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : undefined;
};

/** A failure reported inside the stream: an error object's message, else its code. */
function streamError(what: string, error: Record<string, unknown>): CodexError {
  const code = asString(error.code);
  return new CodexError(`openai-codex ${what}: ${asString(error.message) ?? code ?? "no reason given"}`, undefined, code);
}

function parseToolCallArguments(raw: unknown): Record<string, unknown> {
  if (typeof raw !== "string" || raw === "") return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Turns a whole Responses API event stream into the neutral response. The finished output
 * items (`response.output_item.done`) carry the text and the function calls; the text deltas
 * are only used when no finished message arrived. A failure event, or a stream that ends
 * without `response.completed`, throws. */
export function parseCodexStream(body: string): LlmChatResponse {
  let text = "";
  let sawMessage = false;
  let deltaText = "";
  let refusal: string | undefined;
  const toolCalls: ToolCall[] = [];
  let completed: Record<string, unknown> | undefined;

  for (const event of sseEvents(body)) {
    switch (event.type) {
      case "response.output_text.delta":
        deltaText += typeof event.delta === "string" ? event.delta : "";
        break;
      case "response.output_item.done": {
        const item = asRecord(event.item);
        if (item.type === "message") {
          sawMessage = true;
          for (const part of Array.isArray(item.content) ? item.content : []) {
            const p = asRecord(part);
            if (p.type === "output_text" && typeof p.text === "string") text += p.text;
            if (p.type === "refusal") refusal = asString(p.refusal) ?? "";
          }
        } else if (item.type === "function_call") {
          const name = asString(item.name) ?? "";
          toolCalls.push({
            id: asString(item.call_id) ?? asString(item.id) ?? `${name || "tool"}-${toolCalls.length}`,
            name,
            arguments: parseToolCallArguments(item.arguments),
          });
        }
        break;
      }
      case "response.completed":
        completed = asRecord(event.response);
        break;
      case "response.failed":
        throw streamError("response failed", asRecord(asRecord(event.response).error));
      case "response.incomplete":
        throw streamError("response incomplete", { code: asRecord(asRecord(event.response).incomplete_details).reason });
      case "error":
        throw streamError("stream error", event);
    }
  }

  if (!completed) throw new CodexError("openai-codex stream ended before the response completed");

  const usageRaw = asRecord(completed.usage);
  const usage =
    typeof usageRaw.input_tokens === "number" && typeof usageRaw.output_tokens === "number"
      ? { inputTokens: usageRaw.input_tokens, outputTokens: usageRaw.output_tokens }
      : undefined;

  // Only a turn that is nothing but a refusal counts as refused. A refusal part beside real
  // text or Tool Calls leaves those to answer.
  if (refusal !== undefined && !text && toolCalls.length === 0) {
    return { text: "The assistant declined to answer this request.", refused: true, usage };
  }
  return {
    text: sawMessage ? text : deltaText,
    refused: false,
    toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
    usage,
  };
}

/** The error type the Codex backend gives a 429 when the ChatGPT plan's Codex limit is hit. */
const USAGE_LIMIT_REACHED = "usage_limit_reached";

/** When a usage limit resets: the error body's `resets_at` (Unix seconds) or
 * `resets_in_seconds`, as the Codex source reads them. Failing those, the `x-codex-primary-*`
 * (5-hour) and `x-codex-secondary-*` (weekly) headers seen in the spike (eodgooch/OpenTerminal#236): the latest
 * `reset-at` of a window that is used up. */
export function usageLimitResetsAt(error: Record<string, unknown>, headers: Headers, now = Date.now()): Date | undefined {
  const resetsAt = asNumber(error.resets_at);
  if (resetsAt !== undefined) return new Date(resetsAt * 1000);
  const resetsIn = asNumber(error.resets_in_seconds);
  if (resetsIn !== undefined) return new Date(now + resetsIn * 1000);
  const fromHeaders = ["primary", "secondary"]
    .filter((w) => (asNumber(headers.get(`x-codex-${w}-used-percent`)) ?? 0) >= 100)
    .map((w) => asNumber(headers.get(`x-codex-${w}-reset-at`)))
    .filter((s): s is number => s !== undefined);
  return fromHeaders.length > 0 ? new Date(Math.max(...fromHeaders) * 1000) : undefined;
}

/** A reset time as the chat error shows it, e.g. "2026-12-07 14:30 UTC". */
function formatResetTime(date: Date): string {
  return `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

/** A non-2xx answer from the Codex backend -> CodexError. Its message comes from the body's
 * error message or `detail`, never the raw body. */
async function httpError(res: Response, model: string): Promise<CodexError> {
  const raw = await res.text().catch(() => "");
  let body: Record<string, unknown> = {};
  try {
    body = asRecord(JSON.parse(raw));
  } catch {
    // not JSON
  }
  const error = asRecord(body.error);
  if (res.status === 429 && (error.type === USAGE_LIMIT_REACHED || error.code === USAGE_LIMIT_REACHED)) {
    const resetsAt = usageLimitResetsAt(error, res.headers);
    const when = resetsAt ? `It resets at ${formatResetTime(resetsAt)}.` : "Try again once it resets.";
    return new CodexError(
      `openai-codex 429: your ChatGPT plan's Codex limit was reached. ${when}`,
      res.status,
      USAGE_LIMIT_REACHED
    );
  }
  const code = asString(error.code);
  const reason =
    code === "model_not_found"
      ? `the model "${model}" isn't available with this ChatGPT account. Check LLM_MODEL in Settings.`
      : asString(error.message) ?? asString(body.detail) ?? (res.statusText || "request failed");
  return new CodexError(`openai-codex ${res.status}: ${reason}`, res.status, code);
}

/** The `openai-codex` LLM Provider as `userId` has it set up, with their own Provider Sign-in (#69). */
export function openaiCodexProviderFor(userId: number): LlmProvider {
  return {
    name: "openai-codex",

    hasCredentials(): boolean {
      return hasUsableProviderSignIn(userId, "openai-codex");
    },

    missingCredentialHint(): string {
      return readProviderSignIn(userId, "openai-codex")?.expired
        ? "the ChatGPT sign-in for OpenAI Codex has expired. Sign in again in Settings."
        : "sign in with ChatGPT for OpenAI Codex in Settings.";
    },

    async chat(request: LlmChatRequest): Promise<LlmChatResponse> {
      const credentials = await credentialsForChat(userId);
      const body = requestBody(request, userId);
      const res = await fetch(CODEX_RESPONSES_URL, {
        method: "POST",
        headers: requestHeaders(credentials),
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!res.ok) throw await httpError(res, body.model);
      return parseCodexStream(await res.text());
    },

    isAuthError(err: unknown): boolean {
      if (err instanceof CodexNotSignedInError) return true;
      return err instanceof CodexError && (err.status === 401 || err.status === 403);
    },

    // The ChatGPT plan's Codex limit (eodgooch/OpenTerminal#241) is a rate limit: llm/index.ts's chatWithFallback
    // retries the request on FALLBACK_LLM_PROVIDER when one is set (see
    // LlmProvider.isRateLimitError in types.ts).
    isRateLimitError(err: unknown): boolean {
      return err instanceof CodexError && err.status === 429 && err.code === USAGE_LIMIT_REACHED;
    },
  };
}
