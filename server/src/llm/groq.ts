import { getSetting } from "../config.js";
import type { ChatMessage, ChatMessagePart, LlmChatRequest, LlmChatResponse, LlmProvider, ToolDef, VisionModelResolution } from "./types.js";
import { withContext } from "./types.js";

/** The model used when LLM_MODEL is unset. */
export const GROQ_DEFAULT_MODEL = "openai/gpt-oss-120b";
const DEFAULT_MODEL = GROQ_DEFAULT_MODEL;
const ENDPOINT = "https://api.groq.com/openai/v1/chat/completions";
const REQUEST_TIMEOUT_MS = 120_000;

class GroqHttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "GroqHttpError";
  }
}

/** Neutral tool def -> Groq's OpenAI-function-style tool format -- identical wire shape
 * to ollama.ts's toOllamaTool (both are OpenAI-function-style), kept as its own copy here
 * rather than a shared import since the two providers' request shapes otherwise diverge. */
function toGroqTool(tool: ToolDef) {
  return { type: "function", function: { name: tool.name, description: tool.description, parameters: tool.parameters } };
}

// Groq's tool_calls[].function.arguments is confirmed live as a JSON string, but handled
// defensively as an already-parsed object too, matching ollama.ts's parseToolCallArguments.
function parseToolCallArguments(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object") return raw as Record<string, unknown>;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
}

/** Neutral content part -> Groq's OpenAI-style multi-part content shape. `mimeType` is
 * validated against the supported image types upstream (see validateImagePart in types.ts). */
function toGroqContentPart(part: ChatMessagePart): { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } } {
  if (part.type === "text") return { type: "text", text: part.text };
  if (part.type === "image") {
    return { type: "image_url", image_url: { url: `data:${part.mimeType};base64,${part.data}` } };
  }
  // llm/imageHistoryCap.ts's capLiveImages resolves every `image-ref` into either a
  // rehydrated `image` or a text placeholder before any message list reaches a
  // provider -- reaching here means that contract was violated upstream, matching the
  // same loud failure as anthropic.ts/ollama.ts rather than silently dropping the image.
  throw new Error(`Unresolved image-ref part (id=${part.id}) reached the groq provider.`);
}

/** Neutral ChatMessage -> Groq's OpenAI-compatible message shape. Plain-string content
 * (the common, text-only case) passes through unchanged; array content maps to the
 * multi-part `content` shape Groq's vision models expect. */
function toGroqMessage(message: ChatMessage): { role: string; content: string | ReturnType<typeof toGroqContentPart>[] } {
  if (typeof message.content === "string") return { role: message.role, content: message.content };
  return { role: message.role, content: message.content.map(toGroqContentPart) };
}

/** The `groq` LLM Provider as `userId` has it set up: their own key, model and Vision Model (#69). */
export function groqProviderFor(userId: number): LlmProvider {
  return {
    name: "groq",

    hasCredentials(): boolean {
      return Boolean(getSetting("GROQ_API_KEY", userId));
    },

    missingCredentialHint(): string {
      return "set GROQ_API_KEY in Settings › AI.";
    },

    async chat({ system, messages, context, tools, model }: LlmChatRequest): Promise<LlmChatResponse> {
      const res = await fetch(ENDPOINT, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${getSetting("GROQ_API_KEY", userId)}`,
        },
        body: JSON.stringify({
          model: model || getSetting("LLM_MODEL", userId) || DEFAULT_MODEL,
          messages: [{ role: "system", content: system }, ...withContext(messages, context).map(toGroqMessage)],
          stream: false,
          ...(tools && tools.length > 0 ? { tools: tools.map(toGroqTool) } : {}),
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!res.ok) {
        const detail = await res.text().catch(() => "");
        throw new GroqHttpError(res.status, `groq ${res.status}${detail ? `: ${detail}` : ""}`);
      }
      const data = await res.json();
      // Groq's response nests the message under choices[0], not top-level like Ollama's
      // native API -- see groq.test.ts for the ground-truth response shape this is checked
      // against. `reasoning` (when present alongside tool_calls) is ignored; only
      // `content`/`tool_calls` are extracted.
      const message = data?.choices?.[0]?.message;
      const rawToolCalls = message?.tool_calls;
      const toolCalls =
        Array.isArray(rawToolCalls) && rawToolCalls.length > 0
          ? rawToolCalls.map((c: any, i: number) => ({
              id: String(c.id ?? `${c.function?.name ?? "tool"}-${i}`),
              name: c.function?.name ?? "",
              arguments: parseToolCallArguments(c.function?.arguments),
            }))
          : undefined;
      // Guarded the same defensive way as ollama.ts's usage mapping: omit `usage` entirely
      // rather than throw if either field is missing/non-numeric.
      const usage =
        typeof data?.usage?.prompt_tokens === "number" && typeof data?.usage?.completion_tokens === "number"
          ? { inputTokens: data.usage.prompt_tokens, outputTokens: data.usage.completion_tokens }
          : undefined;
      return { text: message?.content ?? "", refused: false, toolCalls, usage };
    },

    isAuthError(err: unknown): boolean {
      return err instanceof GroqHttpError && (err.status === 401 || err.status === 403);
    },

    // Classifies a 429 from Groq's API as rate-limiting -- see LlmProvider.isRateLimitError
    // in types.ts and llm/index.ts's chatWithFallback (eodgooch/OpenTerminal#85), which uses this to decide
    // whether an in-flight chat request should retry against FALLBACK_LLM_PROVIDER instead
    // of failing. Other providers (anthropic, ollama, ollama-cloud) don't implement this.
    isRateLimitError(err: unknown): boolean {
      return err instanceof GroqHttpError && err.status === 429;
    },

    // Unlike the Ollama-family providers, Groq's regular text model (DEFAULT_MODEL,
    // openai/gpt-oss-120b) is not vision-capable, so an unset GROQ_VISION_MODEL must decline
    // outright rather than silently falling back to LLM_MODEL -- that's the entire point of
    // the eodgooch/OpenTerminal#81/eodgooch/OpenTerminal#83 prefactor's per-provider vision-model policy seam. See resolveChatModel in
    // index.ts and VisionModelResolution in types.ts.
    resolveVisionModel(): VisionModelResolution {
      const visionModel = getSetting("GROQ_VISION_MODEL", userId);
      if (visionModel) return { model: visionModel };
      return {
        unsupported: true,
        reason:
          "This image can't be processed: GROQ_VISION_MODEL is not set, and the configured " +
          "text model isn't vision-capable. Set the Groq Vision Model in Settings › AI to a " +
          "vision-capable Groq model to enable image attachments.",
      };
    },
  };
}
