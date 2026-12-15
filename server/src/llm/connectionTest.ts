// Test connection for an LLM Provider (ADR-0010, "The Setup Wizard and how a first run is
// detected"; eodgooch/OpenTerminal#172). Sends the LLM Provider's cheapest request with the values given, which
// may not be saved yet, and turns the answer into a readable result. It never saves a Setting.
//
//   anthropic     GET  {ANTHROPIC_BASE_URL}/v1/models/{model}   (checks key and model)
//   groq          GET  api.groq.com/openai/v1/models            (checks key; model must be listed)
//   ollama-cloud  POST {OLLAMA_BASE_URL}/api/chat, num_predict 1  (listing models on Ollama
//                 Cloud doesn't need the key, so it wouldn't check it)
//   ollama        GET  {OLLAMA_BASE_URL}/api/tags                 (no auth; model must be listed)
//   openai-codex  GET  chatgpt.com/backend-api/codex/models?client_version=…  (the Provider
//                 Sign-in's headers, as chat sends them; model must be a listed one, eodgooch/OpenTerminal#242)
//
// A failed test is a warning, not a verdict: the LLM Provider may only be down for now, so
// the caller still lets the user save. Messages never contain the key, never repeat the
// response body (which could), and show a base URL without any credentials in it.
//
// openai-codex has no key: it reports `not-signed-in` without a usable Provider Sign-in. Its
// credentials come through the same path as a chat's, so a sign-in that is due is renewed (and
// the renewed tokens kept) first, exactly as the next chat would.
import type { SettingName } from "../config.js";
import { ANTHROPIC_DEFAULT_MODEL } from "./anthropic.js";
import { GROQ_DEFAULT_MODEL } from "./groq.js";
import { OLLAMA_DEFAULT_BASE_URL, OLLAMA_DEFAULT_MODEL } from "./ollama.js";
import {
  CODEX_BASE_URL,
  CODEX_CLIENT_VERSION,
  codexAuthHeaders,
  CodexNotSignedInError,
  OPENAI_CODEX_DEFAULT_MODEL,
} from "./openaiCodex.js";
import { TokenRefreshFailedError } from "./openaiCodexAuth.js";
import { readProviderSignIn } from "./providerSignIn.js";

/** The values to test with, already resolved by the caller (see routes/settings.ts). */
export interface ConnectionTestValues {
  /** The User testing, whose Provider Sign-in a provider that signs in uses (#69). */
  userId: number;
  /** An LLM Provider id: anthropic, ollama-cloud, ollama, groq or openai-codex. */
  provider: string;
  apiKey?: string;
  baseUrl?: string;
  /** LLM_MODEL. Blank means the LLM Provider's default model. */
  model?: string;
  /** The LLM Provider's own model Setting, which wins over `model` (OLLAMA_MODEL for Ollama). */
  modelOverride?: string;
}

export type ConnectionTestFailure =
  | "missing-key"
  | "missing-base-url"
  | "bad-key"
  | "unreachable"
  | "unknown-model"
  | "not-signed-in"
  | "provider-error";

export type ConnectionTestResult =
  | { ok: true; model: string; message: string }
  | { ok: false; reason: ConnectionTestFailure; message: string };

const TIMEOUT_MS = 15_000;
const ANTHROPIC_VERSION = "2023-06-01";

type Probe = { url: string; init: RequestInit & { headers: Record<string, string> } };

/** What a 2xx or 404 answer means: the model is there, isn't, or the URL isn't this API.
 * A string array is "unknown-model" along with the models the server does have. */
type Verdict = "found" | "unknown-model" | "wrong-api" | string[];

/** The headers a Provider Sign-in adds to the probe, or the failure to report without calling it. */
type SignInHeaders = { headers: Record<string, string> } | { failure: ConnectionTestResult };

/** How Test connection uses a Provider Sign-in in place of a key. */
interface SignInCheck {
  headers(userId: number): Promise<SignInHeaders>;
  /** The message when the provider answers 401/403: the sign-in was rejected, not a key. */
  rejected: string;
}

/** Everything Test connection knows about one LLM Provider. */
interface ProviderCheck {
  label: string;
  /** The Settings holding its key, base URL and model override, which the route resolves. */
  settings: { apiKey?: SettingName; baseUrl?: SettingName; modelOverride?: SettingName };
  /** The base URL to use when none is set; undefined means one is required. */
  defaultBaseUrl?: string;
  /** The model a chat request would use when no model override is set, mirroring the LLM
   * Provider's own chat(). */
  model(given: string | undefined): string;
  probe(base: string, apiKey: string, model: string): Probe;
  /** For an LLM Provider that signs in to an account instead of taking a key (ADR-0014). */
  signIn?: SignInCheck;
  /** What a "wrong-api" answer tells the user to do. Default: check the base URL. */
  wrongApiHint?: string;
  /** Reads a 2xx or 404 answer. 401/403, other errors and network failures are handled alike for all. */
  verdict(res: Response, model: string): Promise<Verdict>;
}

/** The model for either Ollama check when OLLAMA_MODEL isn't set. Ollama checks OLLAMA_MODEL
 * ahead of LLM_MODEL (see ollama.ts), so both Ollama checks name it as their modelOverride. */
const ollamaModel = (given: string | undefined) => given || OLLAMA_DEFAULT_MODEL;

const ollamaChatProbe = (base: string, apiKey: string, model: string): Probe => ({
  url: `${base}/api/chat`,
  init: {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ model, messages: [{ role: "user", content: "hi" }], stream: false, options: { num_predict: 1 } }),
  },
});

export const CONNECTION_CHECKS: Record<string, ProviderCheck> = {
  anthropic: {
    label: "Anthropic",
    settings: { apiKey: "ANTHROPIC_API_KEY", baseUrl: "ANTHROPIC_BASE_URL" },
    defaultBaseUrl: "https://api.anthropic.com",
    model: (given) => given || ANTHROPIC_DEFAULT_MODEL,
    probe: (base, apiKey, model) => ({
      url: `${base}/v1/models/${encodeURIComponent(model)}`,
      init: { method: "GET", headers: { "x-api-key": apiKey, "anthropic-version": ANTHROPIC_VERSION } },
    }),
    // Anthropic answers an unknown model with a not_found_error naming the model; any
    // other 404 means the base URL doesn't serve Anthropic's API.
    verdict: async (res) => {
      if (res.ok) return "found";
      const message = (await readJson(res))?.error?.message;
      return typeof message === "string" && /model/i.test(message) ? "unknown-model" : "wrong-api";
    },
  },
  groq: {
    label: "Groq",
    settings: { apiKey: "GROQ_API_KEY" },
    defaultBaseUrl: "https://api.groq.com/openai/v1",
    model: (given) => given || GROQ_DEFAULT_MODEL,
    // Listing, not GET /models/{id}: Groq model ids contain "/" (openai/gpt-oss-120b).
    probe: (base, apiKey) => ({ url: `${base}/models`, init: { method: "GET", headers: { Authorization: `Bearer ${apiKey}` } } }),
    verdict: async (res, model) => {
      if (!res.ok) return "wrong-api";
      const data = (await readJson(res))?.data;
      if (!Array.isArray(data)) return "wrong-api";
      return data.some((m) => m?.id === model) ? "found" : "unknown-model";
    },
  },
  "ollama-cloud": {
    label: "Ollama Cloud",
    settings: { apiKey: "OLLAMA_API_KEY", baseUrl: "OLLAMA_BASE_URL", modelOverride: "OLLAMA_MODEL" },
    defaultBaseUrl: OLLAMA_DEFAULT_BASE_URL,
    model: ollamaModel,
    probe: ollamaChatProbe,
    // Ollama answers an unknown model with 404 {"error": "model '…' not found"}.
    verdict: async (res) => {
      if (res.ok) return "found";
      const error = (await readJson(res))?.error;
      return typeof error === "string" && /model/i.test(error) ? "unknown-model" : "wrong-api";
    },
  },
  ollama: {
    label: "the Ollama server",
    settings: { baseUrl: "OLLAMA_BASE_URL", modelOverride: "OLLAMA_MODEL" },
    model: ollamaModel,
    probe: (base) => ({ url: `${base}/api/tags`, init: { method: "GET", headers: {} } }),
    verdict: async (res, model) => {
      if (!res.ok) return "wrong-api";
      const models = (await readJson(res))?.models;
      if (!Array.isArray(models)) return "wrong-api";
      const names = models.map((m) => m?.name ?? m?.model).filter((n): n is string => typeof n === "string");
      return names.some((name) => sameOllamaModel(name, model)) ? "found" : names;
    },
  },
  "openai-codex": {
    label: "OpenAI Codex",
    settings: {},
    defaultBaseUrl: CODEX_BASE_URL,
    model: (given) => given || OPENAI_CODEX_DEFAULT_MODEL,
    probe: (base) => ({
      url: `${base}/models?client_version=${encodeURIComponent(CODEX_CLIENT_VERSION)}`,
      init: { method: "GET", headers: { Accept: "application/json" } },
    }),
    signIn: {
      headers: codexSignInHeaders,
      rejected: "OpenAI Codex rejected the ChatGPT sign-in. Sign in with ChatGPT again.",
    },
    wrongApiHint: "Its unofficial endpoint may have changed.",
    // {"models": [{"slug", "visibility": "list" | "hide", …}]}, as seen in the spike (eodgooch/OpenTerminal#236).
    // Only "list" models are offered; a hidden one counts as missing.
    verdict: async (res, model) => {
      if (!res.ok) return "wrong-api";
      const models = (await readJson(res))?.models;
      if (!Array.isArray(models)) return "wrong-api";
      const listed = models
        .filter((m) => m?.visibility === "list")
        .map((m) => m?.slug)
        .filter((slug): slug is string => typeof slug === "string");
      return listed.includes(model) ? "found" : listed;
    },
  },
};

/** openai-codex's credentials, through the same path a chat takes (codexAuthHeaders), which
 * renews them first when due. A TokenRefreshFailedError's message holds no token or body. */
async function codexSignInHeaders(userId: number): Promise<SignInHeaders> {
  try {
    return { headers: await codexAuthHeaders(userId) };
  } catch (err) {
    if (err instanceof CodexNotSignedInError) {
      const expired = readProviderSignIn(userId, "openai-codex")?.expired;
      return {
        failure: fail(
          "not-signed-in",
          expired
            ? "The ChatGPT sign-in for OpenAI Codex has expired. Sign in with ChatGPT again, then test."
            : "OpenAI Codex isn't signed in. Sign in with ChatGPT, then test."
        ),
      };
    }
    if (err instanceof TokenRefreshFailedError) return { failure: fail("provider-error", err.message) };
    throw err;
  }
}

/** The LLM Provider ids Test connection can check. */
export const TESTABLE_PROVIDERS: readonly string[] = Object.keys(CONNECTION_CHECKS);

/** Runs one Test connection. Throws only for an LLM Provider it doesn't know. */
export async function testLlmConnection(values: ConnectionTestValues): Promise<ConnectionTestResult> {
  const check = CONNECTION_CHECKS[values.provider];
  if (!check) throw new Error(`Can't test LLM Provider "${values.provider}".`);
  const apiKey = values.apiKey?.trim() || "";
  const given = values.model?.trim() || undefined;
  const model = (check.settings.modelOverride && values.modelOverride?.trim()) || check.model(given);

  if (check.settings.apiKey && !apiKey) {
    return fail("missing-key", `Enter an API key for ${check.label} to test the connection.`);
  }
  const baseUrl = (check.settings.baseUrl && values.baseUrl?.trim()) || check.defaultBaseUrl;
  if (!baseUrl) {
    return fail("missing-base-url", 'Enter your Ollama server\'s base URL, e.g. "http://localhost:11434".');
  }
  const where = displayUrl(baseUrl);
  if (!where) return fail("unreachable", "The base URL isn't a valid URL. It should start with http:// or https://.");

  let signInHeaders: Record<string, string> = {};
  if (check.signIn) {
    const signIn = await check.signIn.headers(values.userId);
    if ("failure" in signIn) return signIn.failure;
    signInHeaders = signIn.headers;
  }
  const probe = check.probe(baseUrl.replace(/\/+$/, ""), apiKey, model);
  probe.init.headers = { ...probe.init.headers, ...signInHeaders };
  let res: Response;
  try {
    res = await fetch(probe.url, { ...probe.init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (err) {
    const timedOut = err instanceof Error && err.name === "TimeoutError";
    return fail(
      "unreachable",
      timedOut
        ? `${where} didn't answer within ${TIMEOUT_MS / 1000} seconds.`
        : `Couldn't reach ${where}. Check the URL, your network, and that the server is running.`
    );
  }

  if (res.status === 401 || res.status === 403) {
    if (check.signIn) return fail("not-signed-in", check.signIn.rejected);
    return fail("bad-key", `${capitalize(check.label)} rejected the API key. Check that it's correct and still active.`);
  }
  if (!res.ok && res.status !== 404) {
    return fail("provider-error", `${capitalize(check.label)} answered with HTTP ${res.status}. It may be down for now.`);
  }
  const verdict = await check.verdict(res, model);
  if (verdict === "wrong-api") {
    const hint = check.wrongApiHint ?? "Check the base URL.";
    return fail("unreachable", `${where} answered, but not as ${check.label}'s API. ${hint}`);
  }
  if (verdict !== "found") {
    const has = !Array.isArray(verdict)
      ? " Check the model name."
      : verdict.length > 0
        ? ` It has: ${verdict.slice(0, 10).join(", ")}.`
        : " It has no models yet.";
    return fail("unknown-model", `${capitalize(check.label)} doesn't have the model "${model}".${has}`);
  }
  // OLLAMA_MODEL (Settings › Advanced) wins over the Model field; say so rather than hide it.
  const note = given && given !== model ? ` (OLLAMA_MODEL is set, so it's used instead of "${given}")` : "";
  return { ok: true, model, message: `Connected to ${check.label}. Model "${model}" is available${note}.` };
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function fail(reason: ConnectionTestFailure, message: string): ConnectionTestResult {
  return { ok: false, reason, message };
}

/** The URL as it can be shown back: without credentials, or undefined if it isn't http(s). */
function displayUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    url.username = "";
    url.password = "";
    return url.toString().replace(/\/+$/, "");
  } catch {
    return undefined;
  }
}

async function readJson(res: Response): Promise<any> {
  return res.json().catch(() => undefined);
}

/** Ollama treats a model name without a tag as ":latest". */
function sameOllamaModel(listed: string, wanted: string): boolean {
  const withTag = (name: string) => (name.includes(":") ? name : `${name}:latest`);
  return withTag(listed) === withTag(wanted);
}
