// A Plugin data directory (Plugin API 2.12.0, #150): the one directory on disk a Plugin owns,
// DATA_DIR/plugins/<plugin id>, given to its server entry by `dataDir()`. The Plugins sit under
// their own `plugins/` folder, never straight under DATA_DIR, so a Plugin id such as `images`
// can't collide with the core's own entries (terminal.db, cache.db, price-bars.db, images/).
//
// It is per Plugin, not per User (ADR-0021): a Plugin that keeps a User's data there separates it
// itself. The core never deletes or clears one, whether its Plugin is switched off, upgraded or
// removed from the `plugins` config, so backing up DATA_DIR covers Plugin data.
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

/**
 * The path of a Plugin's data directory, `<dataDir>/plugins/<pluginId>`, made absolute. Throws for
 * an id that would resolve anywhere but straight inside `<dataDir>/plugins`. The loader accepts
 * only ids matching `^[a-z0-9][a-z0-9-]*$`, which never would, so this is a second guard.
 */
export function pluginDataDirPath(dataDir: string, pluginId: string): string {
  const root = resolve(dataDir, "plugins");
  const dir = resolve(root, pluginId);
  if (dirname(dir) !== root) {
    throw new Error(`Plugin id ${JSON.stringify(pluginId)} doesn't name a directory inside ${root}`);
  }
  return dir;
}

/** A Plugin's data directory, made (with its parents) if it isn't there yet. */
export function ensurePluginDataDir(dataDir: string, pluginId: string): string {
  const dir = pluginDataDirPath(dataDir, pluginId);
  mkdirSync(dir, { recursive: true });
  return dir;
}
