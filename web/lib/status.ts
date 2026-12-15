// GET /api/status, which the TopBar polls for its feed health, with the same fetcher and polling
// wherever it is read.
import { apiGet } from "./api";

/** One market-data provider's counters since the API started (server/src/providers/registry.ts). */
export type ProviderStatus = {
  name: string;
  ok: number;
  failed: number;
  lastLatencyMs: number | null;
  /** The message of its last failed call, if any. */
  lastError?: string | null;
  /** When its last call succeeded (ISO 8601), if ever. */
  lastSuccess?: string | null;
  /** When its last call failed (ISO 8601), if ever. */
  lastFailure?: string | null;
};

export type Status = {
  ok: boolean;
  providers: ProviderStatus[];
  /** Whether the server's LLM Provider, the first Admin's, is configured. Whether the signed-in
   * User's AI assistant can answer is aiAvailabilityQuery's (lib/aiAvailability.ts, #69). */
  ai: boolean;
};

export const statusQuery = {
  queryKey: ["status"],
  queryFn: () => apiGet<Status>("/api/status"),
  refetchInterval: 30_000,
};
