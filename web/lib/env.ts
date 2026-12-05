import { join } from "node:path";

// Server-side only (route handlers, lib/api-key.ts): the env-only variables the web app reads.
// An empty value means unset, the same rule as server/src/env.ts (which this workspace
// can't import), Settings, the .env loader and compose's `${KEY:-}`.

// Not NodeJS.ProcessEnv: Next.js makes NODE_ENV required there, which tests can't easily pass.
type Env = Record<string, string | undefined>;

/** The variable's value, or undefined when it is unset or empty. Not trimmed. */
export function envString(name: string, env: Env = process.env): string | undefined {
  const value = env[name];
  return value === undefined || value === "" ? undefined : value;
}

/** The API server the /api proxy forwards to. */
export function apiUrl(env: Env = process.env): string {
  return envString("API_URL", env) ?? "http://localhost:4000";
}

/** The file the API server writes its generated key to (see lib/api-key.ts). */
export function apiKeyFilePath(env: Env = process.env, cwd: string = process.cwd()): string {
  return envString("API_KEY_FILE", env) ?? join(cwd, "..", "data", ".api-key");
}
