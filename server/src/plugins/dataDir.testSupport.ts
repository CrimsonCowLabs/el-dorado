// Test support only (left out of the build by tsconfig.json): a DATA_DIR of its own for each test
// that loads plugins, so a plugin's Plugin data directory (#150) never lands in the real one.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A new, empty directory to pass to loadServerPlugins as its `dataDir`. */
export function tempDataDir(): string {
  return mkdtempSync(join(tmpdir(), "el-dorado-data-"));
}
