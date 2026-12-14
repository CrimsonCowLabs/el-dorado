// Plugin Settings (Plugin API 1.1.0, ADR-0010, eodgooch/OpenTerminal#177): the Settings a Plugin's server entry
// declares with `registerSetting` and reads with `getSetting`. This module checks a
// declaration and resolves a value; config.ts does the storage and the env > stored >
// default order, and routes/pluginSettings.ts serves them to the Plugins page, which draws
// each declared field itself (a Plugin can't supply its own settings UI).
import type { PluginSettingType } from "@crimsoncowlabs/el-dorado-plugin-api";
import { normalizeFlag, resolvePluginSetting, type ResolvedPluginSetting } from "../config.js";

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
}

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

  return { key, label: d.label, description: (d.description as string | undefined) ?? "", type, options, default: fallback };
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

/** One Plugin Setting's current value and where it came from, read fresh on every call. */
export function resolveDeclaredPluginSetting(pluginId: string, setting: PluginSetting): ResolvedPluginSetting {
  return resolvePluginSetting(pluginId, setting.key, (raw) => acceptPluginSettingValue(setting, raw), setting.default);
}
