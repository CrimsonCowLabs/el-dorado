// GET /api/status, shared by the TopBar and the Tour so they read one cache entry with the
// same fetcher and polling.
import { apiGet } from "./api";

export type Status = {
  ok: boolean;
  providers: Array<{ name: string; ok: number; failed: number; lastLatencyMs: number | null }>;
  /** Whether an LLM Provider is configured. */
  ai: boolean;
};

export const statusQuery = {
  queryKey: ["status"],
  queryFn: () => apiGet<Status>("/api/status"),
  refetchInterval: 30_000,
};
