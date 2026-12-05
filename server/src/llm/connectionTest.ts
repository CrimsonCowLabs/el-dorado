// Test connection for an LLM Provider (ADR-0010, "The Setup Wizard and how a first run is
// detected"; #172). Sends the provider's cheapest request with the values given, which may
// not be saved yet, and turns the answer into a readable result. It never saves anything.
//
//   anthropic     GET  {ANTHROPIC_BASE_URL}/v1/models/{model}   (checks key and model)
//   groq          GET  api.groq.com/openai/v1/models/{model}     (checks key and model)
//   ollama-cloud  POST {OLLAMA_BASE_URL}/api/chat, num_predict 1  (listing models on Ollama
//                 Cloud doesn't need the key, so it wouldn't check it)
//   ollama        GET  {OLLAMA_BASE_URL}/api/tags                 (no auth; model must be listed)
//
// A failed test is a warning, not a verdict: the provider may only be down for now, so the
// caller still lets the user save. Messages never contain the key, and never repeat the
// provider's response body, which could.
import { getSetting } from "../config.js";
import { ANTHROPIC_DEFAULT_MODEL } from "./anthropic.js";
import { GROQ_DEFAULT_MODEL } from "./groq.js";
import { OLLAMA_DEFAULT_BASE_URL, OLLAMA_DEFAULT_MODEL } from "./ollama.js";

/** The values to test with, already resolved by the caller (see routes/settings.ts). */
export interface ConnectionTestValues {
  /** An LLM Provider id: anthropic, ollama-cloud, ollama or groq. */
  provider: string;
  apiKey?: string;
  baseUrl?: string;
  /** LLM_MODEL. Blank means the provider's default model. */
  model?: string;
}

export type ConnectionTestFailure =
  | "missing-key"
  | "missing-base-url"
  | "bad-key"
  | "unreachable"
  | "unknown-model"
  | "provider-error";

export type ConnectionTestResult =
  | { ok: true; model: string; message: string }
  | { ok: false; reason: ConnectionTestFailure; message: string };

/** The LLM Provider ids Test connection knows how to check. */
export const TESTABLE_PROVIDERS: readonly string[] = ["anthropic", "ollama-cloud", "ollama", "groq"];

const TIMEOUT_MS = 15_000;
const ANTHROPIC_DEFAULT_BASE_URL = "https://api.anthropic.com";
const ANTHROPIC_VERSION = "2023-06-01";
const GROQ_MODELS_URL = "https://api.groq.com/openai/v1/models";

const LABELS: Record<string, string> = {
  anthropic: "Anthropic",
  "ollama-cloud": "Ollama Cloud",
  ollama: "the Ollama server",
  groq: "Groq",
};

type Probe = { url: string; init: RequestInit };

/** Runs one Test connection. Throws only for a provider it doesn't know. */
export async function testLlmConnection(values: ConnectionTestValues): Promise<ConnectionTestResult> {
  const { provider } = values;
  if (!TESTABLE_PROVIDERS.includes(provider)) {
    throw new Error(`Can't test LLM Provider "${provider}".`);
  }
  const apiKey = values.apiKey?.trim() || undefined;
  const model = modelFor(provider, values.model?.trim() || undefined);

  if (provider !== "ollama" && !apiKey) {
    return fail("missing-key", `Enter an API key for ${LABELS[provider]} to test the connection.`);
  }
  const baseUrl = baseUrlFor(provider, values.baseUrl?.trim() || undefined);
  if (!baseUrl) {
    return fail("missing-base-url", 'Enter your Ollama server\'s base URL, e.g. "http://localhost:11434".');
  }
  if (!isHttpUrl(baseUrl)) {
    return fail("unreachable", `${baseUrl} isn't a valid URL. It should start with http:// or https://.`);
  }

  const probe = probeFor(provider, baseUrl.replace(/\/+$/, ""), apiKey, model);
  let res: Response;
  try {
    res = await fetch(probe.url, { ...probe.init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (err) {
    const where = provider === "groq" ? "Groq" : baseUrl;
    const timedOut = err instanceof Error && err.name === "TimeoutError";
    return fail(
      "unreachable",
      timedOut
        ? `${where} didn't answer within ${TIMEOUT_MS / 1000} seconds.`
        : `Couldn't reach ${where}. Check the URL, your network, and that the server is running.`
    );
  }

  if (res.status === 401 || res.status === 403) {
    return fail("bad-key", `${LABELS[provider]} rejected the API key. Check that it's correct and still active.`);
  }
  if (res.status === 404) {
    return fail("unknown-model", unknownModelMessage(provider, model));
  }
  if (!res.ok) {
    return fail("provider-error", `${LABELS[provider]} answered with HTTP ${res.status}. It may be down for now.`);
  }

  if (provider === "ollama") {
    const available = await listedModels(res);
    if (!available.some((name) => sameOllamaModel(name, model))) {
      const has = available.length > 0 ? ` It has: ${available.slice(0, 10).join(", ")}.` : " It has no models yet.";
      return fail("unknown-model", `The Ollama server doesn't have the model "${model}".${has}`);
    }
  }
  return { ok: true, model, message: `Connected to ${LABELS[provider]}. Model "${model}" is available.` };
}

function fail(reason: ConnectionTestFailure, message: string): ConnectionTestResult {
  return { ok: false, reason, message };
}

/** The model a chat request would use, mirroring each provider's own chat() fallback chain. */
function modelFor(provider: string, model: string | undefined): string {
  if (provider === "anthropic") return model || ANTHROPIC_DEFAULT_MODEL;
  if (provider === "groq") return model || GROQ_DEFAULT_MODEL;
  // Ollama checks OLLAMA_MODEL ahead of LLM_MODEL (see ollama.ts), so the test does too.
  return getSetting("OLLAMA_MODEL") || model || OLLAMA_DEFAULT_MODEL;
}

function baseUrlFor(provider: string, baseUrl: string | undefined): string | undefined {
  if (provider === "anthropic") return baseUrl || ANTHROPIC_DEFAULT_BASE_URL;
  if (provider === "groq") return GROQ_MODELS_URL;
  if (provider === "ollama-cloud") return baseUrl || OLLAMA_DEFAULT_BASE_URL;
  return baseUrl;
}

function isHttpUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

function probeFor(provider: string, base: string, apiKey: string | undefined, model: string): Probe {
  const id = encodeURIComponent(model);
  switch (provider) {
    case "anthropic":
      return {
        url: `${base}/v1/models/${id}`,
        init: { method: "GET", headers: { "x-api-key": apiKey!, "anthropic-version": ANTHROPIC_VERSION } },
      };
    case "groq":
      return { url: `${base}/${id}`, init: { method: "GET", headers: { Authorization: `Bearer ${apiKey}` } } };
    case "ollama-cloud":
      return {
        url: `${base}/api/chat`,
        init: {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
          body: JSON.stringify({
            model,
            messages: [{ role: "user", content: "hi" }],
            stream: false,
            options: { num_predict: 1 },
          }),
        },
      };
    default:
      return { url: `${base}/api/tags`, init: { method: "GET", headers: {} } };
  }
}

function unknownModelMessage(provider: string, model: string): string {
  return `${LABELS[provider]} doesn't know the model "${model}". Check the model name.`;
}

async function listedModels(res: Response): Promise<string[]> {
  const data = await res.json().catch(() => ({}));
  const models: unknown = data?.models;
  if (!Array.isArray(models)) return [];
  return models
    .map((m) => (typeof m?.name === "string" ? m.name : typeof m?.model === "string" ? m.model : ""))
    .filter((name): name is string => name !== "");
}

/** Ollama treats a model name without a tag as ":latest". */
function sameOllamaModel(listed: string, wanted: string): boolean {
  const withTag = (name: string) => (name.includes(":") ? name : `${name}:latest`);
  return withTag(listed) === withTag(wanted);
}
