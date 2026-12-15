// GET /api/settings/ai (ADR-0021, #69): whether the signed-in User's AI assistant can answer, and
// with whose LLM Provider. Each User brings their own; while an Admin has Shared AI on, a User
// without one uses the server's. Shared by the TopBar, the AI widget, the Tour and Settings › AI so
// they read one cache entry. Its key starts with "status", so whatever refreshes the TopBar's
// /api/status after a save refreshes this too.
import { apiGet } from "./api";

/** Mirrors the server's AiAvailability (server/src/routes/settings.ts). */
export type AiAvailability = {
  /** Whether the AI assistant can answer: the User has an LLM Provider, or Shared AI lends one. */
  available: boolean;
  /** Whose LLM Provider answers: the User's own, the server's through Shared AI, or none. */
  source: "own" | "shared" | null;
  /** Whether an Admin has Shared AI on. */
  sharedAi: boolean;
  /** Whether the User's own LLM Provider is the server's, as the first Admin's is. */
  ownIsServers: boolean;
};

export const aiAvailabilityQuery = {
  queryKey: ["status", "ai"],
  queryFn: () => apiGet<AiAvailability>("/api/settings/ai"),
  refetchInterval: 30_000,
};

/** The line Settings › AI shows above the form about whose LLM Provider the AI assistant uses,
 * or null when there is nothing to add. */
export function aiSourceNote(ai: AiAvailability | undefined): string | null {
  if (!ai) return null;
  if (ai.ownIsServers) {
    if (ai.source === null) return "Set up your LLM Provider below for the AI assistant to answer. It is the server's, which Shared AI lends.";
    return ai.sharedAi
      ? "Your LLM Provider is the server's: with Shared AI on, Users without their own use it too."
      : "Your LLM Provider is the server's. Turn on Shared AI in Settings › Advanced to let Users without their own use it.";
  }
  if (ai.source === "shared") {
    return "The AI assistant uses the server's LLM Provider, which an Admin shares. Set up your own below to use it instead.";
  }
  if (ai.source === null) {
    return "Set up your own LLM Provider below for the AI assistant to answer.";
  }
  return null;
}
