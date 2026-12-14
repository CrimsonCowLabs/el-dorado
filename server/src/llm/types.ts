/**
 * One piece of a ChatMessage's content. `text` is ordinary prose; `image` is an
 * inline screenshot pasted/dropped into the AI Assistant's chat input (eodgooch/OpenTerminal#29), carried
 * as raw base64 bytes; `image-ref` (eodgooch/OpenTerminal#30) is a *persisted* image, referenced by the id
 * `imageStore.ts`'s saveImage returned when it was written to disk under DATA_DIR.
 *
 * `image`'s `data` is request-only -- an incoming chat request is the only place this
 * variant is ever accepted (see validatePart below) or produced, and it never survives
 * past this one request: llm/imageHistoryCap.ts resolves every `image` part into either
 * a rehydrated `image` (recent turns, read back from disk) or an `image-ref`-derived
 * text placeholder (older turns) before a provider ever sees the message list, and
 * llm/auditImages.ts's toAuditMessages persists+converts every `image` part to
 * `image-ref` before anything is written to the Audit Log. Raw image bytes (`data`)
 * must never land in the Audit Log or on disk keyed by anything other than their own
 * content hash -- see imageStore.ts.
 */
export type ChatMessagePart =
  | { type: "text"; text: string }
  | {
      type: "image";
      /** e.g. "image/png" -- forwarded to Anthropic's `media_type`; Ollama's native API ignores it. */
      mimeType: string;
      /** Base64-encoded image bytes, no `data:` URI prefix. */
      data: string;
    }
  | {
      type: "image-ref";
      /** imageStore.ts's content-addressed id (`<sha256-hex>.<ext>`) -- never a raw path. */
      id: string;
      mimeType: string;
    };

/**
 * A single turn in a chat conversation, in the shape both LLM Providers accept.
 * `content` is a plain string for ordinary text turns -- the overwhelmingly common
 * case, and the shape every existing call site already uses -- or an array of
 * parts when the turn carries something richer than text (currently: an image).
 */
export interface ChatMessage {
  role: "user" | "assistant";
  content: string | ChatMessagePart[];
}

/** True when this message's content carries at least one image part (raw or persisted-ref). */
export function messageHasImage(message: ChatMessage): boolean {
  return Array.isArray(message.content) && message.content.some((p) => p.type === "image" || p.type === "image-ref");
}

/**
 * Plain-text rendering of a message's content, for places that only care about the
 * words (the chat-turn Audit Log summary line, etc). An image part (raw or ref) renders
 * as a short placeholder -- never its data.
 */
export function textOf(content: ChatMessage["content"]): string {
  if (typeof content === "string") return content;
  return content.map((p) => (p.type === "text" ? p.text : "[image]")).join("\n");
}

/** Image mime types accepted from the chat input -- the same set Anthropic's `media_type` accepts. */
export const SUPPORTED_IMAGE_MIME_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

// 15MB raw bytes (~20MB once base64-encoded) -- comfortably inside the raised Express
// JSON body limit (see index.ts) while still bounding a single turn's payload well
// below it, so an oversized image gets this server's clear 400 rather than Express's
// opaque "entity too large" or an upstream provider rejection.
export const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

/**
 * Validates one content part's shape before it ever reaches a provider -- the request
 * body is untrusted JSON that only *claims* to be a ChatMessagePart at the TypeScript
 * level, so this guards against a non-object entry, an unrecognized `type`, and a
 * `text` part whose `text` isn't a string, as well as (via validateImagePart below) a
 * malformed `image` part. Returns an error message (safe to send straight back to the
 * caller as the 400 body), or null when the part is fine. Called from
 * validateChatMessages below, never directly from a provider's request-building --
 * there, an unrecognized shape should fail loudly in this function's own "unsupported"
 * branch rather than reach toAnthropicContentBlock/toOllamaMessage and produce a
 * half-formed upstream request.
 */
function validatePart(part: unknown): string | null {
  if (!part || typeof part !== "object") {
    return 'Malformed message content: expected an object with a "type" field.';
  }
  const type = (part as { type?: unknown }).type;
  if (type === "text") {
    return typeof (part as { text?: unknown }).text === "string"
      ? null
      : 'Malformed text content part: "text" must be a string.';
  }
  if (type === "image") return validateImagePart(part as ChatMessagePart);
  return `Unsupported content part type "${String(type)}".`;
}

/**
 * Validates one image part before it ever reaches a provider. Returns an error
 * message (safe to send straight back to the caller as the 400 body), or null when
 * the part is fine. Exported separately from validatePart above (which calls this)
 * because it's also the natural seam for an image-specific test.
 */
export function validateImagePart(part: ChatMessagePart): string | null {
  if (part.type !== "image") return null;
  if (!SUPPORTED_IMAGE_MIME_TYPES.has(part.mimeType)) {
    return `Unsupported image type "${part.mimeType}". Supported: ${[...SUPPORTED_IMAGE_MIME_TYPES].join(", ")}.`;
  }
  // The request body is untrusted JSON (its shape only *claims* to be ChatMessagePart at
  // the type level) -- guard against a missing/non-string `data` explicitly so a malformed
  // request gets this function's clean error string, not a TypeError that Express turns
  // into an opaque 500 (there's no try/catch between here and the route handler's body).
  if (typeof part.data !== "string" || part.data.length === 0) {
    return "Image part is missing its data.";
  }
  // Base64 encodes 3 raw bytes as 4 chars; this over-counts slightly (no padding
  // correction), which only makes the limit check stricter, never looser.
  const approxBytes = (part.data.length * 3) / 4;
  if (approxBytes > MAX_IMAGE_BYTES) {
    const mb = (n: number) => (n / (1024 * 1024)).toFixed(1);
    return `Image too large (~${mb(approxBytes)}MB, max ${mb(MAX_IMAGE_BYTES)}MB).`;
  }
  return null;
}

/** Validates every image part across a message list; returns the first error found, or null. */
export function validateChatMessages(messages: ChatMessage[]): string | null {
  for (const m of messages) {
    if (!m || !Array.isArray(m.content)) continue;
    for (const part of m.content) {
      const err = validatePart(part);
      if (err) return err;
    }
  }
  return null;
}

/**
 * A JSON-schema-shaped parameter list for a tool, loose enough to translate
 * into either Anthropic's `input_schema` or Ollama's OpenAI-function-style
 * `parameters` without losing information.
 */
export interface ToolParameterSchema {
  type: "object";
  /** `items` is the JSON schema of an `array` parameter's elements (propose_order's Legs, eodgooch/OpenTerminal#202). */
  properties: Record<string, { type: string; description?: string; enum?: string[]; items?: Record<string, unknown> }>;
  required?: string[];
  // Index signature so this satisfies Anthropic SDK's `input_schema` type (itself a loose
  // JSON-schema object type) without a lossy cast at the call site.
  [key: string]: unknown;
}

/** A neutral tool definition, translated per-provider into its own wire format. */
export interface ToolDef {
  name: string;
  description: string;
  parameters: ToolParameterSchema;
}

/** A model-requested invocation of one tool, translated back from the provider's own shape. */
export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

/** Neutral chat request shared by every LLM Provider. */
export interface LlmChatRequest {
  system: string;
  messages: ChatMessage[];
  context?: unknown;
  /** Tools the model may call this turn. Omitted/empty means no tool-calling is offered. */
  tools?: ToolDef[];
  /**
   * Overrides the provider's normal model resolution (its own `LLM_MODEL` env lookup)
   * for this call only. Used by routes/ai.ts to route an image-bearing turn to
   * `OLLAMA_VISION_MODEL` instead of the regular model under `ollama-cloud` (eodgooch/OpenTerminal#29) --
   * most calls omit this and get the provider's own default.
   */
  model?: string;
}

/** Neutral chat response shared by every LLM Provider. */
export interface LlmChatResponse {
  text: string;
  refused: boolean;
  /** Present (and non-empty) when the model asked to invoke one or more tools instead of answering directly. */
  toolCalls?: ToolCall[];
  /** Call metadata for the Audit Log Entry (eodgooch/OpenTerminal#23). Omitted when the provider's response didn't carry usable token counts. */
  usage?: { inputTokens: number; outputTokens: number };
}

/**
 * Result of a provider's own vision-model policy for one image-bearing turn (see
 * `LlmProvider.resolveVisionModel` and llm/index.ts's `resolveChatModel`):
 * - `{ model: "some-model" }` — use this model instead of the provider's regular one.
 * - `{ model: undefined }` — no override; the turn is fine on the provider's regular model
 *   (e.g. an Ollama-family provider whose vision env var is unset but whose regular
 *   `LLM_MODEL` already handles images).
 * - `{ unsupported: true, reason }` — decline outright rather than guess: this image-bearing
 *   turn cannot be served right now (e.g. a text-only `LLM_MODEL` with no vision-capable
 *   fallback). `reason` is safe to surface to the caller as-is.
 */
export type VisionModelResolution = { model?: string } | { unsupported: true; reason: string };

/**
 * A named backend for AI chat completion (see CONTEXT.md's "LLM Provider").
 * Deliberately distinct from `server/src/providers/` (market-data providers) —
 * an unrelated concept in an unrelated domain.
 */
export interface LlmProvider {
  readonly name: string;
  hasCredentials(): boolean;
  /** Human-readable hint naming the missing env var, for the 503 error body. */
  missingCredentialHint(): string;
  chat(request: LlmChatRequest): Promise<LlmChatResponse>;
  /**
   * Whether an error thrown by chat() means the upstream rejected our credentials
   * (invalid/revoked key) rather than any other failure — decides 503 vs 502.
   * Checked against the provider's own typed error shape (e.g. HTTP status), not
   * by guessing from error message text.
   */
  isAuthError(err: unknown): boolean;
  /**
   * Whether an error thrown by chat() means this provider rate-limited the request (HTTP
   * 429 or equivalent) — decides whether llm/index.ts's chatWithFallback (eodgooch/OpenTerminal#85) retries the
   * same request against FALLBACK_LLM_PROVIDER instead of failing outright. Checked against
   * the provider's own typed error shape, not by guessing from error message text, same as
   * isAuthError above. Optional, mirroring resolveVisionModel below: only groq and
   * openai-codex (its ChatGPT plan's usage limit, eodgooch/OpenTerminal#241) implement this today, each on its
   * own typed HTTP error; anthropic, ollama, and ollama-cloud don't
   * need to, and omitting it here means an error from one of them is never treated as a
   * rate limit, so FALLBACK_LLM_PROVIDER has no effect when one of them is active.
   */
  isRateLimitError?(err: unknown): boolean;
  /**
   * This provider's policy for resolving the model to use on an image-bearing turn.
   * Called by llm/index.ts's `resolveChatModel` only when the current turn actually
   * carries an image — never for a text-only turn. Omit this entirely for a provider
   * that's always natively multimodal (e.g. anthropic): its regular model already
   * handles images, so there's nothing to resolve and no override is ever needed.
   * Every Ollama-family provider defines this (prefers `OLLAMA_VISION_MODEL`, falling
   * back to the regular `LLM_MODEL`); a future provider whose regular model can't see
   * images at all (e.g. Groq, eodgooch/OpenTerminal#82) would return `{ unsupported: true, reason }` here
   * instead of falling back to a model that can't read the image.
   */
  resolveVisionModel?(): VisionModelResolution;
}

/** An unrecognized LLM_PROVIDER value, or another provider-level config problem (e.g. a
 * required env var missing for the active provider) — same error class as missing
 * credentials (503). Lives here (rather than index.ts, where it originated) so a provider
 * module (e.g. ollama.ts) can throw it without an import cycle back into index.ts. */
export class LlmConfigError extends Error {}

/** Folds optional terminal context into the message list, ahead of the user's own messages. */
export function withContext(messages: ChatMessage[], context: unknown): ChatMessage[] {
  if (!context) return messages;
  return [
    { role: "user", content: `Current terminal context (JSON):\n${JSON.stringify(context)}` },
    ...messages,
  ];
}
