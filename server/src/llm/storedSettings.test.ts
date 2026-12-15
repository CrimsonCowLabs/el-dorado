import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FIRST_ADMIN_ID } from "../users.js";
import { openSettingsStore, SETTINGS, SETTINGS_TABLE_SQL, setSettingsStore, setStoredSetting } from "../config.js";
import { activeProvider, fallbackProvider } from "./index.js";
import { anthropicProviderFor } from "./anthropic.js";
import { ollamaSelfHostedProviderFor } from "./ollama.js";

const anthropicProvider = anthropicProviderFor(FIRST_ADMIN_ID);
const ollamaSelfHostedProvider = ollamaSelfHostedProviderFor(FIRST_ADMIN_ID);

// ADR-0010: a Setting stored while the server is running (from the UI, later) is used by
// the very next LLM Provider request, with no restart, and an env var still wins over it.

function mockFetch(body: unknown) {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    status: 200,
    headers: new Headers({ "content-type": "application/json" }),
    json: async () => body,
    text: async () => JSON.stringify(body),
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const ORIGINAL_ENV = { ...process.env };
let sqlite: Database.Database;

beforeEach(() => {
  for (const name of Object.keys(SETTINGS)) delete process.env[name];
  sqlite = new Database(":memory:");
  sqlite.exec(SETTINGS_TABLE_SQL);
  setSettingsStore(openSettingsStore(sqlite));
});

afterEach(() => {
  vi.unstubAllGlobals();
  setSettingsStore(null);
  sqlite.close();
  process.env = { ...ORIGINAL_ENV };
});

describe("stored Settings reach LLM Provider requests without a restart", () => {
  it("switches the active provider, its key and its model on the next request", async () => {
    expect(activeProvider(FIRST_ADMIN_ID).name).toBe("anthropic");
    expect(activeProvider(FIRST_ADMIN_ID).hasCredentials()).toBe(false);

    setStoredSetting("LLM_PROVIDER", "groq", FIRST_ADMIN_ID);
    setStoredSetting("GROQ_API_KEY", "gsk_stored", FIRST_ADMIN_ID);
    setStoredSetting("LLM_MODEL", "stored-model", FIRST_ADMIN_ID);

    const provider = activeProvider(FIRST_ADMIN_ID);
    expect(provider.name).toBe("groq");
    expect(provider.hasCredentials()).toBe(true);
    const fetchMock = mockFetch({ choices: [{ message: { role: "assistant", content: "hi" }, finish_reason: "stop" }] });
    await provider.chat({ system: "s", messages: [{ role: "user", content: "hi" }] });
    const [, init] = fetchMock.mock.calls[0];
    expect(init.headers.Authorization).toBe("Bearer gsk_stored");
    expect(JSON.parse(init.body).model).toBe("stored-model");
  });

  it("an env var still wins over the stored value", async () => {
    setStoredSetting("LLM_PROVIDER", "groq", FIRST_ADMIN_ID);
    process.env.LLM_PROVIDER = "ollama";
    expect(activeProvider(FIRST_ADMIN_ID).name).toBe("ollama");
  });

  it("uses a stored FALLBACK_LLM_PROVIDER", () => {
    expect(fallbackProvider(FIRST_ADMIN_ID)).toBeUndefined();
    setStoredSetting("FALLBACK_LLM_PROVIDER", "groq", FIRST_ADMIN_ID);
    expect(fallbackProvider(FIRST_ADMIN_ID)?.name).toBe("groq");
  });

  it("sends Anthropic requests with the stored key and base URL", async () => {
    setStoredSetting("ANTHROPIC_API_KEY", "sk-ant-stored", FIRST_ADMIN_ID);
    setStoredSetting("ANTHROPIC_BASE_URL", "https://proxy.example.test", FIRST_ADMIN_ID);
    expect(anthropicProvider.hasCredentials()).toBe(true);
    const fetchMock = mockFetch({ stop_reason: "end_turn", content: [{ type: "text", text: "ok" }] });
    await anthropicProvider.chat({ system: "s", messages: [{ role: "user", content: "hi" }] });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toMatch(/^https:\/\/proxy\.example\.test\//);
    expect(new Headers(init.headers).get("x-api-key")).toBe("sk-ant-stored");
  });

  it("sends self-hosted Ollama requests to the stored base URL and model", async () => {
    setStoredSetting("OLLAMA_BASE_URL", "http://ollama.lan:11434", FIRST_ADMIN_ID);
    setStoredSetting("OLLAMA_MODEL", "llama3.3", FIRST_ADMIN_ID);
    expect(ollamaSelfHostedProvider.hasCredentials()).toBe(true);
    const fetchMock = mockFetch({ message: { role: "assistant", content: "ok" }, done_reason: "stop" });
    await ollamaSelfHostedProvider.chat({ system: "s", messages: [{ role: "user", content: "hi" }] });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toMatch(/^http:\/\/ollama\.lan:11434\//);
    expect(JSON.parse(init.body).model).toBe("llama3.3");
  });
});
