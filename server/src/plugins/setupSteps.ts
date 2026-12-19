// Setup steps (Plugin API 2.4.0, #42): a short numbered checklist a Plugin's server entry
// declares once with `registerSetupSteps`, which the Plugins page shows at the top of the
// Plugin's pane. A step ticks itself off from saved values: a `settings` step once the Settings
// it names are set (skipping any whose `required.when` is false right now, #40's rule), a
// `connected` step while the Plugin's last connection status is connected. A step with neither
// is informational and never ticks. Nobody ticks a step by hand.
//
// defineSetupSteps checks the list's shape while the entry runs; checkSetupSteps checks it
// against the Plugin's Settings and connection check once the entry has run, so steps may be
// registered before or after the Settings they name.
//
// A step may also have an `action` (Plugin API 2.8.0, #124): a button that POSTs to one of the
// Plugin's own routes, such as the start of its sign-in. It says nothing about the step's tick.
import type { PluginSetupStepAction } from "@crimsoncowlabs/el-dorado-plugin-api";
import { isHttpsUrl } from "@crimsoncowlabs/el-dorado-plugin-api/loader";
import { isPluginSettingValueSet, pluginSettingWhenHolds, type PluginSetting } from "./settings.js";

/** A declared setup step, checked and normalized. */
export type SetupStep = { text: string; url?: string; action?: PluginSetupStepAction } & (
  | { kind: "settings"; settings: string[] }
  | { kind: "connected" }
  | { kind: "info" }
);

/**
 * Checks what a Plugin passed to `registerSetupSteps` and returns it normalized, or throws a
 * message naming the step (by its number, from 1) and what's wrong with it.
 */
export function defineSetupSteps(raw: unknown): SetupStep[] {
  if (!Array.isArray(raw)) throw new Error("registerSetupSteps takes a list of steps, each like { text, url?, settings? | connected? }");
  return raw.map((item, index) => defineSetupStep(item, stepLabel(index)));
}

/** How a message names a step: by its number, from 1. */
function stepLabel(index: number): string {
  return `setup step ${index + 1}`;
}

function defineSetupStep(raw: unknown, where: string): SetupStep {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error(`${where} must be an object like { text }`);
  const d = raw as Record<string, unknown>;
  const text = typeof d.text === "string" ? d.text.trim() : "";
  if (text === "") throw new Error(`${where} needs its text: one plain sentence`);
  const url = typeof d.url === "string" ? d.url.trim() : d.url;
  if (url !== undefined && !isHttpsUrl(url)) throw new Error(`${where}'s url must be an https: URL, like "https://example.com/sign-up"`);
  const action = d.action === undefined ? undefined : defineAction(d.action, where);
  const base = { text, ...(url !== undefined ? { url: url as string } : {}), ...(action ? { action } : {}) };

  if (d.settings !== undefined && d.connected !== undefined) {
    throw new Error(`${where} has both settings and connected: give it one or the other`);
  }
  if (d.settings !== undefined) {
    const { settings } = d;
    if (!Array.isArray(settings) || settings.length === 0 || !settings.every((k) => typeof k === "string")) {
      throw new Error(`${where}'s settings must be a list of Setting keys, at least one`);
    }
    return { ...base, kind: "settings", settings: [...(settings as string[])] };
  }
  if (d.connected !== undefined) {
    if (d.connected !== true) throw new Error(`${where}'s connected must be true`);
    return { ...base, kind: "connected" };
  }
  return { ...base, kind: "info" };
}

/** A path on the Plugin's own router: no query, no "..", nothing to escape it with. */
const ACTION_PATH = /^(\/[A-Za-z0-9_-]+)+$/;

function defineAction(raw: unknown, where: string): PluginSetupStepAction {
  const { label, path } = (raw ?? {}) as { label?: unknown; path?: unknown };
  if (typeof label !== "string" || label.trim() === "") throw new Error(`${where}'s action needs a label`);
  if (typeof path !== "string" || !ACTION_PATH.test(path)) {
    throw new Error(`${where}'s action needs a path on the plugin's own router, like "/sign-in"`);
  }
  return { label: label.trim(), path };
}

/**
 * Throws a message naming the step when one can never tick: it names a Setting the Plugin
 * didn't declare, or it is done when connected and the Plugin registered no connection check. Or
 * when its `action` has no router to go to.
 */
export function checkSetupSteps(
  steps: readonly SetupStep[],
  settings: readonly PluginSetting[],
  hasConnectionCheck: boolean,
  hasRouter = false
): void {
  steps.forEach((step, index) => {
    const where = stepLabel(index);
    if (step.action && !hasRouter) throw new Error(`${where} has an action, but the plugin registered no router`);
    if (step.kind === "settings") {
      const unknown = step.settings.find((key) => !settings.some((s) => s.key === key));
      if (unknown !== undefined) throw new Error(`${where} names "${unknown}", which isn't one of the plugin's Settings`);
    } else if (step.kind === "connected" && !hasConnectionCheck) {
      throw new Error(`${where} is done when connected, but the plugin registered no connection check`);
    }
  });
}

/**
 * Whether a step is ticked right now, given its Plugin's Settings, their current values by key
 * and whether its last connection status is connected. A `settings` step is done when each
 * Setting it names is set, skipping one whose `required.when` is false right now; an
 * informational step never is.
 */
export function isSetupStepDone(
  step: SetupStep,
  settings: readonly PluginSetting[],
  valueOf: (key: string) => string | undefined,
  connected: boolean
): boolean {
  switch (step.kind) {
    case "settings":
      return step.settings.every((key) => {
        const setting = settings.find((s) => s.key === key);
        if (setting && pluginSettingWhenHolds(setting, valueOf) === false) return true;
        return isPluginSettingValueSet(valueOf(key));
      });
    case "connected":
      return connected;
    case "info":
      return false;
  }
}
