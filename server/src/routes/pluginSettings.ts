// Settings › Plugins (ADR-0010, "Plugins: compiled in, switched on or off at runtime", #176):
// list the installed Plugins and switch each one on or off.
//
//   GET /api/settings/plugins  -> { plugins: PluginView[] }
//   PUT /api/settings/plugins  { "<id>": { "enabled"?: true | false, "<key>"?: value | null }, ... }
//                              -> { plugins: PluginView[] }
//   POST /api/settings/plugins/:id/check -> { plugins: PluginView[] }
//
// A paid Plugin that declared a `statusPath` (Plugin API 1.1.0, #180) is listed with its
// `status`, as its hosted API last answered through the proxy (see hostedApiStatus in
// plugins/hostedApiClient.ts). Check calls that path through the proxy, bypassing the cache, and
// answers with the list. A Plugin without one has no `status`, and Check answers 404 for it.
//
// Each Plugin's own Settings (Plugin API 1.1.0, #177) are listed under it and saved beside
// `enabled`, by key: a string for a text, secret or select ("" or null clears the stored
// value), true/false for a boolean (null clears). A secret is write-only, as in
// routes/settings.ts: a read shows only whether it is set and its last 4 characters, and an
// error never repeats a value.
//
// Kept apart from GET/PUT /api/settings because a Plugin's Settings are named after the
// Plugin (plugin.<id>.<key>), not one of the fixed core Settings. It lives under
// /api/settings, not /api/plugins, because /api/plugins/<id> belongs to each Plugin's own
// router. A PUT body is keyed by Plugin id so that each Plugin's own Settings (#177) can join
// `enabled` in the same object. As with PUT /api/settings, every change is checked before any
// is saved, and one set by environment can't be written. A change applies to the next
// request; the web app picks it up on its next page load.
import express, { Router, type Express } from "express";
import { requireApiKey } from "../auth.js";
import { resolvePluginEnabled, setPluginEnabled, setStoredPluginSetting, type SettingSource } from "../config.js";
import { checkHostedApiStatus, hostedApiStatus, type HostedApiStatus } from "../plugins/hostedApiClient.js";
import type { LoadedPlugin } from "../plugins/loader.js";
import { acceptPluginSettingValue, resolveDeclaredPluginSetting, type PluginSetting } from "../plugins/settings.js";
import { secretView } from "./settings.js";

interface PluginSettingViewBase {
  key: string;
  label: string;
  description: string;
  source: SettingSource;
  /** False when the source is env: the UI shows "set by environment" and won't edit it. */
  editable: boolean;
}

/** One of a Plugin's own Settings as Settings › Plugins draws it. A secret never carries its value. */
export type PluginSettingView =
  | (PluginSettingViewBase & { type: "text"; value: string | null })
  | (PluginSettingViewBase & { type: "select"; options: Array<{ value: string; label: string }>; value: string | null })
  | (PluginSettingViewBase & { type: "boolean"; value: boolean })
  | (PluginSettingViewBase & { type: "secret"; set: boolean; last4: string | null });

export interface PluginView {
  /** The Plugin's manifest id. */
  id: string;
  /** Its npm package name. */
  name: string;
  enabled: boolean;
  /** Where `enabled` came from; `default` is the plugins config entry. */
  source: SettingSource;
  /** False when the source is env: the UI shows "set by environment" and won't switch it. */
  editable: boolean;
  /** The Settings its server entry declared, in order (#177). */
  settings: PluginSettingView[];
  /** What its hosted API last said, only when it declared a `statusPath` (#180). */
  status?: HostedApiStatus;
}

type Change = { id: string; enabled: boolean } | { id: string; key: string; value: string };

function settingView(pluginId: string, setting: PluginSetting): PluginSettingView {
  const { value, source } = resolveDeclaredPluginSetting(pluginId, setting);
  const base = { key: setting.key, label: setting.label, description: setting.description, source, editable: source !== "env" };
  switch (setting.type) {
    case "secret":
      return { ...base, type: "secret", ...secretView(value) };
    case "boolean":
      return { ...base, type: "boolean", value: value === "true" };
    case "select":
      return { ...base, type: "select", options: setting.options, value: value ?? null };
    case "text":
      return { ...base, type: "text", value: value ?? null };
  }
}

function view(plugin: LoadedPlugin): PluginView {
  const { enabled, source } = resolvePluginEnabled(plugin.id, plugin.enabledByDefault);
  return {
    id: plugin.id,
    name: plugin.name,
    enabled,
    source,
    editable: source !== "env",
    settings: plugin.settings.map((s) => settingView(plugin.id, s)),
    ...(plugin.statusProbe ? { status: hostedApiStatus(plugin.id) } : {}),
  };
}

/** Turns one sent Setting value into the string to store ("" clears it), or an error message.
 * Never repeats the value. */
function parseSettingValue(where: string, setting: PluginSetting, raw: unknown): { value: string } | { error: string } {
  if (raw === null) return { value: "" };
  if (setting.type === "boolean") {
    return typeof raw === "boolean" ? { value: String(raw) } : { error: `${where} must be true or false, or null to clear it.` };
  }
  if (typeof raw !== "string") return { error: `${where} must be a string, or null to clear it.` };
  const value = raw.trim();
  if (value !== "" && acceptPluginSettingValue(setting, value) === undefined) {
    return { error: `${where} must be one of ${setting.options.map((o) => `"${o.value}"`).join(", ")}.` };
  }
  return { value };
}

/** Validates a PUT body into the changes to save, or an HTTP error. */
function parseChanges(
  plugins: readonly LoadedPlugin[],
  body: unknown
): { changes: Change[] } | { status: number; error: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { status: 400, error: 'Expected an object of Plugin ids to { "enabled": true | false, "<setting key>": value }.' };
  }
  const changes: Change[] = [];
  for (const [id, fields] of Object.entries(body)) {
    const plugin = plugins.find((p) => p.id === id);
    if (!plugin) return { status: 400, error: `${id} isn't an installed Plugin.` };
    if (typeof fields !== "object" || fields === null || Array.isArray(fields)) {
      return { status: 400, error: `${id} must be an object like { "enabled": false }.` };
    }
    for (const [field, raw] of Object.entries(fields)) {
      if (field === "enabled") {
        if (raw === undefined) continue;
        if (typeof raw !== "boolean") return { status: 400, error: `${id}.enabled must be true or false.` };
        if (!view(plugin).editable) {
          return { status: 409, error: `${id} is switched on or off by environment, so it can't be changed here.` };
        }
        changes.push({ id, enabled: raw });
        continue;
      }
      const setting = plugin.settings.find((s) => s.key === field);
      if (!setting) return { status: 400, error: `${id}.${field} can't be changed here.` };
      const parsed = parseSettingValue(`${id}.${field}`, setting, raw);
      if ("error" in parsed) return { status: 400, error: parsed.error };
      if (resolveDeclaredPluginSetting(id, setting).source === "env") {
        return { status: 409, error: `${id}.${field} is set by environment, so it can't be changed here.` };
      }
      changes.push({ id, key: field, value: parsed.value });
    }
  }
  return { changes };
}

function pluginSettingsRouter(plugins: readonly LoadedPlugin[]): Router {
  const router = Router();
  const list = () => ({ plugins: plugins.map(view) });
  router.get("/", (_req, res) => {
    res.json(list());
  });
  router.put("/", (req, res) => {
    const parsed = parseChanges(plugins, req.body);
    if ("error" in parsed) return res.status(parsed.status).json({ error: parsed.error });
    for (const change of parsed.changes) {
      if ("enabled" in change) setPluginEnabled(change.id, change.enabled);
      else setStoredPluginSetting(change.id, change.key, change.value);
    }
    res.json(list());
  });
  router.post("/:id/check", async (req, res) => {
    const plugin = plugins.find((p) => p.id === req.params.id);
    if (!plugin?.statusProbe) return res.status(404).json({ error: `${req.params.id} has no status to check.` });
    const { baseUrl, statusPath } = plugin.statusProbe;
    await checkHostedApiStatus(plugin.id, baseUrl, statusPath);
    res.json(list());
  });
  return router;
}

/** Mounts Settings › Plugins' API at /api/settings/plugins behind the X-Api-Key check, for
 * the Plugins the server loaded. With none, it lists none. */
export function mountPluginSettingsRoutes(app: Express, plugins: readonly LoadedPlugin[]): void {
  app.use("/api/settings/plugins", requireApiKey, express.json(), pluginSettingsRouter(plugins));
}
