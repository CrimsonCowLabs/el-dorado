// Settings › Plugins (ADR-0010, "Plugins: compiled in, switched on or off at runtime", #176):
// list the installed Plugins and switch each one on or off.
//
//   GET /api/settings/plugins  -> { plugins: PluginView[] }
//   PUT /api/settings/plugins  { "<id>": { "enabled": true | false }, ... } -> { plugins: PluginView[] }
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
import { resolvePluginEnabled, setPluginEnabled, type SettingSource } from "../config.js";
import type { LoadedPlugin } from "../plugins/loader.js";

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
}

type Change = { id: string; enabled: boolean };

const KNOWN_FIELDS = new Set(["enabled"]);

function view(plugin: LoadedPlugin): PluginView {
  const { enabled, source } = resolvePluginEnabled(plugin.id, plugin.enabledByDefault);
  return { id: plugin.id, name: plugin.name, enabled, source, editable: source !== "env" };
}

/** Validates a PUT body into the changes to save, or an HTTP error. */
function parseChanges(
  plugins: readonly LoadedPlugin[],
  body: unknown
): { changes: Change[] } | { status: number; error: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { status: 400, error: 'Expected an object of Plugin ids to { "enabled": true | false }.' };
  }
  const changes: Change[] = [];
  for (const [id, fields] of Object.entries(body)) {
    const plugin = plugins.find((p) => p.id === id);
    if (!plugin) return { status: 400, error: `${id} isn't an installed Plugin.` };
    if (typeof fields !== "object" || fields === null || Array.isArray(fields)) {
      return { status: 400, error: `${id} must be an object like { "enabled": false }.` };
    }
    for (const field of Object.keys(fields)) {
      if (!KNOWN_FIELDS.has(field)) return { status: 400, error: `${id}.${field} can't be changed here.` };
    }
    const { enabled } = fields as { enabled?: unknown };
    if (enabled === undefined) continue;
    if (typeof enabled !== "boolean") return { status: 400, error: `${id}.enabled must be true or false.` };
    if (resolvePluginEnabled(id, plugin.enabledByDefault).source === "env") {
      return { status: 409, error: `${id} is switched on or off by environment, so it can't be changed here.` };
    }
    changes.push({ id, enabled });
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
    for (const { id, enabled } of parsed.changes) setPluginEnabled(id, enabled);
    res.json(list());
  });
  return router;
}

/** Mounts Settings › Plugins' API at /api/settings/plugins behind the X-Api-Key check, for
 * the Plugins the server loaded. With none, it lists none. */
export function mountPluginSettingsRoutes(app: Express, plugins: readonly LoadedPlugin[]): void {
  app.use("/api/settings/plugins", requireApiKey, express.json(), pluginSettingsRouter(plugins));
}
