// Test connection for an LLM Provider (ADR-0010, eodgooch/OpenTerminal#172), kept free of React so the Settings
// modal and the Setup Wizard (eodgooch/OpenTerminal#174) build the same request. Mirrors the server's
// POST /api/settings/test-connection (server/src/routes/settings.ts).
import { chosenProvider, LLM_PROVIDER_CHOICES, type SettingsDraft, type SettingView } from "./settingsForm";

export const CONNECTION_TEST_PATH = "/api/settings/test-connection";

/** Why a test failed. `request-failed` means the test itself couldn't run (our own server
 * refused or didn't answer); the rest come from the server's check of the provider. */
export type ConnectionTestFailure =
  | "missing-key"
  | "missing-base-url"
  | "bad-key"
  | "unreachable"
  | "unknown-model"
  | "not-signed-in"
  | "provider-error"
  | "request-failed";

export type ConnectionTestResult =
  | { ok: true; model: string; message: string }
  | { ok: false; reason: ConnectionTestFailure; message: string };

/** What POST /api/settings/test-connection takes: Setting names as in a save. A name left
 * out means "use what's saved", which is how a saved key is tested without the browser
 * ever holding it; null means none. */
export type ConnectionTestRequest = Record<string, string | null>;

/** Whether `provider` is an LLM Provider that can be tested ("none" can't): one with a key or
 * base URL, or one that signs in (OpenAI Codex, tested with its Provider Sign-in, eodgooch/OpenTerminal#242). */
export function canTestConnection(provider: string): boolean {
  return LLM_PROVIDER_CHOICES.some((c) => c.id === provider && (c.connectionSetting !== undefined || c.signIn === true));
}

/** The request that tests what the form shows: the chosen provider, and the unsaved
 * edits to its key or base URL, the model, and the Advanced Settings its test reads
 * (Anthropic's base URL, Ollama's model). A secret left blank and any Setting set by
 * environment are left out, so the server uses its own current value. */
export function buildConnectionTestRequest(settings: SettingView[], draft: SettingsDraft): ConnectionTestRequest {
  const provider = chosenProvider(settings, draft);
  const request: ConnectionTestRequest = { LLM_PROVIDER: provider };
  const choice = LLM_PROVIDER_CHOICES.find((c) => c.id === provider);
  const tested = new Set([choice?.connectionSetting, "LLM_MODEL", ...(choice?.advancedConnectionSettings ?? [])]);
  for (const setting of settings) {
    if (!tested.has(setting.name) || !setting.editable) continue;
    const edit = draft[setting.name];
    if (edit === undefined) continue;
    if (setting.secret) {
      if (edit === null) request[setting.name] = null;
      else if (edit.trim() !== "") request[setting.name] = edit.trim();
      continue;
    }
    request[setting.name] = (edit ?? "").trim();
  }
  return request;
}

/** The line shown beside Save after a failed test. A failure never blocks saving, since
 * the provider may only be down for now. */
export function connectionSaveWarning(result: ConnectionTestResult | null): string | null {
  if (!result || result.ok) return null;
  return "The connection test failed. You can still save, but the AI assistant may not work until it passes.";
}
