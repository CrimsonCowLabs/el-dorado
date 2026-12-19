// The Plugins page (eodgooch/OpenTerminal#252), at /settings/plugins/[id], since #86 a row and a
// panel per Plugin on the Settings board (settingsBoard.ts): the URL's Plugin, each Plugin's
// state, what its switches send, its required Settings' tags and its setup guide, and the
// question before unsaved edits are left behind, kept free of React like pluginSettings.ts.

import type { PluginSettingView, PluginSetupStepAction, PluginSetupStepView, PluginsUpdate, PluginView } from "./pluginSettings";

/** Where the Plugins page lives. */
export const PLUGINS_PAGE_PATH = "/settings/plugins";

/** The Plugins page's URL, which opens the first Plugin's item, or one Plugin's (settingsItemOf). */
export function pluginsPageHref(itemId?: string): string {
  return itemId ? `${PLUGINS_PAGE_PATH}/${encodeURIComponent(itemId)}` : PLUGINS_PAGE_PATH;
}

/** The item a URL names from its segments after /settings/plugins (Next's `[[...id]]`, still
 * encoded), or undefined for the page itself. */
export function pluginsPageItemId(segments: string[] | undefined): string | undefined {
  if (!segments || segments.length === 0) return undefined;
  return segments.map(decodeSegment).join("/");
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** A Plugin's state, which its board row's lamp and its panel show. */
export type PluginStatusDot = "off" | "needs-setup" | "not-checked" | "connected" | "failed" | "nothing-to-check";

const DOT_LABELS: Record<PluginStatusDot, string> = {
  off: "off",
  "needs-setup": "needs setup",
  "not-checked": "on, not checked",
  connected: "connected",
  failed: "failed",
  "nothing-to-check": "on, nothing to check",
};

export function describePluginStatusDot(dot: PluginStatusDot): string {
  return DOT_LABELS[dot];
}

/** From its switch, whether it needs setup (Plugin API 2.4.0, #40), its connection check
 * (eodgooch/OpenTerminal#204) and its hosted-API status (eodgooch/OpenTerminal#180): needs setup
 * wins over every other on-state, then a failed answer from either, then one not given yet, then
 * connected. */
export function pluginStatusDot(plugin: PluginView): PluginStatusDot {
  if (!plugin.enabled) return "off";
  if (plugin.needsSetup) return "needs-setup";
  const answers: Array<"ok" | "failed" | "not-checked"> = [];
  if (plugin.connection) answers.push(plugin.connection.state);
  if (plugin.status) {
    answers.push(plugin.status === "active" ? "ok" : plugin.status === "not-checked" ? "not-checked" : "failed");
  }
  if (answers.length === 0) return "nothing-to-check";
  if (answers.includes("failed")) return "failed";
  if (answers.includes("not-checked")) return "not-checked";
  return "connected";
}

/** How a Setting's "required" tag shows (Plugin API 2.4.0, #40): in the needs-setup colour, or dim. */
export type PluginSettingRequiredTag = "needs-setup" | "dim";

/** A Setting's "required" tag: none unless it is required right now (always, or while its
 * `when` holds as saved); in the needs-setup colour while the Plugin is on and the value is
 * unset; else dim. */
export function pluginSettingRequiredTag(plugin: PluginView, setting: PluginSettingView): PluginSettingRequiredTag | null {
  if (!setting.required) return null;
  return plugin.enabled && setting.missing ? "needs-setup" : "dim";
}

/** A setup step's tick: done, still to do, failed (a step done when connected, while the
 * connection's last check failed, #92) or informational. */
export type PluginSetupTick = "done" | "todo" | "failed" | "info";

/** A Plugin's setup guide (Plugin API 2.4.0, #42): its steps, numbered from 1, each ticked,
 * unticked, failed or informational, and whether setup is complete: every step that can tick has,
 * and there is at least one. A complete guide shows collapsed until the user expands it. */
export type PluginSetupGuide = {
  steps: Array<{ number: number; text: string; url?: string; action?: PluginSetupStepAction; tick: PluginSetupTick }>;
  complete: boolean;
};

/** The guide at the top of a Plugin's pane, on or off, or null for a Plugin without steps. */
export function pluginSetupGuide(plugin: PluginView): PluginSetupGuide | null {
  if (!plugin.setupSteps?.length) return null;
  const connectionFailed = plugin.connection?.state === "failed";
  const tickOf = (step: PluginSetupStepView): PluginSetupTick => {
    if (step.kind === "info") return "info";
    if (step.done) return "done";
    return step.kind === "connected" && connectionFailed ? "failed" : "todo";
  };
  const steps = plugin.setupSteps.map((step, index) => ({
    number: index + 1,
    text: step.text,
    ...(step.url ? { url: step.url } : {}),
    ...(step.action ? { action: step.action } : {}),
    tick: tickOf(step),
  }));
  const tickable = steps.filter((s) => s.tick !== "info");
  return { steps, complete: tickable.length > 0 && tickable.every((s) => s.tick === "done") };
}

export function tradeGrantQuestion(plugin: PluginView): string {
  return `Allow ${plugin.name} to place, replace and cancel orders?`;
}

/** What a Trade Grant's switch sends, at once (eodgooch/OpenTerminal#203). Granting asks first, and a cancelled
 * question sends nothing; revoking never asks, since it only takes a permission away. */
export function tradeGrantUpdate(
  plugin: PluginView,
  granted: boolean,
  confirm: (question: string) => boolean
): PluginsUpdate | null {
  if (plugin.tradeGrant === undefined || plugin.tradeGrant === granted) return null;
  if (granted && !confirm(tradeGrantQuestion(plugin))) return null;
  return { [plugin.id]: { tradeGrant: granted } };
}

export const UNSAVED_EDITS_QUESTION = "You have unsaved changes. Leave without saving them?";

/** Whether to go on leaving an item or the page: at once with nothing unsaved, else if the user says so. */
export function confirmLeaving(unsaved: boolean, confirm: (question: string) => boolean): boolean {
  return !unsaved || confirm(UNSAVED_EDITS_QUESTION);
}
