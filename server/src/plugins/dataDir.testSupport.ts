// Test support only (left out of the build by tsconfig.json): a DATA_DIR of its own for each test
// that loads plugins, so a plugin's Plugin data directory (#150) never lands in the real one.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

const tempDirs: string[] = [];

// Registered when a test file imports this, so it runs once that file's tests are done, passed or
// failed: a directory lasts the whole file, since some are made in a beforeAll and used by every test.
// It relies on vitest's default isolation, which evaluates this module afresh for each test file.
afterAll(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A new, empty directory to pass to loadServerPlugins as its `dataDir`, removed after the test file. */
export function tempDataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "el-dorado-data-"));
  tempDirs.push(dir);
  return dir;
}
