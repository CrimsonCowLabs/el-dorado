// Test support only, for the scripts/*.test.mjs files (it isn't one, so `npm run test:scripts`
// doesn't run it on its own). `node --test` runs each test file in a process of its own, so the
// `after` below is registered once per importing file and runs when that file's tests are done,
// passed or failed.
import { after } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** @type {string[]} */
const tempDirs = [];

after(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A new, empty directory in the system temp folder, removed once this file's tests are done. */
export function tempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}
