// The `openai-codex` LLM Provider (ADR-0014): "OpenAI Codex (sign in with ChatGPT)". Its
// credentials are a Provider Sign-in (providerSignIn.ts), made by the device-code sign-in in
// openaiCodexAuth.ts, not an API key Setting.
//
// chat() (#238) calls the Codex backend's Responses API with `stream: true` and `store: false`
// and reads the whole event stream before returning, so the LlmProvider contract stays
// non-streaming. The endpoint is unofficial and may change. The request and event shapes were
// checked against a real account in the spike (#236).
//
// Seams for later issues:
// - Token refresh (#239): chat() gets its tokens from signInForChat(); refreshing before it
//   reads them belongs there.
// - Images (#240): resolveVisionModel() declines image-bearing turns and toInputContent()
//   rejects image parts. Native images replace both.
// - Usage limits (#241): CodexHttpError keeps the HTTP status, the error code from the body and
//   the response headers, for isRateLimitError() and the reset time.
import { getSetting } from "../config.js";
import { idTokenClaims, readProviderSignIn, hasUsableProviderSignIn, type ProviderSignIn } from "./providerSignIn.js";
import {
  withContext,
  type ChatMessage,
  type ChatMessagePart,
  type LlmChatRequest,
  type LlmChatResponse,
  type LlmProvider,
  type ToolCall,
  type ToolDef,
  type VisionModelResolution,
} from "./types.js";

/** The model used when LLM_MODEL is unset: the first listed model in the spike (#236). */
export const OPENAI_CODEX_DEFAULT_MODEL = "gpt-6.2-sol";
export const CODEX_RESPONSES_URL = "https://chatgpt.com/backend-api/codex/responses";
/** Sent as `originator`. OpenTerminal names itself rather than posing as the Codex CLI. */
export const CODEX_ORIGINATOR = "openterminal";
/** OpenTerminal's own User-Agent, never the Codex CLI's. */
export const CODEX_USER_AGENT = `OpenTerminal (${process.platform}; ${process.arch}) Node.js/${process.versions.node}`;
/** Fixed for now (ADR-0014): there is no Setting for it. */
const REASONING_EFFORT = "medium";
const REQUEST_TIMEOUT_MS = 120_000;

/** A failed call to the Codex backend: an HTTP error status, or a failure inside the stream
 * (status undefined). The message never repeats a token. */
export class CodexHttpError extends Error {
  constructor(
    message: string,
    readonly status: number | undefined,
    /** The error code from the body or the failure event, e.g. "model_not_found". */
    readonly code?: string,
    readonly headers?: Headers
  ) {
    super(message);
    this.name = "CodexHttpError";
  }
}

/** The Provider Sign-in was missing or expired when chat() ran (signed out mid-request). */
class CodexNotSignedInError extends Error {
  constructor() {
    super("not signed in with ChatGPT");
    this.name = "CodexNotSignedInError";
  }
}

/** The tokens one chat call uses. #239 refreshes them here, before they are read. */
function signInForChat(): ProviderSignIn {
  const signIn = readProviderSignIn("openai-codex");
  if (!signIn || signIn.expired) throw new CodexNotSignedInError();
  return signIn;
}

function requestHeaders(signIn: ProviderSignIn): Record<string, string> {
  const accountId = signIn.accountId ?? idTokenClaims(signIn.idToken).accountId;
  return {
    "Content-Type": "application/json",
    Accept: "text/event-stream",
    Authorization: `Bearer ${signIn.accessToken}`,
    ...(accountId ? { "ChatGPT-Account-ID": accountId } : {}),
    originator: CODEX_ORIGINATOR,
    "User-Agent": CODEX_USER_AGENT,
  };
}

/** Neutral tool def -> a Responses API function tool. */
function toCodexTool(tool: ToolDef) {
  return { type: "function", name: tool.name, description: tool.description, parameters: tool.parameters, strict: false };
}

type InputContent = { type: "input_text" | "output_text"; text: string };

function toInputContent(role: ChatMessage["role"], part: ChatMessagePart): InputContent {
  const type = role === "assistant" ? "output_text" : "input_text";
  if (part.type === "text") return { type, text: part.text };
  // resolveVisionModel() below declines image-bearing turns before chat() runs, so an image
  // reaching here is a broken contract upstream: fail loudly rather than drop it (#240).
  throw new Error(`An image part reached the openai-codex provider, which doesn't take images yet.`);
}

/** Neutral ChatMessage -> a Responses API message input item. */
function toCodexInputItem(message: ChatMessage) {
  const parts: ChatMessagePart[] =
    typeof message.content === "string" ? [{ type: "text", text: message.content }] : message.content;
  return { type: "message", role: message.role, content: parts.map((p) => toInputContent(message.role, p)) };
}

/** The Responses API request body for one chat call. */
function requestBody({ system, messages, context, tools, model }: LlmChatRequest) {
  return {
    model: model || getSetting("LLM_MODEL") || OPENAI_CODEX_DEFAULT_MODEL,
    instructions: system,
    input: withContext(messages, context).map(toCodexInputItem),
    ...(tools && tools.length > 0 ? { tools: tools.map(toCodexTool), tool_choice: "auto", parallel_tool_calls: true } : {}),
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
      case "response.failed": {
        const error = asRecord(asRecord(event.response).error);
        throw new CodexHttpError(
          `openai-codex response failed: ${asString(error.message) ?? asString(error.code) ?? "no reason given"}`,
          undefined,
          asString(error.code)
        );
      }
      case "response.incomplete": {
        const reason = asString(asRecord(asRecord(event.response).incomplete_details).reason);
        throw new CodexHttpError(`openai-codex response incomplete: ${reason ?? "no reason given"}`, undefined, reason);
      }
      case "error":
        throw new CodexHttpError(
          `openai-codex stream error: ${asString(event.message) ?? asString(event.code) ?? "no reason given"}`,
          undefined,
          asString(event.code)
        );
    }
  }

  if (!completed) throw new CodexHttpError("openai-codex stream ended before the response completed", undefined);

  const usageRaw = asRecord(completed.usage);
  const usage =
    typeof usageRaw.input_tokens === "number" && typeof usageRaw.output_tokens === "number"
      ? { inputTokens: usageRaw.input_tokens, outputTokens: usageRaw.output_tokens }
      : undefined;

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

/** A non-2xx answer from the Codex backend -> CodexHttpError. Its message comes from the body's
 * error message or `detail`, never the raw body. */
async function httpError(res: Response, model: string): Promise<CodexHttpError> {
  const raw = await res.text().catch(() => "");
  let body: Record<string, unknown> = {};
  try {
    body = asRecord(JSON.parse(raw));
  } catch {
    // not JSON
  }
  const error = asRecord(body.error);
  const code = asString(error.code);
  const reason =
    code === "model_not_found"
      ? `the model "${model}" isn't available with this ChatGPT account. Check LLM_MODEL in Settings.`
      : asString(error.message) ?? asString(body.detail) ?? (res.statusText || "request failed");
  return new CodexHttpError(`openai-codex ${res.status}: ${reason}`, res.status, code, res.headers);
}

export const openaiCodexProvider: LlmProvider = {
  name: "openai-codex",

  hasCredentials(): boolean {
    return hasUsableProviderSignIn("openai-codex");
  },

  missingCredentialHint(): string {
    return readProviderSignIn("openai-codex")?.expired
      ? "the ChatGPT sign-in for OpenAI Codex has expired. Sign in again in Settings."
      : "sign in with ChatGPT for OpenAI Codex in Settings.";
  },

  async chat(request: LlmChatRequest): Promise<LlmChatResponse> {
    const signIn = signInForChat();
    const body = requestBody(request);
    const res = await fetch(CODEX_RESPONSES_URL, {
      method: "POST",
      headers: requestHeaders(signIn),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) throw await httpError(res, body.model);
    return parseCodexStream(await res.text());
  },

  isAuthError(err: unknown): boolean {
    if (err instanceof CodexNotSignedInError) return true;
    return err instanceof CodexHttpError && (err.status === 401 || err.status === 403);
  },

  // Images come with #240. Until then an image-bearing turn gets a clear 400 rather than
  // reaching the backend.
  resolveVisionModel(): VisionModelResolution {
    return {
      unsupported: true,
      reason: "Images aren't supported with OpenAI Codex in this version yet. Send the turn without the image.",
    };
  },
};
