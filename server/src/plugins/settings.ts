// Plugin Settings (Plugin API 1.1.0, ADR-0010, eodgooch/OpenTerminal#177): the Settings a Plugin's server entry
// declares with `registerSetting` and reads with `getSetting`. This module checks a
// declaration and resolves a value; config.ts does the storage and the env > stored >
// default order, and routes/pluginSettings.ts serves them to the Plugins page, which draws
// each declared field itself (a Plugin can't supply its own settings UI).
//
// Plugin API 2.4.0 (#40) adds `required`: a Setting the Plugin can't work without, always or
// only while an earlier select or boolean has one of some values. `missingRequiredPluginSettings`
// says which of them are unset right now, from the values a caller resolved; the Plugins page
// shows a switched-on Plugin missing one as needs setup.
//
// Plugin API 2.4.0 (#41) also adds `helpUrl`: an `https:` page about the Setting, which the
// Plugins page links as Learn more in its ⓘ popover. A Plugin whose helpUrl is anything else
// fails to load.
//
// Plugin API 2.6.0 (#65) adds `perUser`: a Setting each User has their own value of, such as a
// Broker's credentials, stored and resolved per User by config.ts. Everything else about it
// (its type, default, `required`) is as for a server Setting, judged by each User's own value.
//
// Plugin API 2.8.0 (#124) adds `managed`: a Setting the Plugin saves itself with `setSetting`
// (saveManagedPluginSetting), such as a sign-in's refresh token. Nobody types it.
import type { PluginSettingType } from "@crimsoncowlabs/el-dorado-plugin-api";
import { isHttpsUrl } from "@crimsoncowlabs/el-dorado-plugin-api/loader";
import {
  normalizeFlag,
  resolvePluginSetting,
  resolveUserPluginSetting,
  setStoredPluginSetting,
  setStoredUserPluginSetting,
  type ResolvedPluginSetting,
} from "../config.js";

/** A declared Plugin Setting, checked and normalized. */
export interface PluginSetting {
  key: string;
  label: string;
  /** "" when the Plugin gave none. */
  description: string;
  type: PluginSettingType;
  /** A select's choices; empty for every other type. */
  options: Array<{ value: string; label: string }>;
  /** The value used when neither env nor a stored value is set. A boolean's is "true" or
   * "false" (false when the Plugin gave none); a secret never has one. */
  default: string | undefined;
  /** Whether the Plugin can't work without it (Plugin API 2.4.0, #40): never, always, or only
   * while the earlier select or boolean `when.setting` has one of the values `when.is` (a
   * boolean's as "true" or "false"). */
  required: NormalizedPluginSettingRequirement;
  /** An `https:` page about it (Plugin API 2.4.0, #41), shown as Learn more in its ⓘ popover;
   * absent when the Plugin gave none. */
  helpUrl?: string;
  /** Whether each User has their own value (Plugin API 2.6.0, #65), rather than the server one. */
  perUser: boolean;
  /** Whether the Plugin saves it itself, with `setSetting`, and nobody else can (Plugin API 2.8.0,
   * #124); absent when not. */
  managed?: true;
}

/** A Plugin Setting's `required`, normalized: `is` is always a list. */
export type NormalizedPluginSettingRequirement = boolean | { when: { setting: string; is: string[] } };

const TYPES: readonly PluginSettingType[] = ["text", "secret", "select", "boolean"];

/** Lower-case only, so two keys of one Plugin can never map to the same env var. */
const KEY = /^[a-z][a-z0-9_]*$/;

/** `plugin.<id>.enabled` is the Plugin's on/off switch (eodgooch/OpenTerminal#176), so no Plugin Setting may use it. */
export const RESERVED_PLUGIN_SETTING_KEYS: ReadonlySet<string> = new Set(["enabled"]);

/**
 * Checks what a Plugin passed to `registerSetting` and returns it normalized, or throws a
 * message naming what's wrong. A message never repeats a default's value, in case a Plugin
 * put a secret there.
 */
export function definePluginSetting(raw: unknown): PluginSetting {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("registerSetting takes an object like { key, label, type }");
  }
  const d = raw as Record<string, unknown>;
  const key = d.key;
  if (typeof key !== "string" || !KEY.test(key)) {
    throw new Error(`a Setting's key must be lower-case letters, digits and _, starting with a letter, got ${JSON.stringify(key)}`);
  }
  if (RESERVED_PLUGIN_SETTING_KEYS.has(key)) {
    throw new Error(`the Setting key "${key}" is reserved for switching the plugin on and off`);
  }
  const where = `Setting "${key}"`;
  if (typeof d.label !== "string" || d.label.trim() === "") throw new Error(`${where} needs a label`);
  if (d.description !== undefined && typeof d.description !== "string") {
    throw new Error(`${where}'s description must be a string`);
  }
  const type = d.type as PluginSettingType;
  if (!TYPES.includes(type)) {
    throw new Error(`${where}'s type must be one of ${TYPES.map((t) => `"${t}"`).join(", ")}`);
  }

  let options: PluginSetting["options"] = [];
  if (type === "select") {
    if (!Array.isArray(d.options) || d.options.length === 0) throw new Error(`${where} is a select, so it needs options`);
    options = d.options.map((option) => {
      if (typeof option === "string") return { value: option, label: option };
      const o = option as { value?: unknown; label?: unknown } | null;
      if (typeof o?.value !== "string" || typeof o.label !== "string") {
        throw new Error(`${where}'s options must be strings or { value, label } objects of strings`);
      }
      return { value: o.value, label: o.label };
    });
    if (new Set(options.map((o) => o.value)).size !== options.length) throw new Error(`${where} repeats an option`);
  } else if (d.options !== undefined) {
    throw new Error(`${where} is a ${type}, but only a select has options`);
  }

  let fallback: string | undefined;
  if (type === "secret") {
    if (d.default !== undefined) throw new Error(`${where}: a secret can't have a default`);
  } else if (type === "boolean") {
    if (d.default !== undefined && typeof d.default !== "boolean") throw new Error(`${where}'s default must be true or false`);
    fallback = String(d.default ?? false);
  } else if (d.default !== undefined) {
    if (typeof d.default !== "string") throw new Error(`${where}'s default must be a string`);
    if (type === "select" && !options.some((o) => o.value === d.default)) {
      throw new Error(`${where}'s default must be one of its options`);
    }
    fallback = d.default;
  }

  if (d.perUser !== undefined && typeof d.perUser !== "boolean") throw new Error(`${where}'s perUser must be true or false`);

  if (d.managed !== undefined && typeof d.managed !== "boolean") throw new Error(`${where}'s managed must be true or false`);

  const helpUrl = typeof d.helpUrl === "string" ? d.helpUrl.trim() : d.helpUrl;
  if (helpUrl !== undefined && !isHttpsUrl(helpUrl)) {
    throw new Error(`${where}'s helpUrl must be an https: URL, like "https://example.com/help"`);
  }

  return {
    key,
    label: d.label,
    description: (d.description as string | undefined) ?? "",
    type,
    options,
    default: fallback,
    required: parseRequired(where, d.required),
    ...(helpUrl !== undefined ? { helpUrl } : {}),
    perUser: d.perUser === true,
    ...(d.managed === true ? { managed: true as const } : {}),
  };
}

/** Checks a `required`'s shape; whether its `when` names a fitting Setting needs the whole list
 * (see checkPluginSettingConditions). */
function parseRequired(where: string, raw: unknown): NormalizedPluginSettingRequirement {
  if (raw === undefined || raw === false) return false;
  if (raw === true) return true;
  const when = (raw as { when?: unknown } | null)?.when as { setting?: unknown; is?: unknown } | null | undefined;
  const is = typeof when?.is === "string" ? [when.is] : when?.is;
  if (
    typeof raw !== "object" ||
    typeof when !== "object" ||
    when === null ||
    typeof when.setting !== "string" ||
    !Array.isArray(is) ||
    is.length === 0 ||
    !is.every((v) => typeof v === "string")
  ) {
    throw new Error(`${where}'s required must be true or { when: { setting, is } }, where is is a value or a list of them`);
  }
  return { when: { setting: when.setting, is: [...(is as string[])] } };
}

/**
 * Throws a message naming what's wrong when a Setting is required `when` another that can't
 * decide it: one the Plugin didn't declare, or declared after it, or that isn't a select or a
 * boolean, or a value that Setting can never have. `settings` is the Plugin's whole list, in
 * the order it declared them.
 */
export function checkPluginSettingConditions(settings: readonly PluginSetting[]): void {
  settings.forEach((setting, index) => {
    if (typeof setting.required !== "object") return;
    const { setting: on, is } = setting.required.when;
    const where = `Setting "${setting.key}" is required when "${on}"`;
    const at = settings.findIndex((s) => s.key === on);
    if (at === -1) throw new Error(`${where}, which isn't one of the plugin's Settings`);
    if (at >= index) throw new Error(`${where}, which must be declared before it`);
    const decider = settings[at];
    if (decider.type === "boolean") {
      const odd = is.find((v) => v !== "true" && v !== "false");
      if (odd !== undefined) throw new Error(`${where} is "${odd}", but a boolean is "true" or "false"`);
    } else if (decider.type === "select") {
      const odd = is.find((v) => !decider.options.some((o) => o.value === v));
      if (odd !== undefined) throw new Error(`${where} is "${odd}", which isn't one of its options`);
    } else {
      throw new Error(`${where}, a ${decider.type}: only a select or a boolean can decide that`);
    }
  });
}

/** Whether a resolved value counts as set: from env, stored or a default, and not empty. A
 * secret has no default, so it is set only from env or stored. */
export function isPluginSettingValueSet(value: string | undefined): boolean {
  return value !== undefined && value !== "";
}

/** Whether `setting` is required right now, given its Plugin's current values by key. */
export function isPluginSettingRequiredNow(
  setting: PluginSetting,
  valueOf: (key: string) => string | undefined
): boolean {
  if (typeof setting.required === "boolean") return setting.required;
  return pluginSettingWhenHolds(setting, valueOf) === true;
}

/** Whether `setting`'s `when` holds right now, given its Plugin's current values by key: false
 * while the Setting it names is unset or has another value, and undefined for a Setting with no
 * `when`. */
export function pluginSettingWhenHolds(
  setting: PluginSetting,
  valueOf: (key: string) => string | undefined
): boolean | undefined {
  if (typeof setting.required !== "object") return undefined;
  const { setting: on, is } = setting.required.when;
  const value = valueOf(on);
  return value !== undefined && is.includes(value);
}

/** The Settings of a Plugin that are required right now and unset, in declared order, given
 * its current values by key. A switched-on Plugin with any needs setup. */
export function missingRequiredPluginSettings(
  settings: readonly PluginSetting[],
  valueOf: (key: string) => string | undefined
): PluginSetting[] {
  return settings.filter((s) => isPluginSettingRequiredNow(s, valueOf) && !isPluginSettingValueSet(valueOf(s.key)));
}

/**
 * Turns a raw stored or env value into a valid one for this Setting, or undefined when it
 * isn't one (it then doesn't count as set): a boolean must be a yes/no word, a select one of
 * its options.
 */
export function acceptPluginSettingValue(setting: PluginSetting, raw: string): string | undefined {
  if (setting.type === "boolean") return normalizeFlag(raw);
  if (setting.type === "select") return setting.options.some((o) => o.value === raw) ? raw : undefined;
  return raw;
}

/** One Plugin Setting's current value and where it came from, read fresh on every call. A
 * per-user one (#65) is `userId`'s, or its default with no User. */
export function resolveDeclaredPluginSetting(pluginId: string, setting: PluginSetting, userId?: number): ResolvedPluginSetting {
  const accept = (raw: string) => acceptPluginSettingValue(setting, raw);
  if (setting.perUser) return resolveUserPluginSetting(pluginId, setting.key, accept, setting.default, userId);
  return resolvePluginSetting(pluginId, setting.key, accept, setting.default);
}

/**
 * Saves a `managed` Plugin Setting for the Plugin itself (`setSetting`, Plugin API 2.8.0, #124),
 * `userId`'s for a per-user one; "" clears it. Throws, never repeating the value, for one that isn't
 * managed, a per-user one with no User, a value its type can't have, or one set by environment.
 */
export function saveManagedPluginSetting(pluginId: string, setting: PluginSetting, value: unknown, userId?: number): void {
  const where = `the Setting "${setting.key}"`;
  if (!setting.managed) throw new Error(`${where} isn't declared managed, so only a person can change it`);
  if (setting.perUser && userId === undefined) throw new Error(`${where} is each User's own: name the User whose it is`);
  if (typeof value !== "string" || (value !== "" && acceptPluginSettingValue(setting, value) === undefined)) {
    throw new Error(`${where} can't have that value`);
  }
  if (resolveDeclaredPluginSetting(pluginId, setting, userId).source === "env") {
    throw new Error(`${where} is set by environment, so it can't be changed`);
  }
  if (setting.perUser) setStoredUserPluginSetting(userId!, pluginId, setting.key, value);
  else setStoredPluginSetting(pluginId, setting.key, value);
}

/** Whether a Plugin declared any per-user Setting (#65): its Check is then each User's own, and
 * it is listed in each User's Settings › Brokers. */
export function hasPerUserSettings(settings: readonly PluginSetting[]): boolean {
  return settings.some((s) => s.perUser);
}
