// Plugin connection checks (Plugin API 1.2.0, #204): a plugin that talks to an outside service
// (a broker, a data vendor) registers a check that says whether it can reach that service with
// the credentials in its Settings. The Plugins page shows the last answer and runs the check
// again on Check. Only the last answer per plugin is kept, in memory: a restart starts again
// from "not checked yet", and nothing is ever stored or sent anywhere but the browser.
//
// Plugin API 2.2.0 (#33) lets such a plugin report its connection by itself, at any time
// (reportConnectionStatus): a report replaces the last answer, as if a check had just answered,
// and the next Check overwrites it in turn. The loader decides which reports count.
import type { PluginConnectionCheck } from "@crimsoncowlabs/el-dorado-plugin-api";

/** How long a check may take before it is shown as failed. */
export const CONNECTION_CHECK_TIMEOUT_MS = 15_000;

/** A plugin's connection as the Plugins page shows it. `checkedAt` is ISO 8601. */
export type PluginConnectionStatus =
  | { state: "not-checked" }
  | { state: "ok" | "failed"; message: string; checkedAt: string };

const lastAnswers = new Map<string, PluginConnectionStatus>();

/** The last answer of a plugin's check, or "not checked yet". */
export function pluginConnectionStatus(pluginId: string): PluginConnectionStatus {
  return lastAnswers.get(pluginId) ?? { state: "not-checked" };
}

/** Forgets every answer (tests). */
export function resetPluginConnections(): void {
  lastAnswers.clear();
}

/** A check's answer or a report as the Plugins page shows it, or null when it is malformed:
 * `ok` not a boolean, a message that isn't a string, or `failed` with no message. */
function toConnectionStatus(answer: unknown, checkedAt: string): PluginConnectionStatus | null {
  const { ok, message } = (answer ?? {}) as { ok?: unknown; message?: unknown };
  if (typeof ok !== "boolean" || (message !== undefined && typeof message !== "string") || (!ok && !message)) return null;
  return { state: ok ? "ok" : "failed", message: (message as string | undefined) ?? (ok ? "Connected." : ""), checkedAt };
}

/**
 * Keeps a plugin's own report of its connection (Plugin API 2.2.0, #33) in place of its last
 * answer, stamped with now. Returns false, keeping what was there, when the report is malformed.
 */
export function recordConnectionReport(pluginId: string, report: unknown): boolean {
  const status = toConnectionStatus(report, new Date().toISOString());
  if (!status) return false;
  lastAnswers.set(pluginId, status);
  return true;
}

/** Runs a plugin's check, keeps its answer and returns it. Never throws. */
export async function runConnectionCheck(
  pluginId: string,
  check: PluginConnectionCheck,
  timeoutMs = CONNECTION_CHECK_TIMEOUT_MS
): Promise<PluginConnectionStatus> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let status: PluginConnectionStatus;
  const checkedAt = () => new Date().toISOString();
  try {
    const answer: unknown = await Promise.race([
      check(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`no answer within ${Math.round(timeoutMs / 1000)} seconds`)), timeoutMs);
      }),
    ]);
    status = toConnectionStatus(answer, checkedAt()) ?? { state: "failed", message: "The check gave no answer.", checkedAt: checkedAt() };
  } catch (err) {
    status = { state: "failed", message: `The check failed: ${err instanceof Error ? err.message : String(err)}`, checkedAt: checkedAt() };
  } finally {
    clearTimeout(timer);
  }
  lastAnswers.set(pluginId, status);
  return status;
}
