// GET /api/status, which the TopBar polls for its feed health, with the same fetcher and polling
// wherever it is read.
import { apiGet } from "./api";

export type Status = {
  ok: boolean;
  providers: Array<{ name: string; ok: number; failed: number; lastLatencyMs: number | null }>;
  /** Whether the server's LLM Provider, the first Admin's, is configured. Whether the signed-in
   * User's AI assistant can answer is aiAvailabilityQuery's (lib/aiAvailability.ts, #69). */
  ai: boolean;
};

export const statusQuery = {
  queryKey: ["status"],
  queryFn: () => apiGet<Status>("/api/status"),
  refetchInterval: 30_000,
};
