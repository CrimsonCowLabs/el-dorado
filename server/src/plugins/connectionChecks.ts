// Plugin connection checks (Plugin API 1.2.0, eodgooch/OpenTerminal#204): a plugin that talks to an outside service
// (a broker, a data vendor) registers a check that says whether it can reach that service with
// the credentials in its Settings. The Plugins page shows the last answer and runs the check
// again on Check. Only the last answer per plugin is kept, in memory: a restart starts again
// from "not checked yet", and nothing is ever stored or sent anywhere but the browser.
//
// Plugin API 2.2.0 (#33) lets such a plugin report its connection by itself, at any time
// (reportConnectionStatus): a report replaces the last answer, as if a check had just answered,
// and the next Check overwrites it in turn. The loader decides which reports count.
//
// Plugin API 2.6.0 (#65): a Plugin with per-user Settings (a Broker's credentials) is checked with
// each User's own, so a check run for a User, and a report made while the core calls the Plugin
// for one (or that names one, Plugin API 2.10.0, #127), is that User's answer, kept apart from everyone else's. Anything else is the server's,
// which no User sees for such a Plugin: it isn't made with their credentials.
//
// The Settings board checks a Broker on load (#88), with the User's own credentials, but only when
// their last answer is "not checked yet" or older than ON_LOAD_CHECK_MAX_AGE_MS: the last answers
// kept here are that check's cache. Check always runs it afresh. A connection check must be
// read-only (see PluginConnectionCheck in the Plugin API), which is what makes running one
// unasked safe.
import type { PluginConnectionCheck } from "@crimsoncowlabs/el-dorado-plugin-api";
import { actAsUser } from "./actingUser.js";

/** How long a check may take before it is shown as failed. */
export const CONNECTION_CHECK_TIMEOUT_MS = 15_000;

/** How old a Broker's last answer may be before the Settings board checks it again on load (#88). */
export const ON_LOAD_CHECK_MAX_AGE_MS = 5 * 60_000;

/** A plugin's connection as the Plugins page shows it. `checkedAt` is ISO 8601. A failed check
 * that gave no answer in time has `reason: "unreachable"` (#88). */
export type PluginConnectionStatus =
  | { state: "not-checked" }
  | { state: "ok"; message: string; checkedAt: string }
  | { state: "failed"; message: string; checkedAt: string; reason?: "unreachable" };

/** Each answer, by plugin and whose it is: a User's, or the server's. */
const lastAnswers = new Map<string, PluginConnectionStatus>();
/** How many reports each plugin has made for each (#33), so a check that was overtaken by one can tell. */
const reportsMade = new Map<string, number>();
/** On-load checks running now (#88), so two loads at once run one. */
const onLoadChecks = new Map<string, Promise<PluginConnectionStatus>>();

/** Where a plugin's answer for `userId` is kept; with none, the server's. Plugin ids never hold a space. */
const keyOf = (pluginId: string, userId: number | undefined) => (userId === undefined ? pluginId : `${pluginId} ${userId}`);

/** The last answer of a plugin's check: `userId`'s own (#65), or the server's with none, else
 * "not checked yet". */
export function pluginConnectionStatus(pluginId: string, userId?: number): PluginConnectionStatus {
  return lastAnswers.get(keyOf(pluginId, userId)) ?? { state: "not-checked" };
}

/** Whether the Settings board's load should check a plugin for `userId` (#88): its last answer
 * is "not checked yet", or older than ON_LOAD_CHECK_MAX_AGE_MS at `now`. */
export function connectionNeedsOnLoadCheck(pluginId: string, userId: number | undefined, now = Date.now()): boolean {
  const status = pluginConnectionStatus(pluginId, userId);
  if (status.state === "not-checked") return true;
  const checkedAt = Date.parse(status.checkedAt);
  return Number.isNaN(checkedAt) || now - checkedAt >= ON_LOAD_CHECK_MAX_AGE_MS;
}

/** Forgets every answer (tests). */
export function resetPluginConnections(): void {
  lastAnswers.clear();
  reportsMade.clear();
  onLoadChecks.clear();
}

/** Forgets every plugin's answer for a User who was deleted (#67). */
export function forgetUsersConnections(userId: number): void {
  const suffix = ` ${userId}`;
  for (const map of [lastAnswers, reportsMade, onLoadChecks]) {
    for (const key of [...map.keys()]) if (key.endsWith(suffix)) map.delete(key);
  }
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
 * answer, stamped with now: `userId`'s (#65), or the server's with none. Returns false, keeping
 * what was there, when the report is malformed.
 */
export function recordConnectionReport(pluginId: string, report: unknown, userId?: number): boolean {
  const status = toConnectionStatus(report, new Date().toISOString());
  if (!status) return false;
  const key = keyOf(pluginId, userId);
  lastAnswers.set(key, status);
  reportsMade.set(key, (reportsMade.get(key) ?? 0) + 1);
  return true;
}

/** Runs a plugin's check, keeps its answer and returns it, unless the plugin reported its
 * connection while the check ran: that newer report is kept and returned instead. Never throws.
 * With `userId` (#65), the check runs for that User, and its answer is theirs. */
export async function runConnectionCheck(
  pluginId: string,
  check: PluginConnectionCheck,
  { timeoutMs = CONNECTION_CHECK_TIMEOUT_MS, userId }: { timeoutMs?: number; userId?: number } = {}
): Promise<PluginConnectionStatus> {
  const key = keyOf(pluginId, userId);
  const reportsBefore = reportsMade.get(key) ?? 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let status: PluginConnectionStatus;
  const checkedAt = () => new Date().toISOString();
  const timedOut = new Error(`no answer within ${Math.round(timeoutMs / 1000)} seconds`);
  try {
    const answer: unknown = await Promise.race([
      userId === undefined ? check() : actAsUser(userId, check),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(timedOut), timeoutMs);
      }),
    ]);
    status = toConnectionStatus(answer, checkedAt()) ?? { state: "failed", message: "The check gave no answer.", checkedAt: checkedAt() };
  } catch (err) {
    status = {
      state: "failed",
      message: `The check failed: ${err instanceof Error ? err.message : String(err)}`,
      checkedAt: checkedAt(),
      ...(err === timedOut ? { reason: "unreachable" as const } : {}),
    };
  } finally {
    clearTimeout(timer);
  }
  // A report made while the check ran (#33) is newer than its answer, so it stays.
  if ((reportsMade.get(key) ?? 0) !== reportsBefore) return pluginConnectionStatus(pluginId, userId);
  lastAnswers.set(key, status);
  return status;
}

/**
 * The Settings board's on-load check (#88): runs a plugin's check for `userId`, as Check does,
 * only when connectionNeedsOnLoadCheck says so, and answers with its last answer either way. A
 * second load while one runs waits for that one. Never throws.
 */
export async function runOnLoadConnectionCheck(
  pluginId: string,
  check: PluginConnectionCheck,
  { userId, now, timeoutMs }: { userId?: number; now?: number; timeoutMs?: number } = {}
): Promise<PluginConnectionStatus> {
  const key = keyOf(pluginId, userId);
  const already = onLoadChecks.get(key);
  if (already) return already;
  if (!connectionNeedsOnLoadCheck(pluginId, userId, now)) return pluginConnectionStatus(pluginId, userId);
  const running = runConnectionCheck(pluginId, check, { userId, timeoutMs });
  onLoadChecks.set(key, running);
  try {
    return await running;
  } finally {
    if (onLoadChecks.get(key) === running) onLoadChecks.delete(key);
  }
}
